import fs from 'fs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendReportReadyEmail } from '../services/emailService.js';
import {
  buildDocumentDownloadUrl,
  resolveStoragePath,
  sanitizeDownloadFilename,
  toRelativeStoragePath,
  validateUploadedMagicBytes,
} from '../utils/fileStorage.js';
import { getAnalyticsSummary } from '../services/analyticsService.js';
import { scheduleReviewInvitation } from '../services/trustpilotService.js';
import { logActivity } from '../services/activityService.js';
import { formatLondonDate, getLondonTodayRange } from '../utils/londonTime.js';

async function resolveReportPdfAttachment(job, docOverride = null) {
  try {
    let doc = docOverride;
    if (!doc && job?.reportPdfUrl) {
      const m = String(job.reportPdfUrl).match(/\/documents\/(\d+)\/download/);
      if (m) {
        doc = await prisma.document.findUnique({ where: { id: parseInt(m[1], 10) } });
      }
    }
    if (!doc && job?.id) {
      doc = await prisma.document.findFirst({
        where: { jobId: job.id, type: { in: ['REPORT_FINAL', 'REPORT_DRAFT'] } },
        orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      });
    }
    if (!doc?.storagePath) return [];
    const absPath = resolveStoragePath(doc.storagePath);
    if (!absPath || !fs.existsSync(absPath)) return [];
    const filename = sanitizeDownloadFilename(doc.originalName || `${job.reference || 'NJS'}-Survey-Report.pdf`);
    return [{ filename, content: fs.readFileSync(absPath) }];
  } catch (err) {
    console.warn('[resolveReportPdfAttachment] Failed to read report PDF for attachment:', err.message);
    return [];
  }
}

/**
 * Superadmin Menu 10: Reports & Analytics (RICS Final Reports, QA Audit, Metrics)
 */
