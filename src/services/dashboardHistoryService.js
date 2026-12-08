import { prisma } from '../config/db.js';

const HISTORY_CACHE = new Map();
const CACHE_TTL_MS = 60 * 1000;

export function clearHistoryCache() {
  HISTORY_CACHE.clear();
}

export function resolveDateRange({ range = '30d', from, to } = {}) {
  const now = new Date();
  let start = null;
  let end = null;

  const startOfUtcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
  const endOfUtcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));

  if (from || to) {
    start = from ? new Date(from) : null;
    end = to ? new Date(to) : endOfUtcDay(now);
    if (start && isNaN(start.getTime())) start = null;
    if (end && isNaN(end.getTime())) end = endOfUtcDay(now);
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim())) {
      end = endOfUtcDay(end);
    }
  } else {
    switch (range) {
      case 'today':
        start = startOfUtcDay(now);
        end = endOfUtcDay(now);
        break;
      case '7d':
        start = startOfUtcDay(new Date(now.getTime() - 6 * 86400000));
        end = endOfUtcDay(now);
        break;
      case 'this_month':
        start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
        end = endOfUtcDay(now);
        break;
      case 'this_year':
        start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0, 0));
        end = endOfUtcDay(now);
        break;
      case 'all':
        start = null;
        end = null;
        break;
      case '30d':
      default:
        start = startOfUtcDay(new Date(now.getTime() - 29 * 86400000));
        end = endOfUtcDay(now);
        break;
    }
  }

  const spanDays = start && end ? Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000)) : 90;
  const bucketUnit = spanDays > 45 ? 'week' : 'day';
  return {
    range,
    from: start ? start.toISOString() : null,
    to: end ? end.toISOString() : null,
    startDate: start,
    endDate: end,
    bucketUnit,
  };
}

export function normalizeLeadSource(rawSource = '') {
  const s = String(rawSource || '').trim().toUpperCase();
  if (!s) return 'Unknown';
  if (s === 'WEBSITE' || s === 'WEB' || s === 'CONTACT_FORM') return 'Website';
  if (s === 'INSTANT_QUOTE' || s === 'QUOTE_ESTIMATOR' || s === 'INSTANT') return 'Instant quote';
  if (s === 'LSD' || s === 'LOCAL_SURVEYORS_DIRECT' || s === 'LOCAL SURVEYORS DIRECT') return 'Local Surveyors Direct';
  if (s === 'PHONE' || s === 'EMAIL' || s === 'MANUAL' || s === 'PHONE_EMAIL') return 'Phone/email (manual)';
  if (s === 'REFERRAL' || s === 'OTHER' || s === 'PARTNER') return 'Referral/other';
  return 'Unknown';
}

