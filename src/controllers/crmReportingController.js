import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { getAnalyticsSummary, buildCsv } from '../services/analyticsService.js';
import { sendDailyFollowUpDigest } from '../services/followUpService.js';

export const getCrmSummary = async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const summary = await getAnalyticsSummary({ from, to });
    return ApiResponse.success(res, summary);
  } catch (error) {
    next(error);
  }
};

export const exportCrmReportCsv = async (req, res, next) => {
  try {
    const { type = 'revenue', from, to } = req.query;
    const summary = await getAnalyticsSummary({ from, to });

    let csv = '';
    if (type === 'revenue') {
      csv = buildCsv(
        ['Service', 'Paid Revenue (£)', 'Share (%)'],
        summary.revenueByService.map((r) => [r.service, r.total, r.percentage])
      );
    } else if (type === 'funnel') {
      const f = summary.conversionFunnel;
      csv = buildCsv(
        ['Stage', 'Count'],
        [
          ['Enquiry', f.enquiry],
          ['Quoted', f.quoted],
          ['Accepted', f.accepted],
          ['Terms Signed', f.termsSigned],
          ['Paid', f.paid],
          ['Complete', f.complete],
        ]
      );
    } else if (type === 'sources') {
      csv = buildCsv(
        ['Source', 'Leads', 'Converted', 'Conversion Rate'],
        summary.leadSources.map((s) => [s.source, s.leads, s.converted, s.conversionRate])
      );
    } else if (type === 'surveyors') {
      csv = buildCsv(
        ['Surveyor', 'Active Jobs', 'Max Load', 'Completed', 'Overdue', 'QA Submissions', 'QA Rejections', 'Rejection Rate'],
        summary.surveyorPerformance.map((s) => [
          s.name,
          s.activeJobs,
          s.maxLoad,
          s.completedJobs,
          s.overdueCount,
          s.qaSubmissions,
          s.qaRejections,
          s.qaRejectionRate,
        ])
      );
    } else if (type === 'complaints') {
      csv = buildCsv(
        ['Metric', 'Key', 'Count'],
        [
          ...Object.entries(summary.complaintsSummary.byStatus).map(([k, v]) => ['Status', k, v]),
          ...Object.entries(summary.complaintsSummary.byCategory).map(([k, v]) => ['Category', k, v]),
        ]
      );
    } else {
      throw ApiError.badRequest('Invalid export type');
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="njs-report-${type}.csv"`);
    return res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
};

export const listFollowUps = async (req, res, next) => {
  try {
    const includeDone = req.query.includeDone === 'true';
    const followUps = await prisma.followUp.findMany({
      where: includeDone ? {} : { doneAt: null },
      include: {
        lead: { select: { id: true, reference: true, clientName: true, postcode: true } },
        job: { select: { id: true, reference: true, clientName: true, postcode: true } },
        assignedTo: { select: { id: true, name: true } },
      },
      orderBy: { dueAt: 'asc' },
    });
    return ApiResponse.success(res, { followUps, total: followUps.length });
  } catch (error) {
    next(error);
  }
};

export const createFollowUp = async (req, res, next) => {
  try {
    const { leadId, jobId, dueAt, note, assignedToId } = req.body || {};
    if (!note || !String(note).trim()) {
      throw ApiError.badRequest('Follow-up note is required');
    }
    const followUp = await prisma.followUp.create({
      data: {
        leadId: leadId ? parseInt(leadId, 10) : null,
        jobId: jobId ? parseInt(jobId, 10) : null,
        dueAt: dueAt ? new Date(dueAt) : new Date(),
        note: String(note).trim(),
        assignedToId: assignedToId ? parseInt(assignedToId, 10) : req.user.id,
      },
    });
    return ApiResponse.created(res, { followUp }, 'Follow-up created');
  } catch (error) {
    next(error);
  }
};

export const completeFollowUp = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.followUp.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Follow-up not found');
    const followUp = await prisma.followUp.update({
      where: { id },
      data: { doneAt: new Date() },
    });
    return ApiResponse.success(res, { followUp }, 'Follow-up marked done');
  } catch (error) {
    next(error);
  }
};

export const triggerFollowUpDigest = async (req, res, next) => {
  try {
    const result = await sendDailyFollowUpDigest();
    return ApiResponse.success(res, result, 'Follow-up digest processed');
  } catch (error) {
    next(error);
  }
};

export const getPropertyHistory = async (req, res, next) => {
  try {
    const postcode = String(req.query.postcode || '').trim();
    const address = String(req.query.address || '').trim();
    if (!postcode && !address) {
      throw ApiError.badRequest('Provide postcode or address to look up property history');
    }

    const whereClause = {
      ...(postcode ? { postcode: { contains: postcode } } : {}),
      ...(address ? { propertyAddress: { contains: address } } : {}),
    };

    const [jobs, leads] = await Promise.all([
      prisma.job.findMany({
        where: whereClause,
        include: {
          quotes: { where: { deletedAt: null } },
          invoices: true,
          complaints: true,
          surveyor: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.lead.findMany({
        where: whereClause,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return ApiResponse.success(res, { jobs, leads, totalJobs: jobs.length, totalLeads: leads.length });
  } catch (error) {
    next(error);
  }
};
