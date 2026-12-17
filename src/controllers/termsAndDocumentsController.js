import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendTermsProposalEmail } from '../services/emailService.js';
import { generateTermReference } from '../utils/references.js';
import {
  TERMS_TEMPLATE_CATALOG,
  SERVICE_GROUPS,
  PROPOSED_SERVICE_MAPPING,
  getTermsConfig,
  updateTermsConfig,
  renderTermsFromTemplate,
  getMissingFieldsForTemplate,
} from '../services/termsTemplateService.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { formatClientPartyLabel } from '../utils/clientParty.js';
import {
  CLIENT_REQUIREMENTS_DIR,
  CLIENT_TERMS_SOURCES,
  ensureTermsTemplatesSeeded,
} from '../services/termsImporterService.js';
import { buildDocumentDownloadUrl } from '../utils/fileStorage.js';
import { logActivity } from '../services/activityService.js';
import {
  VALUATION_PACK_TEMPLATE_IDS,
  validateApprovalChecklistComplete,
  getMissingValuationScheduleFields,
  validateVerifiedValuerForPack,
  buildDefaultApprovalChecklist,
} from '../services/termsContractPackService.js';

/**
 * Superadmin Menu 9: Terms & Documents (Legal Terms, Digital Signature Audit)
 */
export const getTermsAndDocuments = async (req, res, next) => {
  try {
    const { signed, jobId } = req.query;
    const where = {};

    if (signed !== undefined) where.signed = signed === 'true';
    if (jobId) where.jobId = parseInt(jobId);

    const rawTerms = await prisma.term.findMany({
      where,
      include: {
        job: {
          select: {
            id: true,
            reference: true,
            propertyAddress: true,
            clientName: true,
            clientEmail: true,
            documents: {
              where: { type: 'SIGNED_TERMS' },
              select: { id: true, originalName: true, createdAt: true },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const terms = rawTerms.map((t) => {
      const signedDoc = t.job?.documents?.[0] || null;
      return {
        ...t,
        signedPdfUrl: signedDoc ? buildDocumentDownloadUrl(signedDoc.id) : null,
      };
    });

    return ApiResponse.success(res, { terms, total: terms.length });
  } catch (error) {
    next(error);
  }
};

export const getTermsMetrics = async (req, res, next) => {
  try {
    const [totalTerms, signedCount, pendingCount] = await Promise.all([
      prisma.term.count(),
      prisma.term.count({ where: { signed: true } }),
      prisma.term.count({ where: { signed: false } }),
    ]);

    return ApiResponse.success(res, {
      issuedAgreements: totalTerms,
      executedDigitally: signedCount,
      pendingSignatures: pendingCount,
      complianceRate: totalTerms > 0 ? `${((signedCount / totalTerms) * 100).toFixed(0)}%` : '100%',
    });
  } catch (error) {
    next(error);
  }
};

export const getTermsTemplates = async (req, res, next) => {
  try {
    await ensureTermsTemplatesSeeded();
    const [{ serviceMapping, templateVersions }, company, dbRows] = await Promise.all([
      getTermsConfig(),
      getCompanyConfig(),
      prisma.termsTemplateVersion.findMany({
        orderBy: [{ templateId: 'asc' }, { versionNumber: 'desc' }],
      }),
    ]);

    const latestByTemplate = new Map();
    const approvedByTemplate = new Map();
    for (const row of dbRows) {
      if (!latestByTemplate.has(row.templateId)) {
        latestByTemplate.set(row.templateId, row);
      }
      if (row.status === 'APPROVED' && !approvedByTemplate.has(row.templateId)) {
        approvedByTemplate.set(row.templateId, row);
      }
    }

    const templates = TERMS_TEMPLATE_CATALOG.map((t) => {
      const latest = latestByTemplate.get(t.templateId);
      const approved = approvedByTemplate.get(t.templateId);
      const mappedServices = SERVICE_GROUPS.filter((g) => serviceMapping[g.key] === t.templateId);
      const rawText = latest?.contentText || '';
      const missingFields = getMissingFieldsForTemplate(rawText, company);

      return {
        ...t,
        title: latest?.title || t.title,
        sourceDoc: latest?.sourceFileName || t.sourceDoc,
        sourceFileName: latest?.sourceFileName || t.sourceDoc,
        versionNumber: latest?.versionNumber || 1,
        version: templateVersions[t.templateId]?.templateVersion || latest?.versionLabel || t.version,
        effectiveFrom: templateVersions[t.templateId]?.effectiveFrom || latest?.effectiveDate || t.effectiveFrom,
        status: latest?.status || 'DRAFT',
        archived: Boolean(latest?.archived || t.archived),
        offeredForNewJobs: !(latest?.archived || t.archived),
        hasApprovedVersion: Boolean(approved),
        approvedAt: approved?.approvedAt || latest?.approvedAt || null,
        dbVersionId: latest?.id || null,
        approvalChecklist: latest?.approvalChecklistJson || (VALUATION_PACK_TEMPLATE_IDS.has(t.templateId) ? buildDefaultApprovalChecklist() : null),
        hasInternalChecklist: Boolean(latest?.sectionsJson?.INTERNAL_REVIEW_CHECKLIST || VALUATION_PACK_TEMPLATE_IDS.has(t.templateId)),
        sections: latest?.sectionsJson || null,
        mappedServices,
        missingFields,
        contentText: rawText,
      };
    });

    return ApiResponse.success(res, {
      templates,
      serviceGroups: SERVICE_GROUPS,
      serviceMapping,
      proposedMapping: PROPOSED_SERVICE_MAPPING,
      templateVersions,
    });
  } catch (error) {
    next(error);
  }
};

export const updateTemplateChecklist = async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const { checklist } = req.body || {};
    const latest = await prisma.termsTemplateVersion.findFirst({
      where: { templateId },
      orderBy: { versionNumber: 'desc' },
    });
    if (!latest) {
      throw ApiError.notFound(`Terms template '${templateId}' not found in database.`);
    }

    const base = Array.isArray(latest.approvalChecklistJson)
      ? latest.approvalChecklistJson
      : buildDefaultApprovalChecklist();
    const incomingMap = new Map((Array.isArray(checklist) ? checklist : []).map((c) => [c.key, c]));
    const nowIso = new Date().toISOString();

    const merged = base.map((item) => {
      const inc = incomingMap.get(item.key);
      if (!inc) return item;
      const isChecked = Boolean(inc.checked);
      return {
        ...item,
        checked: isChecked,
        checkedById: isChecked ? (inc.checkedById || req.user.id) : null,
        checkedByName: isChecked ? (inc.checkedByName || req.user.name || req.user.email) : null,
        checkedAt: isChecked ? (inc.checkedAt || nowIso) : null,
      };
    });

    const updated = await prisma.termsTemplateVersion.update({
      where: { id: latest.id },
      data: { approvalChecklistJson: merged },
    });

    return ApiResponse.success(res, { templateVersion: updated }, 'Template approval checklist updated');
  } catch (error) {
    next(error);
  }
};

export const updateJobValuationSchedule = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    if (isNaN(jobId)) throw ApiError.badRequest('Invalid jobId');

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound('Job not found');

    const { valuationSchedule, valuerId } = req.body || {};
    const updateData = {};
    if (valuationSchedule && typeof valuationSchedule === 'object') {
      updateData.valuationScheduleJson = valuationSchedule;
    }
    if (valuerId !== undefined) {
      updateData.valuerId = valuerId ? parseInt(valuerId, 10) : null;
    }

    const updated = await prisma.job.update({
      where: { id: jobId },
      data: updateData,
    });

    const missingScheduleFields = getMissingValuationScheduleFields(updated);
    const valuerCheck = await validateVerifiedValuerForPack(updated);

    return ApiResponse.success(
      res,
      {
        job: updated,
        missingScheduleFields,
        valuerValid: valuerCheck.valid,
        valuerReason: valuerCheck.reason,
      },
      'Valuation schedule updated'
    );
  } catch (error) {
    next(error);
  }
};

export const approveTermsTemplate = async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const latest = await prisma.termsTemplateVersion.findFirst({
      where: { templateId },
      orderBy: { versionNumber: 'desc' },
    });
    if (!latest) {
      throw ApiError.notFound(`Terms template '${templateId}' not found in database.`);
    }

    const requiresChecklist =
      VALUATION_PACK_TEMPLATE_IDS.has(templateId) ||
      Boolean(latest.sectionsJson?.INTERNAL_REVIEW_CHECKLIST);

    let checklistToSave = latest.approvalChecklistJson;
    if (Array.isArray(req.body?.checklist)) {
      const nowIso = new Date().toISOString();
      checklistToSave = req.body.checklist.map((item) => ({
        ...item,
        checked: Boolean(item.checked),
        checkedById: item.checked ? (item.checkedById || req.user.id) : null,
        checkedByName: item.checked ? (item.checkedByName || req.user.name || req.user.email) : null,
        checkedAt: item.checked ? (item.checkedAt || nowIso) : null,
      }));
    }

    if (requiresChecklist) {
      const check = validateApprovalChecklistComplete(checklistToSave);
      if (!check.complete) {
        throw ApiError.badRequest(
          `OWNER must complete all review checklist items before approving: missing ${check.missing.join(', ')}`
        );
      }
    }

    const updated = await prisma.termsTemplateVersion.update({
      where: { id: latest.id },
      data: {
        status: 'APPROVED',
        archived: false,
        approvalChecklistJson: checklistToSave,
        approvedById: req.user.id,
        approvedAt: new Date(),
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'TERMS_TEMPLATE_APPROVED',
        details: `${req.user.email} approved terms template ${templateId} v${updated.versionNumber}`,
        ipAddress: req.ip || null,
      },
    }).catch(() => {});

    return ApiResponse.success(res, { templateVersion: updated }, 'Terms template approved for customer dispatch.');
  } catch (error) {
    next(error);
  }
};