function formatDurationMinutes(mins) {
  if (mins === null || mins === undefined || Number.isNaN(Number(mins))) return null;
  const m = Math.max(0, Math.round(Number(mins)));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function computeMedian(sortedNums) {
  if (!sortedNums || sortedNums.length === 0) return null;
  const mid = Math.floor(sortedNums.length / 2);
  if (sortedNums.length % 2 === 0) {
    return (sortedNums[mid - 1] + sortedNums[mid]) / 2;
  }
  return sortedNums[mid];
}

export async function shouldShowMoneyToUser(user) {
  const isOwner = String(user?.adminLevel || '').toUpperCase() === 'OWNER';
  if (isOwner) return { isOwner: true, showMoney: true };
  const setting = await prisma.systemSetting.findUnique({ where: { key: 'dashboard_show_money_to_staff' } });
  const staffAllowed = String(setting?.value || '').toLowerCase() === 'true';
  return { isOwner: false, showMoney: staffAllowed };
}

function buildDateWhere(field, startDate, endDate) {
  if (!startDate && !endDate) return {};
  const cond = {};
  if (startDate) cond.gte = startDate;
  if (endDate) cond.lte = endDate;
  return { [field]: cond };
}

export async function getDashboardHistory({
  range = '30d',
  from,
  to,
  includeHistorical = false,
  includeTestDuplicates = false,
  bypassCache = false,
  user,
} = {}) {
  const resolved = resolveDateRange({ range, from, to });
  const { isOwner, showMoney } = await shouldShowMoneyToUser(user);
  const cacheKey = JSON.stringify({
    from: resolved.from,
    to: resolved.to,
    includeHistorical: Boolean(includeHistorical),
    includeTestDuplicates: Boolean(includeTestDuplicates),
    showMoney,
    isOwner,
  });

  if (!bypassCache) {
    const cached = HISTORY_CACHE.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return { ...cached.data, cached: true };
    }
  }

  const { startDate, endDate, bucketUnit } = resolved;

  const dateCondSql = (col) => {
    const parts = [];
    const params = [];
    if (startDate) {
      parts.push(`${col} >= ?`);
      params.push(startDate);
    }
    if (endDate) {
      parts.push(`${col} <= ?`);
      params.push(endDate);
    }
    return { sql: parts.length ? parts.join(' AND ') : '1=1', params };
  };

  const leadHistSql = includeHistorical ? '1=1' : 'l.isHistorical = 0';
  const leadTestSql = includeTestDuplicates
    ? '1=1'
    : "(l.source NOT IN ('LSD_TEST_MODE', 'LSD_DUPLICATE', 'LSD_DUFF') AND (l.externalSource IS NULL OR l.externalSource NOT IN ('LSD_TEST_MODE', 'LSD_DUPLICATE', 'LSD_DUFF')))";
  const quoteHistSql = includeHistorical ? '1=1' : 'q.isHistorical = 0';
  const jobHistSql = includeHistorical ? '1=1' : 'j.isHistorical = 0';

  const dLead = dateCondSql('l.createdAt');
  const dEmail = dateCondSql('e.sentAt');
  const dQuote = dateCondSql('q.createdAt');
  const dView = dateCondSql('a.createdAt');
  const dTerm = dateCondSql('t.signedAt');
  const dClaim = dateCondSql('i.updatedAt');
  const dPaid = dateCondSql('i.paidAt');
  const dOut = dateCondSql('i.createdAt');
  const dAppt = dateCondSql('ap.createdAt');
  const dInsp = dateCondSql('j.updatedAt');
  const dRel = dateCondSql('r.releasedAt');

  const bucketExpr = (col) =>
    bucketUnit === 'week'
      ? `DATE_FORMAT(DATE_SUB(DATE(${col}), INTERVAL WEEKDAY(${col}) DAY), '%Y-%m-%d')`
      : `DATE_FORMAT(${col}, '%Y-%m-%d')`;

  const [
    leadBySourceSql,
    welcomeEmailRows,
    quoteBySourceSql,
    quoteByAdminSql,
    quoteViewedRows,
    termsSignedRows,
    paymentClaimedRows,
    paidBySourceSql,
    outstandingRows,
    apptRows,
    inspRows,
    relRows,
    trendLeadSql,
    trendQuoteSql,
    trendPaidSql,
    toQuoteDiffRows,
    quoteToPayDiffRows,
    adminUsers,
  ] = await Promise.all([
    prisma.$queryRawUnsafe(
      `SELECT l.source AS source, COUNT(*) AS cnt, COALESCE(SUM(l.lsdFee), 0) AS lsdFeeSum FROM leads l WHERE ${leadHistSql} AND ${leadTestSql} AND ${dLead.sql} GROUP BY l.source`,
      ...dLead.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM email_logs e WHERE ${dEmail.sql} AND (e.templateKey LIKE '%WELCOME%' OR e.templateKey LIKE '%ENQUIRY%' OR e.templateKey LIKE '%ACTIVATION%')`,
      ...dEmail.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT l.source AS source, COUNT(*) AS cnt, SUM(CASE WHEN q.status = 'ACCEPTED' OR q.acceptedAt IS NOT NULL THEN 1 ELSE 0 END) AS accCnt FROM quotes q LEFT JOIN leads l ON q.leadId = l.id WHERE q.deletedAt IS NULL AND ${quoteHistSql} AND q.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED','SUPERSEDED') AND ${dQuote.sql} GROUP BY l.source`,
      ...dQuote.params
    ),
    isOwner
      ? prisma.$queryRawUnsafe(
          `SELECT q.sentById AS sentById, COUNT(*) AS cnt, SUM(CASE WHEN q.status = 'ACCEPTED' OR q.acceptedAt IS NOT NULL THEN 1 ELSE 0 END) AS accCnt, AVG(CASE WHEN l.createdAt IS NOT NULL AND COALESCE(q.sentAt, q.createdAt) >= l.createdAt THEN TIMESTAMPDIFF(SECOND, l.createdAt, COALESCE(q.sentAt, q.createdAt)) ELSE NULL END) AS avgSec FROM quotes q LEFT JOIN leads l ON q.leadId = l.id WHERE q.deletedAt IS NULL AND ${quoteHistSql} AND q.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED','SUPERSEDED') AND ${dQuote.sql} GROUP BY q.sentById`,
          ...dQuote.params
        )
      : Promise.resolve([]),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(DISTINCT COALESCE(a.jobId, a.leadId, a.id)) AS cnt FROM activity_events a WHERE a.type = 'QUOTE_VIEWED' AND ${dView.sql}`,
      ...dView.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM terms t INNER JOIN jobs j ON t.jobId = j.id WHERE t.signed = 1 AND j.cancelled = 0 AND ${jobHistSql} AND ${dTerm.sql}`,
      ...dTerm.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM invoices i INNER JOIN jobs j ON i.jobId = j.id WHERE i.status IN ('CLAIMED','PAID') AND j.cancelled = 0 AND ${jobHistSql} AND ${dClaim.sql}`,
      ...dClaim.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT l.source AS source, COUNT(*) AS cnt, COALESCE(SUM(i.total), 0) AS totalSum FROM invoices i INNER JOIN jobs j ON i.jobId = j.id LEFT JOIN leads l ON j.leadId = l.id WHERE i.status = 'PAID' AND j.cancelled = 0 AND ${jobHistSql} AND ${dPaid.sql} GROUP BY l.source`,
      ...dPaid.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(i.total), 0) AS totalSum FROM invoices i INNER JOIN jobs j ON i.jobId = j.id WHERE i.status IN ('PENDING','CLAIMED') AND j.cancelled = 0 AND ${jobHistSql} AND ${dOut.sql}`,
      ...dOut.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM appointments ap INNER JOIN jobs j ON ap.jobId = j.id WHERE ap.status != 'CANCELLED' AND j.cancelled = 0 AND ${jobHistSql} AND ${dAppt.sql}`,
      ...dAppt.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM jobs j WHERE j.cancelled = 0 AND ${jobHistSql} AND j.stage IN ('INSPECTED','DRAFTING','QA_REVIEW','COMPLETE') AND ${dInsp.sql}`,
      ...dInsp.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM report_versions r INNER JOIN jobs j ON r.jobId = j.id WHERE r.releasedAt IS NOT NULL AND j.cancelled = 0 AND ${jobHistSql} AND ${dRel.sql}`,
      ...dRel.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT ${bucketExpr('l.createdAt')} AS period, COUNT(*) AS cnt FROM leads l WHERE ${leadHistSql} AND ${leadTestSql} AND ${dLead.sql} GROUP BY period`,
      ...dLead.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT ${bucketExpr('COALESCE(q.sentAt, q.createdAt)')} AS period, COUNT(*) AS cnt FROM quotes q WHERE q.deletedAt IS NULL AND ${quoteHistSql} AND q.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED','SUPERSEDED') AND ${dQuote.sql} GROUP BY period`,
      ...dQuote.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT ${bucketExpr('i.paidAt')} AS period, COUNT(*) AS cnt FROM invoices i INNER JOIN jobs j ON i.jobId = j.id WHERE i.status = 'PAID' AND j.cancelled = 0 AND ${jobHistSql} AND ${dPaid.sql} GROUP BY period`,
      ...dPaid.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT TIMESTAMPDIFF(SECOND, l.createdAt, COALESCE(q.sentAt, q.createdAt)) / 60.0 AS mins FROM quotes q INNER JOIN leads l ON q.leadId = l.id WHERE q.deletedAt IS NULL AND ${quoteHistSql} AND q.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED','SUPERSEDED') AND ${dQuote.sql} AND COALESCE(q.sentAt, q.createdAt) >= l.createdAt ORDER BY mins LIMIT 2000`,
      ...dQuote.params
    ),
    prisma.$queryRawUnsafe(
      `SELECT TIMESTAMPDIFF(SECOND, COALESCE(q.sentAt, q.createdAt), i.paidAt) / 60.0 AS mins FROM invoices i INNER JOIN jobs j ON i.jobId = j.id INNER JOIN quotes q ON q.jobId = j.id WHERE i.status = 'PAID' AND q.deletedAt IS NULL AND j.cancelled = 0 AND ${jobHistSql} AND ${dPaid.sql} AND i.paidAt >= COALESCE(q.sentAt, q.createdAt) ORDER BY mins LIMIT 2000`,
      ...dPaid.params
    ),
    isOwner ? prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);

  const toNum = (v) => Number(v || 0);
  const leadsTotal = leadBySourceSql.reduce((s, r) => s + toNum(r.cnt), 0);
  const welcomeEmailCount = toNum(welcomeEmailRows[0]?.cnt);
  const quotesSentTotal = quoteBySourceSql.reduce((s, r) => s + toNum(r.cnt), 0);
  const quotesAcceptedTotal = quoteBySourceSql.reduce((s, r) => s + toNum(r.accCnt), 0);
  const quoteViewedCount = toNum(quoteViewedRows[0]?.cnt);
  const termsSignedCount = toNum(termsSignedRows[0]?.cnt);
  const paymentClaimedCount = toNum(paymentClaimedRows[0]?.cnt);
  const paymentsVerifiedCount = paidBySourceSql.reduce((s, r) => s + toNum(r.cnt), 0);
  const paymentsVerifiedTotal = paidBySourceSql.reduce((s, r) => s + Number(r.totalSum || 0), 0);
  const outstandingCount = toNum(outstandingRows[0]?.cnt);
  const outstandingTotal = Number(outstandingRows[0]?.totalSum || 0);
  const appointmentsBookedCount = toNum(apptRows[0]?.cnt);
  const inspectionDoneCount = toNum(inspRows[0]?.cnt);
  const reportsReleasedCount = toNum(relRows[0]?.cnt);

  const toQuoteMinutes = toQuoteDiffRows.map((r) => Number(r.mins)).filter((n) => !Number.isNaN(n));
  const quoteToPayMinutes = quoteToPayDiffRows.map((r) => Number(r.mins)).filter((n) => !Number.isNaN(n));

  const rawSteps = [
    { id: 'enquiries', label: 'Enquiries received', count: leadsTotal, medianMinutes: null, drilldown: '/admin/leads' },
    { id: 'welcome_email', label: 'Welcome email sent', count: welcomeEmailCount, medianMinutes: null, drilldown: '#sent-log' },
    { id: 'quote_sent', label: 'Quote sent', count: quotesSentTotal, medianMinutes: computeMedian(toQuoteMinutes), drilldown: '/admin/quotes' },
    { id: 'quote_viewed', label: 'Quote viewed', count: quoteViewedCount, medianMinutes: null, drilldown: '/admin/quotes' },
    { id: 'quote_accepted', label: 'Quote accepted', count: quotesAcceptedTotal, medianMinutes: null, drilldown: '/admin/quotes?status=ACCEPTED' },
    { id: 'terms_signed', label: 'Terms signed', count: termsSignedCount, medianMinutes: null, drilldown: '/admin/terms' },
    { id: 'payment_claimed', label: 'Payment claimed', count: paymentClaimedCount, medianMinutes: null, drilldown: '/admin/quotes' },
    { id: 'payment_verified', label: 'Payment verified (paid)', count: paymentsVerifiedCount, medianMinutes: computeMedian(quoteToPayMinutes), drilldown: '/admin/quotes' },
    { id: 'appointment_booked', label: 'Appointment booked', count: appointmentsBookedCount, medianMinutes: null, drilldown: '/admin/jobs' },
    { id: 'inspection_done', label: 'Inspection done', count: inspectionDoneCount, medianMinutes: null, drilldown: '/admin/jobs' },
    { id: 'report_released', label: 'Report released', count: reportsReleasedCount, medianMinutes: null, drilldown: '/admin/reports' },
  ];

  const funnel = rawSteps.map((step, idx) => {
    const prevCount = idx === 0 ? null : rawSteps[idx - 1].count;
    const conversionPct =
      prevCount !== null && prevCount > 0 ? Math.round((step.count / prevCount) * 1000) / 10 : null;
    return {
      ...step,
      conversionPct,
      medianTimeLabel: formatDurationMinutes(step.medianMinutes),
    };
  });

  const avgToQuoteHours =
    toQuoteMinutes.length > 0
      ? Math.round((toQuoteMinutes.reduce((a, b) => a + b, 0) / toQuoteMinutes.length / 60) * 10) / 10
      : null;
  const avgQuoteToPayHours =
    quoteToPayMinutes.length > 0
      ? Math.round((quoteToPayMinutes.reduce((a, b) => a + b, 0) / quoteToPayMinutes.length / 60) * 10) / 10
      : null;

  const keyNumbers = {
    leadsReceived: leadsTotal,
    quotesSent: quotesSentTotal,
    quotesAccepted: quotesAcceptedTotal,
    acceptancePct: quotesSentTotal > 0 ? Math.round((quotesAcceptedTotal / quotesSentTotal) * 1000) / 10 : 0,
    termsSigned: termsSignedCount,
    paymentsVerifiedCount,
    outstandingInvoicesCount: outstandingCount,
    avgHoursToFirstQuote: avgToQuoteHours,
    avgHoursQuoteToPayment: avgQuoteToPayHours,
    ...(showMoney
      ? {
          paymentsVerifiedTotal: Number(paymentsVerifiedTotal.toFixed(2)),
          outstandingInvoicesTotal: Number(outstandingTotal.toFixed(2)),
        }
      : {}),
  };

  // By Source
  const SOURCE_ORDER = [
    'Website',
    'Instant quote',
    'Local Surveyors Direct',
    'Phone/email (manual)',
    'Referral/other',
    'Unknown',
  ];
  const sourceMap = new Map(
    SOURCE_ORDER.map((s) => [
      s,
      { source: s, leads: 0, quotesSent: 0, accepted: 0, paid: 0, conversionPct: 0, lsdTotalFee: 0 },
    ])
  );
  for (const r of leadBySourceSql) {
    const k = normalizeLeadSource(r.source);
    const row = sourceMap.get(k);
    row.leads += toNum(r.cnt);
    if (k === 'Local Surveyors Direct') row.lsdTotalFee += Number(r.lsdFeeSum || 0);
  }
  for (const r of quoteBySourceSql) {
    const k = normalizeLeadSource(r.source);
    const row = sourceMap.get(k);
    row.quotesSent += toNum(r.cnt);
    row.accepted += toNum(r.accCnt);
  }
  for (const r of paidBySourceSql) {
    const k = normalizeLeadSource(r.source);
    const row = sourceMap.get(k);
    row.paid += toNum(r.cnt);
  }

  const bySource = SOURCE_ORDER.map((s) => {
    const r = sourceMap.get(s);
    const conv = r.leads > 0 ? Math.round((r.paid / r.leads) * 1000) / 10 : 0;
    const base = {
      source: r.source,
      leads: r.leads,
      quotesSent: r.quotesSent,
      accepted: r.accepted,
      paid: r.paid,
      conversionPct: conv,
    };
    if (showMoney && r.source === 'Local Surveyors Direct') {
      base.lsdFeeTotal = Number(r.lsdTotalFee.toFixed(2));
      base.costPerPaidJob = r.paid > 0 ? Number((r.lsdTotalFee / r.paid).toFixed(2)) : null;
    }
    return base;
  });

  // By Admin (OWNER only)
  let byAdmin = null;
  if (isOwner) {
    const adminNameMap = new Map(adminUsers.map((u) => [u.id, u.name]));
    byAdmin = quoteByAdminSql.map((r) => ({
      adminId: r.sentById ? Number(r.sentById) : null,
      adminName: r.sentById ? adminNameMap.get(Number(r.sentById)) || `Admin #${r.sentById}` : 'System / Unknown',
      quotesSent: toNum(r.cnt),
      avgHoursToQuote: r.avgSec !== null && r.avgSec !== undefined ? Math.round((Number(r.avgSec) / 3600) * 10) / 10 : null,
      acceptances: toNum(r.accCnt),
    }));
  }

  // Trend chart
  const trendMap = new Map();
  const touchBucket = (k) => {
    if (!k) return null;
    if (!trendMap.has(k)) trendMap.set(k, { period: String(k), leads: 0, quotesSent: 0, paid: 0 });
    return trendMap.get(k);
  };
  for (const r of trendLeadSql) { const b = touchBucket(r.period); if (b) b.leads += toNum(r.cnt); }
  for (const r of trendQuoteSql) { const b = touchBucket(r.period); if (b) b.quotesSent += toNum(r.cnt); }
  for (const r of trendPaidSql) { const b = touchBucket(r.period); if (b) b.paid += toNum(r.cnt); }
  const trend = Array.from(trendMap.values()).sort((a, b) => a.period.localeCompare(b.period));

  const result = {
    range: resolved.range,
    from: resolved.from,
    to: resolved.to,
    timezone: 'Europe/London',
    bucketUnit,
    showMoney,
    isOwner,
    funnel,
    keyNumbers,
    bySource,
    ...(isOwner ? { byAdmin } : {}),
    trend,
    cached: false,
  };

  HISTORY_CACHE.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

