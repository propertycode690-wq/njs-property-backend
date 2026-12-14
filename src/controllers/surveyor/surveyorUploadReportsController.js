import fs from 'fs';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { isValidTransition, ALLOWED_TRANSITIONS } from '../../utils/jobStages.js';
import { sendReportReadyEmail } from '../../services/emailService.js';
import {
  buildDocumentDownloadUrl,
  toRelativeStoragePath,
  validateUploadedMagicBytes,
} from '../../utils/fileStorage.js';

/**
 * Surveyor Menu 5: Upload Reports (/surveyor/upload-reports)
 * Draft RICS Report Submission & QA Handoff
 */
export const getPendingReportJobs = async (req, res, next) => {
  try {
    const surveyorId = req.user.id;

    const jobs = await prisma.job.findMany({
      where: {
        surveyorId,
        stage: { in: ['INSPECTED', 'DRAFTING'] },
      },
      select: {
        id: true,
        reference: true,
        serviceType: true,
        propertyAddress: true,
        postcode: true,
        inspectionDate: true,
        reportPdfUrl: true,
        reportGeneratedAt: true,
        qaApprovedAt: true,
        reportVersions: {
          orderBy: { version: 'desc' },
          select: {
            id: true,
            version: true,
            status: true,
            reviewNotes: true,
            submittedAt: true,
            reviewedAt: true,
            document: { select: { id: true, originalName: true, size: true } },
          },
        },
      },
      orderBy: { inspectionDate: 'asc' },
    });

    return ApiResponse.success(res, { jobs, total: jobs.length });
  } catch (error) {
    next(error);
  }
};