export const getReportsAndAnalytics = async (req, res, next) => {
  try {
    const { status, surveyorId, search } = req.query;

    const where = {
      stage: { in: ['INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'] },
    };

    if (status && String(status).toUpperCase() !== 'ALL') {
      const sUpper = String(status).trim().toUpperCase();
      if (['INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'].includes(sUpper)) {
        where.stage = sUpper;
      } else if (sUpper.includes('PUBLISHED') || sUpper.includes('DELIVERED') || sUpper.includes('SENT')) {
        where.stage = 'COMPLETE';
      } else if (sUpper.includes('QA') || sUpper.includes('REVIEW')) {
        where.stage = 'QA_REVIEW';
      } else if (sUpper.includes('DRAFT')) {
        where.stage = 'DRAFTING';
      }
    }
    if (surveyorId) where.surveyorId = parseInt(surveyorId);
    if (search) {
      where.OR = [
        { reference: { contains: search } },
        { clientName: { contains: search } },
        { propertyAddress: { contains: search } },
      ];
    }

    const rawReports = await prisma.job.findMany({
      where,
      select: {
        id: true,
        reference: true,
        serviceType: true,
        propertyAddress: true,
        postcode: true,
        clientName: true,
        clientEmail: true,
        stage: true,
        inspectionDate: true,
        reportPdfUrl: true,
        reportGeneratedAt: true,
        qaApprovedBy: true,
        qaApprovedAt: true,
        surveyor: {
          select: { id: true, name: true, surveyorProfile: true },
        },
        reportVersions: {
          orderBy: { version: 'desc' },
          select: {
            id: true,
            version: true,
            status: true,
            reviewNotes: true,
            submittedAt: true,
            reviewedAt: true,
            releasedAt: true,
            document: { select: { id: true, originalName: true, size: true } },
            submittedBy: { select: { id: true, name: true } },
            reviewedBy: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    const reports = rawReports.map((r) => {
      const isInvoiceMismatch = /njs_vat_invoice|vat_invoice|inv-\d+/i.test(String(r.reportPdfUrl || ''));
      return {
        ...r,
        needsAttention: isInvoiceMismatch,
        attentionReason: isInvoiceMismatch
          ? 'reportPdfUrl points to a VAT invoice file instead of a survey report'
          : null,
      };
    });

    return ApiResponse.success(res, { reports, total: reports.length });
  } catch (error) {
    next(error);
  }
};

export const getReportsMetrics = async (req, res, next) => {
  try {
    const { from, to } = req.query || {};
    const summary = await getAnalyticsSummary({ from, to });

    const breakdown = summary.revenueByService.map((r) => ({
      discipline: r.service,
      jobs: summary.totalJobs,
      amount: `£${Number(r.total).toLocaleString()}`,
      percentage: Math.round(r.percentage),
    }));

    return ApiResponse.success(res, {
      completedReports: summary.completedReports,
      settledRevenue: `£${summary.totalRevenue.toLocaleString()}`,
      totalPaidRaw: summary.totalRevenue,
      totalRevenue: summary.totalRevenue,
      turnaroundTime: summary.avgTurnaroundHours !== null ? `${summary.avgTurnaroundHours} Hours` : '—',
      conversionRate: summary.conversionFunnel.conversionRate,
      pendingQaReview: summary.pendingQaReview,
      breakdown,
      totalJobs: summary.totalJobs,
      summary,
    });
  } catch (error) {
    next(error);
  }
};

export const approveQaReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { versionId, releaseNow = true } = req.body || {};
    const jobId = parseInt(id, 10);

    const existing = await prisma.job.findFirst({
      where: {
        OR: [
          ...(!isNaN(jobId) ? [{ id: jobId }] : []),
          { reference: String(id) },
        ],
      },
    });
    if (!existing) {
      throw ApiError.notFound(`Job #${id} not found`);
    }

    // Resolve target ReportVersion (specific versionId or latest SUBMITTED/DRAFT/QA_APPROVED)
    let targetVersion = null;
    if (versionId) {
      targetVersion = await prisma.reportVersion.findFirst({
        where: { id: parseInt(versionId, 10), jobId: existing.id },
      });
    } else {
      targetVersion = await prisma.reportVersion.findFirst({
        where: {
          jobId: existing.id,
          status: { in: ['SUBMITTED', 'QA_APPROVED', 'DRAFT'] },
        },
        orderBy: { version: 'desc' },
      });
    }

    let promotedReportUrl = existing.reportPdfUrl;
    const now = new Date();

    if (targetVersion) {
      if (releaseNow) {
        // Hide any previous report documents on this job so only the newly released version is visible
        const allReportVersions = await prisma.reportVersion.findMany({
          where: { jobId: existing.id },
          select: { documentId: true },
        });
        const allDocIds = allReportVersions.map((rv) => rv.documentId).filter(Boolean);
        if (allDocIds.length > 0) {
          await prisma.document.updateMany({
            where: { id: { in: allDocIds } },
            data: { visibleToCustomer: false },
          });
        }
        await prisma.document.update({
          where: { id: targetVersion.documentId },
          data: { type: 'REPORT_FINAL', visibleToCustomer: true },
        });
        await prisma.reportVersion.update({
          where: { id: targetVersion.id },
          data: {
            status: 'RELEASED',
            reviewedById: req.user.id,
            reviewedAt: now,
            releasedAt: now,
          },
        });
        promotedReportUrl = buildDocumentDownloadUrl(targetVersion.documentId);
      } else {
        await prisma.reportVersion.update({
          where: { id: targetVersion.id },
          data: {
            status: 'QA_APPROVED',
            reviewedById: req.user.id,
            reviewedAt: now,
          },
        });
        const jobOnlyApproved = await prisma.job.update({
          where: { id: existing.id },
          data: {
            qaApprovedBy: req.user.name,
            qaApprovedAt: now,
          },
        });
        await prisma.auditLog.create({
          data: {
            jobId: existing.id,
            userId: req.user.id,
            action: 'REPORT_QA_APPROVED',
            details: `Report v${targetVersion.version} approved by ${req.user.name} (awaiting explicit release).`,
          },
        });
        return ApiResponse.success(
          res,
          { job: jobOnlyApproved, versionId: targetVersion.id, released: false },
          'Report version QA approved; ready for release to customer'
        );
      }
    } else {
      // Fallback for legacy Document without ReportVersion row
      let latestReportDoc = await prisma.document.findFirst({
        where: {
          jobId: existing.id,
          type: { in: ['REPORT_FINAL', 'REPORT_DRAFT'] },
        },
        orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      });
      if (!latestReportDoc && existing.reportPdfUrl) {
        const docMatch = String(existing.reportPdfUrl).match(/\/documents\/(\d+)\/download/);
        if (docMatch?.[1]) {
          const urlDocId = parseInt(docMatch[1], 10);
          if (!Number.isNaN(urlDocId)) {
            latestReportDoc = await prisma.document.findFirst({
              where: {
                id: urlDocId,
                OR: [{ jobId: existing.id }, { jobId: null }],
              },
            });
          }
        }
      }
      if (latestReportDoc) {
        await prisma.document.update({
          where: { id: latestReportDoc.id },
          data: {
            jobId: existing.id,
            type: 'REPORT_FINAL',
            visibleToCustomer: true,
          },
        });
        promotedReportUrl = buildDocumentDownloadUrl(latestReportDoc.id);
      }
    }

    // Dispatch Official Final Report Ready Email BEFORE transitioning to Stage 6 (COMPLETE)
    let emailSent = false;
    let emailError = null;
    const jobForEmail = {
      ...existing,
      ...(promotedReportUrl ? { reportPdfUrl: promotedReportUrl } : {}),
    };
    const pdfAttachments = await resolveReportPdfAttachment(jobForEmail);
    try {
      if (existing.clientEmail && existing.clientEmail.includes('@')) {
        const emailRes = await sendReportReadyEmail({
          to: existing.clientEmail,
          clientName: existing.clientName || 'Valued Client',
          jobRef: existing.reference,
          propertyAddress: existing.propertyAddress || 'Subject Property',
          surveyType: existing.serviceType || 'RICS Level 2 Home Survey',
          reportPdfUrl: jobForEmail.reportPdfUrl,
          attachments: pdfAttachments,
          jobId: existing.id,
          leadId: existing.leadId,
        });
        emailSent = Boolean(emailRes?.success);
        emailError = emailRes?.error || null;
      }
    } catch (emailErr) {
      emailSent = false;
      emailError = emailErr?.message || 'Report email dispatch failed';
    }

    const finalStage = emailSent ? 'COMPLETE' : existing.stage === 'COMPLETE' ? 'COMPLETE' : 'QA_REVIEW';
    const job = await prisma.job.update({
      where: { id: existing.id },
      data: {
        qaApprovedBy: req.user.name,
        qaApprovedAt: now,
        reportGeneratedAt: existing.reportGeneratedAt || now,
        stage: finalStage,
        ...(promotedReportUrl ? { reportPdfUrl: promotedReportUrl } : {}),
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'REPORT_QA_APPROVED',
        details: emailSent
          ? `RICS Report approved by ${req.user.name} and released to customer.`
          : `RICS Report approved by ${req.user.name}, awaiting email delivery before Stage 6.`,
      },
    });

    if (emailSent) {
      await logActivity({
        jobId: job.id,
        leadId: job.leadId,
        actorType: 'ADMIN',
        actorId: req.user.id,
        type: 'REPORT_ISSUED',
        title: 'Report Issued & Completed',
        summary: `RICS Report approved by ${req.user.name} and issued to client.`,
      }).catch((err) => console.error('[approveQaReport logActivity] error:', err.message));
    }

    try {
      let targetCustomerId = job.clientId || null;
      if (job.clientEmail && job.clientEmail.includes('@')) {
        const targetUser = await prisma.user.findFirst({
          where: { email: job.clientEmail.toLowerCase().trim() },
          select: { id: true },
        });
        if (targetUser) targetCustomerId = targetUser.id;
      }

      if (targetCustomerId) {
        await prisma.notification.create({
          data: {
            userId: targetCustomerId,
            role: 'CUSTOMER',
            title: '🎉 RICS Survey Report Ready',
            desc: `Your accredited RICS survey report for ${job.propertyAddress} has passed QA review and is ready for download.`,
            type: 'report',
            link: '/customer/my-reports',
          },
        });
      }

      await prisma.notification.create({
        data: {
          role: 'ADMIN',
          title: `Report QA Approved - ${job.reference}`,
          desc: `Survey report for ${job.propertyAddress} approved and published to client portal.`,
          type: 'report',
          link: '/admin/reports-and-analytics',
        },
      });
    } catch (emailErr) {
      console.error('[sendReportReadyEmail QA] error:', emailErr.message);
      emailError = emailErr.message;
    }

    try {
      await scheduleReviewInvitation(job);
    } catch (tpErr) {
      console.error('[scheduleReviewInvitation] error:', tpErr.message);
    }

    return ApiResponse.success(res, { job, emailSent, emailError }, 'RICS report passed QA audit and released to customer');
  } catch (error) {
    next(error);
  }
};

export const uploadReportUrl = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reportPdfUrl } = req.body;
    const jobId = parseInt(id);

    if (!reportPdfUrl) {
      throw ApiError.badRequest('Report PDF download URL is required');
    }

    const job = await prisma.job.update({
      where: { id: jobId },
      data: {
        reportPdfUrl,
        reportGeneratedAt: new Date(),
        stage: 'QA_REVIEW',
      },
    });

    return ApiResponse.success(res, { job }, 'Report PDF attached for QA review');
  } catch (error) {
    next(error);
  }
};