const EMAIL_TYPE_FILTERS = {
  welcome: ['WELCOME', 'ENQUIRY', 'ACTIVATION'],
  quote: ['QUOTE', 'PROPOSAL'],
  terms: ['TERMS'],
  payment_request: ['PAYMENT_REQUEST', 'INVOICE'],
  payment_reminder: ['REMINDER'],
  payment_confirmation: ['RECEIPT', 'PAYMENT_CONFIRMED', 'PAID'],
  appointment: ['APPOINTMENT', 'INSPECTION', 'BOOKING'],
  report: ['REPORT'],
  review: ['REVIEW', 'TRUSTPILOT'],
};

function classifyEmailType(templateKey = '') {
  const k = String(templateKey).toUpperCase();
  if (k.includes('REMINDER')) return 'Payment reminder';
  if (k.includes('RECEIPT') || k.includes('PAYMENT_CONFIRMED') || k.includes('PAID')) return 'Payment confirmation';
  if (k.includes('PAYMENT') || k.includes('INVOICE')) return 'Payment request';
  if (k.includes('TERMS')) return 'Terms';
  if (k.includes('QUOTE') || k.includes('PROPOSAL')) return 'Quote';
  if (k.includes('APPOINTMENT') || k.includes('INSPECTION') || k.includes('BOOKING')) return 'Appointment';
  if (k.includes('REPORT')) return 'Report';
  if (k.includes('REVIEW') || k.includes('TRUSTPILOT')) return 'Review invitation';
  if (k.includes('WELCOME') || k.includes('ENQUIRY') || k.includes('ACTIVATION')) return 'Welcome email';
  return templateKey || 'Email';
}

