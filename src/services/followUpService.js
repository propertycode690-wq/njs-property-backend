import { prisma } from '../config/db.js';
import { sendViaProvider } from './emailProvider.js';
import { getAdminOperationsEmail } from './adminNotificationService.js';
import { buildEmailHeader, buildEmailFooter } from './emailService.js';

export async function getFollowUpSettings() {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: ['follow_up_after_days', 'follow_up_digest_enabled'] } },
  });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    followUpAfterDays: Math.max(1, parseInt(map.follow_up_after_days || '3', 10) || 3),
    digestEnabled: map.follow_up_digest_enabled !== 'false',
  };
}

/**
 * Auto-create FollowUp rows for unaccepted SENT quotes older than N days (from settings).
 */
export async function createOverdueQuoteFollowUps() {
  const { followUpAfterDays } = await getFollowUpSettings();
  const cutoff = new Date(Date.now() - followUpAfterDays * 24 * 60 * 60 * 1000);

  const sentQuotes = await prisma.quote.findMany({
    where: {
      status: 'SENT',
      isHistorical: false,
      deletedAt: null,
      createdAt: { lte: cutoff },
    },
    include: { lead: true },
  });

  let created = 0;
  for (const q of sentQuotes) {
    if (!q.leadId && !q.jobId) continue;
    const existing = await prisma.followUp.findFirst({
      where: {
        ...(q.leadId ? { leadId: q.leadId } : {}),
        ...(q.jobId ? { jobId: q.jobId } : {}),
        doneAt: null,
      },
    });
    if (existing) continue;

    await prisma.followUp.create({
      data: {
        leadId: q.leadId || null,
        jobId: q.jobId || null,
        dueAt: new Date(),
        note: `Follow up quote ${q.reference} sent ${followUpAfterDays}+ days ago without response.`,
      },
    });
    created++;
  }

  return { created };
}

/**
 * Send a single daily digest email of all due follow-ups to admin operations email.
 */
export async function sendDailyFollowUpDigest() {
  const { digestEnabled } = await getFollowUpSettings();
  if (!digestEnabled) {
    return { sent: false, reason: 'DIGEST_DISABLED', dueCount: 0 };
  }

  await createOverdueQuoteFollowUps();

  const due = await prisma.followUp.findMany({
    where: { doneAt: null, dueAt: { lte: new Date() } },
    include: {
      lead: { select: { reference: true, clientName: true, postcode: true } },
      job: { select: { reference: true, clientName: true, postcode: true } },
    },
    orderBy: { dueAt: 'asc' },
  });

  if (due.length === 0) {
    return { sent: false, reason: 'NONE_DUE', dueCount: 0 };
  }

  const adminEmail = await getAdminOperationsEmail();
  const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const listHtml = due
    .map((f) => {
      const ref = f.lead?.reference || f.job?.reference || `#${f.id}`;
      const client = f.lead?.clientName || f.job?.clientName || 'Client';
      return `<li><strong>${ref}</strong> (${client}): ${f.note}</li>`;
    })
    .join('');

  const emailRes = await sendViaProvider({
    from,
    to: [adminEmail],
    subject: `Daily Follow-Up Digest (${due.length} due) — NJS Property Group`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
        ${buildEmailHeader('NJS PROPERTY GROUP — FOLLOW-UP DIGEST', `${due.length} CRM Follow-Up(s) Due`)}
        <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <p>You have <strong>${due.length}</strong> CRM follow-up(s) due:</p>
          <ul>${listHtml}</ul>
        </div>
        ${buildEmailFooter()}
      </div>
    `,
  }).catch((e) => ({ success: false, error: e.message }));

  return { sent: Boolean(emailRes?.success), dueCount: due.length, error: emailRes?.error || null };
}
