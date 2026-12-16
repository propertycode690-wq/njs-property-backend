import fs from 'fs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendReportReadyEmail } from '../services/emailService.js';
import { logActivity } from '../services/activityService.js';
import {
  ALLOWED_MIMES_BY_DOC_TYPE,
  DOCUMENT_TYPES,
  SURVEYOR_DOWNLOAD_TYPES,
  UPLOAD_ALLOWED_TYPES_BY_ROLE,
  buildDocumentDownloadUrl,
  resolveStoragePath,
  sanitizeDownloadFilename,
  toRelativeStoragePath,
  validateUploadedMagicBytes,
} from '../utils/fileStorage.js';

const cleanupFile = (filePath) => {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
};

export const assertUploadPermission = async (user, docType, jobIdRaw) => {
  if (!DOCUMENT_TYPES.includes(docType)) {
    throw ApiError.badRequest(`Invalid document type: ${docType}`);
  }

  const allowedTypes = UPLOAD_ALLOWED_TYPES_BY_ROLE[user.role] || [];
  if (!allowedTypes.includes(docType)) {
    throw ApiError.forbidden(`Role ${user.role} is not permitted to upload ${docType} documents`);
  }

  const parsedJobId = jobIdRaw !== undefined && jobIdRaw !== null && jobIdRaw !== '' ? parseInt(jobIdRaw, 10) : null;
  if (user.role !== 'ADMIN' && (!parsedJobId || Number.isNaN(parsedJobId))) {
    throw ApiError.badRequest('A valid jobId is required for document uploads');
  }

  let job = null;
  if (parsedJobId && !Number.isNaN(parsedJobId)) {
    job = await prisma.job.findUnique({
      where: { id: parsedJobId },
      select: { id: true, clientId: true, surveyorId: true, stage: true, qaApprovedAt: true },
    });
    if (!job) {
      throw ApiError.notFound('Job not found');
    }
    if (user.role === 'SURVEYOR' && job.surveyorId !== user.id) {
      throw ApiError.forbidden('You can only upload documents for jobs assigned to you');
    }
    if (user.role === 'CUSTOMER' && job.clientId !== user.id) {
      throw ApiError.forbidden('You can only upload documents for your own jobs');
    }
  }

  return job;
};

export const canUserDownloadDocument = (user, doc) => {
  if (!user || !doc) return false;
  if (user.role === 'ADMIN') return true;

  if (user.role === 'SURVEYOR') {
    if (!doc.job || doc.job.surveyorId !== user.id) return false;
    return SURVEYOR_DOWNLOAD_TYPES.includes(doc.type);
  }

  if (user.role === 'CUSTOMER') {
    if (!doc.visibleToCustomer) return false;
    if (doc.type === 'MESSAGE_ATTACHMENT') {
      if (doc.uploadedById === user.id) return true;
      if (doc.job && doc.job.clientId === user.id) return true;
      if (Array.isArray(doc.messageAttachments)) {
        return doc.messageAttachments.some((m) => m.conversation?.customerId === user.id);
      }
      return false;
    }
    const isJobOwner =
      doc.job &&
      (doc.job.clientId === user.id ||
        (doc.job.clientId === null &&
          user.status === 'ACTIVE' &&
          user.email &&
          doc.job.clientEmail?.toLowerCase().trim() === user.email.toLowerCase().trim()));
    if (!isJobOwner) return false;
    if (doc.type === 'REPORT_DRAFT') return false;
    if (doc.type === 'REPORT_FINAL') {
      return Boolean(doc.job.qaApprovedAt && doc.job.stage === 'COMPLETE');
    }
    return true;
  }

  return false;
};

/**
 * GET /api/v1/documents/:id/download
 * Streams a protected document if the authenticated user is authorized.
 * Returns 404 (not 403) for other users' or restricted files to avoid enumeration.
 */