export function resolveSentLogDisplayStatus(row = {}) {
  const raw = String(row?.status || '').trim().toUpperCase();
  if (raw === 'FAILED') return 'Failed';
  if (raw === 'COMPLAINED' || row?.complainedAt) return 'Complained';
  if (raw === 'BOUNCED' || row?.bouncedAt) return 'Bounced';
  if (raw === 'QUEUED') return 'Queued';
  if (raw === 'CLICKED' || row?.clickedAt) return 'Clicked';
  if (raw === 'OPENED' || row?.openedAt) return 'Opened';
  if (raw === 'DELIVERED' || row?.deliveredAt) return 'Delivered';
  if (raw === 'SENT') return 'Sent';
  return raw || 'Unknown';
}

export async function getSentLog({
  range = '30d',
  from,
  to,
  type = '',
  status = '',
  search = '',
  page = 1,
  pageSize = 20,
} = {}) {
  const resolved = resolveDateRange({ range, from, to });
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safePageSize = Math.min(100, Math.max(1, parseInt(pageSize, 10) || 20));

  const where = {
    ...buildDateWhere('sentAt', resolved.startDate, resolved.endDate),
    AND: [{ OR: [{ recipientRole: null }, { recipientRole: { not: 'ADMIN' } }] }],
  };

  if (status) {
    where.status = String(status).trim().toUpperCase();
  }

  if (type && EMAIL_TYPE_FILTERS[type]) {
    where.OR = EMAIL_TYPE_FILTERS[type].map((kw) => ({ templateKey: { contains: kw } }));
  }

  if (search && String(search).trim()) {
    const q = String(search).trim();
    const [matchedLeads, matchedJobs] = await Promise.all([
      prisma.lead.findMany({
        where: {
          OR: [
            { clientName: { contains: q } },
            { reference: { contains: q } },
          ],
        },
        select: { id: true },
        take: 500,
      }),
      prisma.job.findMany({
        where: {
          OR: [
            { clientName: { contains: q } },
            { reference: { contains: q } },
          ],
        },
        select: { id: true },
        take: 500,
      }),
    ]);
    const matchedLeadIds = matchedLeads.map((l) => l.id);
    const matchedJobIds = matchedJobs.map((j) => j.id);

    const searchCond = [
      { recipientEmail: { contains: q } },
      { subject: { contains: q } },
      { templateKey: { contains: q } },
      { dedupeKey: { contains: q } },
      ...(matchedLeadIds.length ? [{ leadId: { in: matchedLeadIds } }] : []),
      ...(matchedJobIds.length ? [{ jobId: { in: matchedJobIds } }] : []),
    ];
    if (where.OR) {
      where.AND = [...(where.AND || []), { OR: where.OR }, { OR: searchCond }];
      delete where.OR;
    } else {
      where.AND = [...(where.AND || []), { OR: searchCond }];
    }
  }

  const [total, rows] = await Promise.all([
    prisma.emailLog.count({ where }),
    prisma.emailLog.findMany({
      where,
      orderBy: { sentAt: 'desc' },
      skip: (safePage - 1) * safePageSize,
      take: safePageSize,
    }),
  ]);

  const jobIds = Array.from(new Set(rows.map((r) => r.jobId).filter(Boolean)));
  const leadIds = Array.from(new Set(rows.map((r) => r.leadId).filter(Boolean)));

  const [jobs, leads] = await Promise.all([
    jobIds.length
      ? prisma.job.findMany({
          where: { id: { in: jobIds } },
          select: { id: true, reference: true, clientName: true, propertyAddress: true, postcode: true },
        })
      : Promise.resolve([]),
    leadIds.length
      ? prisma.lead.findMany({
          where: { id: { in: leadIds } },
          select: { id: true, reference: true, clientName: true, propertyAddress: true, postcode: true },
        })
      : Promise.resolve([]),
  ]);

  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const leadMap = new Map(leads.map((l) => [l.id, l]));

  const items = rows.map((r) => {
    const j = r.jobId ? jobMap.get(r.jobId) : null;
    const l = r.leadId ? leadMap.get(r.leadId) : null;
    const displayStatus = resolveSentLogDisplayStatus(r);
    const validLeadPostcode = l?.postcode && l.postcode !== 'N/A' ? l.postcode : '';
    const validJobPostcode = j?.postcode && j.postcode !== 'N/A' ? j.postcode : '';
    const resolvedPropertyAddress =
      j?.propertyAddress || l?.propertyAddress || validJobPostcode || validLeadPostcode || '—';
    const cleanRef =
      j?.reference ||
      l?.reference ||
      (r.dedupeKey &&
      !r.dedupeKey.includes('@') &&
      !r.dedupeKey.startsWith('GENERAL:') &&
      !r.dedupeKey.startsWith('PORTAL_ACTIVATION:')
        ? r.dedupeKey
        : '—');
    return {
      id: r.id,
      sentAt: r.sentAt,
      type: classifyEmailType(r.templateKey),
      templateKey: r.templateKey,
      customer: j?.clientName || l?.clientName || r.recipientEmail,
      recipientEmail: r.recipientEmail,
      propertyAddress: resolvedPropertyAddress,
      reference: cleanRef,
      leadId: r.leadId || null,
      jobId: r.jobId || null,
      provider: r.provider || null,
      sentBy: 'System',
      status: displayStatus,
      rawStatus: r.status,
      subject: r.subject || '',
      htmlBody: r.htmlBody || null,
      errorMessage: r.errorMessage || null,
    };
  });

  return {
    items,
    total,
    page: safePage,
    pageSize: safePageSize,
    totalPages: Math.max(1, Math.ceil(total / safePageSize)),
  };
}
