import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  ATTACHMENT_CATEGORIES,
  PROTECTED_ATTACHMENTS_DIR,
  WELCOME_SERVICE_SPECS,
  ensureStageTemplatesSeeded,
  getWelcomeServiceMapping,
  loadServiceAttachmentsAsync,
  renderStage2QuoteEmail,
  renderTemplateStrict,
  renderWelcomeEmailForService,
  sendStage1WelcomeEmail,
  stripAttachmentMentionWhenEmpty,
} from '../services/twoStageEmailService.js';
import { getFrontendBaseUrl } from '../services/emailService.js';
import { sendViaProvider } from '../services/emailProvider.js';
import { STORAGE_ROOT, ensureDir, toRelativeStoragePath } from '../utils/fileStorage.js';

const SERVICE_SLUGS = ATTACHMENT_CATEGORIES.map((c) => c.slug);
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

function validateUploadedPdf(file) {
  if (!file || !file.buffer) {
    throw ApiError.badRequest('PDF file is required.');
  }
  if (file.size > MAX_ATTACHMENT_BYTES || file.buffer.length > MAX_ATTACHMENT_BYTES) {
    throw ApiError.badRequest('PDF file exceeds the 10 MB size limit.');
  }
  const header = file.buffer.subarray(0, 5).toString('utf8');
  if (header !== '%PDF-') {
    throw ApiError.badRequest('Only valid PDF files (%PDF-) are permitted.');
  }
}

