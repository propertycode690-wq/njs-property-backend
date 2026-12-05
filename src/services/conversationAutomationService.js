import { prisma } from '../config/db.js';
import { notifyAdmins } from './adminNotificationService.js';

const DEFAULT_START_HOUR = 8;
const DEFAULT_START_MINUTE = 30;
const DEFAULT_END_HOUR = 18;
const DEFAULT_END_MINUTE = 0;

/**
 * Check whether a given Date falls within configured UK business hours (Mon-Fri 08:30-18:00 by default).
 * Configurable via system_settings keys:
 *   business_hours_start ("08:30"), business_hours_end ("18:00"), business_timezone ("Europe/London")
 */
export const isWithinBusinessHours = async (now = new Date(), settingsOverride = null) => {
  let settingsMap = settingsOverride || {};
  if (!settingsOverride) {
    try {
      const rows = await prisma.systemSetting.findMany({
        where: {
          key: {
            in: ['business_hours_start', 'business_hours_end', 'business_timezone', 'auto_ack_enabled', 'out_of_hours_enabled'],
          },
        },
      });
      for (const r of rows) {
        if (r.value) settingsMap[r.key] = r.value;
      }
    } catch {
      // use defaults
    }
  }

  const tz = settingsMap.business_timezone || 'Europe/London';
  const startParts = String(settingsMap.business_hours_start || `${DEFAULT_START_HOUR}:${DEFAULT_START_MINUTE}`).split(':');
  const endParts = String(settingsMap.business_hours_end || `${DEFAULT_END_HOUR}:${DEFAULT_END_MINUTE}`).split(':');
  const startMins = (parseInt(startParts[0], 10) || DEFAULT_START_HOUR) * 60 + (parseInt(startParts[1], 10) || 0);
  const endMins = (parseInt(endParts[0], 10) || DEFAULT_END_HOUR) * 60 + (parseInt(endParts[1], 10) || 0);

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const weekday = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '12', 10);
  const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);

  if (weekday === 'Sat' || weekday === 'Sun') return { inHours: false, settingsMap };
  const totalMins = hour * 60 + minute;
  return {
    inHours: totalMins >= startMins && totalMins < endMins,
    settingsMap,
  };
};

/**
 * Create an automatic system acknowledgement or out-of-hours reply when a customer messages
 * if no recent auto-reply was sent in this conversation in the last 6 hours.
 */
export const handleCustomerMessageAutoResponse = async ({ conversation, customerName, now = new Date() }) => {
  if (!conversation?.id) return null;

  const { inHours, settingsMap } = await isWithinBusinessHours(now);
  const autoAckEnabled = String(settingsMap.auto_ack_enabled ?? 'true').toLowerCase() !== 'false';
  const oohEnabled = String(settingsMap.out_of_hours_enabled ?? 'true').toLowerCase() !== 'false';

  if (inHours && !autoAckEnabled) return null;
  if (!inHours && !oohEnabled && !autoAckEnabled) return null;

  // Avoid spamming auto-replies if one was sent within the last 6 hours
  const sixHoursAgo = new Date(now.getTime() - 6 * 60 * 60 * 1000);
  const recentAuto = await prisma.message.findFirst({
    where: {
      conversationRefId: conversation.id,
      role: 'system',
      createdAt: { gte: sixHoursAgo },
    },
  });
  if (recentAuto) return null;

  const hoursLabel = `${settingsMap.business_hours_start || '08:30'}–${settingsMap.business_hours_end || '18:00'} Monday to Friday`;
  const text = inHours
    ? `Thank you for your message, ${customerName || 'Valued Client'}. Our Operations Desk has received your enquiry and will respond shortly.`
    : `Thank you for your message, ${customerName || 'Valued Client'}. Our office is currently closed (operating hours: ${hoursLabel}). Your message has been logged and our team will respond on the next working day.`;

  const autoMsg = await prisma.message.create({
    data: {
      conversationId: conversation.legacyKey || `conv-id-${conversation.id}`,
      conversationRefId: conversation.id,
      jobId: conversation.jobId || null,
      senderName: 'NJS Automated Desk',
      role: 'system',
      content: text,
      readByAdmin: true,
      readByCustomer: false,
    },
  });

  return { autoMsg, inHours };
};

/**
 * Reminder job: find conversations in AWAITING_ADMIN older than `reminderHours` (default 24h)
 * that haven't had a reminder in the last `reminderHours`, and alert admins.
 */
export const sendAwaitingAdminReminders = async ({ hoursOverride = null, now = new Date() } = {}) => {
  let reminderHours = hoursOverride;
  if (!reminderHours) {
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: 'conversation_reminder_hours' },
      });
      reminderHours = parseInt(setting?.value || '24', 10) || 24;
    } catch {
      reminderHours = 24;
    }
  }

  const cutoff = new Date(now.getTime() - reminderHours * 60 * 60 * 1000);
  const overdue = await prisma.conversation.findMany({
    where: {
      status: 'AWAITING_ADMIN',
      lastMessageAt: { lte: cutoff },
      OR: [{ lastReminderAt: null }, { lastReminderAt: { lte: cutoff } }],
    },
    include: {
      customer: { select: { id: true, name: true, email: true } },
      job: { select: { id: true, reference: true } },
    },
  });

  const alerted = [];
  for (const conv of overdue) {
    await notifyAdmins('CUSTOMER_MESSAGE', {
      customerName: conv.customer?.name || 'Customer',
      jobReference: conv.job?.reference || `CONV-${conv.id}`,
      summary: `Reminder: Conversation "${conv.subject}" has been awaiting admin reply for over ${reminderHours}h.`,
      link: `/admin/messages?conversationId=${conv.id}`,
    }).catch(() => {});

    await prisma.conversation.update({
      where: { id: conv.id },
      data: { lastReminderAt: now },
    });
    alerted.push(conv.id);
  }

  return { checked: overdue.length, alerted, reminderHours };
};
