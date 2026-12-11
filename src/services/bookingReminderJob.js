import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { sendBookingReminderEmail } from './emailService.js';
import { isUserInactiveByEmail } from './emailAutomationService.js';
import { formatLondonDate, formatLondonTime } from '../utils/londonTime.js';

const MAX_REMINDERS = 2;

/**
 * Scan DB for paid + terms-signed jobs that are still unbooked
 * and dispatch up to 2 booking reminder emails per job.
 */
export const runBookingReminderScan = async ({
  triggeredByUserId = null,
  minAgeHours = env.BOOKING_REMINDER_MIN_AGE_HOURS,
} = {}) => {
  const cutoffMs = Math.max(0, Number(minAgeHours) || 0) * 60 * 60 * 1000;
  const nowMs = Date.now();

  const candidateJobs = await prisma.job.findMany({
    where: {
      stage: { in: ['PAID', 'TERMS_SIGNED'] },
      inspectionDate: null,
      invoices: { some: { status: 'PAID' } },
      terms: { some: { signed: true } },
    },
    include: {
      auditTimeline: {
        where: { action: 'BOOKING_REMINDER_SENT' },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  const results = [];

  for (const job of candidateJobs) {
    const sentLogs = job.auditTimeline || [];
    const sentCount = sentLogs.length;

    if (sentCount >= MAX_REMINDERS) {
      continue;
    }

    const lastActivityAt = sentCount > 0 ? sentLogs[0].createdAt : job.updatedAt || job.createdAt;
    const elapsedMs = nowMs - new Date(lastActivityAt).getTime();

    if (cutoffMs > 0 && elapsedMs < cutoffMs) {
      continue;
    }

    if (!job.clientEmail || !job.clientEmail.includes('@')) {
      continue;
    }

    if (await isUserInactiveByEmail(job.clientEmail)) {
      continue;
    }

    const reminderNumber = sentCount + 1;
    const emailRes = await sendBookingReminderEmail({
      to: job.clientEmail,
      clientName: job.clientName || 'Valued Client',
      jobRef: job.reference,
      propertyAddress: job.propertyAddress,
      surveyType: job.serviceType,
      reminderNumber,
      jobId: job.id,
    });

    const auditUserId = triggeredByUserId || job.clientId || 1;
    try {
      await prisma.auditLog.create({
        data: {
          jobId: job.id,
          userId: auditUserId,
          action: 'BOOKING_REMINDER_SENT',
          details: JSON.stringify({
            reminderNumber,
            sentAt: new Date().toISOString(),
            emailSent: Boolean(emailRes?.success),
            error: emailRes?.error || null,
          }),
        },
      });
    } catch (auditErr) {
      logger.error(`[bookingReminderJob] Failed to log AuditLog for ${job.reference}: ${auditErr.message}`);
    }

    try {
      let targetCustomerId = job.clientId || null;
      if (!targetCustomerId) {
        const user = await prisma.user.findFirst({
          where: { email: job.clientEmail.toLowerCase().trim() },
          select: { id: true },
        });
        if (user) targetCustomerId = user.id;
      }

      if (targetCustomerId) {
        await prisma.notification.create({
          data: {
            userId: targetCustomerId,
            role: 'CUSTOMER',
            title: `Booking Reminder (${reminderNumber}/2) — ${job.reference}`,
            desc: `Your payment and terms for ${job.propertyAddress} are complete. Please schedule your surveyor inspection date.`,
            type: 'booking',
            link: '/customer/my-bookings',
          },
        });
      }
    } catch (notifErr) {
      logger.error(`[bookingReminderJob] Failed to create notification for ${job.reference}: ${notifErr.message}`);
    }

    results.push({
      jobId: job.id,
      reference: job.reference,
      clientEmail: job.clientEmail,
      reminderNumber,
      emailSent: Boolean(emailRes?.success),
      emailError: emailRes?.error || null,
    });
  }

  const apptSummary = await runAppointmentReminderScan();

  return {
    scanned: candidateJobs.length,
    dispatched: results.length,
    results,
    appointmentReminders: apptSummary,
  };
};

/**
 * Scan SCHEDULED appointments for 48h and 24h upcoming reminders to both customer and surveyor,
 * de-duplicated via EmailLog.dedupeKey.
 */
export const runAppointmentReminderScan = async () => {
  const now = new Date();
  const in48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const appointments = await prisma.appointment.findMany({
    where: {
      status: 'SCHEDULED',
      start: { gt: now, lte: in48h },
    },
    include: {
      job: true,
      surveyor: { select: { id: true, name: true, email: true } },
    },
  });

  let dispatched = 0;
  for (const appt of appointments) {
    const hoursUntil = (appt.start.getTime() - now.getTime()) / (60 * 60 * 1000);
    const windowKey = hoursUntil <= 24 ? 'REMINDER_24H' : 'REMINDER_48H';
    const dateStr = formatLondonDate(appt.start);
    const timeStr = `${formatLondonTime(appt.start)} - ${formatLondonTime(appt.end)}`;

    const recipients = [
      appt.job?.clientEmail
        ? { email: appt.job.clientEmail, role: 'CUSTOMER', name: appt.job.clientName || 'Client' }
        : null,
      appt.surveyor?.email
        ? { email: appt.surveyor.email, role: 'SURVEYOR', name: appt.surveyor.name || 'Surveyor' }
        : null,
    ].filter(Boolean);

    for (const r of recipients) {
      if (await isUserInactiveByEmail(r.email)) continue;

      const dedupeKey = `${windowKey}_appt_${appt.id}_${r.role}`;
      const existing = await prisma.emailLog.findUnique({ where: { dedupeKey } });
      if (existing) continue;

      const emailRes = await sendBookingReminderEmail({
        to: r.email,
        clientName: r.name,
        jobRef: appt.job?.reference || '',
        propertyAddress: `${appt.job?.propertyAddress || ''} (${dateStr} ${timeStr} Europe/London)`,
        surveyType: appt.job?.serviceType || 'RICS Property Survey',
        reminderNumber: hoursUntil <= 24 ? 2 : 1,
        jobId: appt.jobId,
      }).catch((e) => ({ success: false, error: e.message }));

      await prisma.emailLog.create({
        data: {
          jobId: appt.jobId,
          appointmentId: appt.id,
          recipientEmail: r.email,
          recipientRole: r.role,
          templateKey: windowKey,
          dedupeKey,
          status: emailRes?.success ? 'SENT' : 'FAILED',
          errorMessage: emailRes?.error || null,
        },
      }).catch(() => {});

      dispatched++;
    }
  }

  return { scanned: appointments.length, dispatched };
};

/**
 * Start the periodic booking reminder scheduler (config-controlled).
 */
export const startBookingReminderScheduler = () => {
  if (!env.ENABLE_BOOKING_REMINDER_JOB) {
    logger.info('[bookingReminderJob] Scheduler disabled via ENABLE_BOOKING_REMINDER_JOB=false.');
    return null;
  }

  const intervalMs = Math.max(60 * 1000, env.BOOKING_REMINDER_INTERVAL_MS || 6 * 60 * 60 * 1000);
  logger.info(`[bookingReminderJob] Scheduler active (interval: ${Math.round(intervalMs / 60000)}m, minAgeHours: ${env.BOOKING_REMINDER_MIN_AGE_HOURS}h).`);

  const timer = setInterval(() => {
    runBookingReminderScan().catch((err) => {
      logger.error(`[bookingReminderJob] Scheduled scan failed: ${err.message}`);
    });
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return timer;
};
