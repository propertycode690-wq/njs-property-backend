import { Router } from 'express';
import {
  getCustomerMessages,
  sendCustomerMessage,
  getMessageContacts,
} from '../../controllers/customer/customerMessagesController.js';
import {
  listCustomerConversations,
  createCustomerConversation,
  getCustomerConversationMessages,
  sendCustomerConversationMessage,
  getCustomerUnreadCount,
} from '../../controllers/conversationsController.js';
import { verifyJWT, authorizeRoles } from '../../middlewares/authMiddleware.js';
import { uploadAnyProtectedDocument } from '../../middlewares/uploadMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('CUSTOMER', 'ADMIN', 'SUPER_ADMIN', 'SURVEYOR'));

// P15 Conversation Endpoints (per-job, isolated, attachments)
router.get('/conversations', listCustomerConversations);
router.post('/conversations', uploadAnyProtectedDocument.single('attachment'), createCustomerConversation);
router.get('/conversations/:id/messages', getCustomerConversationMessages);
router.post('/conversations/:id/messages', uploadAnyProtectedDocument.single('attachment'), sendCustomerConversationMessage);
router.get('/unread-count', getCustomerUnreadCount);

// Legacy Customer Menu 10: Messages
router.get('/contacts', getMessageContacts);
router.get('/', getCustomerMessages);
router.post('/', sendCustomerMessage);

export default router;
