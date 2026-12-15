import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendInspectionBookedEmail, sendReportReadyEmail, sendPostInspectionUpdateEmail, sendInspectionWentAheadEmail } from '../services/emailService.js';
import { dispatchAutomatedEventEmail } from '../services/emailAutomationService.js';
import { logActivity } from '../services/activityService.js';
import { clearHistoryCache } from '../services/dashboardHistoryService.js';
import { runBookingReminderScan } from '../services/bookingReminderJob.js';
import { runReportDueReminderScan } from '../services/reportDueReminderJob.js';
import { londonLocalToUtc, formatLondonDate } from '../utils/londonTime.js';
import { getEligibleSurveyors } from '../services/availabilityService.js';
import { generateJobReference } from '../utils/references.js';
import { toCustomerJobDTO, toSurveyorJobDTO } from '../utils/dto.js';
import { DASHBOARD_COUNTER_WHERE } from '../utils/dashboardDefinitions.js';
import {
  JOB_STAGES,
  JOB_STAGE_STEPS,
  JOB_STAGE_LABELS,
  normalizeJobStage,
  isValidTransition,
  ALLOWED_TRANSITIONS,
} from '../utils/jobStages.js';
import { checkCoolingOffWarning } from '../services/termsContractPackService.js';

const REAL_JOB_STAGES = [
  'PAID',
  'BOOKED',
  'INSPECTED',
  'DRAFTING',
  'QA_REVIEW',
  'COMPLETE',
];

/**
 * Superadmin Menu 6: Survey Jobs (6-Stage Pipeline & Key Logistics)
 */
export const getSurveyJobs = async (req, res, next) => {
  try {
    const { stage, surveyorId, search, bucket, dashboardFilter, tab, page: rawPage, limit: rawLimit } = req.query;
    const where = {};

    // Automatic role-based scoping (Surveyor gets assigned jobs, Customer gets their surveys)
    if (req.user?.role === 'SURVEYOR') {
      where.surveyorId = req.user.id;
    } else if (req.user?.role === 'CUSTOMER') {
      where.clientId = req.user.id;
    } else if (surveyorId) {
      where.surveyorId = parseInt(surveyorId);
    }

    if (dashboardFilter && DASHBOARD_COUNTER_WHERE[dashboardFilter]?.entity === 'job') {
      Object.assign(where, DASHBOARD_COUNTER_WHERE[dashboardFilter].where);
    } else if (stage === 'READY_TO_BOOK' || bucket === 'jobs_to_book' || bucket === 'jobs-to-book') {
      where.stage = { in: ['PAID', 'QUOTE_ACCEPTED'] };
      where.terms = { some: { signed: true } };
      where.invoices = { some: { status: 'PAID' } };
    } else if (stage) {
      where.stage = stage.toUpperCase();
    } else if (tab && tab !== 'All') {
      if (tab === 'Action Required') {
        where.stage = { in: ['QUOTE_ACCEPTED', 'TERMS_SIGNED', 'PAID'] };
      } else if (tab === 'Scheduled') {
        where.stage = 'BOOKED';
      } else if (tab === 'In Progress') {
        where.stage = { in: ['INSPECTED', 'DRAFTING', 'QA_REVIEW'] };
      } else if (tab === 'Completed') {
        where.stage = 'COMPLETE';
      }
    } else {
      where.stage = { in: REAL_JOB_STAGES };
    }
    if (search) {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { reference: { contains: search } },
            { clientName: { contains: search } },
            { clientEmail: { contains: search } },
            { propertyAddress: { contains: search } },
            { postcode: { contains: search } },
          ],
        },
      ];
    }

    const usePagination = rawPage !== undefined || rawLimit !== undefined;
    const page = Math.max(1, parseInt(rawPage, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(rawLimit, 10) || 25));

    const mapByRole = (rows) =>
      req.user?.role === 'CUSTOMER'
        ? rows.map(toCustomerJobDTO)
        : req.user?.role === 'SURVEYOR'
          ? rows.map(toSurveyorJobDTO)
          : rows;

    if (!usePagination) {
      const rawJobs = await prisma.job.findMany({
        where,
        include: {
          surveyor: { select: { id: true, name: true, email: true, phone: true, surveyorProfile: { select: { accreditation: true } } } },
          company: { select: { id: true, name: true, branchName: true, keyCollectionProtocol: true } },
          quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
          jobNotes: { orderBy: { createdAt: 'desc' }, take: 20, include: { author: { select: { name: true } } } },
          terms: true,
          invoices: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      const jobs = mapByRole(rawJobs);
      return ApiResponse.success(res, { jobs, total: jobs.length });
    }

    const baseScopeWhere = { stage: { in: REAL_JOB_STAGES } };
    if (req.user?.role === 'SURVEYOR') baseScopeWhere.surveyorId = req.user.id;
    else if (req.user?.role === 'CUSTOMER') baseScopeWhere.clientId = req.user.id;

    const [rawJobs, filteredTotal, stageGroups] = await Promise.all([
      prisma.job.findMany({
        where,
        include: {
          surveyor: { select: { id: true, name: true, email: true, phone: true, surveyorProfile: { select: { accreditation: true } } } },
          company: { select: { id: true, name: true, branchName: true, keyCollectionProtocol: true } },
          quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
          jobNotes: { orderBy: { createdAt: 'desc' }, take: 20, include: { author: { select: { name: true } } } },
          terms: true,
          invoices: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.job.count({ where }),
      prisma.job.groupBy({ by: ['stage'], where: baseScopeWhere, _count: { _all: true } }),
    ]);

    const stageMap = Object.fromEntries(stageGroups.map((g) => [g.stage, g._count._all]));
    const allCount = stageGroups.reduce((acc, g) => acc + g._count._all, 0);
    const counts = {
      all: allCount,
      actionRequired:
        (stageMap.QUOTE_ACCEPTED || 0) +
        (stageMap.TERMS_SIGNED || 0) +
        (stageMap.PAID || 0),
      scheduled: stageMap.BOOKED || 0,
      inProgress: (stageMap.INSPECTED || 0) + (stageMap.DRAFTING || 0) + (stageMap.QA_REVIEW || 0),
      completed: stageMap.COMPLETE || 0,
    };

    const jobs = mapByRole(rawJobs);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / limit));

    return ApiResponse.success(res, {
      jobs,
      total: filteredTotal,
      page,
      limit,
      totalPages,
      counts,
    });
  } catch (error) {
    next(error);
  }
};

export const getSurveyJobsMetrics = async (req, res, next) => {
  try {
    const [totalJobs, bookedCount, completedCount, activeCount] = await Promise.all([
      prisma.job.count(),
      prisma.job.count({ where: { stage: 'BOOKED' } }),
      prisma.job.count({ where: { stage: 'COMPLETE' } }),
      prisma.job.count({ where: { stage: { not: 'COMPLETE' } } }),
    ]);

    return ApiResponse.success(res, {
      activeInstructions: activeCount,
      scheduledInspections: bookedCount,
      completedInspections: completedCount,
      totalJobs,
    });
  } catch (error) {
    next(error);
  }
};

export const getSurveyJobById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const jobId = parseInt(id);

    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        surveyor: {
          select: { id: true, name: true, email: true, phone: true, surveyorProfile: true },
        },
        client: { select: { id: true, name: true, email: true, phone: true } },
        company: true,
        quotes: true,
        terms: true,
        invoices: true,
        callLogs: { orderBy: { callTime: 'desc' } },
        complaints: { orderBy: { createdAt: 'desc' } },
        auditTimeline: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!job) {
      throw ApiError.notFound(`Job #${id} not found`);
    }

    if (req.user?.role === 'CUSTOMER') {
      if (job.clientId !== req.user.id) {
        throw ApiError.forbidden('You can only view your own jobs');
      }
      return ApiResponse.success(res, { job: toCustomerJobDTO(job) });
    }
    if (req.user?.role === 'SURVEYOR') {
      if (job.surveyorId !== req.user.id) {
        throw ApiError.forbidden('You can only view jobs assigned to you');
      }
      return ApiResponse.success(res, { job: toSurveyorJobDTO(job) });
    }

    return ApiResponse.success(res, { job });
  } catch (error) {
    next(error);
  }
};

