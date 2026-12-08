import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';

function buildDateFilter(from, to) {
  if (!from && !to) return undefined;
  const filter = {};
  if (from) filter.gte = new Date(from);
  if (to) {
    const end = new Date(to);
    if (String(to).length <= 10) end.setUTCHours(23, 59, 59, 999);
    filter.lte = end;
  }
  return filter;
}

const analyticsCache = new Map();
const ANALYTICS_CACHE_TTL_MS = 30 * 1000;

/**
 * Single Query Layer for both Admin Dashboard and Admin CRM Reports.
 * All monetary totals use Prisma.Decimal; zero hardcoded or mock figures.
 */
export async function getAnalyticsSummary({ from, to } = {}) {
  const cacheKey = `${from || ''}:${to || ''}`;
  const cached = analyticsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const dateFilter = buildDateFilter(from, to);
  const createdWhere = dateFilter ? { createdAt: dateFilter } : {};

  const [
    leads,
    jobs,
    quotes,
    invoices,
    terms,
    complaints,
    reportVersions,
    surveyors,
    unreadMessages,
    dueFollowUpsCount,
  ] = await Promise.all([
    prisma.lead.findMany({
      where: createdWhere,
      select: { id: true, source: true, status: true, createdAt: true },
    }),
    prisma.job.findMany({
      where: createdWhere,
      select: {
        id: true,
        reference: true,
        stage: true,
        serviceType: true,
        surveyorId: true,
        cancelled: true,
        inspectionDate: true,
        estimatedTurnaroundDays: true,
        reportGeneratedAt: true,
        qaApprovedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.quote.findMany({
      where: { deletedAt: null, ...createdWhere },
      select: { id: true, status: true, totalAmount: true, createdAt: true },
    }),
    prisma.invoice.findMany({
      where: createdWhere,
      select: {
        id: true,
        invoiceNumber: true,
        jobId: true,
        status: true,
        subtotal: true,
        vatAmount: true,
        total: true,
        paidAt: true,
        createdAt: true,
        job: { select: { serviceType: true } },
      },
    }),
    prisma.term.findMany({
      where: createdWhere,
      select: { id: true, signed: true, jobId: true },
    }),
    prisma.complaintLog.findMany({
      where: createdWhere,
      select: { id: true, status: true, category: true, severity: true, createdAt: true },
    }),
    prisma.reportVersion.findMany({
      where: createdWhere,
      select: { id: true, jobId: true, status: true, submittedById: true },
    }),
    prisma.user.findMany({
      where: { role: 'SURVEYOR', status: 'ACTIVE' },
      select: { id: true, name: true, surveyorProfile: { select: { maxLoad: true, activeLoad: true } } },
    }),
    prisma.message.count({ where: { readByAdmin: false, role: 'customer' } }),
    prisma.followUp.count({ where: { doneAt: null, dueAt: { lte: new Date() } } }),
  ]);

  // 1. Revenue (PAID invoices only, Decimal exact)
  let totalPaidDec = new Prisma.Decimal(0);
  let outstandingDec = new Prisma.Decimal(0);
  let outstandingCount = 0;
  const revenueByServiceMap = {};
  const revenueByMonthMap = {};

  for (const inv of invoices) {
    const total = new Prisma.Decimal(inv.total || 0);
    if (inv.status === 'PAID') {
      totalPaidDec = totalPaidDec.add(total);
      const svc = inv.job?.serviceType || 'Uncategorised';
      revenueByServiceMap[svc] = (revenueByServiceMap[svc] || new Prisma.Decimal(0)).add(total);

      const monthKey = new Date(inv.paidAt || inv.createdAt).toISOString().slice(0, 7);
      revenueByMonthMap[monthKey] = (revenueByMonthMap[monthKey] || new Prisma.Decimal(0)).add(total);
    } else if (inv.status === 'PENDING' || inv.status === 'CLAIMED') {
      outstandingCount++;
      outstandingDec = outstandingDec.add(total);
    }
  }

  const revenueByService = Object.entries(revenueByServiceMap).map(([service, dec]) => ({
    service,
    total: dec.toFixed(2),
    percentage: totalPaidDec.gt(0) ? Number(dec.div(totalPaidDec).mul(100).toFixed(1)) : 0,
  }));

  const revenueByMonth = Object.entries(revenueByMonthMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, dec]) => ({ month, total: dec.toFixed(2) }));

  // 2. Conversion Funnel
  const acceptedQuotesCount = quotes.filter((q) => q.status === 'ACCEPTED').length;
  const pendingQuotesCount = quotes.filter((q) => q.status === 'SENT').length;
  const signedTermsJobs = new Set(terms.filter((t) => t.signed).map((t) => t.jobId)).size;
  const paidJobsCount = new Set(invoices.filter((i) => i.status === 'PAID').map((i) => i.jobId)).size;
  const completedJobs = jobs.filter((j) => j.stage === 'COMPLETE' && !j.cancelled);

  const conversionRateNum =
    quotes.length > 0 ? Number(((acceptedQuotesCount / quotes.length) * 100).toFixed(1)) : 0;

  const conversionFunnel = {
    enquiry: leads.length,
    quoted: quotes.length,
    accepted: acceptedQuotesCount,
    termsSigned: signedTermsJobs,
    paid: paidJobsCount,
    complete: completedJobs.length,
    conversionRate: `${conversionRateNum}%`,
    conversionRateNum,
  };

  // 3. Lead Source Performance
  const sourceMap = {};
  for (const l of leads) {
    const src = l.source || 'WEBSITE';
    if (!sourceMap[src]) sourceMap[src] = { source: src, leads: 0, converted: 0 };
    sourceMap[src].leads += 1;
    if (l.status === 'CONVERTED') sourceMap[src].converted += 1;
  }
  const leadSources = Object.values(sourceMap).map((s) => ({
    ...s,
    conversionRate: s.leads > 0 ? `${((s.converted / s.leads) * 100).toFixed(1)}%` : '0%',
  }));

  // 4. Average Turnaround Hours (for completed jobs with inspectionDate & qaApprovedAt/reportGeneratedAt)
  const turnaroundDurations = [];
  for (const j of completedJobs) {
    const startRef = j.inspectionDate || j.createdAt;
    const endRef = j.qaApprovedAt || j.reportGeneratedAt || j.updatedAt;
    if (startRef && endRef) {
      const hrs = Math.max(0, (new Date(endRef) - new Date(startRef)) / (1000 * 60 * 60));
      turnaroundDurations.push(hrs);
    }
  }
  const avgTurnaroundHours =
    turnaroundDurations.length > 0
      ? Number((turnaroundDurations.reduce((a, b) => a + b, 0) / turnaroundDurations.length).toFixed(1))
      : null;

  // 5. Surveyor Performance & Workload
  const surveyorPerformance = surveyors.map((s) => {
    const sJobs = jobs.filter((j) => j.surveyorId === s.id);
    const sCompleted = sJobs.filter((j) => j.stage === 'COMPLETE' && !j.cancelled);
    const sActive = sJobs.filter((j) => !j.cancelled && ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW'].includes(j.stage));
    const sVersions = reportVersions.filter((rv) => rv.submittedById === s.id);
    const sRejected = sVersions.filter((rv) => rv.status === 'QA_REJECTED').length;

    let overdueCount = 0;
    for (const j of sActive) {
      if (j.inspectionDate) {
        const deadline = new Date(new Date(j.inspectionDate).getTime() + (j.estimatedTurnaroundDays || 5) * 86400000);
        if (Date.now() > deadline.getTime()) overdueCount++;
      }
    }

    return {
      surveyorId: s.id,
      name: s.name,
      activeJobs: sActive.length,
      maxLoad: s.surveyorProfile?.maxLoad ?? 10,
      completedJobs: sCompleted.length,
      overdueCount,
      qaSubmissions: sVersions.length,
      qaRejections: sRejected,
      qaRejectionRate: sVersions.length > 0 ? `${((sRejected / sVersions.length) * 100).toFixed(1)}%` : '0%',
    };
  });

  // 6. Complaints by Status & Category
  const complaintsByStatus = {};
  const complaintsByCategory = {};
  for (const c of complaints) {
    complaintsByStatus[c.status] = (complaintsByStatus[c.status] || 0) + 1;
    complaintsByCategory[c.category] = (complaintsByCategory[c.category] || 0) + 1;
  }

  const summary = {
    totalRevenue: Number(totalPaidDec.toFixed(2)),
    totalRevenueFormatted: totalPaidDec.toFixed(2),
    outstandingCount,
    outstandingAmount: outstandingDec.toFixed(2),
    activeJobs: jobs.filter((j) => j.stage !== 'COMPLETE' && !j.cancelled).length,
    completedReports: completedJobs.length,
    pendingQaReview: jobs.filter((j) => ['DRAFTING', 'QA_REVIEW'].includes(j.stage) && !j.qaApprovedAt).length,
    pendingQuotes: pendingQuotesCount,
    totalJobs: jobs.length,
    unreadMessages,
    dueFollowUpsCount,
    avgTurnaroundHours,
    conversionFunnel,
    revenueByService,
    revenueByMonth,
    leadSources,
    surveyorPerformance,
    complaintsSummary: {
      total: complaints.length,
      byStatus: complaintsByStatus,
      byCategory: complaintsByCategory,
    },
  };
  analyticsCache.set(cacheKey, { data: summary, expiresAt: Date.now() + ANALYTICS_CACHE_TTL_MS });
  return summary;
}

export function buildCsv(headers, rows) {
  const esc = (v) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n');
}