export const updateTermsTemplateContent = async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const rawContent = typeof req.body?.contentText === 'string' ? req.body.contentText : '';
    if (!rawContent.trim()) {
      throw ApiError.badRequest('Template content cannot be empty.');
    }

    const latest = await prisma.termsTemplateVersion.findFirst({
      where: { templateId },
      orderBy: { versionNumber: 'desc' },
    });
    const catalogMeta = TERMS_TEMPLATE_CATALOG.find((t) => t.templateId === templateId);
    if (!latest && !catalogMeta) {
      throw ApiError.notFound(`Terms template '${templateId}' not found.`);
    }

    const crypto = await import('crypto');
    const fileHash = crypto.createHash('sha256').update(rawContent).digest('hex');
    const nextVersionNumber = (latest?.versionNumber || 0) + 1;
    const now = new Date();

    const saved = await prisma.termsTemplateVersion.create({
      data: {
        templateId,
        title: (typeof req.body?.title === 'string' && req.body.title.trim()) || latest?.title || catalogMeta?.title || templateId,
        sourceFileName: latest?.sourceFileName || catalogMeta?.sourceDoc || `${templateId}.md`,
        sourceFilePath: latest?.sourceFilePath || `db://edited/${templateId}`,
        fileHash,
        versionNumber: nextVersionNumber,
        versionLabel: latest?.versionLabel || catalogMeta?.version || '2026-11',
        effectiveDate: latest?.effectiveDate || catalogMeta?.effectiveFrom || now.toISOString().slice(0, 10),
        status: 'APPROVED',
        contentText: rawContent,
        sectionsJson: latest?.sectionsJson || null,
        approvalChecklistJson: latest?.approvalChecklistJson || null,
        archived: false,
        approvedById: req.user.id,
        approvedAt: now,
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'TERMS_TEMPLATE_EDITED',
        details: `${req.user.email} updated & approved terms template ${templateId} v${saved.versionNumber}`,
        ipAddress: req.ip || null,
      },
    }).catch(() => {});

    return ApiResponse.success(res, { templateVersion: saved }, 'Terms template updated and approved in database.');
  } catch (error) {
    next(error);
  }
};

