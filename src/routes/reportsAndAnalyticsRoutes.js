import { Router } from 'express';
import {
  getReportsAndAnalytics,
  getReportsMetrics,
  getDueReports,
  approveQaReport,
  releaseQaReport,
  rejectQaReport,
  uploadReportUrl,
  uploadAndSendReport,
} from '../controllers/reportsAndAnalyticsController.js';
import { uploadReport } from '../middlewares/uploadMiddleware.js';
import {
  getCrmSummary,
  exportCrmReportCsv,
  listFollowUps,
  createFollowUp,
  completeFollowUp,
  triggerFollowUpDigest,
  getPropertyHistory,
} from '../controllers/crmReportingController.js';
import {
  listReviewInvitations,
  triggerReviewInvitationScan,
} from '../controllers/trustpilotController.js';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('ADMIN'));

// Menu 10: Reports & Analytics Endpoints
router.get('/', getReportsAndAnalytics);
router.get('/metrics', getReportsMetrics);
router.get('/due', getDueReports);
router.get('/crm-summary', getCrmSummary);
router.get('/export', exportCrmReportCsv);
router.get('/follow-ups', listFollowUps);
router.post('/follow-ups', createFollowUp);
router.patch('/follow-ups/:id/done', completeFollowUp);
router.post('/follow-ups/run-digest', triggerFollowUpDigest);
router.get('/property-history', getPropertyHistory);
router.get('/review-invitations', listReviewInvitations);
router.post('/review-invitations/run', triggerReviewInvitationScan);
router.patch('/:id/qa-approve', approveQaReport);
router.post('/:id/release', releaseQaReport);
router.patch('/:id/qa-reject', rejectQaReport);
router.post('/:id/upload', uploadReportUrl);
router.post('/:id/upload-and-send', uploadReport.single('file'), uploadAndSendReport);

export default router;

