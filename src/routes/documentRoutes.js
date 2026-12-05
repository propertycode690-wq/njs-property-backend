import { Router } from 'express';
import { verifyJWT } from '../middlewares/authMiddleware.js';
import { uploadAnyProtectedDocument } from '../middlewares/uploadMiddleware.js';
import { downloadDocument, uploadProtectedDocument } from '../controllers/documentController.js';

const router = Router();

router.use(verifyJWT);

router.get('/:id/download', downloadDocument);
router.post('/upload', uploadAnyProtectedDocument.single('file'), uploadProtectedDocument);

export default router;
