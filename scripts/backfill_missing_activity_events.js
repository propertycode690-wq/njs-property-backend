/**
 * Backfill missing TERMS_SIGNED and BOOKED ActivityEvent rows from existing Term, Job, and Appointment records.
 * Dry-run by default! Pass --apply to persist changes.
 *
 * Usage:
 *   node scripts/backfill_missing_activity_events.js
 *   node scripts/backfill_missing_activity_events.js --apply
 */
import 'dotenv/config';
import { prisma } from '../src/config/db.js';
import { logActivity } from '../src/services/activityService.js';

const APPLY = process.argv.includes('--apply');

async function main() {
  console.log(`[backfill_missing_activity_events] Mode: ${APPLY ? 'APPLY (writing to DB)' : 'DRY-RUN (read-only)'}`);

  let termsCreated = 0;
  let bookedCreated = 0;

  // 1. Backfill TERMS_SIGNED from signed Term rows
  const signedTerms = await prisma.term.findMany({
    where: { signed: true },
    select: {
      id: true,
      jobId: true,
      reference: true,
      clientName: true,
      signedAt: true,
      createdAt: true,
    },
  });

  for (const t of signedTerms) {
    if (!t.jobId) continue;
    const dedupeKey = `terms-signed-${t.id}`;
    const existing = await prisma.activityEvent.findFirst({
      where: { jobId: t.jobId, type: 'TERMS_SIGNED' },
    });
    if (existing && existing.metadata?.dedupeKey === dedupeKey) continue;

    if (APPLY) {
      await logActivity({
        jobId: t.jobId,
        type: 'TERMS_SIGNED',
        actorType: 'CUSTOMER',
        summary: `Terms ${t.reference || `#${t.id}`} signed by ${t.clientName || 'Client'}`,
        dedupeKey,
        createdAt: t.signedAt || t.createdAt,
        metadata: { termId: t.id, reconstructed: true },
      });
    }
    termsCreated++;
  }

  // 2. Backfill BOOKED from Appointment rows or Jobs in BOOKED+ stages
  const bookedJobs = await prisma.job.findMany({
    where: {
      OR: [
        { stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'] } },
        { inspectionDate: { not: null } },
      ],
    },
    select: {
      id: true,
      leadId: true,
      reference: true,
      inspectionDate: true,
      inspectionTime: true,
      updatedAt: true,
      createdAt: true,
    },
  });

  for (const j of bookedJobs) {
    const dedupeKey = `job-booked-${j.id}`;
    const existing = await prisma.activityEvent.findFirst({
      where: { jobId: j.id, type: { in: ['BOOKED', 'APPOINTMENT_BOOKED', 'INSPECTION_BOOKED'] } },
    });
    if (existing) continue;

    if (APPLY) {
      await logActivity({
        jobId: j.id,
        leadId: j.leadId || null,
        type: 'APPOINTMENT_BOOKED',
        actorType: 'SYSTEM',
        summary: `Survey inspection booked for ${j.reference}${j.inspectionDate ? ` (${new Date(j.inspectionDate).toLocaleDateString('en-GB')})` : ''}`,
        dedupeKey,
        createdAt: j.inspectionDate || j.updatedAt || j.createdAt,
        metadata: { reconstructed: true },
      });
    }
    bookedCreated++;
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? 'APPLY' : 'DRY_RUN',
        signedTermsScanned: signedTerms.length,
        termsEventsNeeded: termsCreated,
        bookedJobsScanned: bookedJobs.length,
        bookedEventsNeeded: bookedCreated,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error('[backfill_missing_activity_events] Error:', err?.message || String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