export const downloadOriginalTermsTemplate = async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const latest = await prisma.termsTemplateVersion.findFirst({
      where: { templateId },
      orderBy: { versionNumber: 'desc' },
      select: { sourceFileName: true, sourceFilePath: true },
    });
    const catalogSrc = CLIENT_TERMS_SOURCES.find((s) => s.templateId === templateId);
    const relPath = latest?.sourceFilePath || catalogSrc?.relPath;
    if (!relPath) {
      throw ApiError.notFound(`Original source file not found for '${templateId}'.`);
    }

    const absPath = path.resolve(CLIENT_REQUIREMENTS_DIR, relPath);
    if (!absPath.startsWith(path.resolve(CLIENT_REQUIREMENTS_DIR)) || !fs.existsSync(absPath)) {
      throw ApiError.notFound('Original terms source file is missing on disk.');
    }

    return res.download(absPath, latest?.sourceFileName || path.basename(absPath));
  } catch (error) {
    next(error);
  }
};

export const saveTermsConfig = async (req, res, next) => {
  try {
    const { serviceMapping, templateVersions } = req.body || {};
    const updated = await updateTermsConfig({
      serviceMapping,
      templateVersions,
      userId: req.user?.id || null,
      ipAddress: req.ip || null,
    });
    return ApiResponse.success(res, updated, 'Terms template mapping & versions updated');
  } catch (error) {
    next(error);
  }
};