export const createSurveyJob = async (req, res, next) => {
  try {
    const {
      serviceType = 'RICS Level 2 Home Survey',
      propertyAddress,
      postcode,
      clientName,
      clientEmail,
      clientPhone,
      surveyorId,
      companyId,
      specialInstructions,
      keyCollectionDetails,
      stage,
    } = req.body;

    if (!propertyAddress || !postcode || !clientName || !clientEmail) {
      throw ApiError.badRequest('Property address, postcode, client name and email are required');
    }

    const cleanEmail = clientEmail.toLowerCase().trim();
    const cleanAddress = propertyAddress.trim();

    let targetStage = 'ENQUIRY';
    if (stage) {
      const s = String(stage).toUpperCase().trim();
      if (STAGE_ORDER.includes(s)) {
        targetStage = s;
      }
    } else if (req.user?.role === 'CUSTOMER') {
      targetStage = 'ENQUIRY';
    }

    // Check for duplicate pending job instruction within same client and property
    const existingJob = await prisma.job.findFirst({
      where: {
        clientEmail: cleanEmail,
        propertyAddress: cleanAddress,
        stage: { in: ['ENQUIRY', 'QUOTE_ISSUED', 'QUOTE_ACCEPTED', 'TERMS_SIGNED', 'PAID'] },
      },
    });

    if (existingJob) {
      // Update existing job rather than creating a duplicate
      const updatedJob = await prisma.job.update({
        where: { id: existingJob.id },
        data: {
          clientName: clientName.trim(),
          clientPhone: clientPhone || existingJob.clientPhone,
          serviceType: serviceType || existingJob.serviceType,
          stage: targetStage !== 'QUOTE' ? targetStage : existingJob.stage,
          postcode: postcode.toUpperCase().trim(),
          specialInstructions: specialInstructions || existingJob.specialInstructions,
          keyCollectionDetails: keyCollectionDetails || existingJob.keyCollectionDetails,
        },
      });
      return ApiResponse.success(res, { job: updatedJob }, 'Existing survey instruction updated without duplication');
    }

    // remove unused lastJob reference since generateJobReference handles it internally
    const reference = await generateJobReference();

    const job = await prisma.job.create({
      data: {
        reference,
        serviceType,
        propertyAddress,
        postcode: postcode.toUpperCase(),
        clientName,
        clientEmail: cleanEmail,
        clientPhone,
        clientId: req.user?.id ? parseInt(req.user.id) : null,
        surveyorId: surveyorId ? parseInt(surveyorId) : null,
        companyId: companyId ? parseInt(companyId) : null,
        specialInstructions,
        keyCollectionDetails,
        stage: targetStage,
      },
    });

    if (req.user?.id) {
      try {
        await prisma.auditLog.create({
          data: {
            jobId: job.id,
            userId: req.user.id,
            action: 'JOB_CREATED',
            details: `Survey job created under ref: ${reference}`,
          },
        });
      } catch (logErr) {
        console.warn('Audit log write error:', logErr.message);
      }
    }

    return ApiResponse.created(res, { job }, 'Survey job instruction initialized');
  } catch (error) {
    next(error);
  }
};

