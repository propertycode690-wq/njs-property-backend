import { Router } from 'express';
import {
  getCrmAndLeads,
  getCrmMetrics,
  markLeadViewed,
  getClientFile,
  archiveClientRecord,
  unarchiveClientRecord,
  deleteClientRecord,
  updateClientDetails,
  createLead,
  updateLeadStatus,
  updateLeadSurveyType,
  deleteLead,
  addCallLog,
  updateCallLog,
  addInternalNote,
  addComplaint,
  resolveComplaint,
  ingestLsdLead,
  ingestLsdEmail,
  importLsdAdmin,
  getLsdWebhookLogs,
  reprocessLsdWebhookLog,
} from '../controllers/crmAndLeadsController.js';
import { verifyJWT, authorizeRoles, authorizeOwner } from '../middlewares/authMiddleware.js';
import { webhookRateLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

// Public / External Webhooks for Local Surveyors Direct (LSD) Ingestion
router.post('/lsd', webhookRateLimiter, ingestLsdLead);
router.post('/lsd/email', webhookRateLimiter, ingestLsdEmail);

router.use(verifyJWT);
router.use(authorizeRoles('ADMIN'));

// Menu 5: CRM & Leads Endpoints
router.get('/', getCrmAndLeads);
router.get('/metrics', getCrmMetrics);
router.get('/client-file', getClientFile);
router.patch('/client-file/details', updateClientDetails);
router.post('/client-file/archive', authorizeOwner, archiveClientRecord);
router.post('/client-file/unarchive', authorizeOwner, unarchiveClientRecord);
router.post('/client-file/delete', authorizeOwner, deleteClientRecord);
router.post('/', createLead);
router.post('/lsd/import', importLsdAdmin);
router.get('/lsd/webhook-logs', getLsdWebhookLogs);
router.post('/lsd/webhook-logs/:id/reprocess', reprocessLsdWebhookLog);
router.delete('/:id', authorizeOwner, deleteLead);
router.patch('/:id/status', updateLeadStatus);
router.patch('/:id/service-type', updateLeadSurveyType);
router.patch('/:id/view', markLeadViewed);
router.post('/call-logs', addCallLog);
router.patch('/call-logs/:id', updateCallLog);
router.post('/client-file/notes', addInternalNote);
router.post('/complaints', addComplaint);
router.patch('/complaints/:id/resolve', resolveComplaint);

export default router;

