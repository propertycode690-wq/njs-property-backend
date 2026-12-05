import { Router } from 'express';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';
import {
  uploadReport,
  uploadSitePhotos,
  uploadDocument,
} from '../middlewares/uploadMiddleware.js';
import {
  handleSingleUpload,
  handleMultipleUploads,
} from '../controllers/uploadController.js';

const router = Router();

router.use(verifyJWT);

// 1. Upload Survey Report PDF (Max 50MB) — ADMIN & SURVEYOR only
router.post(
  '/report',
  authorizeRoles('ADMIN', 'SURVEYOR'),
  uploadReport.single('file'),
  handleSingleUpload('REPORT_DRAFT')
);

// 2. Upload Document (role-restricted by DocumentType + job ownership) (Max 30MB)
router.post(
  '/document',
  authorizeRoles('ADMIN', 'SURVEYOR', 'CUSTOMER'),
  uploadDocument.single('file'),
  handleSingleUpload('SIGNED_TERMS')
);

// 3. Upload Site Inspection Photos (Up to 20 photos) — ADMIN & SURVEYOR only
router.post(
  '/site-photos',
  authorizeRoles('ADMIN', 'SURVEYOR'),
  uploadSitePhotos.array('photos', 20),
  handleMultipleUploads('SITE_PHOTO')
);

export default router;
