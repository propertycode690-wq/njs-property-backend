import { Router } from 'express';
import {
  getMessageThreads,
  getMessagesMetrics,
  getThreadMessages,
  markThreadRead,
} from '../controllers/messagesController.js';
import {
  getMessageContacts,
  getCustomerMessages,
  sendCustomerMessage,
} from '../controllers/customer/customerMessagesController.js';
import {
  listAdminConversations,
  getAdminConversationMessages,
  replyAdminConversation,
  assignConversation,
  updateConversationStatus,
  runConversationReminders,
} from '../controllers/conversationsController.js';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';
import { uploadAnyProtectedDocument } from '../middlewares/uploadMiddleware.js';

const router = Router();

router.use(verifyJWT);

// P15 Admin Inbox Endpoints (ADMIN / SUPER_ADMIN only)
router.get('/admin/conversations', authorizeRoles('ADMIN', 'SUPER_ADMIN'), listAdminConversations);
router.get('/admin/conversations/:id/messages', authorizeRoles('ADMIN', 'SUPER_ADMIN'), getAdminConversationMessages);
router.post('/admin/conversations/:id/reply', authorizeRoles('ADMIN', 'SUPER_ADMIN'), uploadAnyProtectedDocument.single('attachment'), replyAdminConversation);
router.patch('/admin/conversations/:id/assign', authorizeRoles('ADMIN', 'SUPER_ADMIN'), assignConversation);
router.patch('/admin/conversations/:id/status', authorizeRoles('ADMIN', 'SUPER_ADMIN'), updateConversationStatus);
router.post('/admin/reminders/run', authorizeRoles('ADMIN', 'SUPER_ADMIN'), runConversationReminders);

router.use(authorizeRoles('ADMIN', 'SUPER_ADMIN', 'SURVEYOR', 'CUSTOMER'));

// Real-Time 2-Way Chat Hub (Admin <-> Customer & Admin <-> Surveyor)
router.get('/contacts', getMessageContacts);
router.get('/', getCustomerMessages);
router.post('/', sendCustomerMessage);

// Legacy Menu 7 Endpoints for Admin CRM compatibility
router.get('/threads', getMessageThreads);
router.get('/metrics', getMessagesMetrics);
router.get('/threads/:conversationId', getThreadMessages);
router.patch('/read/:conversationId', markThreadRead);

export default router;
