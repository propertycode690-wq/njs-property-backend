import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ApiError } from './ApiError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STORAGE_ROOT = path.resolve(
  process.env.STORAGE_DIR || path.join(__dirname, '../../storage')
);

export const LEGACY_UPLOADS_ROOT = path.resolve(__dirname, '../../uploads');

export const STORAGE_SUBFOLDERS = [
  'reports',
  'site-photos',
  'documents',
  'payment-proofs',
  'message-attachments',
];

export const ensureDir = (dirPath) => {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
};

export const ensureStorageDirs = () => {
  STORAGE_SUBFOLDERS.forEach((folder) => {
    ensureDir(path.join(STORAGE_ROOT, folder));
  });
};

export const DOCUMENT_TYPES = [
  'REPORT_DRAFT',
  'REPORT_FINAL',
  'INVOICE',
  'RECEIPT',
  'CREDIT_NOTE',
  'SIGNED_TERMS',
  'SITE_PHOTO',
  'PAYMENT_PROOF',
  'MESSAGE_ATTACHMENT',
];

export const UPLOAD_ALLOWED_TYPES_BY_ROLE = {
  ADMIN: DOCUMENT_TYPES,
  SURVEYOR: ['REPORT_DRAFT', 'REPORT_FINAL', 'SITE_PHOTO'],
  CUSTOMER: ['PAYMENT_PROOF', 'MESSAGE_ATTACHMENT'],
};

export const SURVEYOR_DOWNLOAD_TYPES = [
  'REPORT_DRAFT',
  'REPORT_FINAL',
  'SITE_PHOTO',
  'SIGNED_TERMS',
  'MESSAGE_ATTACHMENT',
];

export const ALLOWED_MIMES_BY_DOC_TYPE = {
  REPORT_DRAFT: [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/x-zip-compressed',
  ],
  REPORT_FINAL: ['application/pdf'],
  INVOICE: ['application/pdf'],
  RECEIPT: ['application/pdf'],
  CREDIT_NOTE: ['application/pdf'],
  SIGNED_TERMS: ['application/pdf'],
  SITE_PHOTO: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
  PAYMENT_PROOF: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
  MESSAGE_ATTACHMENT: [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
};

export const SUBFOLDER_BY_DOC_TYPE = {
  REPORT_DRAFT: 'reports',
  REPORT_FINAL: 'reports',
  INVOICE: 'documents',
  RECEIPT: 'documents',
  CREDIT_NOTE: 'documents',
  SIGNED_TERMS: 'documents',
  SITE_PHOTO: 'site-photos',
  PAYMENT_PROOF: 'payment-proofs',
  MESSAGE_ATTACHMENT: 'message-attachments',
};

/**
 * Inspect magic bytes of a file on disk to determine its true MIME type.
 */
export const detectMimeFromMagicBytes = (filePath) => {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buffer, 0, 16, 0);
    if (bytesRead < 4) return null;

    // PDF: %PDF-
    if (
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46 &&
      buffer[4] === 0x2d
    ) {
      return 'application/pdf';
    }

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytesRead >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'image/png';
    }

    // WEBP: RIFF....WEBP
    if (
      bytesRead >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }

    // HEIC/HEIF: ....ftyp(heic|heix|hevc|hevx|mif1|msf1)
    if (bytesRead >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
      if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) {
        return 'image/heic';
      }
    }

    // DOCX (ZIP): 50 4B 03 04
    if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    }

    // DOC (OLE2): D0 CF 11 E0 A1 B1 1A E1
    if (
      bytesRead >= 8 &&
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0 &&
      buffer[4] === 0xa1 &&
      buffer[5] === 0xb1 &&
      buffer[6] === 0x1a &&
      buffer[7] === 0xe1
    ) {
      return 'application/msword';
    }

    return null;
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * Validate a newly uploaded file's magic bytes against allowed MIME types.
 * Removes the file from disk if invalid.
 */
export const validateUploadedMagicBytes = (filePath, allowedMimes) => {
  const detectedMime = detectMimeFromMagicBytes(filePath);
  if (!detectedMime || !allowedMimes.includes(detectedMime)) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore cleanup failure
    }
    throw ApiError.badRequest(
      `Invalid file content (magic bytes mismatch). Allowed types: ${allowedMimes.join(', ')}`
    );
  }
  return detectedMime;
};

/**
 * Safely resolve a Document.storagePath to an absolute filesystem path
 * within STORAGE_ROOT (or LEGACY_UPLOADS_ROOT for legacy migrated rows).
 */
export const resolveStoragePath = (storagePath) => {
  if (!storagePath || typeof storagePath !== 'string') {
    return null;
  }

  const normalized = storagePath.replace(/\\/g, '/').replace(/^\/+/, '');

  if (normalized.startsWith('legacy-uploads/')) {
    const rel = normalized.slice('legacy-uploads/'.length);
    const resolved = path.resolve(LEGACY_UPLOADS_ROOT, rel);
    if (!resolved.startsWith(LEGACY_UPLOADS_ROOT + path.sep)) return null;
    return resolved;
  }

  const resolved = path.resolve(STORAGE_ROOT, normalized);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) return null;
  return resolved;
};

export const toRelativeStoragePath = (absolutePath) => {
  const resolved = path.resolve(absolutePath);
  if (resolved.startsWith(STORAGE_ROOT + path.sep)) {
    return path.relative(STORAGE_ROOT, resolved).replace(/\\/g, '/');
  }
  if (resolved.startsWith(LEGACY_UPLOADS_ROOT + path.sep)) {
    return `legacy-uploads/${path.relative(LEGACY_UPLOADS_ROOT, resolved).replace(/\\/g, '/')}`;
  }
  throw new Error('Path outside allowed storage roots');
};

export const buildDocumentDownloadUrl = (documentId) => `/api/v1/documents/${documentId}/download`;

export const sanitizeDownloadFilename = (name) => {
  const base = path.basename(String(name || 'document')).replace(/["\r\n\\]/g, '_');
  return base || 'document';
};