export const updateJobStage = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { newStage, reason } = req.body;

    const targetStage = normalizeJobStage(newStage);

    if (!targetStage || !JOB_STAGES.includes(targetStage)) {
      throw ApiError.badRequest(`Invalid target stage "${newStage}". Valid 10 stages: ${JOB_STAGES.join(', ')}`);
    }

    const jobId = parseInt(id);
    let job = null;
    if (!isNaN(jobId)) {
      job = await prisma.job.findUnique({
        where: { id: jobId },
        include: { invoices: true, terms: true },
      });
    }

    if (!job) {
      job = await prisma.job.findFirst({
        where: {
          OR: [
            { reference: id },
            { reference: { contains: id } },
            { clientEmail: id },
          ],
        },
        include: { invoices: true, terms: true },
      });
    }

    if (!job) {
      throw ApiError.notFound(`Job not found with identifier: ${id}`);
    }

    // Workflow Transition Matrix Enforcement
    if (!isValidTransition(job.stage, targetStage)) {
      const allowed = ALLOWED_TRANSITIONS[job.stage] || [];
      throw ApiError.badRequest(
        `Invalid stage transition from "${job.stage}" to "${targetStage}". Allowed transitions from "${job.stage}": ${
          allowed.length ? allowed.join(', ') : 'None (Terminal stage)'
        }`
      );
    }

    // Dependency Rule Enforcement
    if (targetStage === 'BOOKED') {
      const hasPaid = job.invoices.some((inv) => inv.status === 'PAID');
      const hasTerms = job.terms.some((t) => t.signed);

      if (!hasPaid) {
        throw ApiError.badRequest('Cannot book surveyor appointment before payment invoice is marked as PAID.');
      }
      if (!hasTerms) {
        throw ApiError.badRequest('Cannot book surveyor appointment before client signs Terms of Engagement.');
      }
    }

    if (targetStage === 'COMPLETE') {
      const hasReportUrl = Boolean(job.reportPdfUrl && String(job.reportPdfUrl).trim());
      const [reportDoc, releasedVersion] = hasReportUrl
        ? [null, null]
        : await Promise.all([
            prisma.document.findFirst({
              where: { jobId: job.id, type: { in: ['REPORT_FINAL', 'REPORT_DRAFT'] } },
              select: { id: true },
            }),
            prisma.reportVersion.findFirst({
              where: { jobId: job.id, status: { in: ['APPROVED', 'RELEASED'] } },
              select: { id: true },
            }),
          ]);
      if (!hasReportUrl && !reportDoc && !releasedVersion) {
        throw ApiError.badRequest(
          'Cannot move job to Stage 6 (Complete) before a report PDF has been uploaded and issued to the client.'
        );
      }
    }

    const updated = await prisma.job.update({
      where: { id: job.id },
      data: { stage: targetStage },
    });

    try {
      await prisma.auditLog.create({
        data: {
          jobId: job.id,
          userId: req.user?.id || 1,
          action: `STAGE_CHANGED_${job.stage}_TO_${targetStage}`,
          details: `Stage updated from ${job.stage} to ${targetStage}. Reason: ${reason || 'Workflow progression'}`,
        },
      });
    } catch (auditErr) {
      console.error('[surveyJobsController] Failed to record stage audit log:', auditErr.message);
    }

    // In-app Notifications for intermediate inspection & drafting stages
    if (['INSPECTED', 'DRAFTING', 'QA_REVIEW'].includes(targetStage)) {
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
          let notifTitle = '🔍 Site Inspection Completed';
          let notifDesc = `Physical site inspection for ${job.propertyAddress || 'your property'} is complete. Report preparation has begun.`;
          let notifType = 'booking';

          if (targetStage === 'QA_REVIEW') {
            notifTitle = '🛡️ Quality Assurance Review Underway';
            notifDesc = `Draft RICS survey report for ${job.propertyAddress || 'your property'} has been submitted for Admin QA Audit.`;
            notifType = 'report';
          } else if (targetStage === 'DRAFTING') {
            notifTitle = '📝 Survey Report Drafting Started';
            notifDesc = `Your Chartered Surveyor is now compiling your official RICS survey report for ${job.propertyAddress || 'your property'}.`;
            notifType = 'report';
          }

          const recentCutoff = new Date(Date.now() - 60 * 1000);
          const alreadyExists = await prisma.notification.findFirst({
            where: {
              userId: targetCustomerId,
              role: 'CUSTOMER',
              title: notifTitle,
              createdAt: { gte: recentCutoff },
            },
          });

          if (!alreadyExists) {
            await prisma.notification.create({
              data: {
                userId: targetCustomerId,
                role: 'CUSTOMER',
                title: notifTitle,
                desc: notifDesc,
                type: notifType,
                link: '/customer/track-my-survey',
              },
            });
          }
        }
      } catch (notifErr) {
        console.error('[surveyJobsController] Failed to create stage transition notification:', notifErr.message);
      }
    }

    // Dispatch Post-Inspection Update email when transitioning to INSPECTED (or DRAFTING if skipping INSPECTED)
    let stageEmailSent = false;
    let stageEmailError = null;
    if (
      (targetStage === 'INSPECTED' && job.stage !== 'INSPECTED') ||
      (targetStage === 'DRAFTING' && job.stage !== 'INSPECTED' && job.stage !== 'DRAFTING')
    ) {
      try {
        const clientEmail = job.clientEmail || updated.clientEmail;
        if (clientEmail && clientEmail.includes('@')) {
          const surveyorUser = job.surveyorId
            ? await prisma.user.findUnique({ where: { id: job.surveyorId }, select: { name: true } })
            : null;
          const emailRes = await sendPostInspectionUpdateEmail({
            to: clientEmail,
            clientName: job.clientName || updated.clientName || 'Valued Client',
            jobRef: job.reference || updated.reference,
            propertyAddress: job.propertyAddress || updated.propertyAddress || 'Subject Property',
            surveyType: job.serviceType || updated.serviceType || 'RICS Level 2 Home Survey',
            surveyorName: surveyorUser?.name || req.user?.name || 'Assigned Chartered Surveyor',
            jobId: job.id,
          });
          stageEmailSent = Boolean(emailRes?.success);
          stageEmailError = emailRes?.error || null;
        }
      } catch (err) {
        console.error('[sendPostInspectionUpdateEmail] error:', err.message);
        stageEmailError = err.message;
      }
    }

    // Dispatch Report Ready email if stage transitioned to COMPLETE
    if (targetStage === 'COMPLETE' && job.stage !== 'COMPLETE') {
      try {
        const clientEmail = job.clientEmail || updated.clientEmail;
        if (clientEmail && clientEmail.includes('@')) {
          const emailRes = await sendReportReadyEmail({
            to: clientEmail,
            clientName: job.clientName || updated.clientName || 'Valued Client',
            jobRef: job.reference || updated.reference,
            propertyAddress: job.propertyAddress || updated.propertyAddress || 'Subject Property',
            surveyType: job.serviceType || updated.serviceType || 'RICS Level 2 Home Survey',
            reportPdfUrl: job.reportPdfUrl || updated.reportPdfUrl,
            jobId: job.id,
            leadId: job.leadId,
          });
          stageEmailSent = Boolean(emailRes?.success);
          stageEmailError = emailRes?.error || null;

          const targetUser = await prisma.user.findFirst({ where: { email: clientEmail } });
          if (targetUser || job.clientId) {
            await prisma.notification.create({
              data: {
                userId: targetUser ? targetUser.id : job.clientId,
                role: 'CUSTOMER',
                title: 'RICS Survey Report Ready',
                desc: `Your accredited RICS survey report for ${job.propertyAddress || 'Subject Property'} has been published and is ready for download.`,
                type: 'REPORT',
                link: '/customer/my-reports',
              },
            });
          }
        }
      } catch (err) {
        console.error('[sendReportReadyEmail] error:', err.message);
        stageEmailError = err.message;
      }
    }

    // Dispatch stage email for all other stage transitions (Quote, Accepted, Terms Signed, Paid, Booked, QA Review)
    const stageEventMap = {
      QUOTE_ISSUED: 'QUOTE_ISSUED',
      QUOTE_ACCEPTED: 'QUOTE_ACCEPTED',
      TERMS_SIGNED: 'TERMS_SIGNED',
      PAID: 'PAYMENT_RECEIVED',
      BOOKED: 'APPOINTMENT_CONFIRMED',
      QA_REVIEW: 'REPORT_BEING_PREPARED',
    };
    const mappedEventKey = stageEventMap[targetStage];
    if (mappedEventKey && targetStage !== job.stage) {
      try {
        const clientEmail = job.clientEmail || updated.clientEmail;
        if (clientEmail && clientEmail.includes('@')) {
          const dayKey = new Date().toISOString().slice(0, 10);
          const autoRes = await dispatchAutomatedEventEmail({
            eventKey: mappedEventKey,
            to: clientEmail,
            jobId: job.id,
            dedupeKey: `STAGE_${targetStage}_job_${job.id}_${dayKey}`,
            context: {
              reference: job.reference || updated.reference,
              clientName: job.clientName || updated.clientName || 'Valued Client',
              propertyAddress: job.propertyAddress || updated.propertyAddress || 'Subject Property',
              postcode: job.postcode || updated.postcode || '',
              serviceType: job.serviceType || updated.serviceType || 'RICS Property Survey',
              inspectionDate: updated.inspectionDate ? new Date(updated.inspectionDate).toLocaleDateString('en-GB') : 'TBC',
              inspectionTime: updated.inspectionTime || '09:00 - 11:00',
            },
          });
          if (autoRes?.success || autoRes?.sent) stageEmailSent = true;
        }
      } catch (err) {
        console.error('[stageEmail] error:', err.message);
      }
    }

    return ApiResponse.success(res, { job: updated, emailSent: stageEmailSent, emailError: stageEmailError }, `Stage updated to ${targetStage}`);
  } catch (error) {
    next(error);
  }
};

