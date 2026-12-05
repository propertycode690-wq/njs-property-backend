import { Router } from 'express';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';
import {
  adminListPropertyPulse,
  adminUpdatePulseStatus,
  adminCreateCommentary,
  adminTriggerIngest,
} from '../controllers/propertyPulseController.js';

const router = Router();

router.use(verifyJWT, authorizeRoles('ADMIN'));

router.get('/', adminListPropertyPulse);
router.patch('/:id/status', adminUpdatePulseStatus);
router.post('/commentary', adminCreateCommentary);
router.post('/ingest', adminTriggerIngest);

export default router;
