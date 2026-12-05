import { prisma } from '../config/db.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { getAnalyticsSummary } from '../services/analyticsService.js';
import { DASHBOARD_COUNTER_WHERE } from '../utils/dashboardDefinitions.js';
import { getDashboardHistory, getSentLog } from '../services/dashboardHistoryService.js';

/**
 * Superadmin Menu 1: Dashboard
 * KPI Stats, 6 SurveyBooker Action Buckets, Activity feeds, and Charts
 */
export const getDashboardStats = async (req, res, next) => {
  try {
    const summary = await getAnalyticsSummary();

    return ApiResponse.success(res, {
      totalRevenue: summary.totalRevenue,
      activeJobs: summary.activeJobs,
      pendingQuotes: summary.pendingQuotes,
      conversionRate: summary.conversionFunnel.conversionRate,
      unreadMessages: summary.unreadMessages,
      dueFollowUpsCount: summary.dueFollowUpsCount,
      completedReports: summary.completedReports,
      outstandingAmount: summary.outstandingAmount,
    });
  } catch (error) {
    next(error);
  }
};

export const getActionBuckets = async (req, res, next) => {
  try {
    // Ready to book definition: invoice PAID + terms signed + not yet booked/completed
    const readyToBookCondition = {
      stage: { in: ['PAID', 'QUOTE_ACCEPTED', 'TERMS_SIGNED'] },
      terms: { some: { signed: true } },
      invoices: { some: { status: 'PAID' } },
    };

    const [quotesToSubmit, jobsToBookCount, jobsToBookList, reportsToUpload, termsToSign, paymentsToCollect, completed] =
      await Promise.all([
        prisma.lead.count({ where: { status: { in: ['NEW', 'CONTACTED'] } } }),
        prisma.job.count({ where: readyToBookCondition }),
        prisma.job.findMany({
          where: readyToBookCondition,
          include: {
            surveyor: { select: { id: true, name: true, email: true, phone: true } },
            company: { select: { id: true, name: true, branchName: true, keyCollectionProtocol: true } },
            quotes: true,
            terms: true,
            invoices: true,
          },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.job.count({ where: { stage: { in: ['INSPECTED', 'DRAFTING'] } } }),
        prisma.term.count({ where: { signed: false } }),
        prisma.invoice.count({ where: { status: 'PENDING' } }),
        prisma.job.count({ where: { stage: 'COMPLETE' } }),
      ]);

    return ApiResponse.success(res, {
      buckets: [
        { id: 'quotes_to_submit', label: 'Quotes to Submit', count: quotesToSubmit, stage: 'QUOTE_ISSUED' },
        { id: 'jobs_to_book', label: 'Jobs to Book', count: jobsToBookCount, stage: 'READY_TO_BOOK' },
        { id: 'reports_to_upload', label: 'Reports to Upload', count: reportsToUpload, stage: 'DRAFTING' },
        { id: 'terms_to_sign', label: 'Terms to Sign', count: termsToSign },
        { id: 'payments_to_collect', label: 'Payments to Collect', count: paymentsToCollect },
        { id: 'completed', label: 'Completed Inspections', count: completed, stage: 'COMPLETE' },
      ],
      jobsToBook: jobsToBookList,
    });
  } catch (error) {
    next(error);
  }
};

export const getRecentActivity = async (req, res, next) => {
  try {
    const [recentJobs, recentLeads, recentAuditLogs] = await Promise.all([
      prisma.job.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: { surveyor: { select: { name: true } } },
      }),
      prisma.lead.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.auditLog.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        include: { user: { select: { name: true, role: true } } },
      }),
    ]);

    return ApiResponse.success(res, { recentJobs, recentLeads, recentAuditLogs });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/dashboard/summary
 * Returns the 6 canonical SurveyBooker-style counters + 5 tile counts + lastUpdated timestamp.
 */
let dashboardSummaryCache = { data: null, ts: 0 };
const DASHBOARD_SUMMARY_TTL_MS = 45000;

