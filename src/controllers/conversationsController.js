import fs from 'fs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  ALLOWED_MIMES_BY_DOC_TYPE,
  buildDocumentDownloadUrl,
  toRelativeStoragePath,
  validateUploadedMagicBytes,
} from '../utils/fileStorage.js';
import { notifyAdmins } from '../services/adminNotificationService.js';
import { sendAdminReplyToClientNotificationEmail } from '../services/emailService.js';
import {
  handleCustomerMessageAutoResponse,
  sendAwaitingAdminReminders,
} from '../services/conversationAutomationService.js';

const saveAttachmentDocument = async (file, { jobId = null, uploadedById = null } = {}) => {
  if (!file) return null;

  const allowedMimes = ALLOWED_MIMES_BY_DOC_TYPE.MESSAGE_ATTACHMENT || [];
  try {
    const detectedMime = validateUploadedMagicBytes(file.path, allowedMimes);
    const storagePath = toRelativeStoragePath(file.path);
    const doc = await prisma.document.create({
      data: {
        jobId: jobId ? parseInt(jobId, 10) : null,
        type: 'MESSAGE_ATTACHMENT',
        storagePath,
        originalName: file.originalname || 'attachment',
        mime: detectedMime || file.mimetype,
        size: file.size || 0,
        uploadedById,
        visibleToCustomer: true,
        version: 1,
      },
    });
    return doc;
  } catch (err) {
    if (file.path && fs.existsSync(file.path)) {
      fs.unlinkSync(file.path);
    }
    throw err;
  }
};

const formatMessageWithAttachment = (m) => ({
  ...m,
  attachment: m.attachmentDocument
    ? {
        id: m.attachmentDocument.id,
        originalName: m.attachmentDocument.originalName,
        mime: m.attachmentDocument.mime,
        size: m.attachmentDocument.size,
        downloadUrl: buildDocumentDownloadUrl(m.attachmentDocument.id),
      }
    : null,
});

// ============================================================================
// CUSTOMER ENDPOINTS (strictly scoped to req.user.id)
// ============================================================================

export const listCustomerConversations = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const { jobId } = req.query;

    const where = { customerId };
    if (jobId) {
      where.jobId = parseInt(jobId, 10);
    }

    const conversations = await prisma.conversation.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      include: {
        job: {
          select: {
            id: true,
            reference: true,
            propertyAddress: true,
            serviceType: true,
            stage: true,
          },
        },
        assignedTo: {
          select: { id: true, name: true },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            content: true,
            role: true,
            senderName: true,
            createdAt: true,
          },
        },
      },
    });

    const unreadCounts = await prisma.message.groupBy({
      by: ['conversationRefId'],
      where: {
        conversationRefId: { in: conversations.map((c) => c.id) },
        readByCustomer: false,
      },
      _count: { id: true },
    });
    const unreadMap = new Map(unreadCounts.map((u) => [u.conversationRefId, u._count.id]));

    const formatted = conversations.map((c) => ({
      id: c.id,
      legacyKey: c.legacyKey,
      subject: c.subject,
      status: c.status,
      jobId: c.jobId,
      job: c.job,
      assignedTo: c.assignedTo,
      lastMessageAt: c.lastMessageAt,
      lastMessage: c.messages[0] || null,
      unreadCount: unreadMap.get(c.id) || 0,
      createdAt: c.createdAt,
    }));

    return ApiResponse.success(res, { conversations: formatted, total: formatted.length });
  } catch (error) {
    next(error);
  }
};