export const assignSurveyor = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { surveyorId, inspectionDate, inspectionTime, keyCollectionDetails } = req.body;
    const jobId = parseInt(id);

    const currentJob = await prisma.job.findUnique({ where: { id: jobId }, include: { invoices: true, terms: true, quotes: true } });
    if (!currentJob) {
      throw ApiError.notFound(`Job not found with id: ${jobId}`);
    }
    const hasPaid = currentJob?.invoices?.some((i) => i.status === 'PAID');
    const hasSigned = currentJob?.terms?.some((t) => t.signed);

    if (!hasPaid) {
      throw ApiError.badRequest('Cannot assign surveyor before invoice is PAID.');
    }
    if (!hasSigned) {
      throw ApiError.badRequest('Cannot assign surveyor before Terms of Engagement are signed.');
    }

    const activeTerm = currentJob.terms.find((t) => !String(t.documentTitle || '').startsWith('[SUPERSEDED]')) || currentJob.terms[0];
    const acceptedQuote = currentJob.quotes?.find((q) => q.status === 'ACCEPTED') || currentJob.quotes?.[0];
    const coolingOff = checkCoolingOffWarning({
      term: activeTerm,
      quote: acceptedQuote,
      inspectionDate,
    });
    if (coolingOff.warningRequired && !req.body?.confirmCoolingOffOverride) {
      return res.status(409).json({
        success: false,
        code: 'COOLING_OFF_WARNING',
        earliestStartDate: coolingOff.earliestStartDate,
        message: coolingOff.message,
      });
    }
    if (coolingOff.warningRequired && req.body?.confirmCoolingOffOverride) {
      await prisma.auditLog.create({
        data: {
          jobId: currentJob.id,
          userId: req.user.id,
          action: 'COOLING_OFF_OVERRIDE',
          details: `Admin overrode 14-day cooling-off warning (earliest ${coolingOff.earliestStartDate}) for inspection ${inspectionDate}. Reason: ${req.body.coolingOffOverrideReason || 'Admin confirmed'}`,
        },
      }).catch(() => {});
    }

    // Determine new stage: move to BOOKED only if an inspection date is being set
    const nextStage = inspectionDate && isValidTransition(currentJob.stage, 'BOOKED')
      ? 'BOOKED'
      : currentJob.stage;

    const job = await prisma.$transaction(async (tx) => {
      const updatedJob = await tx.job.update({
        where: { id: jobId },
        data: {
          surveyorId: parseInt(surveyorId),
          inspectionDate: inspectionDate ? new Date(inspectionDate) : undefined,
          inspectionTime,
          keyCollectionDetails,
          ...(nextStage ? { stage: nextStage } : {}),
        },
        include: {
          surveyor: { select: { id: true, name: true, email: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          jobId: updatedJob.id,
          userId: req.user.id,
          action: 'SURVEYOR_SCHEDULED',
          details: `Assigned surveyor ID ${surveyorId} on ${inspectionDate} (${inspectionTime})`,
        },
      });

      return updatedJob;
    });
    clearHistoryCache();

    // Dispatch Inspection Booked Email to Customer & CC Admin
    let assignEmailSent = false;
    let assignEmailError = null;
    try {
      if (job.clientEmail && job.clientEmail.includes('@') && inspectionDate) {
        const emailRes = await sendInspectionBookedEmail({
          to: job.clientEmail,
          clientName: job.clientName || 'Valued Client',
          jobRef: job.reference,
          jobId: job.id,
          propertyAddress: job.propertyAddress || 'Subject Property',
          surveyType: job.serviceType || 'RICS Level 2 Home Survey',
          inspectionDate: job.inspectionDate || inspectionDate,
          inspectionTime: job.inspectionTime || inspectionTime,
          surveyorName: job.surveyor?.name || 'RICS Chartered Surveyor',
        });
        assignEmailSent = Boolean(emailRes?.success);
        assignEmailError = emailRes?.error || null;

        const formattedDate = new Date(inspectionDate).toLocaleDateString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        });
        const targetUser = await prisma.user.findFirst({ where: { email: job.clientEmail } });
        if (targetUser || job.clientId) {
          await prisma.notification.create({
            data: {
              userId: targetUser ? targetUser.id : job.clientId,
              role: 'CUSTOMER',
              title: 'Inspection Appointment Booked',
              desc: `Your property survey for ${job.propertyAddress} is confirmed for ${formattedDate} (${inspectionTime || 'Morning'}).`,
              type: 'INSPECTION',
              link: '/customer/appointment-details',
            },
          });
        }
        await prisma.notification.create({
          data: {
            role: 'ADMIN',
            title: `Inspection Scheduled - ${job.reference}`,
            desc: `Inspection booked for ${job.propertyAddress} on ${formattedDate} (${job.surveyor?.name || 'Surveyor'}).`,
            type: 'INSPECTION',
            link: '/admin/surveys/schedule',
          },
        });
      }
    } catch (emailErr) {
      console.error('[sendInspectionBookedEmail assignSurveyor] error:', emailErr.message);
      assignEmailError = emailErr.message;
    }

    return ApiResponse.success(res, { job, emailSent: assignEmailSent, emailError: assignEmailError }, 'Surveyor assigned successfully');
  } catch (error) {
    next(error);
  }
};

