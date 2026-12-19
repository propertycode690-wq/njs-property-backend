import crypto from 'crypto';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { logger } from '../utils/logger.js';
import { sendQuoteProposalEmail } from '../services/emailService.js';
import { sendStage1WelcomeEmail } from '../services/twoStageEmailService.js';
import { ensureCustomerUser, ensureContactRecord } from '../services/customerUserService.js';
import { buildPhoneSearchVariants, normalizeUkPhoneForStorage } from '../utils/phoneNormalizer.js';
import { logActivity } from '../services/activityService.js';
import { normalizeLeadStatus } from '../utils/jobStages.js';
import { DASHBOARD_COUNTER_WHERE } from '../utils/dashboardDefinitions.js';
import { formatClientPartyLabel, sanitizeAdditionalClients } from '../utils/clientParty.js';
import { generateLeadReference, generateInvoiceNumber, generateTermReference } from '../utils/references.js';
import {
  parseLsdEmailText,
  parseLsdCsvText,
  ingestNormalizedLsdLead,
  ingestLsdWebhookV02,
} from '../services/lsdIngestionService.js';

/**
 * Superadmin Menu 5: CRM & Leads (Leads, Call Notes, Complaints Log)
 */
export const getCrmAndLeads = async (req, res, next) => {
  try {
    const {
      status,
      source,
      search,
      tab,
      dashboardFilter,
      needsPropertyDetails,
      isTestLead,
      lsdFlagged,
      page: rawPage,
      limit: rawLimit,
    } = req.query;
    const where = {};

    if (dashboardFilter && DASHBOARD_COUNTER_WHERE[dashboardFilter]?.entity === 'lead') {
      Object.assign(where, DASHBOARD_COUNTER_WHERE[dashboardFilter].where);
    }
    if (status) where.status = normalizeLeadStatus(status);
    if (tab && !status) {
      if (tab === 'New') where.status = { in: ['NEW', 'CONTACTED'] };
      else if (tab === 'Quoted') where.status = 'QUOTE_SENT';
      else if (tab === 'Converted') where.status = 'CONVERTED';
      else if (tab === 'Lost') where.status = 'LOST';
      else if (tab === 'NeedsPropertyDetails') where.needsPropertyDetails = true;
      else if (tab === 'TestLeads') where.isTestLead = true;
    }
    if (source && source !== 'All') {
      const uiSourceToDb = {
        Website: ['WEBSITE', 'Website'],
        'Local Surveyors Direct': ['LSD', 'Local Surveyors Direct'],
        'Email Inquiry': ['PHONE', 'Email Inquiry'],
        Referral: ['REFERRAL', 'Referral'],
        Partner: ['PARTNER_AGENCY', 'Partner'],
        'Expert Witness form': ['EXPERT_WITNESS', 'Expert Witness form'],
      };
      const mappedSources = uiSourceToDb[source];
      where.source = mappedSources ? { in: mappedSources } : source;
    }
    if (needsPropertyDetails === 'true') where.needsPropertyDetails = true;
    if (isTestLead === 'true') where.isTestLead = true;
    else if (isTestLead === 'false') where.isTestLead = false;
    if (lsdFlagged === 'true') {
      where.OR = [{ lsdDuplicate: true }, { lsdDuff: true }, { needsReview: true }];
    }
    if (search) {
      const hasDigits = /\d/.test(search);
      const phoneVariants = hasDigits ? buildPhoneSearchVariants(search) : [];
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { clientName: { contains: search } },
            { clientEmail: { contains: search } },
            { clientPhone: { contains: search } },
            { propertyAddress: { contains: search } },
            { postcode: { contains: search } },
            { reference: { contains: search } },
            { externalRef: { contains: search } },
            ...phoneVariants.map((variant) => ({ clientPhone: { contains: variant } })),
          ],
        },
      ];
    }

    const usePagination = rawPage !== undefined || rawLimit !== undefined;
    const page = Math.max(1, parseInt(rawPage, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(rawLimit, 10) || 25));

    const mapLeadRow = (lead) => {
      let fee = lead.estimatedValue;
      if (!fee && lead.quotes?.length > 0 && lead.quotes[0].totalAmount) {
        fee = lead.quotes[0].totalAmount;
      }
      return {
        ...lead,
        estimatedValue: fee ? parseFloat(fee) : null,
      };
    };

    if (!usePagination) {
      const leads = await prisma.lead.findMany({
        where,
        include: {
          company: { select: { id: true, name: true, branchName: true } },
          callLogs: { orderBy: { callTime: 'desc' } },
          complaints: { orderBy: { createdAt: 'desc' } },
          quotes: true,
          jobs: { select: { id: true, reference: true }, take: 1, orderBy: { createdAt: 'desc' } },
          sourceData: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      const mappedLeads = leads.map(mapLeadRow);
      return ApiResponse.success(res, { leads: mappedLeads, total: mappedLeads.length });
    }

    const [leads, filteredTotal, statusGroups, needsPropCount, testLeadCount, quotedSumAgg] =
      await Promise.all([
        prisma.lead.findMany({
          where,
          include: {
            company: { select: { id: true, name: true, branchName: true } },
            callLogs: { orderBy: { callTime: 'desc' } },
            complaints: { orderBy: { createdAt: 'desc' } },
            quotes: true,
            jobs: { select: { id: true, reference: true }, take: 1, orderBy: { createdAt: 'desc' } },
            sourceData: true,
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.lead.count({ where }),
        prisma.lead.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.lead.count({ where: { needsPropertyDetails: true } }),
        prisma.lead.count({ where: { isTestLead: true } }),
        prisma.lead.aggregate({
          where: { status: 'QUOTE_SENT' },
          _sum: { estimatedValue: true },
        }),
      ]);

    const statusCountMap = Object.fromEntries(statusGroups.map((g) => [g.status, g._count._all]));
    const allCount = statusGroups.reduce((acc, g) => acc + g._count._all, 0);
    const counts = {
      all: allCount,
      new: (statusCountMap.NEW || 0) + (statusCountMap.CONTACTED || 0),
      quoted: statusCountMap.QUOTE_SENT || 0,
      converted: statusCountMap.CONVERTED || 0,
      lost: statusCountMap.LOST || 0,
      needsPropertyDetails: needsPropCount,
      testLeads: testLeadCount,
    };

    const totalPages = Math.max(1, Math.ceil(filteredTotal / limit));
    const totalQuotedValue = Number(quotedSumAgg?._sum?.estimatedValue || 0);

    return ApiResponse.success(res, {
      leads: leads.map(mapLeadRow),
      total: filteredTotal,
      page,
      limit,
      totalPages,
      counts,
      totalQuotedValue,
    });
  } catch (error) {
    next(error);
  }
};

export const markLeadViewed = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid lead ID');
    const existing = await prisma.lead.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Lead not found');

    const lead = existing.viewedAt
      ? existing
      : await prisma.lead.update({
        where: { id },
        data: { viewedAt: new Date(), viewedById: req.user.id },
      });
    return ApiResponse.success(res, { lead });
  } catch (error) {
    return next(error);
  }
};

export const getCrmMetrics = async (req, res, next) => {
  try {
    const [totalLeads, convertedLeads, newLeads] = await Promise.all([
      prisma.lead.count(),
      prisma.lead.count({ where: { status: 'CONVERTED' } }),
      prisma.lead.count({ where: { status: 'NEW' } }),
    ]);

    const conversionRate = totalLeads > 0 ? ((convertedLeads / totalLeads) * 100).toFixed(1) : 0;

    return ApiResponse.success(res, {
      inboundLeads: totalLeads,
      converted: convertedLeads,
      conversionRate: `${conversionRate}%`,
      newLeads,
    });
  } catch (error) {
    next(error);
  }
};

export const createLead = async (req, res, next) => {
  try {
    const {
      clientName,
      clientEmail,
      clientPhone,
      propertyAddress,
      postcode,
      propertyLink,
      serviceType = 'RICS Level 2 Home Survey',
      propertyType,
      estimatedValue,
      source = 'WEBSITE',
      companyId,
    } = req.body;

    if (!clientName || !clientEmail || !propertyAddress || !postcode) {
      throw ApiError.badRequest('Client name, email, property address and postcode are required');
    }

    const isLsd = String(source || '').toUpperCase().includes('LSD') || String(source || '').toUpperCase().includes('LOCAL');
    const prefix = isLsd ? 'LSD' : 'NJS';
    const reference = await generateLeadReference(prefix);

    const normalizedPhone = clientPhone ? normalizeUkPhoneForStorage(clientPhone) || String(clientPhone).trim() : null;

    const lead = await prisma.lead.create({
      data: {
        reference,
        clientName,
        clientEmail: clientEmail.toLowerCase(),
        clientPhone: normalizedPhone,
        propertyAddress,
        postcode: postcode.toUpperCase(),
        serviceType,
        propertyType,
        estimatedValue: estimatedValue ? parseFloat(estimatedValue) : null,
        source: source.toUpperCase(),
        companyId: companyId ? parseInt(companyId) : null,
        status: 'NEW',
      },
    });

    // Ensure customer account is provisioned in DB users table (Status: PENDING)
    await ensureCustomerUser({
      email: clientEmail,
      name: clientName,
      phone: normalizedPhone || '',
    }).catch((e) => console.error('[ensureCustomerUser lead error]:', e.message));

    await ensureContactRecord({
      email: clientEmail,
      name: clientName,
      phone: normalizedPhone,
    }).catch((e) => console.error('[ensureContactRecord lead error]:', e.message));

    if (req.body?.sendWelcomeEmail === true) {
      await sendStage1WelcomeEmail({ lead, force: true }).catch((e) =>
        console.error('[createLead sendStage1WelcomeEmail error]:', e.message)
      );
    }

    return ApiResponse.created(res, { lead }, 'CRM lead captured');
  } catch (error) {
    next(error);
  }
};

export const updateLeadStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, estimatedValue } = req.body;
    const numId = Number(id);

    const where = !isNaN(numId) && String(numId) === String(id) ? { id: numId } : { reference: String(id) };

    const updateData = {};
    if (status) updateData.status = normalizeLeadStatus(status);
    if (estimatedValue !== undefined && !isNaN(Number(estimatedValue))) {
      updateData.estimatedValue = parseFloat(estimatedValue);
    } else if (status && (status.toUpperCase() === 'CONVERTED' || status.toUpperCase() === 'QUOTED' || status.toUpperCase() === 'QUOTE_SENT')) {
      const existingLead = await prisma.lead.findUnique({ where, include: { quotes: true } });
      if (!existingLead?.estimatedValue) {
        updateData.estimatedValue = existingLead?.quotes?.[0]?.totalAmount || null;
      }
    }

    const lead = await prisma.lead.update({
      where,
      data: updateData,
    });

    const upperStatus = normalizeLeadStatus(status);

    // 2. If status is CONVERTED (e.g. Admin clicked "Convert to Won Job"), create prisma.job, term & invoice
    if (upperStatus === 'CONVERTED') {
      try {
        const existingJob = await prisma.job.findFirst({
          where: { leadId: lead.id },
        });

        let jobId = existingJob?.id;
        if (!existingJob) {
          const jobRef = lead.reference?.startsWith('NJS-')
            ? lead.reference.replace('NJS-', 'JOB-')
            : `JOB-2026-${lead.id}`;

          const newJob = await prisma.job.create({
            data: {
              reference: jobRef,
              clientName: lead.clientName,
              clientEmail: lead.clientEmail,
              clientPhone: lead.clientPhone,
              propertyAddress: lead.propertyAddress,
              postcode: lead.postcode,
              serviceType: lead.serviceType,
              stage: 'QUOTE_ACCEPTED',
              leadId: lead.id,
            },
          });
          jobId = newJob.id;
        } else if (existingJob.stage === 'QUOTE') {
          await prisma.job.update({
            where: { id: existingJob.id },
            data: { stage: 'ACCEPTED' },
          });
        }

        // Ensure terms record exists
        if (jobId) {
          const existingTerm = await prisma.term.findFirst({ where: { jobId } });
          if (!existingTerm) {
            try {
              await prisma.term.create({
                data: {
                  reference: `TRM-2026-${jobId}`,
                  jobId,
                  clientName: lead.clientName,
                  clientEmail: lead.clientEmail,
                  documentTitle: `${lead.serviceType} Terms of Engagement`,
                  content: 'RICS Standard Terms of Engagement',
                  signed: false,
                },
              });
            } catch (termErr) {
              console.error('[crmAndLeadsController] Failed to create terms on lead won:', termErr.message);
            }
          }

          // Ensure invoice record exists
          const existingInvoice = await prisma.invoice.findFirst({ where: { jobId } });
          const total = lead.estimatedValue ? Number(lead.estimatedValue) : null;
          if (!existingInvoice && total && total > 0) {
            const subtotal = Math.round((total / 1.2) * 100) / 100;
            const vat = Math.round((total - subtotal) * 100) / 100;
            try {
              await prisma.invoice.create({
                data: {
                  invoiceNumber: await generateInvoiceNumber(),
                  jobId,
                  clientName: lead.clientName,
                  clientEmail: lead.clientEmail,
                  subtotal,
                  vatAmount: vat,
                  total,
                  status: 'PENDING',
                },
              });
            } catch (invErr) {
              console.error('[crmAndLeadsController] Failed to create invoice on lead won:', invErr.message);
            }
          }
        }
      } catch (cErr) {
        console.warn('[updateLeadStatus] convert to job warning:', cErr.message);
      }
    }

    return ApiResponse.success(res, { lead }, `Lead status updated to ${status}`);
  } catch (error) {
    next(error);
  }
};