export const previewTermsAgreement = async (req, res, next) => {
  try {
    const { jobId, serviceType, templateId } = req.body || {};
    let job = null;
    if (jobId) {
      job = await prisma.job.findUnique({
        where: { id: parseInt(jobId, 10) },
        include: {
          surveyor: { select: { name: true } },
          quotes: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      });
    }
    const rendered = await renderTermsFromTemplate({
      serviceType: serviceType || job?.serviceType || '',
      templateId: templateId || null,
      job: job || {},
      quote: job?.quotes?.[0] || null,
    });
    return ApiResponse.success(res, rendered);
  } catch (error) {
    next(error);
  }
};

export const resendTermsAgreement = async (req, res, next) => {
  try {
    const termId = parseInt(req.params.id, 10);
    const { clientEmail: overrideEmail, clientName: overrideName } = req.body || {};
    const term = await prisma.term.findUnique({
      where: { id: termId },
      include: { job: true },
    });
    if (!term) {
      throw ApiError.notFound('Terms agreement not found');
    }
    const recipientEmail = (overrideEmail || term.clientEmail || term.job?.clientEmail || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw ApiError.badRequest('Client email is required to resend terms');
    }
    const resolvedClientName = (overrideName || term.clientName || term.job?.clientName || 'Valued Client').trim();
    const emailRes = await sendTermsProposalEmail({
      to: recipientEmail,
      clientName: resolvedClientName,
      jobRef: term.job?.reference || term.reference,
      propertyAddress: term.job?.propertyAddress || 'Subject Property',
      surveyType: term.job?.serviceType || 'RICS Property Survey',
      documentTitle: term.documentTitle,
    });
    return ApiResponse.success(
      res,
      { termId: term.id, emailSent: Boolean(emailRes?.success), emailError: emailRes?.error || null },
      emailRes?.success ? 'Terms of Engagement resent to customer' : `Resend logged (Email: ${emailRes?.error || 'not configured'})`
    );
  } catch (error) {
    next(error);
  }
};

export const issueTermsAgreement = async (req, res, next) => {
  try {
    const {
      jobId,
      documentTitle,
      templateId,
      serviceType,
      clientName,
      clientEmail,
      clientPhone,
      propertyAddress,
      postcode,
      baseFee,
    } = req.body;

    let job = null;
    if (jobId !== undefined && jobId !== null && String(jobId).trim() !== '') {
      const numericId = Number(jobId);
      const jobInclude = {
        surveyor: { select: { name: true } },
        quotes: { orderBy: { createdAt: 'desc' }, take: 1 },
      };
      if (Number.isInteger(numericId) && numericId > 0) {
        job = await prisma.job.findUnique({
          where: { id: numericId },
          include: jobInclude,
        });
      } else {
        job = await prisma.job.findFirst({
          where: { reference: String(jobId).trim() },
          include: jobInclude,
        });
      }
    }

    if (!job) {
      throw ApiError.notFound('Survey job not found for terms dispatch.');
    }

    const acceptedQuote = await prisma.quote.findFirst({
      where: { jobId: job.id, status: 'ACCEPTED' },
    });
    const quoteForTerms =
      acceptedQuote ||
      job.quotes?.[0] ||
      (baseFee && Number(baseFee) > 0 ? { totalAmount: Number(baseFee) * 1.2 } : null);

    const recipientEmail = (clientEmail || job.clientEmail || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw ApiError.badRequest('Valid client email is required to dispatch terms.');
    }

    // App-layer uniqueness guard: one active term per job (non-superseded)
    const existingActiveTerm = await prisma.term.findFirst({
      where: {
        jobId: job.id,
        NOT: { documentTitle: { startsWith: '[SUPERSEDED]' } },
      },
    });
    if (existingActiveTerm) {
      if (!existingActiveTerm.signed) {
        const resendRes = await sendTermsProposalEmail({
          to: recipientEmail,
          clientName: (clientName || existingActiveTerm.clientName || job.clientName || 'Valued Client').trim(),
          jobRef: job.reference,
          propertyAddress: propertyAddress || job.propertyAddress,
          surveyType: serviceType || job.serviceType,
          documentTitle: existingActiveTerm.documentTitle,
        });
        return ApiResponse.success(
          res,
          {
            term: existingActiveTerm,
            emailSent: Boolean(resendRes?.success),
            emailError: resendRes?.error || null,
            resent: true,
          },
          resendRes?.success
            ? 'Existing unsigned Terms of Engagement resent to customer'
            : `Existing Terms found (Email delivery failed: ${resendRes?.error || 'not configured'})`
        );
      }
      throw ApiError.conflict(`An active signed term already exists for this job (${existingActiveTerm.reference}). Supersede it before creating a new one.`);
    }

    const reference = await generateTermReference();

    const effectiveJob = {
      ...job,
      clientName: clientName || job.clientName,
      clientEmail: recipientEmail,
      clientPhone: clientPhone || job.clientPhone,
      propertyAddress: propertyAddress || job.propertyAddress,
      postcode: postcode || job.postcode,
      serviceType: serviceType || job.serviceType,
    };

    const rendered = await renderTermsFromTemplate({
      serviceType: effectiveJob.serviceType,
      templateId: templateId || null,
      job: effectiveJob,
      quote: quoteForTerms,
      strict: true,
      preferApproved: true,
    });

    // Enforce OWNER approval rule when DB-imported template versions exist for this templateId
    const dbCount = await prisma.termsTemplateVersion.count({
      where: { templateId: rendered.templateId },
    });
    if (dbCount > 0) {
      const approvedVersion = await prisma.termsTemplateVersion.findFirst({
        where: { templateId: rendered.templateId, status: 'APPROVED' },
        orderBy: { versionNumber: 'desc' },
      });
      if (!approvedVersion) {
        throw ApiError.badRequest(
          `Terms template "${rendered.documentTitle}" is still in DRAFT status. An OWNER must approve it in Settings before sending to customers.`
        );
      }
    }

    if (VALUATION_PACK_TEMPLATE_IDS.has(rendered.templateId)) {
      const missingSchedule = getMissingValuationScheduleFields(job);
      if (missingSchedule.length > 0) {
        throw ApiError.badRequest(
          `Valuation schedule is incomplete. Missing required fields: ${missingSchedule.map((f) => f.label).join(', ')}`
        );
      }
      const valuerCheck = await validateVerifiedValuerForPack(job);
      if (!valuerCheck.valid) {
        throw ApiError.badRequest(valuerCheck.reason);
      }
    }

    const partyClientName = formatClientPartyLabel({
      clientName: clientName || job.clientName || 'Valued Client',
      clientType: job.clientType || 'INDIVIDUAL',
      clientCompanyName: job.clientCompanyName || '',
      additionalClients: job.additionalClients || [],
    });

    const term = await prisma.term.create({
      data: {
        reference,
        jobId: job.id,
        clientName: partyClientName,
        clientEmail: recipientEmail,
        documentTitle: documentTitle || rendered.documentTitle,
        templateId: rendered.templateId,
        templateVersion: rendered.templateVersion,
        content: rendered.renderedContent,
        signed: false,
        sentAt: new Date(),
      },
    });

    await logActivity({
      jobId: job.id,
      leadId: job.leadId || null,
      type: 'TERMS_SENT',
      actorType: req.user?.role || 'ADMIN',
      actorId: req.user?.id || null,
      summary: `Terms of Engagement ${term.reference} sent`,
      dedupeKey: `terms-sent-${term.id}`,
      metadata: { termId: term.id, reference: term.reference },
    }).catch(() => {});

    let emailSent = false;
    let emailError = null;
    if (recipientEmail && recipientEmail.includes('@')) {
      const emailRes = await sendTermsProposalEmail({
        to: recipientEmail,
        clientName: partyClientName,
        jobRef: job.reference,
        propertyAddress: job.propertyAddress,
        surveyType: job.serviceType,
        documentTitle: term.documentTitle,
      });
      emailSent = Boolean(emailRes?.success);
      emailError = emailRes?.error || null;
    }

    return ApiResponse.created(
      res,
      { term, emailSent, emailError },
      emailSent
        ? 'Terms of Engagement dispatched and emailed to customer for signature'
        : `Terms of Engagement created in portal (Email delivery failed: ${emailError || 'Resend not configured'})`
    );
  } catch (error) {
    next(error);
  }
};

export const markTermSigned = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { signatureData, signerIp } = req.body;
    const termId = parseInt(id, 10);

    const existingTerm = await prisma.term.findUnique({ where: { id: termId } });
    if (!existingTerm) {
      throw ApiError.notFound('Terms agreement not found');
    }

    const signedAt = new Date();
    const resolvedIp =
      signerIp ||
      req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      req.ip ||
      'unknown';
    const userAgent = req.headers['user-agent'] || 'Unknown';
    const hashData = `${termId}|${existingTerm.jobId}|${existingTerm.clientEmail}|${signedAt.toISOString()}|${resolvedIp}|${userAgent}`;
    const tamperAuditHash = crypto.createHash('sha256').update(hashData).digest('hex');

    const term = await prisma.term.update({
      where: { id: termId },
      data: {
        signed: true,
        signatureData: signatureData || 'Digital Signature',
        signedAt,
        signerIp: resolvedIp,
        tamperAuditHash,
      },
    });

    return ApiResponse.success(res, { term }, 'Terms marked as signed successfully');
  } catch (error) {
    next(error);
  }
};

export const getAuditCertificate = async (req, res, next) => {
  try {
    const { id } = req.params;
    const term = await prisma.term.findUnique({
      where: { id: parseInt(id) },
      include: { job: true },
    });

    if (!term) {
      throw ApiError.notFound('Terms record not found');
    }

    if (!term.signed) {
      throw ApiError.badRequest('This agreement has not been digitally signed yet');
    }

    const certificate = {
      agreementReference: term.reference,
      jobReference: term.job.reference,
      propertyAddress: term.job.propertyAddress,
      clientName: term.clientName,
      clientEmail: term.clientEmail,
      signedTimestampUTC: term.signedAt,
      signerIpAddress: term.signerIp,
      signerUserAgent: term.signerUserAgent,
      cryptographicSha256Hash: term.tamperAuditHash,
      legalStatus: 'Legally Executed & Audit Certified (UK Property Act Compliant)',
    };

    return ApiResponse.success(res, { certificate });
  } catch (error) {
    next(error);
  }
};

