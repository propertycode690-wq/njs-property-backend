import { Router } from 'express';
import {
  listAdminBookingChanges,
  approveBookingChangeRequest,
  rejectBookingChangeRequest,
  adminCancelJob,
  adminReassignSurveyorSlot,
  createBacsRefund,
} from '../controllers/bookingChangeController.js';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('ADMIN'));

router.get('/', listAdminBookingChanges);
router.post('/:id/approve', approveBookingChangeRequest);
router.post('/:id/reject', rejectBookingChangeRequest);
router.post('/jobs/:jobId/cancel', adminCancelJob);
router.post('/jobs/:jobId/reassign', adminReassignSurveyorSlot);
router.post('/jobs/:jobId/refund', createBacsRefund);

export default router;