export const releaseQaReport = async (req, res, next) => {
  req.body = { ...(req.body || {}), releaseNow: true };
  return approveQaReport(req, res, next);
};

export const uploadAndSendReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const parsedId = parseInt(id, 10);

    const existing = await prisma.job.findFirst({
      where: {
        OR: [
          ...(!isNaN(parsedId) ? [{ id: parsedId }] : []),
          { reference: String(id) },
        ],
      },
    });
    if (!existing) {
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      throw ApiError.notFound('Survey job not found');
    }

    let docRecord = null;
    let reportPdfUrl = req.body?.reportPdfUrl || existing.reportPdfUrl || null;

    if (req.file) {
      const verifiedMime = validateUploadedMagicBytes(req.file.path, ['application/pdf']);
      const existingCount = await prisma.document.count({
        where: { jobId: existing.id, type: 'REPORT_FINAL' },
      });
      docRecord = await prisma.document.create({
        data: {
          jobId: existing.id,
          type: 'REPORT_FINAL',
          storagePath: toRelativeStoragePath(req.file.path),
          originalName: req.file.originalname,
          mime: verifiedMime,
          size: req.file.size,
          uploadedById: req.user.id,
          visibleToCustomer: true,
          version: existingCount + 1,
        },
      });
      reportPdfUrl = buildDocumentDownloadUrl(docRecord.id);
    } else {
      const latestDoc = await prisma.document.findFirst({
        where: { jobId: existing.id, type: { in: ['REPORT_FINAL', 'REPORT_DRAFT'] } },
        orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      });
      if (latestDoc) {
        docRecord = latestDoc;
        if (!latestDoc.visibleToCustomer || latestDoc.type !== 'REPORT_FINAL') {
          await prisma.document.update({
            where: { id: latestDoc.id },
            data: { visibleToCustomer: true, type: 'REPORT_FINAL' },
          });
        }
        if (!reportPdfUrl) {
          reportPdfUrl = buildDocumentDownloadUrl(latestDoc.id);
        }
      }
    }

    if (!reportPdfUrl) {
      throw ApiError.badRequest('Please upload a PDF report file before sending to the client.');
    }

    const now = new Date();
    const job = await prisma.job.update({
      where: { id: existing.id },
      data: {
        reportPdfUrl,
        reportGeneratedAt: existing.reportGeneratedAt || now,
        qaApprovedAt: now,
        qaApprovedBy: req.user.name || req.user.email,
        stage: 'COMPLETE',
      },
    });

    if (docRecord) {
      const existingRv = await prisma.reportVersion.findFirst({
        where: { jobId: existing.id, documentId: docRecord.id },
        orderBy: { version: 'desc' },
      });
      if (existingRv) {
        await prisma.reportVersion.update({
          where: { id: existingRv.id },
          data: {
            status: 'RELEASED',
            reviewedById: req.user.id,
            reviewedAt: existingRv.reviewedAt || now,
            releasedAt: now,
          },
        });
      } else {
        const latestRv = await prisma.reportVersion.findFirst({
          where: { jobId: existing.id },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const nextVersion = (latestRv?.version || 0) + 1;
        await prisma.reportVersion.create({
          data: {
            jobId: existing.id,
            version: nextVersion,
            documentId: docRecord.id,
            status: 'RELEASED',
            submittedById: existing.surveyorId || req.user.id,
            reviewedById: req.user.id,
            reviewedAt: now,
            releasedAt: now,
          },
        });
      }
    }

    const pdfAttachments = await resolveReportPdfAttachment(job, docRecord);
    let emailSent = false;
    let emailError = null;

    try {
      if (job.clientEmail && job.clientEmail.includes('@')) {
        const emailRes = await sendReportReadyEmail({
          to: job.clientEmail,
          clientName: job.clientName || 'Valued Client',
          jobRef: job.reference,
          propertyAddress: job.propertyAddress || 'Subject Property',
          surveyType: job.serviceType || 'RICS Level 2 Home Survey',
          reportPdfUrl: job.reportPdfUrl,
          attachments: pdfAttachments,
          jobId: job.id,
          leadId: job.leadId,
        });
        emailSent = Boolean(emailRes?.success);
        emailError = emailRes?.error || null;
      }
    } catch (emailErr) {
      emailSent = false;
      emailError = emailErr?.message || 'Report email dispatch failed';
    }

    if (!emailSent && job.stage === 'COMPLETE') {
      await prisma.job
        .update({ where: { id: job.id }, data: { stage: 'QA_REVIEW' } })
        .catch(() => {});
      job.stage = 'QA_REVIEW';
    }

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'REPORT_UPLOADED_AND_SENT',
        details: emailSent
          ? `Report PDF uploaded and dispatched to client by ${req.user.name} (${reportPdfUrl}).`
          : `Report PDF uploaded by ${req.user.name}, awaiting email delivery before Stage 6.`,
      },
    });

    if (emailSent) {
      await logActivity({
        jobId: job.id,
        leadId: job.leadId,
        actorType: 'ADMIN',
        actorId: req.user.id,
        type: 'REPORT_ISSUED',
        title: 'Report Issued & Completed',
        summary: `Report PDF uploaded and emailed to ${job.clientEmail || 'client'} by ${req.user.name}.`,
      }).catch((err) => console.error('[uploadAndSendReport logActivity] error:', err.message));
    }

    try {
      let targetCustomerId = job.clientId || null;
      if (!targetCustomerId && job.clientEmail && job.clientEmail.includes('@')) {
        const targetUser = await prisma.user.findFirst({
          where: { email: job.clientEmail.toLowerCase().trim() },
          select: { id: true },
        });
        if (targetUser) targetCustomerId = targetUser.id;
      }
      if (targetCustomerId) {
        await prisma.notification.create({
          data: {
            userId: targetCustomerId,
            role: 'CUSTOMER',
            title: '🎉 RICS Survey Report Ready',
            desc: `Your accredited RICS survey report for ${job.propertyAddress} is ready and attached to your email.`,
            type: 'report',
            link: '/customer/my-reports',
          },
        });
      }
    } catch (emailErr) {
      console.error('[uploadAndSendReport] email/notification error:', emailErr.message);
      emailError = emailErr.message;
    }

    try {
      await scheduleReviewInvitation(job);
    } catch (tpErr) {
      console.error('[uploadAndSendReport scheduleReviewInvitation] error:', tpErr.message);
    }

    return ApiResponse.success(
      res,
      {
        job,
        documentId: docRecord?.id || null,
        reportPdfUrl,
        pdfAttached: pdfAttachments.length > 0,
        emailSent,
        emailError,
      },
      emailSent
        ? `Report PDF uploaded and emailed to ${job.clientEmail}`
        : `Report PDF saved (${emailError || 'email pending'})`
    );
  } catch (error) {
    next(error);
  }
};