export const rescheduleSurveyJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { inspectionDate, inspectionTime, surveyorId, reason, keyCollectionDetails } = req.body;

    let jobId = parseInt(id, 10);
    let job = null;

    if (!isNaN(jobId)) {
      job = await prisma.job.findUnique({ where: { id: jobId } });
    }
    if (!job) {
      job = await prisma.job.findFirst({ where: { reference: String(id) } });
    }
    if (!job) {
      const cleanRef = String(id).replace(/[^0-9]/g, '');
      if (cleanRef) {
        job = await prisma.job.findFirst({
          where: {
            OR: [
              { reference: { contains: cleanRef } },
              { id: parseInt(cleanRef, 10) || 0 },
            ],
          },
        });
      }
    }
    let parsedDate = undefined;
    if (inspectionDate) {
      const d = new Date(inspectionDate);
      if (!isNaN(d.getTime())) {
        parsedDate = d;
      }
    }

    if (!job) {
      throw ApiError.notFound(`Survey job "${id}" not found.`);
    }

    if (String(req.user?.role || '').toUpperCase() === 'CUSTOMER') {
      const userEmail = String(req.user?.email || '').toLowerCase().trim();
      const jobEmail = String(job.clientEmail || '').toLowerCase().trim();
      const ownsById = job.clientId && Number(job.clientId) === Number(req.user?.id);
      const ownsByEmail = userEmail && jobEmail && userEmail === jobEmail;
      if (!ownsById && !ownsByEmail) {
        throw ApiError.forbidden('You are not authorized to reschedule this job.');
      }
    }

    // Validate surveyor ID against database to avoid foreign key violation
    let validSurveyorId = job.surveyorId;
    if (surveyorId !== undefined && surveyorId !== null) {
      const parsedSurveyorId = parseInt(surveyorId);
      if (!isNaN(parsedSurveyorId)) {
        const surveyorExists = await prisma.user.findUnique({
          where: { id: parsedSurveyorId },
        });
        if (surveyorExists) {
          validSurveyorId = surveyorExists.id;
        } else {
            // surveyor ID provided but not found — keep existing assignment
          console.warn(`[rescheduleSurveyJob] Surveyor ID ${parsedSurveyorId} not found; keeping existing surveyorId ${job.surveyorId}`);
        }
      }
    }

    // Reject placeholder "Date: TBD" reschedules from background UI syncs
    if (!parsedDate && (!inspectionTime || String(inspectionTime).toLowerCase().includes('tbd')) && surveyorId === undefined && keyCollectionDetails === undefined) {
      throw ApiError.badRequest('Please provide a valid inspection date, time slot, or assignment details to reschedule');
    }

    const fullJob = await prisma.job.findUnique({
      where: { id: job.id },
      include: { invoices: true, terms: true },
    });
    const hasPaidInv = fullJob?.invoices?.some((i) => i.status === 'PAID');
    const hasSignedTerms = fullJob?.terms?.some((t) => t.signed);
    const canMoveToBooked = Boolean(parsedDate) && (job.stage === 'PAID' || (hasPaidInv && hasSignedTerms));

    const updated = await prisma.job.update({
      where: { id: job.id },
      data: {
        inspectionDate: parsedDate !== undefined ? parsedDate : job.inspectionDate,
        inspectionTime: (inspectionTime && !String(inspectionTime).toLowerCase().includes('tbd')) ? inspectionTime : job.inspectionTime,
        surveyorId: validSurveyorId,
        keyCollectionDetails: keyCollectionDetails !== undefined ? keyCollectionDetails : job.keyCollectionDetails,
        stage: (canMoveToBooked && ['QUOTE_ACCEPTED', 'TERMS_SIGNED', 'PAID'].includes(job.stage)) ? 'BOOKED' : job.stage,
      },
      include: {
        surveyor: { select: { id: true, name: true, email: true, phone: true } },
      },
    });

    // Create audit timeline log
    try {
      const auditUserId = req.user?.id || (await prisma.user.findFirst({ select: { id: true } }))?.id;
      if (auditUserId) {
        await prisma.auditLog.create({
          data: {
            jobId: job.id,
            userId: auditUserId,
            action: 'JOB_RESCHEDULED',
            details: `Rescheduled to ${inspectionDate || 'new date'} (${inspectionTime || 'slot'}). Reason: ${reason || 'Client request'}`,
          },
        });
      }
    } catch (e) {
      console.error('[surveyJobsController] Reschedule audit log failed:', e.message);
    }

    // Also record callLog / timeline note if reason provided
    if (reason) {
      try {
        await prisma.callLog.create({
          data: {
            jobId: job.id,
            leadId: job.leadId,
            callerName: req.user?.name || 'Staff Coordinator',
            summary: `Appointment Rescheduled to ${inspectionDate} ${inspectionTime || ''}. Reason: ${reason}`,
            durationMinutes: 2,
          },
        });
      } catch (e) {
        console.error('[surveyJobsController] Reschedule callLog failed:', e.message);
      }
    }

    // Best-effort sync of Appointment table so Diary & iCal reflect rescheduled slot
    if (updated.inspectionDate && validSurveyorId) {
      const apptStart = new Date(updated.inspectionDate);
      if (!Number.isNaN(apptStart.getTime())) {
        const apptEnd = new Date(apptStart.getTime() + 2 * 60 * 60 * 1000);
        await prisma.appointment
          .updateMany({
            where: { jobId: updated.id, status: 'SCHEDULED' },
            data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason || 'Rescheduled' },
          })
          .catch(() => {});
        await prisma.appointment
          .create({
            data: {
              jobId: updated.id,
              surveyorId: validSurveyorId,
              start: apptStart,
              end: apptEnd,
              status: 'SCHEDULED',
              notes: reason || 'Rescheduled',
            },
          })
          .catch(() => {});
      }
    }

    // Dispatch Rescheduled/Updated Inspection Booked Email to Customer & CC Admin
    let rescheduleEmailSent = false;
    let rescheduleEmailError = null;
    try {
      if (updated.clientEmail && updated.clientEmail.includes('@') && updated.inspectionDate) {
        const dateKey = formatLondonDate(updated.inspectionDate);
        const slotKey = String(updated.inspectionTime || 'default').replace(/\s+/g, '_').slice(0, 40);
        const dedupeKey = `APPT_RESCHEDULE_${updated.id}_${dateKey}_${slotKey}`;
        const alreadySent = prisma.emailLog?.findUnique
          ? await prisma.emailLog.findUnique({ where: { dedupeKey } }).catch(() => null)
          : null;
        if (!alreadySent) {
          const emailRes = await sendInspectionBookedEmail({
            to: updated.clientEmail,
            clientName: updated.clientName || 'Valued Client',
            jobRef: updated.reference,
            jobId: updated.id,
            propertyAddress: updated.propertyAddress || 'Subject Property',
            surveyType: updated.serviceType || 'RICS Level 2 Home Survey',
            inspectionDate: updated.inspectionDate,
            inspectionTime: updated.inspectionTime,
            surveyorName: updated.surveyor?.name || 'RICS Chartered Surveyor',
            surveyorPhone: updated.surveyor?.phone,
          });
          rescheduleEmailSent = Boolean(emailRes?.success);
          rescheduleEmailError = emailRes?.error || null;

          if (prisma.emailLog?.create) {
            await prisma.emailLog.create({
              data: {
                jobId: updated.id,
                recipientEmail: updated.clientEmail.toLowerCase().trim(),
                recipientRole: 'CUSTOMER',
                templateKey: 'APPOINTMENT_CONFIRMATION',
                dedupeKey,
                status: emailRes?.success ? 'SENT' : 'FAILED',
                errorMessage: emailRes?.error || null,
              },
            }).catch(() => {});
          }
        }

        const formattedDate = new Date(updated.inspectionDate).toLocaleDateString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        });
        const targetUser = await prisma.user.findFirst({ where: { email: updated.clientEmail } });
        if (targetUser || updated.clientId) {
          await prisma.notification.create({
            data: {
              userId: targetUser ? targetUser.id : updated.clientId,
              role: 'CUSTOMER',
              title: 'Inspection Appointment Rescheduled',
              desc: `Your property survey for ${updated.propertyAddress} has been rescheduled to ${formattedDate} (${updated.inspectionTime || 'Morning'}).`,
              type: 'INSPECTION',
              link: '/customer/appointment-details',
            },
          });
        }
        await prisma.notification.create({
          data: {
            role: 'ADMIN',
            title: `Inspection Rescheduled - ${updated.reference}`,
            desc: `Inspection appointment for ${updated.propertyAddress} moved to ${formattedDate}. Reason: ${reason || 'Updated'}`,
            type: 'INSPECTION',
            link: '/admin/surveys/schedule',
          },
        });
      }
    } catch (emailErr) {
      console.error('[sendInspectionBookedEmail Reschedule] error:', emailErr.message);
      rescheduleEmailError = emailErr.message;
    }

    await logActivity({
      jobId: job.id,
      actorType: 'ADMIN',
      actorId: req.user?.id,
      type: 'INSPECTION_REARRANGED',
      summary: `Inspection rearranged to ${updated.inspectionDate ? new Date(updated.inspectionDate).toLocaleDateString('en-GB') : 'new date'} (${updated.inspectionTime || 'slot'}).${reason ? ` Reason: ${reason}` : ''}`,
      metadata: {
        inspectionDate: updated.inspectionDate,
        inspectionTime: updated.inspectionTime,
        surveyorId: validSurveyorId,
        reason: reason || null,
        emailSent: rescheduleEmailSent,
      },
    }).catch(() => {});

    return ApiResponse.success(
      res,
      { job: updated, emailSent: rescheduleEmailSent, emailError: rescheduleEmailError },
      `Inspection appointment successfully rescheduled to ${inspectionDate || 'new date'}`
    );
  } catch (error) {
    next(error);
  }
};