export const createCustomerConversation = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const { jobId, subject = 'General Survey Enquiry', content } = req.body;

    let parsedJobId = null;
    let jobRef = null;
    if (jobId) {
      parsedJobId = parseInt(jobId, 10);
      const job = await prisma.job.findFirst({
        where: { id: parsedJobId, clientId: customerId },
        select: { id: true, reference: true },
      });
      if (!job) {
        throw ApiError.notFound('Survey job not found for your account');
      }
      jobRef = job.reference;
    }

    const attachmentDoc = await saveAttachmentDocument(req.file, {
      jobId: parsedJobId,
      uploadedById: customerId,
    });

    const hasInitialContent = Boolean(content?.trim() || attachmentDoc);
    const conversation = await prisma.conversation.create({
      data: {
        customerId,
        jobId: parsedJobId,
        subject: String(subject || 'General Survey Enquiry').trim().slice(0, 180),
        status: hasInitialContent ? 'AWAITING_ADMIN' : 'OPEN',
        lastMessageAt: new Date(),
      },
      include: {
        job: { select: { id: true, reference: true, propertyAddress: true, stage: true } },
      },
    });

    let createdMessage = null;
    let autoResponse = null;
    if (hasInitialContent) {
      const msgContent = content?.trim() || (attachmentDoc ? `[Attachment: ${attachmentDoc.originalName}]` : '');
      createdMessage = await prisma.message.create({
        data: {
          conversationId: `conv-id-${conversation.id}`,
          conversationRefId: conversation.id,
          jobId: parsedJobId,
          senderId: customerId,
          senderName: req.user.name,
          role: 'customer',
          content: msgContent,
          attachmentDocumentId: attachmentDoc?.id || null,
          readByCustomer: true,
          readByAdmin: false,
        },
        include: { attachmentDocument: true },
      });

      notifyAdmins('CUSTOMER_MESSAGE', {
        customerName: req.user.name || 'Client',
        jobReference: jobRef || `CONV-${conversation.id}`,
        summary: msgContent.length > 140 ? `${msgContent.slice(0, 140)}...` : msgContent,
        link: `/admin/messages?conversationId=${conversation.id}`,
      }).catch((err) => console.error('[notifyAdmins CUSTOMER_MESSAGE] error:', err.message));

      autoResponse = await handleCustomerMessageAutoResponse({
        conversation,
        customerName: req.user.name,
      }).catch(() => null);
    }

    return ApiResponse.created(res, {
      conversation,
      message: createdMessage ? formatMessageWithAttachment(createdMessage) : null,
      autoResponse: autoResponse?.autoMsg || null,
    }, 'Conversation created');
  } catch (error) {
    next(error);
  }
};

export const getCustomerConversationMessages = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const conversation = await prisma.conversation.findFirst({
      where: { id: convId, customerId },
      include: {
        job: { select: { id: true, reference: true, propertyAddress: true, serviceType: true, stage: true } },
        assignedTo: { select: { id: true, name: true } },
      },
    });
    if (!conversation) {
      throw ApiError.notFound('Conversation not found');
    }

    const messages = await prisma.message.findMany({
      where: { conversationRefId: conversation.id },
      orderBy: { createdAt: 'asc' },
      include: { attachmentDocument: true },
    });

    await prisma.message.updateMany({
      where: { conversationRefId: conversation.id, readByCustomer: false },
      data: { readByCustomer: true },
    });

    return ApiResponse.success(res, {
      conversation,
      messages: messages.map(formatMessageWithAttachment),
      total: messages.length,
    });
  } catch (error) {
    next(error);
  }
};

export const sendCustomerConversationMessage = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const conversation = await prisma.conversation.findFirst({
      where: { id: convId, customerId },
      include: { job: { select: { id: true, reference: true } } },
    });
    if (!conversation) {
      throw ApiError.notFound('Conversation not found');
    }

    const attachmentDoc = await saveAttachmentDocument(req.file, {
      jobId: conversation.jobId,
      uploadedById: customerId,
    });

    const trimmed = (req.body.content || '').trim();
    if (!trimmed && !attachmentDoc) {
      throw ApiError.badRequest('Message content or attachment is required');
    }

    const msgContent = trimmed || `[Attachment: ${attachmentDoc.originalName}]`;
    const message = await prisma.message.create({
      data: {
        conversationId: conversation.legacyKey || `conv-id-${conversation.id}`,
        conversationRefId: conversation.id,
        jobId: conversation.jobId || null,
        senderId: customerId,
        senderName: req.user.name,
        role: 'customer',
        content: msgContent,
        attachmentDocumentId: attachmentDoc?.id || null,
        readByCustomer: true,
        readByAdmin: false,
      },
      include: { attachmentDocument: true },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        status: 'AWAITING_ADMIN',
        lastMessageAt: new Date(),
      },
    });

    notifyAdmins('CUSTOMER_MESSAGE', {
      customerName: req.user.name || 'Client',
      jobReference: conversation.job?.reference || `CONV-${conversation.id}`,
      summary: msgContent.length > 140 ? `${msgContent.slice(0, 140)}...` : msgContent,
      link: `/admin/messages?conversationId=${conversation.id}`,
    }).catch((err) => console.error('[notifyAdmins CUSTOMER_MESSAGE] error:', err.message));

    const autoResponse = await handleCustomerMessageAutoResponse({
      conversation,
      customerName: req.user.name,
    }).catch(() => null);

    return ApiResponse.created(res, {
      message: formatMessageWithAttachment(message),
      autoResponse: autoResponse?.autoMsg || null,
    }, 'Message sent');
  } catch (error) {
    next(error);
  }
};

