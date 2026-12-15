import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import { ApiError } from '../utils/ApiError.js';
import { STORAGE_ROOT, ensureDir, ensureStorageDirs } from '../utils/fileStorage.js';

ensureStorageDirs();

const SAFE_EXTENSIONS = new Set(['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.webp', '.heic']);

// Configure Multer storage engine outside public web path with random UUID filenames
const createStorage = (subfolder) => {
  return multer.diskStorage({
    destination: (req, file, cb) => {
      const targetDir = path.join(STORAGE_ROOT, subfolder);
      ensureDir(targetDir);
      cb(null, targetDir);
    },
    filename: (req, file, cb) => {
      const rawExt = path.extname(file.originalname || '').toLowerCase();
      const ext = SAFE_EXTENSIONS.has(rawExt) ? rawExt : '';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  });
};

// Allowed File Type Checkers (pre-filter; magic bytes are verified post-upload in controller)
const documentFileFilter = (req, file, cb) => {
  const allowedMimes = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/jpeg',
    'image/png',
    'image/webp',
  ];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(ApiError.badRequest(`Invalid file format: ${file.mimetype}. Allowed: PDF, DOC, DOCX, PNG, JPG, WEBP`));
  }
};

const imageFileFilter = (req, file, cb) => {
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(ApiError.badRequest(`Invalid image format: ${file.mimetype}. Allowed: JPEG, PNG, WEBP, HEIC`));
  }
};

// 1. Survey Report Upload (Max 50MB, PDF / DOCX / ZIP)
export const uploadReport = multer({
  storage: createStorage('reports'),
  fileFilter: (req, file, cb) => {
    const allowedReportMimes = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
      'application/x-zip-compressed',
    ];
    if (allowedReportMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(ApiError.badRequest(`Invalid report format: ${file.mimetype}. Only PDF, DOCX, or ZIP is allowed.`));
    }
  },
  limits: { fileSize: 50 * 1024 * 1024 },
});

// 2. Surveyor Site Photos (Max 25MB each, up to 20 photos per batch)
export const uploadSitePhotos = multer({
  storage: createStorage('site-photos'),
  fileFilter: imageFileFilter,
  limits: { fileSize: 25 * 1024 * 1024 },
});

// 3. General Documents (Max 30MB)
export const uploadDocument = multer({
  storage: createStorage('documents'),
  fileFilter: documentFileFilter,
  limits: { fileSize: 30 * 1024 * 1024 },
});

// 4. Unified Document Upload (Max 50MB, stored in documents/ and moved/typed by controller)
export const uploadAnyProtectedDocument = multer({
  storage: createStorage('documents'),
  fileFilter: documentFileFilter,
  limits: { fileSize: 50 * 1024 * 1024 },
});