export const downloadDocument = async (req, res, next) => {
  try {
    const docId = parseInt(req.params.id, 10);
    if (Number.isNaN(docId)) {
      throw ApiError.notFound('Document not found');
    }

    const doc = await prisma.document.findUnique({
      where: { id: docId },
      include: {
        job: {
          select: {
            id: true,
            clientId: true,
            clientEmail: true,
            surveyorId: true,
            stage: true,
            qaApprovedAt: true,
          },
        },
        messageAttachments: {
          select: {
            conversation: {
              select: { customerId: true },
            },
          },
        },
      },
    });

    if (!doc || !canUserDownloadDocument(req.user, doc)) {
      throw ApiError.notFound('Document not found');
    }

    const fullPath = resolveStoragePath(doc.storagePath);
    if (!fullPath || !fs.existsSync(fullPath)) {
      throw ApiError.notFound('Document file is unavailable on storage');
    }

    const safeName = sanitizeDownloadFilename(doc.originalName);
    res.setHeader('Content-Type', doc.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const stream = fs.createReadStream(fullPath);
    stream.on('error', (err) => next(err));
    stream.pipe(res);
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/documents/upload
 * Role-restricted, magic-byte-validated document upload returning Document record + download URL.
 */
export const uploadProtectedDocument = async (req, res, next) => {
  try {
    if (!req.file) {
      throw ApiError.badRequest('No file uploaded. Please provide a valid file.');
    }

    const docType = String(req.body?.type || '').toUpperCase().trim();
    let job;
    try {
      job = await assertUploadPermission(req.user, docType, req.body?.jobId);
    } catch (err) {
      cleanupFile(req.file.path);
      throw err;
    }

    const allowedMimes = ALLOWED_MIMES_BY_DOC_TYPE[docType] || [];
    const verifiedMime = validateUploadedMagicBytes(req.file.path, allowedMimes);

    const maxBytes = docType === 'REPORT_DRAFT' || docType === 'REPORT_FINAL'
      ? 50 * 1024 * 1024
      : docType === 'SITE_PHOTO'
        ? 25 * 1024 * 1024
        : 30 * 1024 * 1024;

    if (req.file.size > maxBytes) {
      cleanupFile(req.file.path);
      throw ApiError.badRequest(`File size exceeds limit (${Math.round(maxBytes / (1024 * 1024))}MB)`);
    }

    const existingCount = job
      ? await prisma.document.count({ where: { jobId: job.id, type: docType } })
      : 0;

    const visibleToCustomer =
      req.user.role === 'ADMIN'
        ? Boolean(req.body?.visibleToCustomer === true || req.body?.visibleToCustomer === 'true')
        : req.user.role === 'CUSTOMER';

    const doc = await prisma.document.create({
      data: {
        jobId: job ? job.id : null,
        type: docType,
        storagePath: toRelativeStoragePath(req.file.path),
        originalName: req.file.originalname,
        mime: verifiedMime,
        size: req.file.size,
        uploadedById: req.user.id,
        visibleToCustomer: docType === 'REPORT_DRAFT' ? false : visibleToCustomer,
        version: existingCount + 1,
      },
    });

    const downloadUrl = buildDocumentDownloadUrl(doc.id);
    let emailSent = false;

    if (req.user.role === 'ADMIN' && docType === 'REPORT_FINAL' && doc.visibleToCustomer && job?.id) {
      const now = new Date();
      const fullJob = await prisma.job.findUnique({ where: { id: job.id } });
      if (fullJob) {
        await prisma.job.update({
          where: { id: fullJob.id },
          data: {
            reportPdfUrl: downloadUrl,
            reportGeneratedAt: fullJob.reportGeneratedAt || now,
            qaApprovedAt: now,
            qaApprovedBy: req.user.name || req.user.email,
            stage: 'COMPLETE',
          },
        });

        try {
          if (fullJob.clientEmail && fullJob.clientEmail.includes('@')) {
            const absPath = resolveStoragePath(doc.storagePath);
            const attachments =
              absPath && fs.existsSync(absPath)
                ? [
                    {
                      filename: sanitizeDownloadFilename(doc.originalName || 'Survey_Report.pdf'),
                      path: absPath,
                      contentType: 'application/pdf',
                    },
                  ]
                : [];
            const emailRes = await sendReportReadyEmail({
              to: fullJob.clientEmail,
              clientName: fullJob.clientName || 'Valued Client',
              jobRef: fullJob.reference,
              propertyAddress: fullJob.propertyAddress || 'Subject Property',
              surveyType: fullJob.serviceType || 'RICS Level 2 Home Survey',
              reportPdfUrl: downloadUrl,
              attachments,
              jobId: fullJob.id,
              leadId: fullJob.leadId,
            });
            emailSent = Boolean(emailRes?.success);
          }
        } catch (emailErr) {
          console.error('[uploadProtectedDocument sendReportReadyEmail error]:', emailErr?.message);
        }

        if (emailSent) {
          await logActivity({
            jobId: fullJob.id,
            leadId: fullJob.leadId,
            actorType: 'ADMIN',
            actorId: req.user.id,
            type: 'REPORT_ISSUED',
            title: 'Report Issued & Completed',
            summary: `Final report uploaded and emailed to ${fullJob.clientEmail || 'client'} by ${req.user.name || req.user.email}.`,
          }).catch((err) => console.error('[uploadProtectedDocument logActivity error]:', err?.message));
        }
      }
    }

    return ApiResponse.created(
      res,
      {
        document: doc,
        id: doc.id,
        documentId: doc.id,
        fileName: req.file.filename,
        originalName: doc.originalName,
        mimetype: doc.mime,
        size: doc.size,
        url: downloadUrl,
        downloadUrl,
        emailSent,
      },
      'Document uploaded securely'
    );
  } catch (error) {
    next(error);
  }
};
