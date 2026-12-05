import { prisma } from '../config/db.js';
import { ApiError } from './ApiError.js';
import {
  ALLOWED_TRANSITIONS,
  JOB_STAGE_STEPS,
  isValidTransition,
  normalizeJobStage,
} from './jobStages.js';
import { clearHistoryCache } from '../services/dashboardHistoryService.js';

/**
 * Explicit, idempotent job stage transition helper.
 * Prevents silent backward jumps, validates against ALLOWED_TRANSITIONS,
 * updates Job.stage, and records an AuditLog entry with timestamp.
 */
export async function transitionJobStage({
  jobId,
  targetStage,
  userId = null,
  reason = null,
  extraData = {},
  allowSkipIfLower = false,
  tx = prisma,
}) {
  const job = await tx.job.findUnique({
    where: { id: Number(jobId) },
    select: { id: true, stage: true, reference: true },
  });

  if (!job) {
    throw ApiError.notFound(`Job #${jobId} not found`);
  }

  const current = normalizeJobStage(job.stage);
  const target = normalizeJobStage(targetStage);

  // Idempotent: already at target stage
  if (current === target) {
    if (Object.keys(extraData).length > 0) {
      const res = await tx.job.update({
        where: { id: job.id },
        data: extraData,
      });
      clearHistoryCache();
      return res;
    }
    return job;
  }

  // If caller requests an earlier stage (e.g. already PAID when signing terms), do not go backwards
  const currentStep = JOB_STAGE_STEPS[current] || 1;
  const targetStep = JOB_STAGE_STEPS[target] || 1;
  if (allowSkipIfLower && targetStep < currentStep) {
    return job;
  }

  if (!isValidTransition(current, target)) {
    const allowed = ALLOWED_TRANSITIONS[current] || [];
    throw ApiError.badRequest(
      `Invalid stage transition from "${current}" to "${target}". Allowed transitions from "${current}": ${allowed.join(', ') || 'None'}`
    );
  }

  const updated = await tx.job.update({
    where: { id: job.id },
    data: {
      stage: target,
      ...extraData,
    },
  });

  await tx.auditLog.create({
    data: {
      jobId: job.id,
      userId: userId || null,
      action: `STAGE_CHANGED_${current}_TO_${target}`,
      details:
        reason ||
        `Job ${job.reference || job.id} stage transitioned from ${current} to ${target}.`,
    },
  });

  clearHistoryCache();

  return updated;
}