export const getDashboardSummary = async (req, res, next) => {
  try {
    const bypassCache = String(req.query?.refresh) === 'true' || req.query?.refresh === '1';
    const now = Date.now();
    if (!bypassCache && dashboardSummaryCache.data && now - dashboardSummaryCache.ts < DASHBOARD_SUMMARY_TTL_MS) {
      return ApiResponse.success(res, dashboardSummaryCache.data);
    }

    const [
      quotesToSubmit,
      termsToSend,
      appointmentsToBook,
      appointmentsToConfirm,
      reportsToSubmit,
      quotesCount,
      jobsCount,
      contactsCount,
      propertiesCount,
      companiesCount,
    ] = await Promise.all([
      prisma.lead.count({ where: DASHBOARD_COUNTER_WHERE['quotes-to-submit'].where }),
      prisma.job.count({ where: DASHBOARD_COUNTER_WHERE['terms-to-send'].where }),
      prisma.job.count({ where: DASHBOARD_COUNTER_WHERE['appointments-to-book'].where }),
      prisma.job.count({ where: DASHBOARD_COUNTER_WHERE['appointments-to-confirm'].where }),
      prisma.job.count({ where: DASHBOARD_COUNTER_WHERE['reports-to-submit'].where }),
      prisma.lead.count(),
      prisma.job.count({ where: { cancelled: false, stage: { notIn: ['ENQUIRY', 'QUOTE_ISSUED'] } } }),
      prisma.contact.count(),
      prisma.property.count(),
      prisma.company.count({ where: { status: 'ACTIVE' } }),
    ]);

    const summaryPayload = {
      lastUpdated: new Date().toISOString(),
      counters: [
        {
          id: 'quotes-to-submit',
          label: 'Quotes to submit',
          count: quotesToSubmit,
          color: 'amber',
          route: '/admin/leads?filter=quotes-to-submit',
        },
        {
          id: 'terms-to-send',
          label: 'Terms to send',
          count: termsToSend,
          color: 'indigo',
          route: '/admin/jobs?filter=terms-to-send',
        },
        {
          id: 'appointments-to-book',
          label: 'Appointments to book',
          count: appointmentsToBook,
          color: 'sky',
          route: '/admin/jobs?filter=appointments-to-book',
        },
        {
          id: 'appointments-to-confirm',
          label: 'Appointments to confirm',
          count: appointmentsToConfirm,
          color: 'violet',
          route: '/admin/jobs?filter=appointments-to-confirm',
        },
        {
          id: 'reports-to-submit',
          label: 'Reports to submit',
          count: reportsToSubmit,
          color: 'emerald',
          route: '/admin/jobs?filter=reports-to-submit',
        },
      ],
      tiles: [
        { id: 'quotes', label: 'ALL LEADS', count: quotesCount, route: '/admin/leads' },
        { id: 'jobs', label: 'Jobs', count: jobsCount, route: '/admin/jobs' },
        { id: 'contacts', label: 'Contacts', count: contactsCount, route: '/admin/contacts' },
        { id: 'properties', label: 'Properties', count: propertiesCount, route: '/admin/properties' },
        { id: 'companies', label: 'Companies', count: companiesCount, route: '/admin/companies' },
      ],
    };

    dashboardSummaryCache = { data: summaryPayload, ts: Date.now() };
    return ApiResponse.success(res, summaryPayload);
  } catch (error) {
    return next(error);
  }
};

export const getDashboardHistoryHandler = async (req, res, next) => {
  try {
    const { range, from, to, includeHistorical, includeTestDuplicates, refresh } = req.query || {};
    const data = await getDashboardHistory({
      range: range || '30d',
      from,
      to,
      includeHistorical: String(includeHistorical) === 'true' || includeHistorical === '1',
      includeTestDuplicates: String(includeTestDuplicates) === 'true' || includeTestDuplicates === '1',
      bypassCache: String(refresh) === 'true' || refresh === '1',
      user: req.user,
    });
    return ApiResponse.success(res, data);
  } catch (error) {
    return next(error);
  }
};

export const getDashboardSentLogHandler = async (req, res, next) => {
  try {
    const { range, from, to, type, status, search, page, pageSize } = req.query || {};
    const data = await getSentLog({ range: range || '30d', from, to, type, status, search, page, pageSize });
    return ApiResponse.success(res, data);
  } catch (error) {
    return next(error);
  }
};

const csvEscape = (v) => {
  const s = String(v ?? '');
  return `"${s.replace(/"/g, '""')}"`;
};

export const exportDashboardSentLogCsvHandler = async (req, res, next) => {
  try {
    const { range, from, to, type, status, search } = req.query || {};
    const data = await getSentLog({ range: range || '30d', from, to, type, status, search, page: 1, pageSize: 5000 });

    await prisma.auditLog.create({
      data: {
        action: 'DASHBOARD_SENT_LOG_EXPORTED',
        userId: req.user?.id || null,
        details: JSON.stringify({ range: range || '30d', from: from || null, to: to || null, type: type || '', status: status || '', count: data.items.length }),
      },
    }).catch(() => {});

    const header = ['Date (Europe/London)', 'Type', 'Customer', 'Recipient Email', 'Property/Address', 'Reference', 'Sent By', 'Status'];
    const lines = [
      header.map(csvEscape).join(','),
      ...data.items.map((row) => {
        const dt = row.sentAt
          ? new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Europe/London',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            }).format(new Date(row.sentAt))
          : 'Unknown';
        return [dt, row.type, row.customer, row.recipientEmail, row.propertyAddress, row.reference, row.sentBy, row.status]
          .map(csvEscape)
          .join(',');
      }),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="njs-sent-log.csv"');
    return res.status(200).send(lines.join('\n'));
  } catch (error) {
    return next(error);
  }
};

