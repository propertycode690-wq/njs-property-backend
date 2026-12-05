import fs from 'fs';
import { prisma } from '../config/db.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import {
  ALLOWED_MIMES_BY_DOC_TYPE,
  buildDocumentDownloadUrl,
  toRelativeStoragePath,
  validateUploadedMagicBytes,
} from '../utils/fileStorage.js';
import { assertUploadPermission } from './documentController.js';

const cleanupFiles = (files) => {
  for (const f of files) {
    try {
      if (f?.path && fs.existsSync(f.path)) fs.unlinkSync(f.path);
    } catch {
      // ignore
    }
  }
};

/**
 * Controller for Local File Uploads (/api/v1/uploads)
 * Enforces role/type permissions, job ownership, magic-byte validation,
 * random UUID filenames outside public path, and registers Document rows.
 */
export const handleSingleUpload = (defaultDocType) => async (req, res, next) => {
  try {
    if (!req.file) {
      throw ApiError.badRequest('No file uploaded. Please provide a valid file.');
    }

    const docType = String(req.body?.type || defaultDocType).toUpperCase().trim();
    let job = null;
    try {
      job = await assertUploadPermission(req.user, docType, req.body?.jobId);
    } catch (err) {
      cleanupFiles([req.file]);
      throw err;
    }

    const allowedMimes = ALLOWED_MIMES_BY_DOC_TYPE[docType] || ['application/pdf'];
    const verifiedMime = validateUploadedMagicBytes(req.file.path, allowedMimes);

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

    return ApiResponse.created(
      res,
      {
        documentId: doc.id,
        fileName: req.file.filename,
        originalName: doc.originalName,
        mimetype: doc.mime,
        size: doc.size,
        url: downloadUrl,
        downloadUrl,
      },
      'File uploaded securely to protected storage'
    );
  } catch (error) {
    next(error);
  }
};

export const handleMultipleUploads = (defaultDocType) => async (req, res, next) => {
  try {
    if (!req.files || req.files.length === 0) {
      throw ApiError.badRequest('No files uploaded.');
    }

    const docType = String(req.body?.type || defaultDocType).toUpperCase().trim();
    let job = null;
    try {
      job = await assertUploadPermission(req.user, docType, req.body?.jobId);
    } catch (err) {
      cleanupFiles(req.files);
      throw err;
    }

    const allowedMimes = ALLOWED_MIMES_BY_DOC_TYPE[docType] || ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];
    const uploaded = [];

    for (let i = 0; i < req.files.length; i++) {
      const file = req.files[i];
      let verifiedMime;
      try {
        verifiedMime = validateUploadedMagicBytes(file.path, allowedMimes);
      } catch (err) {
        cleanupFiles(req.files.slice(i + 1));
        throw err;
      }

      const doc = await prisma.document.create({
        data: {
          jobId: job ? job.id : null,
          type: docType,
          storagePath: toRelativeStoragePath(file.path),
          originalName: file.originalname,
          mime: verifiedMime,
          size: file.size,
          uploadedById: req.user.id,
          visibleToCustomer: false,
          version: 1,
        },
      });

      const downloadUrl = buildDocumentDownloadUrl(doc.id);
      uploaded.push({
        documentId: doc.id,
        fileName: file.filename,
        originalName: doc.originalName,
        mimetype: doc.mime,
        size: doc.size,
        url: downloadUrl,
        downloadUrl,
      });
    }

    return ApiResponse.created(
      res,
      { files: uploaded, total: uploaded.length },
      `${uploaded.length} file(s) uploaded securely to protected storage`
    );
  } catch (error) {
    next(error);
  }
};