export const getCustomerUnreadCount = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const unreadCount = await prisma.message.count({
      where: {
        readByCustomer: false,
        OR: [
          { conversation: { customerId } },
          { conversationId: `conv-user-${customerId}` },
        ],
      },
    });
    return ApiResponse.success(res, { unreadCount });
  } catch (error) {
    next(error);
  }
};

// ============================================================================
// ADMIN ENDPOINTS
// ============================================================================

export const listAdminConversations = async (req, res, next) => {
  try {
    const { unread, status, assignedToMe, search, jobId } = req.query;

    const where = {};
    if (status && ['OPEN', 'AWAITING_ADMIN', 'AWAITING_CUSTOMER', 'CLOSED'].includes(String(status).toUpperCase())) {
      where.status = String(status).toUpperCase();
    }
    if (String(assignedToMe) === 'true') {
      where.assignedToId = req.user.id;
    }
    if (jobId) {
      where.jobId = parseInt(jobId, 10);
    }

    const conversations = await prisma.conversation.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      include: {
        customer: { select: { id: true, name: true, email: true, phone: true } },
        job: { select: { id: true, reference: true, propertyAddress: true, serviceType: true, stage: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, content: true, role: true, senderName: true, createdAt: true },
        },
      },
    });

    const unreadGroups = await prisma.message.groupBy({
      by: ['conversationRefId'],
      where: {
        conversationRefId: { in: conversations.map((c) => c.id) },
        readByAdmin: false,
        role: 'customer',
      },
      _count: { id: true },
    });
    const unreadMap = new Map(unreadGroups.map((u) => [u.conversationRefId, u._count.id]));

    let formatted = conversations.map((c) => ({
      id: c.id,
      legacyKey: c.legacyKey,
      subject: c.subject,
      status: c.status,
      customerId: c.customerId,
      customer: c.customer,
      jobId: c.jobId,
      job: c.job,
      assignedToId: c.assignedToId,
      assignedTo: c.assignedTo,
      lastMessageAt: c.lastMessageAt,
      lastMessage: c.messages[0] || null,
      unreadCount: unreadMap.get(c.id) || 0,
      createdAt: c.createdAt,
    }));

    if (String(unread) === 'true') {
      formatted = formatted.filter((c) => c.unreadCount > 0);
    }
    if (search && String(search).trim()) {
      const q = String(search).toLowerCase().trim();
      formatted = formatted.filter(
        (c) =>
          (c.customer?.name || '').toLowerCase().includes(q) ||
          (c.customer?.email || '').toLowerCase().includes(q) ||
          (c.job?.reference || '').toLowerCase().includes(q) ||
          (c.job?.propertyAddress || '').toLowerCase().includes(q) ||
          (c.subject || '').toLowerCase().includes(q)
      );
    }

    return ApiResponse.success(res, {
      conversations: formatted,
      total: formatted.length,
      totalUnread: formatted.reduce((sum, c) => sum + c.unreadCount, 0),
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminConversationMessages = async (req, res, next) => {
  try {
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: convId },
      include: {
        customer: { select: { id: true, name: true, email: true, phone: true } },
        job: { select: { id: true, reference: true, propertyAddress: true, serviceType: true, stage: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });
    if (!conversation) {
      throw ApiError.notFound('Conversation not found');
    }

    const messages = await prisma.message.findMany({
      where: { conversationRefId: conversation.id },
      orderBy: { createdAt: 'asc' },
      include: { attachmentDocument: true },
    });

    await prisma.message.updateMany({
      where: { conversationRefId: conversation.id, readByAdmin: false },
      data: { readByAdmin: true },
    });

    return ApiResponse.success(res, {
      conversation,
      messages: messages.map(formatMessageWithAttachment),
      total: messages.length,
    });
  } catch (error) {
    next(error);
  }
};

export const replyAdminConversation = async (req, res, next) => {
  try {
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: convId },
      include: {
        customer: { select: { id: true, name: true, email: true } },
        job: { select: { id: true, reference: true } },
      },
    });
    if (!conversation) {
      throw ApiError.notFound('Conversation not found');
    }

    const attachmentDoc = await saveAttachmentDocument(req.file, {
      jobId: conversation.jobId,
      uploadedById: req.user.id,
    });

    const trimmed = (req.body.content || '').trim();
    if (!trimmed && !attachmentDoc) {
      throw ApiError.badRequest('Reply content or attachment is required');
    }

    const msgContent = trimmed || `[Attachment: ${attachmentDoc.originalName}]`;
    const message = await prisma.message.create({
      data: {
        conversationId: conversation.legacyKey || `conv-id-${conversation.id}`,
        conversationRefId: conversation.id,
        jobId: conversation.jobId || null,
        senderId: req.user.id,
        senderName: req.user.name,
        role: 'admin',
        content: msgContent,
        attachmentDocumentId: attachmentDoc?.id || null,
        readByAdmin: true,
        readByCustomer: false,
      },
      include: { attachmentDocument: true },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        status: 'AWAITING_CUSTOMER',
        lastMessageAt: new Date(),
      },
    });

    // In-app notification for customer
    if (conversation.customerId) {
      await prisma.notification
        .create({
          data: {
            role: 'CUSTOMER',
            userId: conversation.customerId,
            title: `New Message from ${req.user.name || 'NJS Operations Desk'}`,
            desc: `You have a new message regarding ${conversation.job?.reference || conversation.subject}.`,
            type: 'message',
            link: `/customer/messages?conversationId=${conversation.id}`,
          },
        })
        .catch(() => {});
    }

    // Email customer with secure portal link (no sensitive message body)
    if (conversation.customer?.email) {
      sendAdminReplyToClientNotificationEmail({
        to: conversation.customer.email,
        clientName: conversation.customer.name,
        adminSenderName: req.user.name,
        conversationId: conversation.id,
        jobReference: conversation.job?.reference || null,
      }).catch((err) => console.error('[sendAdminReplyToClientNotificationEmail] error:', err.message));
    }

    return ApiResponse.created(res, {
      message: formatMessageWithAttachment(message),
    }, 'Reply sent');
  } catch (error) {
    next(error);
  }
};