export const deleteSurveyJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const numId = parseInt(id, 10);
    const where = !isNaN(numId) && String(numId) === String(id)
      ? { OR: [{ id: numId }, { reference: String(id) }] }
      : { reference: String(id) };

    const targetJob = await prisma.job.findFirst({ where });
    if (!targetJob) {
      throw ApiError.notFound(`Job not found for deletion: ${id}`);
    }

    const jId = targetJob.id;
    try {
      await prisma.$transaction([
        prisma.supportTicket.deleteMany({ where: { jobId: jId } }),
        prisma.customerReview.deleteMany({ where: { jobId: jId } }),
        prisma.message.deleteMany({ where: { jobId: jId } }),
        prisma.quote.deleteMany({ where: { jobId: jId } }),
        prisma.term.deleteMany({ where: { jobId: jId } }),
        prisma.invoice.deleteMany({ where: { jobId: jId } }),
        prisma.callLog.deleteMany({ where: { jobId: jId } }),
        prisma.complaintLog.deleteMany({ where: { jobId: jId } }),
        prisma.auditLog.deleteMany({ where: { jobId: jId } }),
        prisma.job.delete({ where: { id: jId } }),
      ]);
    } catch (delErr) {
      console.error('[surveyJobsController] Error deleting job and related records:', delErr.message);
      throw delErr;
    }

    return ApiResponse.success(res, null, 'Job deleted successfully');
  } catch (error) {
    next(error);
  }
};