export const submitDraftReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    let reportPdfUrl = req.body?.reportPdfUrl;
    const conditionSummary = req.body?.conditionSummary;
    const jobId = parseInt(id, 10);
    const surveyorId = req.user.id;
    const surveyorEmail = (req.user?.email || '').toLowerCase().trim();

    let uploadedDoc = null;

    // If file was uploaded via multipart/form-data, validate magic bytes & size
    if (req.file) {
      const maxBytes = 50 * 1024 * 1024; // 50MB
      if (req.file.size > maxBytes) {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        throw ApiError.badRequest('Report PDF file size must not exceed 50MB');
      }
      const verifiedMime = validateUploadedMagicBytes(req.file.path, ['application/pdf']);
      uploadedDoc = {
        storagePath: toRelativeStoragePath(req.file.path),
        originalName: req.file.originalname,
        mime: verifiedMime,
        size: req.file.size,
      };
    }

    if (!uploadedDoc && !reportPdfUrl && !req.body?.documentId) {
      throw ApiError.badRequest('Report PDF document or uploaded file is required');
    }

    const idFilters = [];
    if (!isNaN(jobId)) idFilters.push({ id: jobId });
    idFilters.push({ reference: String(id) });

    const job = await prisma.job.findFirst({
      where: {
        OR: idFilters,
        AND: [
          {
            OR: [
              { surveyorId },
              ...(surveyorEmail ? [{ surveyor: { email: surveyorEmail } }] : []),
            ],
          },
        ],
      },
    });

    if (!job) {
      throw ApiError.notFound('Job record not found or not assigned to you');
    }

    // Allow INSPECTED -> (DRAFTING) -> QA_REVIEW or DRAFTING -> QA_REVIEW or idempotent QA_REVIEW
    const canSubmitQa =
      isValidTransition(job.stage, 'QA_REVIEW') ||
      (job.stage === 'INSPECTED' && isValidTransition('DRAFTING', 'QA_REVIEW'));

    if (!canSubmitQa) {
      const allowed = ALLOWED_TRANSITIONS[job.stage] || [];
      throw ApiError.badRequest(
        `Cannot submit draft report from stage "${job.stage}". Inspection must be completed first. Allowed: ${allowed.join(', ') || 'None'}`
      );
    }

    let targetDocumentId = null;

    if (uploadedDoc) {
      const existingCount = await prisma.document.count({
        where: { jobId: job.id, type: 'REPORT_DRAFT' },
      });
      const createdDoc = await prisma.document.create({
        data: {
          jobId: job.id,
          type: 'REPORT_DRAFT',
          storagePath: uploadedDoc.storagePath,
          originalName: uploadedDoc.originalName,
          mime: uploadedDoc.mime,
          size: uploadedDoc.size,
          uploadedById: surveyorId,
          visibleToCustomer: false,
          version: existingCount + 1,
        },
      });
      targetDocumentId = createdDoc.id;
      reportPdfUrl = buildDocumentDownloadUrl(createdDoc.id);
    } else if (req.body?.documentId) {
      const parsedDocId = parseInt(req.body.documentId, 10);
      if (!Number.isNaN(parsedDocId)) {
        const existingDoc = await prisma.document.findFirst({
          where: { id: parsedDocId, jobId: job.id },
        });
        if (!existingDoc) {
          throw ApiError.notFound('Uploaded report document not found for this job');
        }
        targetDocumentId = existingDoc.id;
        reportPdfUrl = buildDocumentDownloadUrl(existingDoc.id);
      }
    } else if (reportPdfUrl) {
      const docMatch = String(reportPdfUrl).match(/\/documents\/(\d+)\/download/);
      if (docMatch?.[1]) {
        targetDocumentId = parseInt(docMatch[1], 10);
      }
    }

    let createdVersion = null;
    if (targetDocumentId) {
      const lastVer = await prisma.reportVersion.findFirst({
        where: { jobId: job.id },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const nextVersion = (lastVer?.version || 0) + 1;
      createdVersion = await prisma.reportVersion.create({
        data: {
          jobId: job.id,
          version: nextVersion,
          documentId: targetDocumentId,
          status: 'SUBMITTED',
          submittedById: surveyorId,
        },
      });
    }

    const updated = await prisma.job.update({
      where: { id: job.id },
      data: {
        reportPdfUrl,
        reportGeneratedAt: new Date(),
        stage: 'QA_REVIEW',
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: surveyorId,
        action: `STAGE_CHANGED_${job.stage}_TO_QA_REVIEW`,
        details: `Draft report (${req.file ? req.file.originalname : 'PDF file'}) uploaded by surveyor ${req.user.name}. Job transitioned to QA_REVIEW.`,
      },
    });

    // Notify Customer & Admin directly in database so cross-browser portals stay in sync
    try {
      let targetCustomerId = job.clientId || null;
      if (job.clientEmail && job.clientEmail.includes('@')) {
        const clientUser = await prisma.user.findFirst({
          where: { email: job.clientEmail.toLowerCase().trim() },
          select: { id: true },
        });
        if (clientUser) targetCustomerId = clientUser.id;
      }

      if (targetCustomerId) {
        await prisma.notification.create({
          data: {
            userId: targetCustomerId,
            role: 'CUSTOMER',
            title: '🛡️ Quality Assurance Review Underway',
            desc: `Surveyor ${req.user.name} submitted the draft RICS report for ${job.propertyAddress} to Admin Quality Assurance.`,
            type: 'report',
            link: '/customer/track-my-survey',
          },
        });
      }

      await prisma.notification.create({
        data: {
          role: 'ADMIN',
          title: `Draft Report Submitted for QA Review — ${job.reference}`,
          desc: `Surveyor ${req.user.name} submitted a draft report for ${job.propertyAddress} (${job.clientName}) for Admin QA sign-off.`,
          type: 'report',
          link: '/admin/reports-and-analytics',
        },
      });
    } catch (notifErr) {
      console.warn('[submitDraftReport] notification creation warning:', notifErr.message);
    }

    return ApiResponse.success(
      res,
      { job: updated, reportVersion: createdVersion, fileUrl: reportPdfUrl },
      'RICS Report draft uploaded successfully and submitted for Admin QA Review.'
    );
  } catch (error) {
    next(error);
  }
};

