import { Router } from 'express';
import {
  getSurveyJobs,
  getSurveyJobsMetrics,
  getSurveyJobById,
  createSurveyJob,
  deleteSurveyJob,
  updateJobStage,
  assignSurveyor,
  allocateSurveyorToJob,
  rescheduleSurveyJob,
  triggerBookingReminders,
  confirmInspectionWentAhead,
  updateReportDueDate,
} from '../controllers/surveyJobsController.js';
import {
  getJobFile,
  getJobActivityTimeline,
  inlineUpdateJobFile,
  addJobNote,
  updateJobNote,
  deleteJobNote,
  sendPaymentRequest,
  sendPaymentReminder,
  addManualPayment,
} from '../controllers/jobFileController.js';
import { verifyJWT, authorizeRoles, authorizeOwner } from '../middlewares/authMiddleware.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { getStageModelMeta } from '../utils/jobStages.js';

const router = Router();

router.use(verifyJWT);
// Allow ADMIN, SURVEYOR, and CUSTOMER with automatic role-based scoping
router.use(authorizeRoles('ADMIN', 'SURVEYOR', 'CUSTOMER'));

// Menu 6: Survey Jobs Endpoints
router.get('/stage-model', (req, res) => ApiResponse.success(res, getStageModelMeta()));
router.get('/', getSurveyJobs);
router.get('/metrics', getSurveyJobsMetrics);
router.post('/reminders/run', authorizeRoles('ADMIN'), triggerBookingReminders);
router.get('/:id/file', authorizeRoles('ADMIN', 'SURVEYOR'), getJobFile);
router.get('/:id/activity', authorizeRoles('ADMIN'), getJobActivityTimeline);
router.patch('/:id/inline', authorizeRoles('ADMIN'), inlineUpdateJobFile);
router.post('/:id/notes', authorizeRoles('ADMIN', 'SURVEYOR'), addJobNote);
router.patch('/:id/notes/:noteId', authorizeRoles('ADMIN', 'SURVEYOR'), updateJobNote);
router.delete('/:id/notes/:noteId', authorizeRoles('ADMIN', 'SURVEYOR'), deleteJobNote);
router.post('/:id/payments/request', authorizeRoles('ADMIN'), sendPaymentRequest);
router.post('/:id/payments/reminder', authorizeRoles('ADMIN'), sendPaymentReminder);
router.post('/:id/payments/manual', authorizeRoles('ADMIN'), addManualPayment);
router.get('/:id', getSurveyJobById);
router.post('/', authorizeRoles('ADMIN', 'CUSTOMER'), createSurveyJob);
router.delete('/:id', authorizeOwner, deleteSurveyJob);
router.patch('/:id/stage', updateJobStage);
router.patch('/:id/report-due-date', authorizeRoles('ADMIN'), updateReportDueDate);
router.patch('/:id/assign-surveyor', authorizeRoles('ADMIN'), assignSurveyor);
router.post('/:id/allocate', authorizeRoles('ADMIN'), allocateSurveyorToJob);
router.patch('/:id/reschedule', authorizeRoles('ADMIN'), rescheduleSurveyJob);
router.post('/:id/reschedule', authorizeRoles('ADMIN'), rescheduleSurveyJob);
router.post('/:id/confirm-inspection-went-ahead', authorizeRoles('ADMIN', 'SURVEYOR'), confirmInspectionWentAhead);

export default router;
