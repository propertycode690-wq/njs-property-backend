import { prisma } from '../config/db.js';
import { logger } from '../utils/logger.js';
import { formatLondonDate, getLondonTodayRange } from '../utils/londonTime.js';
import { sendViaProvider } from './emailProvider.js';
import { getAdminOperationsEmail } from './adminNotificationService.js';
import { buildEmailHeader, buildEmailFooter, escapeHtml } from './emailService.js';
import { isUserInactiveByEmail } from './emailAutomationService.js';

const ONE_HOUR_MS = 60 * 60 * 1000;

function formatUkDisplayDate(dateStr) {
  if (!dateStr) return 'Today';
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/London',
  });
}

/**
 * Scan active inspected/drafting/QA jobs whose reportDueDate falls on today's UK date.
 * - Sends 1 email reminder per job per due day to Admin operations email (deduped via EmailLog).
 * - Creates 1 in-portal Notification per job per due day for the assigned Surveyor.
 */
export async function runReportDueReminderScan() {
  const { todayStr, startUtc, endUtc } = getLondonTodayRange();

  const dueTodayJobs = await prisma.job.findMany({
    where: {
      cancelled: false,
      isHistorical: false,
      stage: { in: ['INSPECTED', 'DRAFTING', 'QA_REVIEW'] },
      reportDueDate: { gte: startUtc, lt: endUtc },
    },
    include: {
      surveyor: { select: { id: true, name: true, email: true, status: true } },
    },
    orderBy: { id: 'asc' },
  });

  if (dueTodayJobs.length === 0) {
    return { scanned: 0, adminEmailsSent: 0, surveyorNotificationsCreated: 0, todayStr };
  }

  const adminEmail = await getAdminOperationsEmail();
  const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const adminInactive = await isUserInactiveByEmail(adminEmail);

  let adminEmailsSent = 0;
  let surveyorNotificationsCreated = 0;

  for (const job of dueTodayJobs) {
    const dueStr = formatLondonDate(job.reportDueDate);
    const dueDisplay = formatUkDisplayDate(dueStr);
    const surveyorName = job.surveyor?.name || 'Unassigned Surveyor';

    // 1. Admin email reminder (1 per job per due day)
    if (adminEmail && !adminInactive) {
      const dedupeKey = `REPORT_DUE_ADMIN_${job.id}_${todayStr}`;
      const existingLog = await prisma.emailLog.findUnique({ where: { dedupeKey } }).catch(() => null);
      if (!existingLog) {
        const subject = `Report Due Today: ${job.reference} (${job.propertyAddress}) — NJS Property Group`;
        const html = `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
            ${buildEmailHeader('NJS PROPERTY GROUP — REPORT DUE REMINDER', `Report Due Today (${dueDisplay})`)}
            <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <p>This is a reminder that the survey report below is <strong>due today (${escapeHtml(dueDisplay)})</strong>:</p>
              <table style="width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px;">
                <tr><td style="padding: 6px 0; color: #64748b; width: 150px;"><strong>Job Reference:</strong></td><td style="padding: 6px 0;">${escapeHtml(job.reference)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;"><strong>Property:</strong></td><td style="padding: 6px 0;">${escapeHtml(job.propertyAddress)} (${escapeHtml(job.postcode)})</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;"><strong>Surveyor:</strong></td><td style="padding: 6px 0;">${escapeHtml(surveyorName)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;"><strong>Current Stage:</strong></td><td style="padding: 6px 0;">${escapeHtml(job.stage)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;"><strong>Report Due Date:</strong></td><td style="padding: 6px 0;"><strong>${escapeHtml(dueDisplay)}</strong></td></tr>
              </table>
            </div>
            ${buildEmailFooter()}
          </div>
        `;
        const emailRes = await sendViaProvider({
          from,
          to: [adminEmail],
          subject,
          html,
        }).catch((e) => ({ success: false, error: e.message }));

        await prisma.emailLog.create({
          data: {
            jobId: job.id,
            recipientEmail: String(adminEmail).toLowerCase().trim(),
            recipientRole: 'ADMIN',
            templateKey: 'REPORT_DUE_TODAY',
            dedupeKey,
            status: emailRes?.success ? 'SENT' : 'FAILED',
            providerId: emailRes?.messageId || null,
            subject,
            htmlBody: html,
            errorMessage: emailRes?.error || null,
          },
        }).catch(() => {});

        if (emailRes?.success) adminEmailsSent++;
      }
    }

    // 2. Surveyor portal notification (1 per job per due day)
    if (job.surveyorId && job.surveyor?.status !== 'INACTIVE' && job.surveyor?.status !== 'BLOCKED') {
      const existingNotif = await prisma.notification.findFirst({
        where: {
          userId: job.surveyorId,
          role: 'SURVEYOR',
          type: 'report_due',
          title: { contains: job.reference },
          createdAt: { gte: startUtc, lt: endUtc },
        },
        select: { id: true },
      }).catch(() => null);

      if (!existingNotif) {
        await prisma.notification.create({
          data: {
            userId: job.surveyorId,
            role: 'SURVEYOR',
            title: `Report Due Today — ${job.reference}`,
            desc: `Your survey report for ${job.propertyAddress} (${job.postcode}) is due today (${dueDisplay}). Please upload it in the portal.`,
            type: 'report_due',
            link: '/surveyor/upload-reports',
          },
        }).catch(() => {});
        surveyorNotificationsCreated++;
      }
    }
  }

  return {
    scanned: dueTodayJobs.length,
    adminEmailsSent,
    surveyorNotificationsCreated,
    todayStr,
  };
}

export function startReportDueReminderScheduler() {
  if (String(process.env.ENABLE_REPORT_DUE_SCHEDULER || 'true').toLowerCase() === 'false') {
    logger.info('[reportDueReminderJob] Scheduler disabled via ENABLE_REPORT_DUE_SCHEDULER=false.');
    return null;
  }

  const timer = setInterval(() => {
    runReportDueReminderScan().catch((err) => {
      logger.warn(`[reportDueReminderJob] scan failed: ${err?.message || err}`);
    });
  }, ONE_HOUR_MS);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  // Run an initial scan shortly after boot
  const bootTimer = setTimeout(() => {
    runReportDueReminderScan().catch((err) => {
      logger.warn(`[reportDueReminderJob] initial scan failed: ${err?.message || err}`);
    });
  }, 30 * 1000);
  if (typeof bootTimer.unref === 'function') {
    bootTimer.unref();
  }

  return timer;
}