export const triggerBookingReminders = async (req, res, next) => {
  try {
    const minAgeHours = req.body?.minAgeHours !== undefined ? Number(req.body.minAgeHours) : 0;
    const summary = await runBookingReminderScan({
      triggeredByUserId: req.user?.id || null,
      minAgeHours,
    });
    return ApiResponse.success(res, summary, `Booking reminder scan completed (${summary.dispatched} dispatched)`);
  } catch (error) {
    next(error);
  }
};

export const allocateSurveyorToJob = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { mode = 'auto', surveyorId } = req.body || {};

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job) throw ApiError.notFound(`Job #${id} not found`);

    let chosen = null;
    let reasoning = '';

    if (mode === 'manual') {
      const sid = parseInt(surveyorId, 10);
      if (!sid) throw ApiError.badRequest('surveyorId is required for manual allocation');
      const profile = await prisma.surveyorProfile.findUnique({
        where: { userId: sid },
        include: { user: { select: { id: true, name: true, email: true, status: true, role: true } } },
      });
      if (!profile || profile.user.role !== 'SURVEYOR' || profile.user.status !== 'ACTIVE') {
        throw ApiError.notFound('Surveyor not found or inactive');
      }
      if (!profile.piiValidated) {
        throw ApiError.badRequest('Surveyor profile is not admin-verified (piiValidated=false) and is ineligible for allocation.');
      }
      chosen = profile.user;
      reasoning = `Manual allocation by ${req.user.name} to verified surveyor ${chosen.name}`;
    } else {
      const eligible = await getEligibleSurveyors({ postcode: job.postcode, service: job.serviceType });
      if (eligible.length === 0) {
        throw ApiError.badRequest('No eligible, admin-verified surveyor available for this postcode/service/workload.');
      }
      chosen = eligible[0].surveyor;
      reasoning = `Auto-allocated to ${chosen.name} (score ${eligible[0].score}/100): ${eligible[0].reasoning}`;
    }

    const updatedJob = await prisma.job.update({
      where: { id: job.id },
      data: { surveyorId: chosen.id },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'SURVEYOR_ALLOCATED',
        details: reasoning,
      },
    });

    return ApiResponse.success(
      res,
      { job: updatedJob, surveyor: { id: chosen.id, name: chosen.name, email: chosen.email }, mode, reasoning },
      'Surveyor allocated'
    );
  } catch (error) {
    next(error);
  }
};