function storeProtectedAttachmentFile(serviceSlug, file) {
  const dir = path.join(PROTECTED_ATTACHMENTS_DIR, serviceSlug);
  ensureDir(dir);
  const baseSafe = path.basename(file.originalname || 'attachment.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  const originalName = baseSafe.toLowerCase().endsWith('.pdf') ? baseSafe : `${baseSafe}.pdf`;
  const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${originalName}`;
  const absPath = path.join(dir, storedName);
  fs.writeFileSync(absPath, file.buffer);
  return {
    originalName,
    storedName,
    storagePath: toRelativeStoragePath(absPath),
    sizeBytes: file.buffer.length,
  };
}

export const listStageTemplates = async (req, res, next) => {
  try {
    const templates = await ensureStageTemplatesSeeded();
    const serviceMapping = await getWelcomeServiceMapping();
    const serviceSpecs = Object.values(WELCOME_SERVICE_SPECS).map((s) => ({
      slug: s.slug,
      stageKey: s.stageKey,
      name: s.name,
      subjectAssumed: Boolean(s.subjectAssumed),
      requiresAttachment: Boolean(s.requiresAttachment),
      attachmentSlug: s.attachmentSlug,
    }));
    return ApiResponse.success(res, { templates, serviceSpecs, serviceMapping });
  } catch (err) {
    return next(err);
  }
};

export const updateWelcomeServiceMapping = async (req, res, next) => {
  try {
    const { mapping } = req.body || {};
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
      throw ApiError.badRequest('mapping object is required.');
    }
    const allowedTargets = new Set([...Object.keys(WELCOME_SERVICE_SPECS), null, '']);
    const cleaned = {};
    for (const [k, v] of Object.entries(mapping)) {
      const key = String(k).trim();
      if (!key) continue;
      const val = v === '' || v === null || v === undefined ? null : String(v).trim();
      if (!allowedTargets.has(val)) {
        throw ApiError.badRequest(`Invalid target template slug "${val}" for "${key}".`);
      }
      cleaned[key] = val;
    }

    await prisma.systemSetting.upsert({
      where: { key: 'welcome_service_mapping' },
      update: { value: JSON.stringify(cleaned) },
      create: { key: 'welcome_service_mapping', value: JSON.stringify(cleaned) },
    });

    const updatedMapping = await getWelcomeServiceMapping();
    return ApiResponse.success(res, { serviceMapping: updatedMapping }, 'Service welcome mapping updated');
  } catch (err) {
    return next(err);
  }
};

export const previewStageTemplate = async (req, res, next) => {
  try {
    const { stageKey } = req.params;
    const { subject, bodyHtml, accountStatus = 'PENDING' } = req.body || {};
    await ensureStageTemplatesSeeded();
    const tpl = await prisma.emailTemplate.findUnique({ where: { stageKey } });
    if (!tpl) throw ApiError.notFound(`Template ${stageKey} not found`);

    const spec = Object.values(WELCOME_SERVICE_SPECS).find((s) => s.stageKey === stageKey);
    if (spec) {
      const rendered = await renderWelcomeEmailForService({
        serviceSlug: spec.slug,
        lead: {
          clientName: req.user?.name || 'Alex Morgan',
          propertyAddress: '10 High Street, Ealing',
          postcode: 'W5 2AA',
        },
        user: {
          id: req.user?.id || 1,
          email: req.user?.email || 'client@example.com',
          name: req.user?.name || 'Alex Morgan',
          status: accountStatus === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
        },
        templateOverride:
          subject !== undefined || bodyHtml !== undefined
            ? {
                subject: subject !== undefined ? String(subject) : tpl.subject,
                bodyHtml: bodyHtml !== undefined ? String(bodyHtml) : tpl.bodyHtml,
              }
            : null,
      });

      return ApiResponse.success(res, {
        stageKey,
        serviceSlug: spec.slug,
        subject: rendered.subject,
        html: rendered.fullHtml,
        missingAttachment: rendered.missingAttachment,
        subjectAssumed: Boolean(spec.subjectAssumed),
        attachmentsCount: rendered.attachments.length,
        attachedFilenames: rendered.attachments.map((a) => a.filename),
      });
    }

    if (stageKey === 'STAGE_2_QUOTE_ISSUED') {
      const rendered = await renderStage2QuoteEmail({
        clientName: req.user?.name || 'Alex Morgan',
        propertyAddress: '10 High Street, Ealing, W5 2AA',
        serviceType: 'RICS Level 2 Home Survey',
        quoteLink: `${getFrontendBaseUrl()}/customer/quotations`,
        totalAmount: 660,
        templateOverride:
          subject !== undefined || bodyHtml !== undefined
            ? {
                subject: subject !== undefined ? String(subject) : tpl.subject,
                bodyHtml: bodyHtml !== undefined ? String(bodyHtml) : tpl.bodyHtml,
              }
            : null,
      });

      return ApiResponse.success(res, {
        stageKey,
        subject: rendered.subject,
        html: rendered.html,
        missingAttachment: false,
        attachmentsCount: rendered.attachments.length,
        attachedFilenames: rendered.attachments.map((a) => a.filename),
      });
    }

    const sampleVars = {
      customerName: req.user?.name || 'Alex Morgan',
      propertyAddress: '10 High Street, Ealing, W5 2AA',
      service: 'RICS Level 2 Home Survey',
      fee: '£660.00',
      link: `${getFrontendBaseUrl()}/customer/quotations`,
    };
    const renderedSubject = renderTemplateStrict(subject !== undefined ? String(subject) : tpl.subject, sampleVars);
    const renderedBody = renderTemplateStrict(bodyHtml !== undefined ? String(bodyHtml) : tpl.bodyHtml, sampleVars);

    return ApiResponse.success(res, {
      stageKey,
      subject: renderedSubject,
      html: renderedBody,
      missingAttachment: false,
      attachmentsCount: 0,
      attachedFilenames: [],
    });
  } catch (err) {
    return next(err);
  }
};

export const sendManualWelcomeEmail = async (req, res, next) => {
  try {
    const { leadId, serviceSlug } = req.body || {};
    const id = parseInt(leadId, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Valid leadId is required.');
    if (!serviceSlug || !WELCOME_SERVICE_SPECS[serviceSlug]) {
      throw ApiError.badRequest(`Valid serviceSlug is required (${Object.keys(WELCOME_SERVICE_SPECS).join(', ')}).`);
    }
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead) throw ApiError.notFound('Lead not found.');

    const result = await sendStage1WelcomeEmail({
      lead,
      force: true,
      manualServiceSlug: serviceSlug,
    });
    return ApiResponse.success(res, result, 'Manual welcome email processed');
  } catch (err) {
    return next(err);
  }
};

export const updateStageTemplate = async (req, res, next) => {
  try {
    const { stageKey } = req.params;
    const { subject, bodyHtml, enabled } = req.body || {};
    await ensureStageTemplatesSeeded();

    const existing = await prisma.emailTemplate.findUnique({ where: { stageKey } });
    if (!existing) throw ApiError.notFound(`Template ${stageKey} not found`);

    const updated = await prisma.emailTemplate.update({
      where: { stageKey },
      data: {
        ...(subject !== undefined ? { subject: String(subject).trim() } : {}),
        ...(bodyHtml !== undefined ? { bodyHtml: String(bodyHtml) } : {}),
        ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
        updatedById: req.user.id,
      },
    });
    return ApiResponse.success(res, { template: updated }, 'Email template updated');
  } catch (err) {
    return next(err);
  }
};

export const testSendStageTemplate = async (req, res, next) => {
  try {
    const { stageKey } = req.params;
    const { serviceSlug, vars: customVars = {}, accountStatus = 'PENDING' } = req.body || {};
    await ensureStageTemplatesSeeded();
    const tpl = await prisma.emailTemplate.findUnique({ where: { stageKey } });
    if (!tpl) throw ApiError.notFound(`Template ${stageKey} not found`);

    const welcomeSpec = Object.values(WELCOME_SERVICE_SPECS).find((s) => s.stageKey === stageKey);
    let renderedSubject;
    let renderedBody;
    let attachments = [];
    let resolvedSlug = serviceSlug || 'valuation';

    if (welcomeSpec) {
      resolvedSlug = welcomeSpec.slug;
      const rendered = await renderWelcomeEmailForService({
        serviceSlug: welcomeSpec.slug,
        lead: {
          clientName: req.user.name || 'Test Client',
          propertyAddress: '10 High Street, Ealing',
          postcode: 'W5 2AA',
        },
        user: {
          id: req.user.id,
          email: req.user.email,
          name: req.user.name || 'Test Client',
          status: accountStatus === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
        },
      });
      renderedSubject = rendered.subject;
      renderedBody = rendered.fullHtml;
      attachments = rendered.attachments;
    } else if (stageKey === 'STAGE_2_QUOTE_ISSUED') {
      const cat = ATTACHMENT_CATEGORIES.find((c) => c.slug === serviceSlug) || ATTACHMENT_CATEGORIES[0];
      resolvedSlug = cat.slug;
      const rendered = await renderStage2QuoteEmail({
        clientName: customVars.customerName || req.user.name || 'Test Client',
        propertyAddress: customVars.propertyAddress || '10 High Street, Ealing, W5 2AA',
        serviceType: customVars.service || cat.label,
        quoteLink: customVars.link || `${getFrontendBaseUrl()}/customer/quotations`,
        totalAmount: 660,
      });
      renderedSubject = rendered.subject;
      renderedBody = rendered.html;
      attachments = rendered.attachments;
    } else {
      const cat = ATTACHMENT_CATEGORIES.find((c) => c.slug === serviceSlug) || ATTACHMENT_CATEGORIES[0];
      resolvedSlug = cat.slug;
      if (stageKey === 'STAGE_2_QUOTE_ISSUED') {
      const rendered = await renderStage2QuoteEmail({
        clientName: req.user?.name || 'Alex Morgan',
        propertyAddress: '10 High Street, Ealing, W5 2AA',
        serviceType: 'RICS Level 2 Home Survey',
        quoteLink: `${getFrontendBaseUrl()}/customer/quotations`,
        totalAmount: 660,
        templateOverride:
          subject !== undefined || bodyHtml !== undefined
            ? {
                subject: subject !== undefined ? String(subject) : tpl.subject,
                bodyHtml: bodyHtml !== undefined ? String(bodyHtml) : tpl.bodyHtml,
              }
            : null,
      });

      return ApiResponse.success(res, {
        stageKey,
        subject: rendered.subject,
        html: rendered.html,
        missingAttachment: false,
        attachmentsCount: rendered.attachments.length,
        attachedFilenames: rendered.attachments.map((a) => a.filename),
      });
    }

    const sampleVars = {
        customerName: req.user.name || 'Test Client',
        propertyAddress: '10 High Street, Ealing, W5 2AA',
        service: cat.label,
        fee: '£660.00',
        link: `${getFrontendBaseUrl()}/customer/quotations`,
        ...customVars,
      };
      renderedSubject = renderTemplateStrict(tpl.subject, sampleVars);
      renderedBody = renderTemplateStrict(tpl.bodyHtml, sampleVars);
    }

    const sendRes = await sendViaProvider({
      from: process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>',
      to: req.user.email,
      subject: `[TEST] ${renderedSubject}`,
      html: renderedBody,
      attachments: attachments.length > 0 ? attachments : undefined,
      templateKey: 'STAGE_EMAIL_TEST',
      recipientRole: 'ADMIN',
    });
    const dispatched = Boolean(sendRes?.success);

    return ApiResponse.success(res, {
      to: req.user.email,
      subject: renderedSubject,
      html: renderedBody,
      dispatched,
      serviceSlug: resolvedSlug,
      attachmentsCount: attachments.length,
      attachedFilenames: attachments.map((a) => a.filename),
    });
  } catch (err) {
    return next(err);
  }
};

export const listStageAttachments = async (req, res, next) => {
  try {
    const dbRows = await prisma.stageEmailAttachment.findMany({
      orderBy: [{ serviceSlug: 'asc' }, { createdAt: 'asc' }],
    });
    const bySlug = new Map();
    for (const row of dbRows) {
      if (!bySlug.has(row.serviceSlug)) bySlug.set(row.serviceSlug, []);
      bySlug.get(row.serviceSlug).push({
        id: row.id,
        serviceSlug: row.serviceSlug,
        originalName: row.originalName,
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt,
      });
    }

    const services = ATTACHMENT_CATEGORIES.map((cat) => {
      const files = bySlug.get(cat.slug) || [];
      return {
        slug: cat.slug,
        label: cat.label,
        mappedSurveyTypes: cat.mappedSurveyTypes,
        files,
        hasAttachments: files.length > 0,
        warning:
          !cat.noAutoAttachment && files.length === 0
            ? 'Welcome emails for this survey type will be sent without attachments'
            : null,
      };
    });

    return ApiResponse.success(res, { services, maxSizeBytes: MAX_ATTACHMENT_BYTES });
  } catch (err) {
    return next(err);
  }
};

export const uploadStageAttachment = async (req, res, next) => {
  try {
    const { serviceSlug } = req.params;
    if (!SERVICE_SLUGS.includes(serviceSlug)) {
      throw ApiError.badRequest(`Invalid service slug. Allowed: ${SERVICE_SLUGS.join(', ')}`);
    }
    validateUploadedPdf(req.file);

    const stored = storeProtectedAttachmentFile(serviceSlug, req.file);
    const record = await prisma.stageEmailAttachment.create({
      data: {
        serviceSlug,
        originalName: stored.originalName,
        storedName: stored.storedName,
        storagePath: stored.storagePath,
        sizeBytes: stored.sizeBytes,
        mimeType: 'application/pdf',
        uploadedById: req.user?.id || null,
      },
    });

    return ApiResponse.created(
      res,
      {
        attachment: {
          id: record.id,
          serviceSlug: record.serviceSlug,
          originalName: record.originalName,
          sizeBytes: record.sizeBytes,
          createdAt: record.createdAt,
        },
        filename: record.originalName,
      },
      'Attachment uploaded to protected storage'
    );
  } catch (err) {
    return next(err);
  }
};

export const replaceStageAttachment = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid attachment ID.');
    const existing = await prisma.stageEmailAttachment.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Attachment not found.');

    validateUploadedPdf(req.file);
    const stored = storeProtectedAttachmentFile(existing.serviceSlug, req.file);

    const oldAbs = path.resolve(STORAGE_ROOT, existing.storagePath);
    if (oldAbs.startsWith(path.resolve(STORAGE_ROOT)) && fs.existsSync(oldAbs)) {
      fs.unlinkSync(oldAbs);
    }

    const updated = await prisma.stageEmailAttachment.update({
      where: { id },
      data: {
        originalName: stored.originalName,
        storedName: stored.storedName,
        storagePath: stored.storagePath,
        sizeBytes: stored.sizeBytes,
        uploadedById: req.user?.id || null,
      },
    });

    return ApiResponse.success(res, { attachment: updated }, 'Attachment replaced');
  } catch (err) {
    return next(err);
  }
};

export const deleteStageAttachment = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid attachment ID.');
    const existing = await prisma.stageEmailAttachment.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Attachment not found.');

    const absPath = path.resolve(STORAGE_ROOT, existing.storagePath);
    if (absPath.startsWith(path.resolve(STORAGE_ROOT)) && fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }

    await prisma.stageEmailAttachment.delete({ where: { id } });
    return ApiResponse.success(res, { id }, 'Attachment deleted');
  } catch (err) {
    return next(err);
  }
};

export const downloadStageAttachment = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid attachment ID.');
    const existing = await prisma.stageEmailAttachment.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Attachment not found.');

    const absPath = path.resolve(STORAGE_ROOT, existing.storagePath);
    if (!absPath.startsWith(path.resolve(STORAGE_ROOT)) || !fs.existsSync(absPath)) {
      throw ApiError.notFound('Attachment file missing from protected storage.');
    }

    const isInline = req.query.inline === '1' || req.query.inline === 'true';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isInline ? 'inline' : 'attachment'}; filename="${existing.originalName}"`
    );
    return res.sendFile(absPath);
  } catch (err) {
    return next(err);
  }
};