export const releaseReportToClient = async (req, res, next) => {
  try {
    const { id } = req.params;
    let reportPdfUrl = req.body?.reportPdfUrl;
    const jobId = parseInt(id, 10);
    const surveyorId = req.user.id;
    const surveyorEmail = (req.user?.email || '').toLowerCase().trim();

    let uploadedDoc = null;
    if (req.file) {
      const maxBytes = 50 * 1024 * 1024;
      if (req.file.size > maxBytes) {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        throw ApiError.badRequest('Report PDF file size must not exceed 50MB');
      }
      const verifiedMime = validateUploadedMagicBytes(req.file.path, ['application/pdf']);
      uploadedDoc = {
        storagePath: toRelativeStoragePath(req.file.path),
        originalName: req.file.originalname,
        mime: verifiedMime,
        size: req.file.size,
      };
    }

    if (!uploadedDoc && !reportPdfUrl && !req.body?.documentId) {
      throw ApiError.badRequest('Report PDF document or uploaded file is required');
    }

    const idFilters = [];
    if (!isNaN(jobId)) idFilters.push({ id: jobId });
    idFilters.push({ reference: String(id) });

    const job = await prisma.job.findFirst({
      where: {
        OR: idFilters,
        AND: [
          {
            OR: [
              { surveyorId },
              ...(surveyorEmail ? [{ surveyor: { email: surveyorEmail } }] : []),
            ],
          },
        ],
      },
    });

    if (!job) {
      throw ApiError.notFound('Job record not found or not assigned to you');
    }

    let targetDocumentId = null;

    if (uploadedDoc) {
      const existingCount = await prisma.document.count({
        where: { jobId: job.id, type: 'REPORT_FINAL' },
      });
      const createdDoc = await prisma.document.create({
        data: {
          jobId: job.id,
          type: 'REPORT_FINAL',
          storagePath: uploadedDoc.storagePath,
          originalName: uploadedDoc.originalName,
          mime: uploadedDoc.mime,
          size: uploadedDoc.size,
          uploadedById: surveyorId,
          visibleToCustomer: true,
          version: existingCount + 1,
        },
      });
      targetDocumentId = createdDoc.id;
      reportPdfUrl = buildDocumentDownloadUrl(createdDoc.id);
    } else if (req.body?.documentId) {
      const parsedDocId = parseInt(req.body.documentId, 10);
      if (!Number.isNaN(parsedDocId)) {
        const existingDoc = await prisma.document.findFirst({
          where: { id: parsedDocId, jobId: job.id },
        });
        if (!existingDoc) {
          throw ApiError.notFound('Uploaded report document not found for this job');
        }
        await prisma.document.update({
          where: { id: existingDoc.id },
          data: { visibleToCustomer: true, type: 'REPORT_FINAL' },
        });
        targetDocumentId = existingDoc.id;
        reportPdfUrl = buildDocumentDownloadUrl(existingDoc.id);
      }
    } else if (reportPdfUrl) {
      const docMatch = String(reportPdfUrl).match(/\/documents\/(\d+)\/download/);
      if (docMatch?.[1]) {
        targetDocumentId = parseInt(docMatch[1], 10);
        await prisma.document.updateMany({
          where: { id: targetDocumentId, jobId: job.id },
          data: { visibleToCustomer: true, type: 'REPORT_FINAL' },
        });
      }
    }

    const updated = await prisma.job.update({
      where: { id: job.id },
      data: {
        reportPdfUrl,
        reportGeneratedAt: new Date(),
        qaApprovedBy: req.user.name || 'Assigned Surveyor',
        qaApprovedAt: new Date(),
        stage: 'COMPLETE',
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: surveyorId,
        action: `STAGE_CHANGED_${job.stage}_TO_COMPLETE`,
        details: `Report uploaded directly to client by surveyor ${req.user.name}. Job marked COMPLETE.`,
      },
    });

    try {
      let targetCustomerId = job.clientId || null;
      if (job.clientEmail && job.clientEmail.includes('@')) {
        const clientUser = await prisma.user.findFirst({
          where: { email: job.clientEmail.toLowerCase().trim() },
          select: { id: true },
        });
        if (clientUser) targetCustomerId = clientUser.id;

        await sendReportReadyEmail({
          to: job.clientEmail,
          clientName: job.clientName || 'Valued Client',
          jobRef: job.reference,
          propertyAddress: job.propertyAddress,
          surveyType: job.serviceType,
          reportPdfUrl,
          jobId: job.id,
          leadId: job.leadId || null,
        }).catch((err) => console.warn('[releaseReportToClient] email warning:', err?.message));
      }

      if (targetCustomerId) {
        await prisma.notification.create({
          data: {
            userId: targetCustomerId,
            role: 'CUSTOMER',
            title: 'Your Survey Report is Ready',
            desc: `Surveyor ${req.user.name} has uploaded your completed report for ${job.propertyAddress}.`,
            type: 'report',
            link: '/customer/my-reports',
          },
        });
      }

      await prisma.notification.create({
        data: {
          role: 'ADMIN',
          title: `Report Released to Client — ${job.reference}`,
          desc: `Surveyor ${req.user.name} uploaded final report directly to client for ${job.propertyAddress}. Job marked COMPLETE.`,
          type: 'report',
          link: `/admin/jobs/${job.id}`,
        },
      });
    } catch (notifErr) {
      console.warn('[releaseReportToClient] notification warning:', notifErr.message);
    }

    return ApiResponse.success(
      res,
      { job: updated, fileUrl: reportPdfUrl },
      'Report uploaded to client and job marked Completed.'
    );
  } catch (error) {
    next(error);
  }
};