export const confirmInspectionWentAhead = async (req, res, next) => {
  try {
    const { id } = req.params;
    const numericId = parseInt(id, 10);
    const job = await prisma.job.findFirst({
      where: !Number.isNaN(numericId) && String(numericId) === String(id)
        ? { id: numericId }
        : { reference: String(id) },
      include: {
        surveyor: { select: { id: true, name: true, email: true } },
      },
    });
    if (!job) throw ApiError.notFound('Survey job not found');

    const blockedPreQuoteStages = ['ENQUIRY', 'QUOTE_ISSUED', 'CANCELLED', 'ARCHIVED'];
    if (blockedPreQuoteStages.includes(job.stage)) {
      throw ApiError.badRequest('Cannot confirm inspection went ahead before the client has accepted the quote.');
    }

    const preInspectionStages = ['QUOTE_ACCEPTED', 'TERMS_SIGNED', 'PAID', 'BOOKED'];
    let updatedJob = job;
    if (preInspectionStages.includes(job.stage)) {
      updatedJob = await prisma.job.update({
        where: { id: job.id },
        data: { stage: 'INSPECTED' },
      });
      clearHistoryCache();
    }

    await prisma.appointment
      .updateMany({
        where: { jobId: job.id, status: 'SCHEDULED' },
        data: { status: 'COMPLETED' },
      })
      .catch(() => {});

    let emailSent = false;
    let emailError = null;
    const clientEmail = job.clientEmail || updatedJob.clientEmail;
    if (clientEmail && clientEmail.includes('@')) {
      const emailRes = await sendInspectionWentAheadEmail({
        to: clientEmail,
        clientName: job.clientName || 'Valued Client',
        jobRef: job.reference,
        propertyAddress: job.propertyAddress || 'Subject Property',
        surveyType: job.serviceType || 'RICS Property Survey',
        surveyorName: job.surveyor?.name || 'Assigned Chartered Surveyor',
        jobId: job.id,
      }).catch((e) => ({ success: false, error: e.message }));
      emailSent = Boolean(emailRes?.success);
      emailError = emailRes?.error || null;
    }

    let notificationCreated = false;
    let targetUserId = job.clientId || null;
    if (!targetUserId && clientEmail && clientEmail.includes('@')) {
      const targetUser = await prisma.user.findFirst({
        where: { email: clientEmail.toLowerCase().trim() },
        select: { id: true },
      });
      if (targetUser) targetUserId = targetUser.id;
    }
    if (targetUserId) {
      await prisma.notification.create({
        data: {
          userId: targetUserId,
          role: 'CUSTOMER',
          title: `Inspection Went Ahead — ${job.reference}`,
          desc: 'The inspection went ahead and the report will be with you within 4-5 working days.',
          type: 'inspection',
          link: '/customer/track-my-survey',
        },
      }).catch(() => {});
      notificationCreated = true;
    }

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'INSPECTION_WENT_AHEAD_CONFIRMED',
        details: `Inspection went ahead confirmed by ${req.user?.name || 'Admin'} (emailSent=${emailSent}, notificationCreated=${notificationCreated})`,
      },
    }).catch(() => {});

    await logActivity({
      jobId: job.id,
      actorType: 'ADMIN',
      actorId: req.user?.id,
      type: 'INSPECTION_WENT_AHEAD_CONFIRMED',
      summary: 'Inspection went ahead confirmed; client notified (4-5 working days for report).',
      metadata: { emailSent, notificationCreated },
    }).catch(() => {});

    return ApiResponse.success(
      res,
      { job: updatedJob, emailSent, emailError, notificationCreated },
      emailSent
        ? 'Inspection confirmed and client notified via email & portal notification.'
        : 'Inspection confirmed and client notification logged.'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/survey-jobs/:id/report-due-date
 * Admin-only: set or clear the Surveyor's reportDueDate (stored at 12:00 Europe/London to prevent off-by-one shifts).
 */
export const updateReportDueDate = async (req, res, next) => {
  try {
    const { id } = req.params;
    const rawDate = req.body?.reportDueDate;
    const numericId = Number(id);

    const job = await prisma.job.findFirst({
      where: Number.isInteger(numericId) && numericId > 0 ? { id: numericId } : { reference: String(id) },
      include: {
        surveyor: { select: { id: true, name: true, email: true } },
      },
    });
    if (!job) throw ApiError.notFound('Survey job not found');

    let nextDueDate = null;
    let nextDueYmd = null;
    if (rawDate !== null && rawDate !== undefined && String(rawDate).trim() !== '') {
      const dateStr = String(rawDate).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        throw ApiError.badRequest('Invalid reportDueDate format. Expected YYYY-MM-DD.');
      }
      nextDueDate = londonLocalToUtc(dateStr, '12:00');
      if (Number.isNaN(nextDueDate.getTime())) {
        throw ApiError.badRequest('Invalid reportDueDate calendar date.');
      }
      nextDueYmd = formatLondonDate(nextDueDate);
    }

    const updatedJob = await prisma.job.update({
      where: { id: job.id },
      data: { reportDueDate: nextDueDate },
      include: {
        surveyor: { select: { id: true, name: true, email: true } },
      },
    });
    clearHistoryCache();

    await logActivity({
      jobId: job.id,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'REPORT_DUE_DATE_SET',
      title: nextDueYmd ? 'Report Due Date Set' : 'Report Due Date Cleared',
      summary: nextDueYmd
        ? `Report due date set to ${nextDueYmd} (UK) for ${job.surveyor?.name || 'Surveyor'} by ${req.user?.name || 'Admin'}.`
        : `Report due date cleared by ${req.user?.name || 'Admin'}.`,
      metadata: { reportDueDateYmd: nextDueYmd },
    }).catch(() => {});

    // If set to today's UK date, trigger due-day reminders immediately without waiting for the hourly scan
    if (nextDueYmd && nextDueYmd === formatLondonDate(new Date())) {
      runReportDueReminderScan().catch(() => {});
    }

    return ApiResponse.success(
      res,
      { job: { ...updatedJob, reportDueDateYmd: nextDueYmd }, reportDueDateYmd: nextDueYmd },
      nextDueYmd ? `Report due date set to ${nextDueYmd}.` : 'Report due date cleared.'
    );
  } catch (error) {
    next(error);
  }
};