export const assignConversation = async (req, res, next) => {
  try {
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const { assignedToId } = req.body;
    const parsedAssignee = assignedToId ? parseInt(assignedToId, 10) : null;

    if (parsedAssignee) {
      const staff = await prisma.user.findUnique({
        where: { id: parsedAssignee },
        select: { id: true, role: true },
      });
      if (!staff || !['ADMIN', 'SUPER_ADMIN', 'SURVEYOR'].includes(String(staff.role).toUpperCase())) {
        throw ApiError.badRequest('Assigned staff user not found');
      }
    }

    const updated = await prisma.conversation.update({
      where: { id: convId },
      data: { assignedToId: parsedAssignee },
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });

    return ApiResponse.success(res, { conversation: updated }, 'Conversation assignment updated');
  } catch (error) {
    next(error);
  }
};

export const updateConversationStatus = async (req, res, next) => {
  try {
    const convId = parseInt(req.params.id, 10);
    if (isNaN(convId)) {
      throw ApiError.badRequest('Invalid conversation ID');
    }

    const nextStatus = String(req.body.status || '').toUpperCase().trim();
    if (!['OPEN', 'AWAITING_ADMIN', 'AWAITING_CUSTOMER', 'CLOSED'].includes(nextStatus)) {
      throw ApiError.badRequest('Invalid conversation status');
    }

    const updated = await prisma.conversation.update({
      where: { id: convId },
      data: { status: nextStatus },
    });

    return ApiResponse.success(res, { conversation: updated }, 'Conversation status updated');
  } catch (error) {
    next(error);
  }
};

export const runConversationReminders = async (req, res, next) => {
  try {
    const hoursOverride = req.body?.hours ? parseInt(req.body.hours, 10) : null;
    const result = await sendAwaitingAdminReminders({ hoursOverride });
    return ApiResponse.success(res, result, 'Reminder check completed');
  } catch (error) {
    next(error);
  }
};