// Client Requirement #1: Call Notes
export const addCallLog = async (req, res, next) => {
  try {
    const { leadId, jobId, callerName, summary, durationMinutes, direction } = req.body;

    if (!summary || !callerName) {
      throw ApiError.badRequest('Caller name and call summary are required');
    }

    const resolvedDirection = String(direction || '').trim().toLowerCase() === 'outbound' ? 'Outbound' : 'Inbound';

    const callLog = await prisma.callLog.create({
      data: {
        leadId: leadId ? parseInt(leadId) : null,
        jobId: jobId ? parseInt(jobId) : null,
        direction: resolvedDirection,
        callerName,
        summary,
        durationMinutes: durationMinutes ? parseInt(durationMinutes) : null,
        handlerName: req.user.name,
      },
    });

    await logActivity({
      jobId: jobId ? parseInt(jobId, 10) : null,
      leadId: leadId ? parseInt(leadId, 10) : null,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'CALL_LOGGED',
      title: `${resolvedDirection} Call Logged`,
      summary: `${summary} (by ${req.user?.name || 'Staff'})`,
    }).catch(() => { });

    return ApiResponse.created(res, { callLog }, 'Call log appended');
  } catch (error) {
    next(error);
  }
};

export const updateCallLog = async (req, res, next) => {
  try {
    const callId = parseInt(req.params.id, 10);
    if (Number.isNaN(callId) || callId <= 0) {
      throw ApiError.badRequest('Invalid call log ID');
    }

    const summary = String(req.body?.summary || '').trim();
    if (!summary) {
      throw ApiError.badRequest('Call note summary cannot be empty');
    }

    const existing = await prisma.callLog.findUnique({ where: { id: callId } });
    if (!existing) {
      throw ApiError.notFound(`Call log #${callId} not found`);
    }

    const updatePayload = { summary };
    if (req.body?.direction !== undefined) {
      updatePayload.direction = String(req.body.direction || '').trim().toLowerCase() === 'outbound' ? 'Outbound' : 'Inbound';
    }

    const callLog = await prisma.callLog.update({
      where: { id: callId },
      data: updatePayload,
    });

    return ApiResponse.success(res, { callLog }, 'Call log updated');
  } catch (error) {
    next(error);
  }
};

// Point 23: Separate Private Internal Note (appears in Activity Timeline, hidden from customer)
export const addInternalNote = async (req, res, next) => {
  try {
    const { leadId, jobId, title, note } = req.body || {};
    const cleanNote = String(note || '').trim();
    if (!cleanNote) {
      throw ApiError.badRequest('Note content is required.');
    }

    const parsedLeadId = leadId && !Number.isNaN(parseInt(leadId, 10)) ? parseInt(leadId, 10) : null;
    const parsedJobId = jobId && !Number.isNaN(parseInt(jobId, 10)) ? parseInt(jobId, 10) : null;
    const cleanTitle = String(title || '').trim() || 'Internal Staff Note (Private)';

    let jobNote = null;
    if (parsedJobId) {
      jobNote = await prisma.jobNote.create({
        data: {
          jobId: parsedJobId,
          authorId: req.user.id,
          authorName: req.user?.name || req.user?.email || 'Admin',
          content: cleanTitle !== 'Internal Staff Note (Private)' ? `${cleanTitle}: ${cleanNote}` : cleanNote,
          noteType: 'INTERNAL',
        },
      });
    }

    const activity = await logActivity({
      jobId: parsedJobId,
      leadId: parsedLeadId,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'INTERNAL_NOTE',
      title: cleanTitle,
      summary: `${cleanNote} (Private note by ${req.user?.name || req.user?.email || 'Staff'})`,
      metadata: { private: true, authorName: req.user?.name || null },
    });

    return ApiResponse.created(res, { activity, jobNote }, 'Internal note added');
  } catch (error) {
    next(error);
  }
};

