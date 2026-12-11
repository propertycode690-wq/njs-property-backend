import crypto from 'crypto';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { sendViaProvider } from './emailProvider.js';
import { buildEmailHeader, buildEmailFooter } from './emailService.js';
import { isUserInactiveByEmail } from './emailAutomationService.js';

export const DEFAULT_TRUSTPILOT_URL = 'https://www.trustpilot.com/review/njspropertygroup.com';

/**
 * Strictly validates that a Trustpilot URL points to trustpilot.com and njspropertygroup.com.
 * Prevents external/competitor links.
 */
export function validateTrustpilotUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw ApiError.badRequest('Invalid Trustpilot URL format.');
  }

  const host = parsed.hostname.toLowerCase();
  const isTrustpilotHost = host === 'trustpilot.com' || host.endsWith('.trustpilot.com');
  const hasNjsPath = parsed.pathname.toLowerCase().includes('njspropertygroup.com');

  if (!['https:', 'http:'].includes(parsed.protocol) || !isTrustpilotHost || !hasNjsPath) {
    throw ApiError.badRequest(
      'Trustpilot URL must be on trustpilot.com and path must contain njspropertygroup.com.'
    );
  }
  return parsed.toString();
}

export async function getTrustpilotConfig() {
  const keys = [
    'trustpilot_review_url',
    'trustpilot_rating',
    'trustpilot_review_count',
    'trustpilot_last_updated',
    'review_invite_delay_days',
    'trustpilot_banner_approved',
  ];
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

  let url = DEFAULT_TRUSTPILOT_URL;
  if (map.trustpilot_review_url) {
    try {
      url = validateTrustpilotUrl(map.trustpilot_review_url);
    } catch {
      url = DEFAULT_TRUSTPILOT_URL;
    }
  }

  return {
    url,
    rating: map.trustpilot_rating ? Number(map.trustpilot_rating) : null,
    reviewCount: map.trustpilot_review_count ? parseInt(map.trustpilot_review_count, 10) : null,
    lastUpdated: map.trustpilot_last_updated || null,
    delayDays: Math.min(3, Math.max(1, parseInt(map.review_invite_delay_days || '2', 10) || 2)),
    bannerApproved: map.trustpilot_banner_approved === 'true',
  };
}

/**
 * Provider abstraction for Trustpilot review invitations.
 * Currently dispatches NJS-branded email; swap to Trustpilot AFS/API later via provider config.
 */
export async function sendTrustpilotInvitationViaProvider({
  to,
  clientName,
  jobReference,
  propertyAddress,
  trackingUrl,
  isReminder = false,
}) {
  const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const subject = isReminder
    ? `Reminder: Share your feedback on your NJS Survey (${jobReference})`
    : `How did we do? Review NJS Property Group (${jobReference})`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
      ${buildEmailHeader('NJS PROPERTY GROUP — CLIENT FEEDBACK', 'Your Survey Review Invitation')}
      <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p>Dear ${clientName || 'Valued Client'},</p>
        <p>Thank you for instructing NJS Property Group for your survey at <strong>${propertyAddress}</strong> (${jobReference}).</p>
        <p>We would be grateful if you could take 30 seconds to leave an honest review on Trustpilot:</p>
        <p style="margin: 24px 0;">
          <a href="${trackingUrl}" style="background:#0B1F4D;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:8px;font-weight:bold;">
            Leave us a review on Trustpilot
          </a>
        </p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  return sendViaProvider({ from, to: [to], subject, html });
}

/**
 * Schedule exactly ONE ReviewInvitation when a report is RELEASED.
 */
export async function scheduleReviewInvitation(job) {
  if (!job?.id) return null;
  const existing = await prisma.reviewInvitation.findUnique({ where: { jobId: job.id } });
  if (existing) return existing;

  const { delayDays } = await getTrustpilotConfig();
  const scheduledFor = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000);
  const token = crypto.randomBytes(24).toString('hex');

  return prisma.reviewInvitation.create({
    data: {
      jobId: job.id,
      customerId: job.clientId || null,
      token,
      scheduledFor,
      status: 'SCHEDULED',
    },
  });
}

/**
 * Scan ReviewInvitations:
 * - Send initial invitation when scheduledFor <= now (or forceNow)
 * - Suppress if job has an OPEN complaint or customer optedOut
 * - Send at most 1 reminder after 7 days if not clicked
 */
export async function runReviewInvitationScan({ forceNow = false } = {}) {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const frontendBase = String(process.env.FRONTEND_URL || 'http://localhost:5175').split(',')[0].trim().replace(/\/+$/, '');

  const candidates = await prisma.reviewInvitation.findMany({
    where: {
      optedOut: false,
      status: { in: ['SCHEDULED', 'SENT'] },
    },
    include: {
      job: {
        include: {
          complaints: { where: { status: 'OPEN' }, select: { id: true } },
        },
      },
    },
  });

  let sent = 0;
  let reminders = 0;
  let suppressed = 0;

  for (const inv of candidates) {
    if (inv.job?.complaints?.length > 0) {
      await prisma.reviewInvitation.update({
        where: { id: inv.id },
        data: { status: 'SUPPRESSED' },
      });
      suppressed++;
      continue;
    }

    const email = inv.job?.clientEmail;
    if (!email || !email.includes('@')) continue;
    if (await isUserInactiveByEmail(email)) continue;

    const trackingUrl = `${frontendBase}/r/${inv.token}`;

    if (inv.status === 'SCHEDULED' && (forceNow || inv.scheduledFor <= now)) {
      await sendTrustpilotInvitationViaProvider({
        to: email,
        clientName: inv.job.clientName,
        jobReference: inv.job.reference,
        propertyAddress: inv.job.propertyAddress,
        trackingUrl,
        isReminder: false,
      }).catch(() => {});

      await prisma.reviewInvitation.update({
        where: { id: inv.id },
        data: { sentAt: now, status: 'SENT' },
      });
      sent++;
    } else if (
      inv.status === 'SENT' &&
      !inv.clickedAt &&
      inv.reminderCount < 1 &&
      inv.sentAt &&
      (forceNow || inv.sentAt <= sevenDaysAgo)
    ) {
      await sendTrustpilotInvitationViaProvider({
        to: email,
        clientName: inv.job.clientName,
        jobReference: inv.job.reference,
        propertyAddress: inv.job.propertyAddress,
        trackingUrl,
        isReminder: true,
      }).catch(() => {});

      await prisma.reviewInvitation.update({
        where: { id: inv.id },
        data: { reminderCount: { increment: 1 }, lastReminderAt: now },
      });
      reminders++;
    }
  }

  return { scanned: candidates.length, sent, reminders, suppressed };
}