export const rejectQaReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { notes, versionId } = req.body || {};
    const jobId = parseInt(id, 10);

    const existing = await prisma.job.findFirst({
      where: {
        OR: [
          ...(!isNaN(jobId) ? [{ id: jobId }] : []),
          { reference: String(id) },
        ],
      },
    });
    if (!existing) {
      throw ApiError.notFound(`Job #${id} not found`);
    }

    const targetVersion = versionId
      ? await prisma.reportVersion.findFirst({
          where: { id: parseInt(versionId, 10), jobId: existing.id },
        })
      : await prisma.reportVersion.findFirst({
          where: {
            jobId: existing.id,
            status: { in: ['SUBMITTED', 'QA_APPROVED', 'DRAFT'] },
          },
          orderBy: { version: 'desc' },
        });

    if (targetVersion) {
      await prisma.reportVersion.update({
        where: { id: targetVersion.id },
        data: {
          status: 'QA_REJECTED',
          reviewedById: req.user.id,
          reviewedAt: new Date(),
          reviewNotes: notes || 'Revisions required on defect analysis',
        },
      });
      await prisma.document.update({
        where: { id: targetVersion.documentId },
        data: { visibleToCustomer: false },
      });
    }

    const job = await prisma.job.update({
      where: { id: existing.id },
      data: {
        stage: 'DRAFTING',
        qaApprovedAt: null,
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'REPORT_QA_REJECTED',
        details: `QA Revision requested by Admin: ${notes || 'Revisions required on defect analysis'}`,
      },
    });

    if (job.surveyorId) {
      try {
        await prisma.notification.create({
          data: {
            userId: job.surveyorId,
            role: 'SURVEYOR',
            title: `QA Revision Requested - ${job.reference}`,
            desc: `Admin requested revisions: ${notes || 'Please review defect observations.'}`,
            type: 'REPORT',
            link: '/surveyor/upload-reports',
          },
        });
      } catch (notifErr) {
        console.error('[reportsAndAnalyticsController] Failed to dispatch surveyor QA notification:', notifErr.message);
      }
    }

    return ApiResponse.success(res, { job }, 'Report returned to surveyor for revision');
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/admin/reports/due?filter=today|overdue|all
 * Admin-only: list reports due & outstanding with UK-timezone dueToday / overdue / upcoming classification.
 */
