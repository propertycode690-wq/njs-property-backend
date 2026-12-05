import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import {
  STORAGE_ROOT,
  ensureDir,
  detectMimeFromMagicBytes,
  ALLOWED_MIMES_BY_DOC_TYPE,
  buildDocumentDownloadUrl,
} from '../../utils/fileStorage.js';
import { sendPostInspectionUpdateEmail } from '../../services/emailService.js';

const photoDir = path.join(STORAGE_ROOT, 'site-photos');
ensureDir(photoDir);

const photoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureDir(photoDir);
      cb(null, photoDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      cb(null, `site_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 10 },
});

export const handleSitePhotoUpload = (req, res, next) => {
  photoUpload.array('photos', 10)(req, res, (err) => {
    if (err) return next(ApiError.badRequest(err.message || 'Photo upload failed'));
    next();
  });
};

async function requireAssignedJob(jobId, surveyorId) {
  const id = parseInt(jobId, 10);
  if (!id || Number.isNaN(id)) throw ApiError.notFound('Job not found or not assigned to you');
  const job = await prisma.job.findFirst({ where: { id, surveyorId } });
  if (!job) throw ApiError.notFound('Job not found or not assigned to you');
  return job;
}

export const arriveOnSite = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const { geoLat, geoLng, geoConsent, notes } = req.body || {};
    const consent = Boolean(geoConsent);

    const visit = await prisma.siteVisit.upsert({
      where: { jobId: job.id },
      update: {
        arrivedAt: new Date(),
        geoConsent: consent,
        ...(consent && geoLat !== undefined ? { geoLat: Number(geoLat) } : {}),
        ...(consent && geoLng !== undefined ? { geoLng: Number(geoLng) } : {}),
        ...(notes !== undefined ? { notes: String(notes) } : {}),
      },
      create: {
        jobId: job.id,
        surveyorId: req.user.id,
        arrivedAt: new Date(),
        geoConsent: consent,
        geoLat: consent && geoLat !== undefined ? Number(geoLat) : null,
        geoLng: consent && geoLng !== undefined ? Number(geoLng) : null,
        notes: notes ? String(notes) : null,
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'SURVEYOR_ARRIVED_ON_SITE',
        details: `Surveyor ${req.user.name} logged arrival at ${job.propertyAddress}.`,
      },
    });

    return ApiResponse.success(res, { siteVisit: visit }, 'Arrival logged');
  } catch (error) {
    next(error);
  }
};

export const completeOnSite = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const { notes } = req.body || {};
    const now = new Date();

    const visit = await prisma.siteVisit.upsert({
      where: { jobId: job.id },
      update: {
        completedAt: now,
        ...(notes !== undefined ? { notes: String(notes) } : {}),
      },
      create: {
        jobId: job.id,
        surveyorId: req.user.id,
        arrivedAt: now,
        completedAt: now,
        notes: notes ? String(notes) : null,
      },
    });

    const updatedJob = await prisma.job.update({
      where: { id: job.id },
      data: { stage: 'INSPECTED' },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'SITE_INSPECTION_COMPLETED',
        details: `Surveyor ${req.user.name} completed site inspection. Stage moved to INSPECTED.`,
      },
    });

    await prisma.notification.create({
      data: {
        role: 'ADMIN',
        title: `Inspection Completed — ${job.reference}`,
        desc: `${req.user.name} completed inspection at ${job.propertyAddress}.`,
        type: 'survey',
        link: `/admin/jobs/${job.id}`,
      },
    });

    if (job.clientEmail && job.clientEmail.includes('@')) {
      sendPostInspectionUpdateEmail({
        to: job.clientEmail,
        clientName: job.clientName || 'Valued Client',
        jobRef: job.reference,
        propertyAddress: job.propertyAddress,
        surveyType: job.serviceType,
        surveyorName: req.user.name,
      }).catch(() => {});
    }

    return ApiResponse.success(res, { siteVisit: visit, job: { id: updatedJob.id, stage: updatedJob.stage } }, 'Inspection completed');
  } catch (error) {
    next(error);
  }
};

export const getJobNotes = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const notes = await prisma.surveyNote.findMany({
      where: { jobId: job.id, surveyorId: req.user.id },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { notes });
  } catch (error) {
    next(error);
  }
};

export const addJobNote = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const { section = 'General', text } = req.body || {};
    if (!text || !String(text).trim()) {
      throw ApiError.badRequest('Note text is required');
    }

    const note = await prisma.surveyNote.create({
      data: {
        jobId: job.id,
        surveyorId: req.user.id,
        section: String(section).trim() || 'General',
        text: String(text).trim(),
      },
    });

    return ApiResponse.created(res, { note }, 'Inspection note saved');
  } catch (error) {
    next(error);
  }
};

export const getJobPhotos = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const docs = await prisma.document.findMany({
      where: { jobId: job.id, type: 'SITE_PHOTO', uploadedById: req.user.id },
      orderBy: { createdAt: 'desc' },
    });
    const photos = docs.map((d) => ({
      id: d.id,
      originalName: d.originalName,
      caption: d.caption || null,
      element: d.element || null,
      size: d.size,
      createdAt: d.createdAt,
      downloadUrl: buildDocumentDownloadUrl(d.id),
    }));
    return ApiResponse.success(res, { photos });
  } catch (error) {
    next(error);
  }
};

export const uploadJobPhotos = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    const files = req.files || [];
    if (files.length === 0) {
      throw ApiError.badRequest('At least one photo file is required');
    }

    const { caption, element } = req.body || {};
    const allowedMimes = ALLOWED_MIMES_BY_DOC_TYPE.SITE_PHOTO;
    const created = [];

    for (const file of files) {
      const detectedMime = detectMimeFromMagicBytes(file.path);
      if (!detectedMime || !allowedMimes.includes(detectedMime)) {
        try { fs.unlinkSync(file.path); } catch { /* ignore */ }
        throw ApiError.badRequest(`Invalid photo format. Allowed: ${allowedMimes.join(', ')}`);
      }
      const doc = await prisma.document.create({
        data: {
          jobId: job.id,
          type: 'SITE_PHOTO',
          storagePath: path.join('site-photos', path.basename(file.path)).replace(/\\/g, '/'),
          originalName: file.originalname || path.basename(file.path),
          mime: detectedMime,
          size: file.size,
          uploadedById: req.user.id,
          visibleToCustomer: false,
          caption: caption ? String(caption).trim() : null,
          element: element ? String(element).trim() : null,
        },
      });
      created.push({
        id: doc.id,
        originalName: doc.originalName,
        caption: doc.caption,
        element: doc.element,
        downloadUrl: buildDocumentDownloadUrl(doc.id),
      });
    }

    return ApiResponse.created(res, { photos: created }, `${created.length} site photo(s) uploaded`);
  } catch (error) {
    next(error);
  }
};

export const deleteJobPhoto = async (req, res, next) => {
  try {
    const job = await requireAssignedJob(req.params.id, req.user.id);
    if (['QA_REVIEW', 'COMPLETE'].includes(job.stage)) {
      throw ApiError.badRequest('Cannot delete photos after report has been submitted for QA review.');
    }

    const photoId = parseInt(req.params.photoId, 10);
    const doc = await prisma.document.findFirst({
      where: { id: photoId, jobId: job.id, type: 'SITE_PHOTO', uploadedById: req.user.id },
    });
    if (!doc) throw ApiError.notFound('Photo not found');

    await prisma.document.delete({ where: { id: doc.id } });
    try {
      const absPath = path.join(STORAGE_ROOT, doc.storagePath);
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    } catch { /* ignore */ }

    return ApiResponse.success(res, { id: photoId }, 'Photo deleted');
  } catch (error) {
    next(error);
  }
};