// Client Requirement #1: Dedicated Complaints Log
export const addComplaint = async (req, res, next) => {
  try {
    const { leadId, jobId, title, description, severity = 'MEDIUM', category = 'GENERAL' } = req.body;

    if (!title || !description) {
      throw ApiError.badRequest('Complaint title and description are required');
    }

    const complaint = await prisma.complaintLog.create({
      data: {
        leadId: leadId ? parseInt(leadId) : null,
        jobId: jobId ? parseInt(jobId) : null,
        title,
        category: String(category || 'GENERAL').toUpperCase().trim(),
        description,
        severity: severity.toUpperCase(),
        status: 'OPEN',
      },
    });

    return ApiResponse.created(res, { complaint }, 'Complaint registered');
  } catch (error) {
    next(error);
  }
};

export const resolveComplaint = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { resolutionNotes } = req.body;
    const complaintId = parseInt(id);

    const complaint = await prisma.complaintLog.update({
      where: { id: complaintId },
      data: {
        status: 'RESOLVED',
        resolutionNotes,
        resolvedAt: new Date(),
      },
    });

    return ApiResponse.success(res, { complaint }, 'Complaint marked as resolved');
  } catch (error) {
    next(error);
  }
};

const constantTimeCompare = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const verifyLsdApiKey = (req) => {
  const configuredKey = process.env.LSD_API_KEY || '';
  const providedKey = req.get('x-lsd-api-key') || '';
  if (!constantTimeCompare(providedKey, configuredKey)) {
    logger.warn(`[LSD Webhook] Unauthorized request rejected (IP: ${req.ip || 'unknown'})`);
    throw ApiError.unauthorized('Invalid or missing X-LSD-API-KEY.');
  }
};

const sanitizeWebhookHeaders = (headers = {}) => {
  const sanitized = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (
      lower === 'x-lsd-api-key' ||
      lower === 'authorization' ||
      lower === 'cookie' ||
      lower === 'x-lsd-secret' ||
      lower === 'x-webhook-secret'
    ) {
      continue;
    }
    sanitized[k] = v;
  }
  return sanitized;
};

const verifyLsdSecret = (req) => {
  const configuredSecret = process.env.LSD_WEBHOOK_SECRET || process.env.LSD_INBOUND_EMAIL_SECRET;
  const providedSecret =
    req.headers['x-lsd-secret'] ||
    req.headers['x-webhook-secret'] ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : req.headers.authorization);

  if (!configuredSecret || !providedSecret || providedSecret !== configuredSecret) {
    throw ApiError.unauthorized('Invalid or missing LSD webhook security secret.');
  }
};

/**
 * Webhook / Intake for Local Surveyors Direct (LSD) Leads (v0.2)
 * Endpoint: POST /api/v1/crm-and-leads/lsd
 */