export const getDueReports = async (req, res, next) => {
  try {
    const filter = String(req.query.filter || 'all').toLowerCase().trim();
    const { todayStr } = getLondonTodayRange();

    const jobs = await prisma.job.findMany({
      where: {
        cancelled: false,
        isHistorical: false,
        stage: { in: ['INSPECTED', 'DRAFTING', 'QA_REVIEW'] },
        reportDueDate: { not: null },
      },
      include: {
        surveyor: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ reportDueDate: 'asc' }, { id: 'asc' }],
    });

    const mapped = jobs.map((j) => {
      const reportDueDateYmd = formatLondonDate(j.reportDueDate);
      const dueStatus =
        reportDueDateYmd === todayStr
          ? 'DUE_TODAY'
          : reportDueDateYmd < todayStr
          ? 'OVERDUE'
          : 'UPCOMING';
      return {
        id: j.id,
        reference: j.reference,
        stage: j.stage,
        serviceType: j.serviceType,
        propertyAddress: j.propertyAddress,
        postcode: j.postcode,
        clientName: j.clientName,
        inspectionDate: j.inspectionDate,
        reportDueDate: j.reportDueDate,
        reportDueDateYmd,
        dueStatus,
        surveyorId: j.surveyorId,
        surveyorName: j.surveyor?.name || 'Unassigned',
        surveyorEmail: j.surveyor?.email || null,
      };
    });

    const counts = {
      dueToday: mapped.filter((r) => r.dueStatus === 'DUE_TODAY').length,
      overdue: mapped.filter((r) => r.dueStatus === 'OVERDUE').length,
      upcoming: mapped.filter((r) => r.dueStatus === 'UPCOMING').length,
      total: mapped.length,
    };

    const filtered =
      filter === 'today'
        ? mapped.filter((r) => r.dueStatus === 'DUE_TODAY')
        : filter === 'overdue'
        ? mapped.filter((r) => r.dueStatus === 'OVERDUE')
        : mapped;

    return ApiResponse.success(res, { reports: filtered, counts, todayStr });
  } catch (error) {
    next(error);
  }
};

