import { prisma } from '../config/db.js';

const SENSITIVE_KEY_RE = /password|token|secret|apikey|api_key|authorization|cookie|hash|otp/i;

export function sanitizeMetadata(obj) {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) return obj.map(sanitizeMetadata);
  if (typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = sanitizeMetadata(v);
  }
  return out;
}

export function formatUkTime(dateInput) {
  if (!dateInput) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(dateInput));
  } catch {
    return new Date(dateInput).toISOString();
  }
}

/**
 * Central helper to record a unified ActivityEvent.
 * Idempotent when dedupeKey is provided (prevents duplicate events on retries).
 */
export async function logActivity({
  jobId = null,
  leadId = null,
  type,
  actorType = 'SYSTEM',
  actorId = null,
  summary,
  metadata = null,
  dedupeKey = null,
  createdAt = null,
}) {
  if (!type || !summary) return null;

  const cleanMeta = sanitizeMetadata({
    ...(metadata && typeof metadata === 'object' ? metadata : {}),
    ...(dedupeKey ? { dedupeKey } : {}),
  });

  if (dedupeKey) {
    const existing = await prisma.activityEvent.findFirst({
      where: {
        type,
        ...(jobId ? { jobId } : {}),
        ...(leadId ? { leadId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing && existing.metadata && typeof existing.metadata === 'object' && existing.metadata.dedupeKey === dedupeKey) {
      return existing;
    }
  }

  return prisma.activityEvent.create({
    data: {
      jobId: jobId || null,
      leadId: leadId || null,
      type: String(type).slice(0, 64),
      actorType: String(actorType || 'SYSTEM').toUpperCase().slice(0, 24),
      actorId: actorId || null,
      summary: String(summary).slice(0, 500),
      metadata: cleanMeta,
      ...(createdAt ? { createdAt: new Date(createdAt) } : {}),
    },
  });
}

/**
 * Records first view and updates last view for a quote without spamming duplicate rows.
 */
export async function recordQuoteView({
  quoteId,
  leadId = null,
  jobId = null,
  actorType = 'CUSTOMER',
  actorId = null,
  source = 'PORTAL',
}) {
  if (!quoteId) return null;
  const nowIso = new Date().toISOString();
  const dedupeKey = `quote-view-${quoteId}`;

  const existing = await prisma.activityEvent.findFirst({
    where: {
      type: 'QUOTE_VIEWED',
      ...(jobId ? { jobId } : {}),
      ...(leadId ? { leadId } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });

  if (existing && existing.metadata?.dedupeKey === dedupeKey) {
    const prevCount = Number(existing.metadata?.viewCount || 1);
    return prisma.activityEvent.update({
      where: { id: existing.id },
      data: {
        metadata: sanitizeMetadata({
          ...existing.metadata,
          lastViewedAt: nowIso,
          viewCount: prevCount + 1,
          lastSource: source,
        }),
      },
    });
  }

  return logActivity({
    jobId,
    leadId,
    type: 'QUOTE_VIEWED',
    actorType,
    actorId,
    summary: `Quote #${quoteId} viewed by customer (${source})`,
    dedupeKey,
    metadata: {
      quoteId,
      firstViewedAt: nowIso,
      lastViewedAt: nowIso,
      viewCount: 1,
      source,
    },
  });
}

export async function recordTermsView({
  termId,
  jobId = null,
  actorType = 'CUSTOMER',
  actorId = null,
}) {
  if (!termId) return null;
  const nowIso = new Date().toISOString();
  const dedupeKey = `terms-view-${termId}`;
  const existing = await prisma.activityEvent.findFirst({
    where: { type: 'TERMS_VIEWED', ...(jobId ? { jobId } : {}) },
    orderBy: { createdAt: 'desc' },
  });
  if (existing && existing.metadata?.dedupeKey === dedupeKey) {
    return prisma.activityEvent.update({
      where: { id: existing.id },
      data: {
        metadata: sanitizeMetadata({
          ...existing.metadata,
          lastViewedAt: nowIso,
          viewCount: Number(existing.metadata?.viewCount || 1) + 1,
        }),
      },
    });
  }
  return logActivity({
    jobId,
    type: 'TERMS_VIEWED',
    actorType,
    actorId,
    summary: `Terms of Engagement #${termId} viewed by customer`,
    dedupeKey,
    metadata: { termId, firstViewedAt: nowIso, lastViewedAt: nowIso, viewCount: 1 },
  });
}

export async function getTimelineForJob({ jobId, leadId = null }) {
  const where = {
    OR: [
      ...(jobId ? [{ jobId }] : []),
      ...(leadId ? [{ leadId }] : []),
    ],
  };
  if (where.OR.length === 0) return [];

  const [events, emailLogs] = await Promise.all([
    prisma.activityEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 300,
    }),
    prisma.emailLog.findMany({
      where: {
        OR: [
          ...(jobId ? [{ jobId }] : []),
          ...(leadId ? [{ leadId }] : []),
        ],
      },
      orderBy: { sentAt: 'desc' },
    }),
  ]);

  const actorIds = [...new Set(events.map((e) => e.actorId).filter(Boolean))];
  const actors =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true, role: true },
        })
      : [];
  const actorMap = Object.fromEntries(actors.map((a) => [a.id, a]));
  const emailMap = Object.fromEntries(emailLogs.map((el) => [el.id, el]));

  return events.map((ev) => {
    const meta = ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : {};
    const linkedEmail = meta.emailLogId ? emailMap[meta.emailLogId] : null;
    const actorUser = ev.actorId ? actorMap[ev.actorId] : null;
    return {
      ...ev,
      actorName: actorUser?.name || (ev.actorType === 'SYSTEM' ? 'System' : ev.actorType),
      createdAtUk: formatUkTime(ev.createdAt),
      reconstructed: Boolean(meta.reconstructed),
      emailStatus: linkedEmail?.status || meta.emailStatus || null,
      emailSubject: linkedEmail?.subject || meta.subject || null,
    };
  });
}