export const ingestLsdLead = async (req, res, next) => {
  try {
    verifyLsdApiKey(req);

    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const rawBody = typeof req.rawBody === 'string' && req.rawBody.length > 0
      ? req.rawBody
      : JSON.stringify(payload);
    const externalRef = payload.id !== undefined && payload.id !== null ? String(payload.id).trim() : null;

    const webhookLog = await prisma.leadWebhookLog.create({
      data: {
        source: 'Local Surveyors Direct',
        externalRef,
        headersJson: sanitizeWebhookHeaders(req.headers),
        rawBody,
        processingResult: 'RECEIVED',
      },
    });

    try {
      const result = await ingestLsdWebhookV02(payload);

      await prisma.leadWebhookLog.update({
        where: { id: webhookLog.id },
        data: {
          leadId: result.lead?.id || null,
          externalRef: result.lead?.externalRef || externalRef,
          processingResult: result.processingResult || (result.duplicate ? 'DUPLICATE' : 'PROCESSED'),
          errorMessage: null,
        },
      });

      return ApiResponse.success(
        res,
        {
          received: true,
          logId: webhookLog.id,
          leadId: result.lead?.id || null,
          reference: result.reference,
          duplicate: Boolean(result.duplicate),
          duplicateReason: result.duplicateReason || null,
          processingResult: result.processingResult,
          source: 'Local Surveyors Direct',
          emailSent: Boolean(result.emailSent),
          isTestLead: Boolean(result.isTestLead),
        },
        result.duplicate
          ? result.duplicateReason || 'duplicate id'
          : 'LSD lead ingested'
      );
    } catch (procErr) {
      logger.error(`[LSD Webhook] Processing failed for log #${webhookLog.id}: ${procErr.message}`);
      await prisma.leadWebhookLog
        .update({
          where: { id: webhookLog.id },
          data: {
            processingResult: 'FAILED',
            errorMessage: String(procErr.message || 'Processing error').slice(0, 2000),
          },
        })
        .catch(() => { });

      return ApiResponse.success(
        res,
        {
          received: true,
          logged: true,
          logId: webhookLog.id,
          processingResult: 'FAILED',
        },
        'Webhook received and logged (processing deferred)'
      );
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: List LSD raw webhook logs
 * Endpoint: GET /api/v1/crm-and-leads/lsd/webhook-logs
 */
export const getLsdWebhookLogs = async (req, res, next) => {
  try {
    const { result, limit = '50' } = req.query;
    const where = {};
    if (result) where.processingResult = String(result).toUpperCase();
    const take = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);

    const logs = await prisma.leadWebhookLog.findMany({
      where,
      include: {
        lead: { select: { id: true, reference: true, clientName: true, status: true } },
      },
      orderBy: { receivedAt: 'desc' },
      take,
    });

    return ApiResponse.success(res, { logs });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Reprocess a stored LSD raw webhook log
 * Endpoint: POST /api/v1/crm-and-leads/lsd/webhook-logs/:id/reprocess
 */
export const reprocessLsdWebhookLog = async (req, res, next) => {
  try {
    const logId = parseInt(req.params.id, 10);
    if (!Number.isFinite(logId)) {
      throw ApiError.badRequest('Invalid webhook log ID');
    }

    const logRow = await prisma.leadWebhookLog.findUnique({ where: { id: logId } });
    if (!logRow) {
      throw ApiError.notFound('Webhook log not found');
    }

    let parsedPayload;
    try {
      parsedPayload = JSON.parse(logRow.rawBody);
    } catch {
      throw ApiError.badRequest('Stored rawBody is not valid JSON and cannot be reprocessed');
    }

    const result = await ingestLsdWebhookV02(parsedPayload);
    const updatedLog = await prisma.leadWebhookLog.update({
      where: { id: logId },
      data: {
        leadId: result.lead?.id || logRow.leadId,
        externalRef: result.lead?.externalRef || logRow.externalRef,
        processingResult: result.processingResult || (result.duplicate ? 'DUPLICATE' : 'PROCESSED'),
        errorMessage: null,
        reprocessedAt: new Date(),
      },
    });

    return ApiResponse.success(
      res,
      { log: updatedLog, result },
      'Webhook log reprocessed successfully'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * Inbound Email Webhook for Local Surveyors Direct (LSD) notification emails
 * Endpoint: POST /api/v1/crm-and-leads/lsd/email
 */
export const ingestLsdEmail = async (req, res, next) => {
  try {
    verifyLsdSecret(req);
    const rawEmail = req.body?.text || req.body?.body || req.body?.html || req.body?.rawText || '';
    if (!String(rawEmail).trim()) {
      throw ApiError.badRequest('Email text/body is required');
    }

    const parsed = parseLsdEmailText(rawEmail);
    const result = await ingestNormalizedLsdLead(parsed, { ingestionChannel: 'Email' });

    if (result.duplicate) {
      return ApiResponse.success(
        res,
        {
          lead: result.lead,
          duplicate: true,
          duplicateReason: result.duplicateReason,
          reference: result.reference,
        },
        result.duplicateReason || 'Duplicate LSD email enquiry detected.'
      );
    }

    return ApiResponse.created(
      res,
      {
        lead: result.lead,
        duplicate: false,
        reference: result.reference,
        source: 'Local Surveyors Direct',
      },
      'LSD email ingested successfully and admin notified'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * Admin Manual Import from LSD Email Paste or CSV Upload/Paste
 * Endpoint: POST /api/v1/crm-and-leads/lsd/import (ADMIN only)
 */
export const importLsdAdmin = async (req, res, next) => {
  try {
    const { mode = 'email', rawText = '' } = req.body || {};
    if (!String(rawText).trim()) {
      throw ApiError.badRequest('Please paste LSD email text or CSV content to import');
    }

    const items =
      String(mode).toLowerCase() === 'csv'
        ? parseLsdCsvText(rawText)
        : [parseLsdEmailText(rawText)];

    const created = [];
    const duplicates = [];
    const errors = [];

    for (let idx = 0; idx < items.length; idx += 1) {
      try {
        const result = await ingestNormalizedLsdLead(items[idx], {
          ingestionChannel: String(mode).toLowerCase() === 'csv' ? 'Admin CSV' : 'Admin Email Import',
        });
        if (result.duplicate) {
          duplicates.push({
            row: idx + 1,
            reference: result.reference,
            reason: result.duplicateReason,
            lead: result.lead,
          });
        } else {
          created.push({
            row: idx + 1,
            reference: result.reference,
            lead: result.lead,
          });
        }
      } catch (err) {
        errors.push({
          row: idx + 1,
          error: err.message || 'Invalid row',
        });
      }
    }

    return ApiResponse.success(
      res,
      {
        created,
        duplicates,
        errors,
        summary: {
          createdCount: created.length,
          duplicateCount: duplicates.length,
          errorCount: errors.length,
        },
      },
      `Processed ${items.length} LSD record(s): ${created.length} created, ${duplicates.length} duplicate(s) flagged, ${errors.length} error(s).`
    );
  } catch (error) {
    next(error);
  }
};

export const updateLeadSurveyType = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { serviceType, sendWelcomeEmail = false } = req.body || {};
    const cleanServiceType = String(serviceType || '').trim();
    if (!cleanServiceType) {
      throw ApiError.badRequest('serviceType is required.');
    }

    const numId = parseInt(id, 10);
    const where = !isNaN(numId) && String(numId) === String(id)
      ? { OR: [{ id: numId }, { reference: String(id) }] }
      : { reference: String(id) };

    const targetLead = await prisma.lead.findFirst({ where });
    if (!targetLead) {
      throw ApiError.notFound(`Lead not found: ${id}`);
    }

    const updatedLead = await prisma.$transaction(async (tx) => {
      const nextLead = await tx.lead.update({
        where: { id: targetLead.id },
        data: { serviceType: cleanServiceType },
      });

      await tx.job.updateMany({
        where: {
          leadId: targetLead.id,
          stage: { not: 'COMPLETE' },
        },
        data: { serviceType: cleanServiceType },
      });

      return nextLead;
    });

    await logActivity({
      leadId: updatedLead.id,
      type: 'LEAD_SERVICE_UPDATED',
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      summary: `Survey type updated from "${targetLead.serviceType}" to "${cleanServiceType}"`,
      metadata: {
        previousServiceType: targetLead.serviceType,
        serviceType: cleanServiceType,
        sendWelcomeEmail: Boolean(sendWelcomeEmail),
      },
    }).catch(() => {});

    let welcomeEmailSent = false;
    let welcomeEmailError = null;
    if (sendWelcomeEmail === true) {
      try {
        const emailRes = await sendStage1WelcomeEmail({ lead: updatedLead, force: true });
        welcomeEmailSent = Boolean(emailRes?.success);
        welcomeEmailError = emailRes?.error || emailRes?.reason || null;
      } catch (emailErr) {
        welcomeEmailError = emailErr?.message || 'Failed to resend welcome email';
      }
    }

    return ApiResponse.success(
      res,
      { lead: updatedLead, welcomeEmailSent, welcomeEmailError },
      welcomeEmailSent
        ? `Survey type updated to ${cleanServiceType} and Welcome Email resent.`
        : `Survey type updated to ${cleanServiceType}.`
    );
  } catch (error) {
    next(error);
  }
};

export const deleteLead = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (typeof id === 'string' && id.includes('@')) {
      const cleanEmail = id.toLowerCase().trim();
      const emailLeads = await prisma.lead.findMany({ where: { clientEmail: cleanEmail }, select: { id: true } });
      if (emailLeads.length === 0) {
        return ApiResponse.success(res, { deleted: 0 }, `No leads found matching email: ${cleanEmail}`);
      }
      for (const el of emailLeads) {
        try {
          await prisma.$transaction([
            prisma.callLog.deleteMany({ where: { leadId: el.id } }),
            prisma.complaintLog.deleteMany({ where: { leadId: el.id } }),
            prisma.quote.deleteMany({ where: { leadId: el.id } }),
            prisma.job.updateMany({ where: { leadId: el.id }, data: { leadId: null } }),
            prisma.lead.deleteMany({ where: { id: el.id } }),
          ]);
        } catch (delErr) {
          console.error(`[crmAndLeadsController] Failed to delete lead ${el.id}:`, delErr.message);
          throw delErr;
        }
      }
      return ApiResponse.success(res, null, 'Leads removed successfully');
    }

    const numId = parseInt(id, 10);
    const where = !isNaN(numId) && String(numId) === String(id)
      ? { OR: [{ id: numId }, { reference: String(id) }] }
      : { reference: String(id) };

    const targetLead = await prisma.lead.findFirst({ where });
    if (!targetLead) {
      throw ApiError.notFound(`Lead not found for deletion: ${id}`);
    }

    try {
      await prisma.$transaction([
        prisma.callLog.deleteMany({ where: { leadId: targetLead.id } }),
        prisma.complaintLog.deleteMany({ where: { leadId: targetLead.id } }),
        prisma.quote.deleteMany({ where: { leadId: targetLead.id } }),
        prisma.job.updateMany({ where: { leadId: targetLead.id }, data: { leadId: null } }),
        prisma.lead.deleteMany({ where: { id: targetLead.id } }),
      ]);
    } catch (delErr) {
      console.error('[crmAndLeadsController] Failed to delete lead and cascade records:', delErr.message);
      throw delErr;
    }

    return ApiResponse.success(res, null, 'Lead deleted successfully');
  } catch (error) {
    next(error);
  }
};

/**
 * Aggregated Client File for Admin Portal
 * GET /api/v1/crm-and-leads/client-file?leadId=...&jobId=...&email=...
 */
export const getClientFile = async (req, res, next) => {
  try {
    const { leadId, jobId, contactId, email } = req.query;
    const parsedLeadId = leadId ? parseInt(leadId, 10) : null;
    const parsedJobId = jobId ? parseInt(jobId, 10) : null;
    const parsedContactId = contactId ? parseInt(contactId, 10) : null;
    const hasLeadId = Boolean(parsedLeadId && !Number.isNaN(parsedLeadId));
    const hasJobId = Boolean(parsedJobId && !Number.isNaN(parsedJobId));
    const hasContactId = Boolean(parsedContactId && !Number.isNaN(parsedContactId));

    const leadInclude = {
      company: { select: { id: true, name: true, branchName: true } },
      quotes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
      },
      sourceData: true,
    };
    const jobInclude = {
      surveyor: { select: { id: true, name: true } },
      contact: { select: { id: true, name: true, email: true, phone: true } },
      company: { select: { id: true, name: true, branchName: true } },
      agentCompany: { select: { id: true, name: true, branchName: true } },
      quotes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
      },
      terms: {
        select: {
          id: true,
          reference: true,
          documentTitle: true,
          signed: true,
          signedAt: true,
          templateId: true,
          templateVersion: true,
          customerOrderFieldsJson: true,
        },
        orderBy: { createdAt: 'desc' },
      },
      invoices: {
        select: {
          id: true,
          invoiceNumber: true,
          subtotal: true,
          vatAmount: true,
          total: true,
          status: true,
          bacsReference: true,
          paidAt: true,
        },
        orderBy: { createdAt: 'desc' },
      },
      documents: {
        select: {
          id: true,
          type: true,
          originalName: true,
          mime: true,
          size: true,
          visibleToCustomer: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      },
    };

    // Priority lookup: leadId -> jobId -> contactId -> email (never mix two different clients sharing an email)
    const [requestedLead, requestedJob, requestedContact] = await Promise.all([
      hasLeadId
        ? prisma.lead.findUnique({ where: { id: parsedLeadId }, include: leadInclude })
        : Promise.resolve(null),
      hasJobId
        ? prisma.job.findUnique({ where: { id: parsedJobId }, include: jobInclude })
        : Promise.resolve(null),
      hasContactId
        ? prisma.contact.findUnique({
          where: { id: parsedContactId },
          select: { id: true, name: true, email: true, phone: true },
        })
        : Promise.resolve(null),
    ]);

    let resolvedEmail = email ? String(email).toLowerCase().trim() : null;
    if (requestedLead?.clientEmail) {
      resolvedEmail = requestedLead.clientEmail.toLowerCase().trim();
    } else if (requestedJob?.clientEmail) {
      resolvedEmail = requestedJob.clientEmail.toLowerCase().trim();
    } else if (!resolvedEmail && requestedContact?.email) {
      resolvedEmail = requestedContact.email.toLowerCase().trim();
    }

    if (!resolvedEmail && !hasLeadId && !hasJobId && !hasContactId) {
      throw ApiError.badRequest('Provide leadId, jobId, contactId, or email to load client file');
    }

    let leads = [];
    let jobs = [];

    if (hasLeadId && requestedLead) {
      const linkedJobs = await prisma.job.findMany({
        where: {
          OR: [
            { leadId: requestedLead.id },
            ...(hasJobId ? [{ id: parsedJobId }] : []),
          ],
        },
        include: jobInclude,
        orderBy: { createdAt: 'desc' },
      });
      leads = [requestedLead];
      jobs = linkedJobs;
    } else if (hasJobId && requestedJob) {
      const linkedLead = requestedJob.leadId
        ? await prisma.lead.findUnique({ where: { id: requestedJob.leadId }, include: leadInclude })
        : null;
      jobs = [requestedJob];
      leads = linkedLead ? [linkedLead] : [];
    } else if (hasContactId && requestedContact) {
      const contactJobs = await prisma.job.findMany({
        where: {
          OR: [
            { contactId: requestedContact.id },
            ...(resolvedEmail ? [{ clientEmail: resolvedEmail }] : []),
          ],
        },
        include: jobInclude,
        orderBy: { createdAt: 'desc' },
      });
      const contactLeadIds = [...new Set(contactJobs.map((j) => j.leadId).filter(Boolean))];
      const leadOr = [
        ...(contactLeadIds.length ? [{ id: { in: contactLeadIds } }] : []),
        ...(resolvedEmail ? [{ clientEmail: resolvedEmail }] : []),
      ];
      jobs = contactJobs;
      leads = leadOr.length
        ? await prisma.lead.findMany({
          where: { OR: leadOr },
          include: leadInclude,
          orderBy: { createdAt: 'desc' },
        })
        : [];
    } else if (resolvedEmail) {
      [leads, jobs] = await Promise.all([
        prisma.lead.findMany({
          where: { clientEmail: resolvedEmail },
          include: leadInclude,
          orderBy: { createdAt: 'desc' },
        }),
        prisma.job.findMany({
          where: { clientEmail: resolvedEmail },
          include: jobInclude,
          orderBy: { createdAt: 'desc' },
        }),
      ]);
    }

    const primaryLead = requestedLead || leads[0] || null;
    const primaryJob = requestedJob || jobs[0] || null;
    const targetClientName = (primaryLead?.clientName || primaryJob?.clientName || '').trim().toLowerCase();

    const [user, emailContact] = await Promise.all([
      resolvedEmail
        ? prisma.user.findUnique({
          where: { email_role: { email: resolvedEmail, role: 'CUSTOMER' } },
          select: { id: true, name: true, email: true, phone: true, status: true },
        })
        : Promise.resolve(null),
      !primaryJob?.contact && resolvedEmail
        ? prisma.contact.findFirst({
          where: { email: resolvedEmail },
          orderBy: { updatedAt: 'desc' },
          select: { id: true, name: true, email: true, phone: true },
        })
        : Promise.resolve(null),
    ]);

    const matchedContact =
      requestedContact ||
      primaryJob?.contact ||
      (emailContact && (!targetClientName || emailContact.name?.trim().toLowerCase() === targetClientName)
        ? emailContact
        : null);

    const leadIds = [...new Set([...(parsedLeadId ? [parsedLeadId] : []), ...leads.map((l) => l.id)])];
    const jobIds = [...new Set([...(parsedJobId ? [parsedJobId] : []), ...jobs.map((j) => j.id)])];

    const logOr = [];
    if (leadIds.length) logOr.push({ leadId: { in: leadIds } });
    if (jobIds.length) logOr.push({ jobId: { in: jobIds } });

    const finalEmail = resolvedEmail || primaryJob?.clientEmail || primaryLead?.clientEmail || '';
    const emailLogOr = [
      ...(jobIds.length ? [{ jobId: { in: jobIds } }] : []),
      ...(leadIds.length ? [{ leadId: { in: leadIds } }] : []),
      ...(finalEmail ? [{ recipientEmail: finalEmail }] : []),
    ];

    const [callLogs, complaints, messages, emailLogs, rawActivityEvents] = await Promise.all([
      logOr.length
        ? prisma.callLog.findMany({ where: { OR: logOr }, orderBy: { callTime: 'desc' }, take: 50 })
        : Promise.resolve([]),
      logOr.length
        ? prisma.complaintLog.findMany({ where: { OR: logOr }, orderBy: { createdAt: 'desc' }, take: 50 })
        : Promise.resolve([]),
      jobIds.length || user?.id
        ? prisma.message.findMany({
          where: {
            OR: [
              ...(jobIds.length ? [{ jobId: { in: jobIds } }] : []),
              ...(user?.id ? [{ senderId: user.id }] : []),
            ],
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        })
        : Promise.resolve([]),
      emailLogOr.length
        ? prisma.emailLog.findMany({
          where: { OR: emailLogOr },
          orderBy: { sentAt: 'desc' },
          take: 30,
        })
        : Promise.resolve([]),
      logOr.length
        ? prisma.activityEvent.findMany({
          where: { OR: logOr },
          orderBy: { createdAt: 'desc' },
          take: 100,
        })
        : Promise.resolve([]),
    ]);

    const quoteMap = new Map();
    for (const q of [...leads.flatMap((l) => l.quotes || []), ...jobs.flatMap((j) => j.quotes || [])]) {
      if (!quoteMap.has(q.id)) {
        quoteMap.set(q.id, {
          ...q,
          baseFee: q.baseFee !== null && q.baseFee !== undefined ? Number(q.baseFee) : null,
          vatRate: q.vatRate !== null && q.vatRate !== undefined ? Number(q.vatRate) : null,
          vatAmount: q.vatAmount !== null && q.vatAmount !== undefined ? Number(q.vatAmount) : null,
          totalAmount: q.totalAmount !== null && q.totalAmount !== undefined ? Number(q.totalAmount) : null,
        });
      }
    }

    const primaryQuote = [...quoteMap.values()][0] || null;
    const emailLocalPart = finalEmail && finalEmail.includes('@') ? finalEmail.split('@')[0] : '';
    const cleanName = (val) => {
      const s = String(val || '').trim();
      return s && s.toLowerCase() !== 'client' && s.toLowerCase() !== 'unnamed client' ? s : '';
    };
    const resolvedName =
      cleanName(matchedContact?.name) ||
      cleanName(primaryLead?.clientName) ||
      cleanName(primaryJob?.clientName) ||
      cleanName(user?.name) ||
      emailLocalPart ||
      'Client';

    const resolvedPostcode = primaryJob?.postcode || primaryLead?.postcode || null;
    const resolvedAddress =
      primaryJob?.propertyAddress ||
      primaryLead?.propertyAddress ||
      primaryQuote?.propertyAddress ||
      (resolvedPostcode && resolvedPostcode !== 'N/A' ? `Postcode: ${resolvedPostcode}` : null);

    const jobsWithTermsStatus = jobs.map((j) => {
      const activeTerms = Array.isArray(j.terms)
        ? j.terms.filter((t) => !String(t.documentTitle || '').toUpperCase().startsWith('[SUPERSEDED]'))
        : [];
      return {
        ...j,
        termsSigned: activeTerms.some((t) => Boolean(t.signed)),
      };
    });

    return ApiResponse.success(res, {
      client: {
        name: resolvedName,
        email: finalEmail,
        phone: matchedContact?.phone || primaryLead?.clientPhone || primaryJob?.clientPhone || user?.phone || '',
        address: resolvedAddress,
        postcode: resolvedPostcode,
        status: user?.status || null,
        clientType: primaryJob?.clientType || primaryLead?.clientType || 'INDIVIDUAL',
        clientCompanyName: primaryJob?.clientCompanyName || primaryLead?.clientCompanyName || '',
        clientCompanyNumber: primaryJob?.clientCompanyNumber || primaryLead?.clientCompanyNumber || '',
        clientCompanyAddress: primaryJob?.clientCompanyAddress || primaryLead?.clientCompanyAddress || '',
        clientHomeAddress: primaryJob?.clientHomeAddress || primaryLead?.clientHomeAddress || '',
        clientHomePostcode: primaryJob?.clientHomePostcode || primaryLead?.clientHomePostcode || '',
        propertyValue: primaryLead?.estimatedValue ?? (primaryLead?.sourceData?.estimatedPrice != null ? Number(primaryLead.sourceData.estimatedPrice) : null),
        tenure: primaryJob?.tenure || primaryLead?.tenure || primaryLead?.sourceData?.freeholdLeasehold || '',
        listedBuilding: primaryJob?.listedBuilding || primaryLead?.listedBuilding || '',
        propertySize: primaryJob?.propertySize || primaryLead?.propertySize || '',
        propertyType: primaryLead?.propertyType || '',
        bedrooms: primaryJob?.bedrooms ?? primaryLead?.bedrooms ?? primaryLead?.sourceData?.bedrooms ?? null,
        serviceType: primaryJob?.serviceType || primaryLead?.serviceType || '',
        propertyLink:
          primaryJob?.propertyLink ||
          primaryLead?.propertyLink ||
          primaryJob?.terms?.[0]?.customerOrderFieldsJson?.propertyLink ||
          '',
        estateAgentCompanyName:
          primaryJob?.estateAgentCompanyName ||
          primaryJob?.agentCompany?.name ||
          primaryJob?.company?.name ||
          primaryLead?.estateAgentCompanyName ||
          primaryLead?.company?.name ||
          '',
        estateAgentName: primaryJob?.estateAgentName || primaryLead?.estateAgentName || '',
        estateAgentPhone: primaryJob?.estateAgentPhone || primaryLead?.estateAgentPhone || '',
        estateAgentEmail: primaryJob?.estateAgentEmail || primaryLead?.estateAgentEmail || '',
        accessNotes:
          primaryJob?.accessInstructions ||
          primaryJob?.keyCollectionDetails ||
          primaryJob?.clientAccessNote ||
          primaryLead?.sourceData?.rawPayload?.accessNotes ||
          '',
        additionalClients: sanitizeAdditionalClients(primaryJob?.additionalClients || primaryLead?.additionalClients || []),
        source: primaryLead?.source || leads[0]?.source || null,
        lsdFee: primaryLead?.lsdFee != null
          ? Number(primaryLead.lsdFee)
          : (leads.find((l) => l.lsdFee != null)?.lsdFee != null ? Number(leads.find((l) => l.lsdFee != null).lsdFee) : null),
        lsdEstimate: primaryLead?.sourceData?.lsdEstimate ?? primaryLead?.sourceData?.lsdEstimate2 ?? null,
      },
      leads,
      jobs: jobsWithTermsStatus,
      quotes: [...quoteMap.values()],
      callLogs,
      complaints,
      messages,
      emails: emailLogs,
      activityTimeline: rawActivityEvents,
      documents: jobs.flatMap((j) => j.documents || []),
    });
  } catch (error) {
    next(error);
  }
};

async function resolveClientTargets({ email, leadId, jobId, contactId }) {
  let cleanEmail = email ? String(email).trim().toLowerCase() : '';
  const parsedLeadId = leadId ? parseInt(leadId, 10) : null;
  const parsedJobId = jobId ? parseInt(jobId, 10) : null;
  const parsedContactId = contactId ? parseInt(contactId, 10) : null;

  if (!cleanEmail && parsedContactId && !Number.isNaN(parsedContactId)) {
    const contactRow = await prisma.contact.findUnique({
      where: { id: parsedContactId },
      select: { email: true },
    });
    if (contactRow?.email) {
      cleanEmail = String(contactRow.email).trim().toLowerCase();
    }
  }

  const leadOr = [];
  if (parsedLeadId && !Number.isNaN(parsedLeadId)) leadOr.push({ id: parsedLeadId });
  if (cleanEmail) leadOr.push({ clientEmail: cleanEmail });

  const jobOr = [];
  if (parsedJobId && !Number.isNaN(parsedJobId)) jobOr.push({ id: parsedJobId });
  if (parsedLeadId && !Number.isNaN(parsedLeadId)) jobOr.push({ leadId: parsedLeadId });
  if (cleanEmail) jobOr.push({ clientEmail: cleanEmail });

  const [initialLeads, initialJobs, initialUser] = await Promise.all([
    leadOr.length
      ? prisma.lead.findMany({ where: { OR: leadOr }, select: { id: true, clientEmail: true } })
      : Promise.resolve([]),
    jobOr.length
      ? prisma.job.findMany({
        where: { OR: jobOr },
        select: { id: true, clientEmail: true, contactId: true, clientId: true, leadId: true },
      })
      : Promise.resolve([]),
    cleanEmail
      ? prisma.user.findUnique({
        where: { email_role: { email: cleanEmail, role: 'CUSTOMER' } },
        select: { id: true, email: true, role: true },
      })
      : Promise.resolve(null),
  ]);

  if (!cleanEmail) {
    const inferredEmail =
      initialJobs.find((j) => j.clientEmail)?.clientEmail ||
      initialLeads.find((l) => l.clientEmail)?.clientEmail ||
      '';
    cleanEmail = inferredEmail ? String(inferredEmail).trim().toLowerCase() : '';
  }

  const userOr = [];
  if (cleanEmail) userOr.push({ email: cleanEmail, role: 'CUSTOMER' });
  const jobClientIds = [...new Set(initialJobs.map((j) => j.clientId).filter(Boolean))];
  if (jobClientIds.length) userOr.push({ id: { in: jobClientIds }, role: 'CUSTOMER' });

  const matchedUsers = userOr.length
    ? await prisma.user.findMany({
      where: { OR: userOr },
      select: { id: true, email: true, role: true },
    })
    : [];

  const matchingUser = initialUser || matchedUsers[0] || null;
  const customerUserIds = [...new Set(matchedUsers.filter((u) => u.role === 'CUSTOMER').map((u) => u.id))];
  const customerEmails = [
    ...new Set([
      ...(cleanEmail ? [cleanEmail] : []),
      ...matchedUsers.filter((u) => u.role === 'CUSTOMER' && u.email).map((u) => u.email.toLowerCase().trim()),
    ]),
  ];

  // Expand leads & jobs to catch any job linked via clientId or leadId so FK constraints never block deletion
  const expandedLeadOr = [...leadOr];
  for (const l of initialLeads) expandedLeadOr.push({ id: l.id });
  for (const j of initialJobs) {
    if (j.leadId) expandedLeadOr.push({ id: j.leadId });
  }
  for (const ce of customerEmails) expandedLeadOr.push({ clientEmail: ce });

  const leads = expandedLeadOr.length
    ? await prisma.lead.findMany({ where: { OR: expandedLeadOr }, select: { id: true, clientEmail: true } })
    : initialLeads;
  const leadIds = [...new Set(leads.map((l) => l.id))];

  const expandedJobOr = [...jobOr];
  if (leadIds.length) expandedJobOr.push({ leadId: { in: leadIds } });
  if (customerUserIds.length) expandedJobOr.push({ clientId: { in: customerUserIds } });
  for (const ce of customerEmails) expandedJobOr.push({ clientEmail: ce });

  const jobs = expandedJobOr.length
    ? await prisma.job.findMany({
      where: { OR: expandedJobOr },
      select: { id: true, clientEmail: true, contactId: true, clientId: true },
    })
    : initialJobs;

  const jobIds = [...new Set(jobs.map((j) => j.id))];
  const contactIds = [...new Set([
    ...(parsedContactId && !Number.isNaN(parsedContactId) ? [parsedContactId] : []),
    ...jobs.map((j) => j.contactId).filter(Boolean),
  ])];

  return {
    cleanEmail,
    leadIds,
    jobIds,
    contactIds,
    customerUserIds,
    userExists: Boolean(matchingUser),
  };
}

/**
 * POST /api/v1/crm-and-leads/client-file/archive
 * Admin-only: archive a client/duplicate lead/test account (marks leads Lost+historical and cancels active jobs).
 */
export const archiveClientRecord = async (req, res, next) => {
  try {
    const { email, leadId, jobId, contactId } = req.body || {};
    if (!email && !leadId && !jobId && !contactId) {
      throw ApiError.badRequest('Provide email, leadId, jobId, or contactId to archive.');
    }

    const { cleanEmail, leadIds, jobIds, userExists } = await resolveClientTargets({ email, leadId, jobId, contactId });
    if (leadIds.length === 0 && jobIds.length === 0 && !userExists) {
      throw ApiError.notFound('No matching client leads, jobs, or user account found to archive.');
    }

    await prisma.$transaction([
      ...(leadIds.length
        ? [prisma.lead.updateMany({ where: { id: { in: leadIds } }, data: { status: 'LOST', isHistorical: true } })]
        : []),
      ...(jobIds.length
        ? [prisma.job.updateMany({ where: { id: { in: jobIds } }, data: { cancelled: true, isHistorical: true } })]
        : []),
      ...(cleanEmail
        ? [prisma.user.updateMany({ where: { email: cleanEmail, role: 'CUSTOMER' }, data: { status: 'INACTIVE' } })]
        : []),
    ]);

    await logActivity({
      jobId: jobIds[0] || null,
      leadId: leadIds[0] || null,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'CLIENT_ARCHIVED',
      title: 'Client Archived',
      summary: `Client record (${cleanEmail || `Lead #${leadIds[0] || jobIds[0]}`}) archived by ${req.user?.name || req.user?.email || 'Admin'}.`,
    }).catch(() => { });

    return ApiResponse.success(
      res,
      { archivedLeads: leadIds.length, archivedJobs: jobIds.length },
      'Client record archived successfully.'
    );
  } catch (error) {
    next(error);
  }
};

export const unarchiveClientRecord = async (req, res, next) => {
  try {
    const { email, leadId, jobId, contactId } = req.body || {};
    if (!email && !leadId && !jobId && !contactId) {
      throw ApiError.badRequest('Provide email, leadId, jobId, or contactId to unarchive.');
    }

    const { cleanEmail, leadIds, jobIds, userExists } = await resolveClientTargets({ email, leadId, jobId, contactId });
    if (leadIds.length === 0 && jobIds.length === 0 && !userExists) {
      throw ApiError.notFound('No matching client leads, jobs, or user account found to unarchive.');
    }

    await prisma.$transaction([
      ...(leadIds.length
        ? [prisma.lead.updateMany({ where: { id: { in: leadIds } }, data: { status: 'NEW', isHistorical: false } })]
        : []),
      ...(jobIds.length
        ? [prisma.job.updateMany({ where: { id: { in: jobIds } }, data: { cancelled: false, isHistorical: false } })]
        : []),
      ...(cleanEmail
        ? [prisma.user.updateMany({ where: { email: cleanEmail, role: 'CUSTOMER' }, data: { status: 'ACTIVE' } })]
        : []),
    ]);

    await logActivity({
      jobId: jobIds[0] || null,
      leadId: leadIds[0] || null,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'CLIENT_UNARCHIVED',
      title: 'Client Unarchived',
      summary: `Client record (${cleanEmail || `Lead #${leadIds[0] || jobIds[0]}`}) restored to active by ${req.user?.name || req.user?.email || 'Admin'}.`,
    }).catch(() => { });

    return ApiResponse.success(
      res,
      { unarchivedLeads: leadIds.length, unarchivedJobs: jobIds.length },
      'Client record unarchived successfully.'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/crm-and-leads/client-file/delete
 * Admin-only: permanently delete a client/duplicate lead/test account after explicit DELETE confirmation.
 */
export const deleteClientRecord = async (req, res, next) => {
  try {
    const { email, leadId, jobId, contactId, confirmText } = req.body || {};
    if (String(confirmText || '').trim().toUpperCase() !== 'DELETE') {
      throw ApiError.badRequest('Confirmation required: send confirmText="DELETE" to permanently delete.');
    }
    if (!email && !leadId && !jobId && !contactId) {
      throw ApiError.badRequest('Provide email, leadId, jobId, or contactId to delete.');
    }

    const { cleanEmail, leadIds, jobIds, contactIds, customerUserIds } = await resolveClientTargets({ email, leadId, jobId, contactId });
    if (leadIds.length === 0 && jobIds.length === 0 && contactIds.length === 0 && customerUserIds.length === 0 && !cleanEmail) {
      throw ApiError.notFound('No matching client records found to delete.');
    }

    await prisma.$transaction(async (tx) => {
      if (jobIds.length) {
        await tx.customerReview.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.supportTicket.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.activityEvent.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.emailLog.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.callLog.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.complaintLog.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.appointment.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.term.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.invoice.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.quote.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.message.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.auditLog.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.document.deleteMany({ where: { jobId: { in: jobIds } } });
        await tx.conversation.updateMany({ where: { jobId: { in: jobIds } }, data: { jobId: null } });
        await tx.job.deleteMany({ where: { id: { in: jobIds } } });
      }
      if (leadIds.length) {
        await tx.activityEvent.deleteMany({ where: { leadId: { in: leadIds } } });
        await tx.emailLog.deleteMany({ where: { leadId: { in: leadIds } } });
        await tx.callLog.deleteMany({ where: { leadId: { in: leadIds } } });
        await tx.complaintLog.deleteMany({ where: { leadId: { in: leadIds } } });
        await tx.quote.deleteMany({ where: { leadId: { in: leadIds } } });
        await tx.lead.deleteMany({ where: { id: { in: leadIds } } });
      }
      if (contactIds.length || cleanEmail) {
        await tx.contact.deleteMany({
          where: {
            OR: [
              ...(contactIds.length ? [{ id: { in: contactIds } }] : []),
              ...(cleanEmail ? [{ email: cleanEmail }] : []),
            ],
          },
        });
      }
      if (customerUserIds.length) {
        await tx.auditLog.deleteMany({ where: { userId: { in: customerUserIds } } });
        await tx.message.deleteMany({ where: { senderId: { in: customerUserIds } } });
        await tx.conversation.deleteMany({ where: { customerId: { in: customerUserIds } } });
        await tx.job.updateMany({ where: { clientId: { in: customerUserIds } }, data: { clientId: null } });
        await tx.user.deleteMany({ where: { id: { in: customerUserIds }, role: 'CUSTOMER' } });
      }
    });

    return ApiResponse.success(
      res,
      { deletedLeads: leadIds.length, deletedJobs: jobIds.length },
      'Client record permanently deleted.'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/crm-and-leads/client-file/details
 * Admin-only: amend client name, phone, email, and property address across Lead, Job, Contact, and Customer User.
 */
export const updateClientDetails = async (req, res, next) => {
  try {
    const {
      email,
      newEmail,
      name,
      phone,
      propertyAddress,
      postcode,
      propertyLink,
      estimatedValue,
      propertyValue,
      tenure,
      listedBuilding,
      propertySize,
      propertyType,
      bedrooms,
      serviceType,
      clientType,
      clientCompanyName,
      clientCompanyNumber,
      clientCompanyAddress,
      clientHomeAddress,
      clientHomePostcode,
      estateAgentCompanyName,
      agentCompanyName,
      estateAgentName,
      estateAgentPhone,
      estateAgentEmail,
      accessNotes,
      accessInstructions,
      additionalClients,
      leadId,
      jobId,
      contactId,
    } = req.body || {};

    if (!email && !leadId && !jobId && !contactId) {
      throw ApiError.badRequest('Provide email, leadId, jobId, or contactId to update.');
    }

    const trimmedName = name !== undefined ? String(name).trim() : undefined;
    const trimmedPhone = phone !== undefined ? String(phone).trim() : undefined;
    const trimmedAddress = propertyAddress !== undefined ? String(propertyAddress).trim() : undefined;
    const trimmedPostcode = postcode !== undefined ? String(postcode).trim().toUpperCase() : undefined;
    const trimmedNewEmail = newEmail !== undefined ? String(newEmail).trim().toLowerCase() : undefined;

    if (trimmedName !== undefined && !trimmedName) {
      throw ApiError.badRequest('Client name cannot be empty.');
    }
    if (trimmedNewEmail !== undefined && trimmedNewEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedNewEmail)) {
      throw ApiError.badRequest('Please provide a valid email address.');
    }

    const { cleanEmail, leadIds, jobIds, contactIds } = await resolveClientTargets({ email, leadId, jobId, contactId });
    const effectiveEmail = cleanEmail || '';

    const leadUpdate = {};
    if (trimmedName !== undefined) leadUpdate.clientName = trimmedName;
    if (trimmedPhone !== undefined) leadUpdate.clientPhone = trimmedPhone || null;
    if (trimmedNewEmail !== undefined && trimmedNewEmail) leadUpdate.clientEmail = trimmedNewEmail;
    if (trimmedAddress !== undefined) leadUpdate.propertyAddress = trimmedAddress;
    if (trimmedPostcode !== undefined) leadUpdate.postcode = trimmedPostcode || 'N/A';
    if (propertyLink !== undefined) leadUpdate.propertyLink = String(propertyLink).trim() || null;
    if (tenure !== undefined) leadUpdate.tenure = String(tenure).trim() || null;
    if (listedBuilding !== undefined) leadUpdate.listedBuilding = String(listedBuilding).trim() || null;
    if (propertySize !== undefined) leadUpdate.propertySize = String(propertySize).trim() || null;
    if (propertyType !== undefined) leadUpdate.propertyType = String(propertyType).trim() || null;
    if (serviceType !== undefined && String(serviceType).trim()) {
      leadUpdate.serviceType = String(serviceType).trim();
      if (!leadUpdate.serviceType.toLowerCase().includes('needs review')) {
        leadUpdate.needsReview = false;
      }
    }
    if (bedrooms !== undefined) {
      const bStr = String(bedrooms ?? '').trim();
      if (!bStr) {
        leadUpdate.bedrooms = null;
      } else {
        const bNum = parseInt(bStr, 10);
        if (!Number.isNaN(bNum) && bNum >= 0) leadUpdate.bedrooms = bNum;
      }
    }
    const rawEstimatedValue = estimatedValue !== undefined ? estimatedValue : propertyValue;
    if (rawEstimatedValue !== undefined) {
      const cleanedVal = String(rawEstimatedValue ?? '').replace(/[£,\s]/g, '').trim();
      if (!cleanedVal) {
        leadUpdate.estimatedValue = null;
      } else {
        const parsedVal = Number(cleanedVal);
        if (!Number.isNaN(parsedVal) && parsedVal >= 0) {
          leadUpdate.estimatedValue = parsedVal;
        }
      }
    }
    if (clientType !== undefined) leadUpdate.clientType = String(clientType).toUpperCase() === 'COMPANY' ? 'COMPANY' : 'INDIVIDUAL';
    if (clientCompanyName !== undefined) leadUpdate.clientCompanyName = String(clientCompanyName).trim() || null;
    if (clientCompanyNumber !== undefined) leadUpdate.clientCompanyNumber = String(clientCompanyNumber).trim() || null;
    const resolvedAgentCompanyName = estateAgentCompanyName !== undefined ? estateAgentCompanyName : agentCompanyName;
    if (clientCompanyAddress !== undefined) leadUpdate.clientCompanyAddress = String(clientCompanyAddress).trim() || null;
    if (clientHomeAddress !== undefined) leadUpdate.clientHomeAddress = String(clientHomeAddress).trim() || null;
    if (clientHomePostcode !== undefined) leadUpdate.clientHomePostcode = String(clientHomePostcode).trim().toUpperCase() || null;
    if (resolvedAgentCompanyName !== undefined) leadUpdate.estateAgentCompanyName = String(resolvedAgentCompanyName).trim() || null;
    if (estateAgentName !== undefined) leadUpdate.estateAgentName = String(estateAgentName).trim() || null;
    if (estateAgentPhone !== undefined) leadUpdate.estateAgentPhone = String(estateAgentPhone).trim() || null;
    if (estateAgentEmail !== undefined) leadUpdate.estateAgentEmail = String(estateAgentEmail).trim() || null;
    if (additionalClients !== undefined) leadUpdate.additionalClients = sanitizeAdditionalClients(additionalClients);

    const jobUpdate = {};
    if (trimmedName !== undefined) jobUpdate.clientName = trimmedName;
    if (trimmedPhone !== undefined) jobUpdate.clientPhone = trimmedPhone || null;
    if (trimmedNewEmail !== undefined && trimmedNewEmail) jobUpdate.clientEmail = trimmedNewEmail;
    if (trimmedAddress !== undefined) jobUpdate.propertyAddress = trimmedAddress;
    if (trimmedPostcode !== undefined) jobUpdate.postcode = trimmedPostcode || 'N/A';
    if (propertyLink !== undefined) jobUpdate.propertyLink = String(propertyLink).trim() || null;
    if (tenure !== undefined) jobUpdate.tenure = String(tenure).trim() || null;
    if (listedBuilding !== undefined) jobUpdate.listedBuilding = String(listedBuilding).trim() || null;
    if (propertySize !== undefined) jobUpdate.propertySize = String(propertySize).trim() || null;
    if (serviceType !== undefined && String(serviceType).trim()) {
      jobUpdate.serviceType = String(serviceType).trim();
    }
    if (bedrooms !== undefined) {
      const bStr = String(bedrooms ?? '').trim();
      if (!bStr) {
        jobUpdate.bedrooms = null;
      } else {
        const bNum = parseInt(bStr, 10);
        if (!Number.isNaN(bNum) && bNum >= 0) jobUpdate.bedrooms = bNum;
      }
    }
    if (clientType !== undefined) jobUpdate.clientType = String(clientType).toUpperCase() === 'COMPANY' ? 'COMPANY' : 'INDIVIDUAL';
    if (clientCompanyName !== undefined) jobUpdate.clientCompanyName = String(clientCompanyName).trim() || null;
    if (clientCompanyNumber !== undefined) jobUpdate.clientCompanyNumber = String(clientCompanyNumber).trim() || null;
    if (clientCompanyAddress !== undefined) jobUpdate.clientCompanyAddress = String(clientCompanyAddress).trim() || null;
    if (clientHomeAddress !== undefined) jobUpdate.clientHomeAddress = String(clientHomeAddress).trim() || null;
    if (clientHomePostcode !== undefined) jobUpdate.clientHomePostcode = String(clientHomePostcode).trim().toUpperCase() || null;
    if (resolvedAgentCompanyName !== undefined) jobUpdate.estateAgentCompanyName = String(resolvedAgentCompanyName).trim() || null;
    if (estateAgentName !== undefined) jobUpdate.estateAgentName = String(estateAgentName).trim() || null;
    if (estateAgentPhone !== undefined) jobUpdate.estateAgentPhone = String(estateAgentPhone).trim() || null;
    if (estateAgentEmail !== undefined) jobUpdate.estateAgentEmail = String(estateAgentEmail).trim() || null;
    const resolvedAccessNotes = accessNotes !== undefined ? accessNotes : accessInstructions;
    if (resolvedAccessNotes !== undefined) jobUpdate.accessInstructions = String(resolvedAccessNotes).trim() || null;
    if (additionalClients !== undefined) jobUpdate.additionalClients = sanitizeAdditionalClients(additionalClients);

    const contactUpdate = {};
    if (trimmedName !== undefined) contactUpdate.name = trimmedName;
    if (trimmedPhone !== undefined) contactUpdate.phone = trimmedPhone || null;
    if (trimmedNewEmail !== undefined && trimmedNewEmail) contactUpdate.email = trimmedNewEmail;

    if (trimmedNewEmail && effectiveEmail && trimmedNewEmail !== effectiveEmail) {
      const conflictUser = await prisma.user.findUnique({
        where: { email_role: { email: trimmedNewEmail, role: 'CUSTOMER' } },
        select: { id: true },
      });
      if (conflictUser) {
        throw ApiError.conflict(`A customer account with email ${trimmedNewEmail} already exists.`);
      }
    }

    await prisma.$transaction(async (tx) => {
      if (leadIds.length && Object.keys(leadUpdate).length > 0) {
        await tx.lead.updateMany({ where: { id: { in: leadIds } }, data: leadUpdate });
      }
      if (jobIds.length && Object.keys(jobUpdate).length > 0) {
        await tx.job.updateMany({ where: { id: { in: jobIds } }, data: jobUpdate });
      }
      if ((contactIds.length || effectiveEmail) && Object.keys(contactUpdate).length > 0) {
        await tx.contact.updateMany({
          where: {
            OR: [
              ...(contactIds.length ? [{ id: { in: contactIds } }] : []),
              ...(effectiveEmail ? [{ email: effectiveEmail }] : []),
            ],
          },
          data: contactUpdate,
        });
      }
      if (effectiveEmail && (trimmedName !== undefined || trimmedPhone !== undefined || trimmedNewEmail)) {
        const userUpdate = {};
        if (trimmedName !== undefined) userUpdate.name = trimmedName;
        if (trimmedPhone !== undefined) userUpdate.phone = trimmedPhone || null;
        if (trimmedNewEmail && trimmedNewEmail !== effectiveEmail) userUpdate.email = trimmedNewEmail;
        if (Object.keys(userUpdate).length > 0) {
          await tx.user.updateMany({
            where: { email: effectiveEmail, role: 'CUSTOMER' },
            data: userUpdate,
          });
        }
      }
    });

    await logActivity({
      jobId: jobIds[0] || null,
      leadId: leadIds[0] || null,
      actorType: 'ADMIN',
      actorId: req.user?.id || null,
      type: 'CLIENT_DETAILS_UPDATED',
      title: 'Client Details Updated',
      summary: `Client details amended by ${req.user?.name || req.user?.email || 'Admin'}.`,
    }).catch(() => { });

    return ApiResponse.success(
      res,
      {
        name: trimmedName,
        email: trimmedNewEmail || effectiveEmail,
        phone: trimmedPhone,
        propertyAddress: trimmedAddress,
        postcode: trimmedPostcode,
      },
      'Client details updated successfully.'
    );
  } catch (error) {
    next(error);
  }
};

