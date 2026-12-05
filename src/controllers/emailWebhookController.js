import crypto from 'crypto';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';

const STATUS_RANK = {
  QUEUED: 1,
  SENT: 2,
  DELIVERED: 3,
  OPENED: 4,
  CLICKED: 5,
  BOUNCED: 10,
  COMPLAINED: 11,
  FAILED: 12,
};

const EVENT_TO_STATUS = {
  'email.sent': 'SENT',
  'email.delivered': 'DELIVERED',
  'email.opened': 'OPENED',
  'email.clicked': 'CLICKED',
  'email.bounced': 'BOUNCED',
  'email.complained': 'COMPLAINED',
  'email.delivery_delayed': 'QUEUED',
};

function verifyWebhookSignature(req) {
  const secret = (process.env.RESEND_WEBHOOK_SECRET || process.env.EMAIL_WEBHOOK_SECRET || '').trim();
  if (!secret) return true; // Only enforced when secret is configured in env

  const sig = req.headers['x-webhook-signature'] || req.headers['svix-signature'];
  if (!sig) return false;

  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  // Support either raw hex or "v1=<hex>"
  const provided = String(sig).replace(/^v1=/, '').trim();
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

/**
 * POST /api/v1/webhooks/email
 * Provider webhook (Resend / SVIX) updating EmailLog status idempotently and safe for out-of-order events.
 */
export const handleEmailWebhook = async (req, res, next) => {
  try {
    if (!verifyWebhookSignature(req)) {
      throw ApiError.unauthorized('Invalid email webhook signature');
    }

    const payload = req.body || {};
    const eventType = String(payload.type || payload.event || '').toLowerCase().trim();
    const nextStatus = EVENT_TO_STATUS[eventType];
    if (!nextStatus) {
      return ApiResponse.success(res, { ignored: true, eventType });
    }

    const providerMessageId =
      payload.data?.email_id || payload.data?.id || payload.email_id || payload.messageId || null;
    if (!providerMessageId) {
      throw ApiError.badRequest('Missing provider email_id');
    }

    const log = await prisma.emailLog.findFirst({
      where: { providerId: String(providerMessageId) },
    });
    if (!log) {
      return ApiResponse.success(res, { ignored: true, reason: 'Unknown providerId' });
    }

    const eventTime = payload.created_at ? new Date(payload.created_at) : new Date();
    const safeTime = Number.isNaN(eventTime.getTime()) ? new Date() : eventTime;

    const currentRank = STATUS_RANK[log.status] || 0;
    const nextRank = STATUS_RANK[nextStatus] || 0;

    // Out-of-order safety: record timestamp for earlier event without downgrading higher status
    const updateData = {};
    if (nextStatus === 'DELIVERED' && !log.deliveredAt) updateData.deliveredAt = safeTime;
    if (nextStatus === 'OPENED' && !log.openedAt) updateData.openedAt = safeTime;
    if (nextStatus === 'CLICKED' && !log.clickedAt) updateData.clickedAt = safeTime;
    if (nextStatus === 'BOUNCED' && !log.bouncedAt) updateData.bouncedAt = safeTime;
    if (nextStatus === 'COMPLAINED' && !log.complainedAt) updateData.complainedAt = safeTime;

    if (nextRank > currentRank) {
      updateData.status = nextStatus;
    }

    if (Object.keys(updateData).length === 0) {
      return ApiResponse.success(res, { idempotent: true, status: log.status });
    }

    const updated = await prisma.emailLog.update({
      where: { id: log.id },
      data: updateData,
    });

    return ApiResponse.success(res, { updated: true, status: updated.status });
  } catch (err) {
    return next(err);
  }
};
