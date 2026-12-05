import 'dotenv/config';
import { prisma } from '../src/config/db.js';
import { logActivity } from '../src/services/activityService.js';

export async function backfillActivityEvents() {
  let inserted = 0;

  // 1. Backfill from EmailLog
  const emailLogs = await prisma.emailLog.findMany({ orderBy: { sentAt: 'asc' } });
  for (const el of emailLogs) {
    if (!el.jobId && !el.leadId) continue;
    const dedupeKey = `backfill-email-${el.id}`;
    const existing = await prisma.activityEvent.findFirst({
      where: {
        type: el.templateKey === 'STAGE_1_WELCOME' ? 'WELCOME_EMAIL_SENT' : 'EMAIL_SENT',
        ...(el.jobId ? { jobId: el.jobId } : {}),
        ...(el.leadId ? { leadId: el.leadId } : {}),
      },
    });
    if (existing && existing.metadata?.dedupeKey === dedupeKey) continue;
    await logActivity({
      jobId: el.jobId,
      leadId: el.leadId,
      type: el.templateKey === 'STAGE_1_WELCOME' ? 'WELCOME_EMAIL_SENT' : 'EMAIL_SENT',
      actorType: 'SYSTEM',
      summary: `Email (${el.templateKey}): ${el.subject || el.recipientEmail}`,
      dedupeKey,
      createdAt: el.sentAt,
      metadata: {
        reconstructed: true,
        sourceTable: 'email_logs',
        emailLogId: el.id,
        emailStatus: el.status,
      },
    });
    inserted += 1;
  }

  // 2. Backfill from AuditLog
  const auditLogs = await prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
  for (const al of auditLogs) {
    if (!al.jobId) continue;
    const dedupeKey = `backfill-audit-${al.id}`;
    await logActivity({
      jobId: al.jobId,
      type: al.action || 'AUDIT_EVENT',
      actorType: al.userId ? 'ADMIN' : 'SYSTEM',
      actorId: al.userId,
      summary: al.details || al.action,
      dedupeKey,
      createdAt: al.createdAt,
      metadata: {
        reconstructed: true,
        sourceTable: 'audit_logs',
        auditLogId: al.id,
      },
    });
    inserted += 1;
  }

  return { inserted };
}

if (process.argv[1] && process.argv[1].endsWith('backfill_activity_events.js')) {
  backfillActivityEvents()
    .then((res) => {
      console.log('[Activity Backfill Complete]', JSON.stringify(res));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Activity Backfill Failed]', err);
      process.exit(1);
    });
}
