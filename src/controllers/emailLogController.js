import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  EMAIL_EVENTS,
  renderAutomationTemplate,
  getCompanyEmailSettings,
} from '../services/emailAutomationService.js';
import { sendViaProvider, maskSensitiveLinks, isStage1WelcomeTemplateKey } from '../services/emailProvider.js';
import {
  WELCOME_SERVICE_SPECS,
  resolveWelcomeServiceSlug,
  getWelcomeServiceMapping,
  renderWelcomeEmailForService,
  renderStage2QuoteEmail,
  wrapCustomerEmailHtml,
  loadServiceAttachmentsAsync,
} from '../services/twoStageEmailService.js';
import { ensureCustomerUser } from '../services/customerUserService.js';
import { logActivity } from '../services/activityService.js';

export const listEmailLogs = async (req, res, next) => {
  try {
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const where = {
      ...(status ? { status } : {}),
      OR: [{ recipientRole: null }, { recipientRole: { not: 'ADMIN' } }],
    };
    const logs = await prisma.emailLog.findMany({
      where,
      orderBy: { sentAt: 'desc' },
      take: 100,
    });
    return ApiResponse.success(res, { logs, total: logs.length });
  } catch (error) {
    next(error);
  }
};

const containsMaskedToken = (html = '') => /\*\*\*MASKED\*\*\*/i.test(String(html || ''));

export const resendEmailLog = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid email log ID');

    const existing = await prisma.emailLog.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Email log not found');

    const company = await getCompanyEmailSettings();
    const from = process.env.EMAIL_FROM || `${company.companyName} <${company.email}>`;
    const tplUpper = String(existing.templateKey || '').trim().toUpperCase();
    const isStage1Welcome = isStage1WelcomeTemplateKey(tplUpper) || tplUpper === 'STAGE_1_WELCOME_UNMAPPED';

    let subject = existing.subject || `NJS Property Group Notification (${existing.templateKey})`;
    let html = existing.htmlBody;
    let attachments = [];
    let effectiveTemplateKey = existing.templateKey;
    let replyTo = undefined;

    if (isStage1Welcome) {
      if (!existing.leadId) {
        throw ApiError.badRequest(
          'Cannot safely resend Stage 1 Welcome Email without a linked leadId (re-rendering is required to generate a valid activation link).'
        );
      }

      const lead = await prisma.lead.findUnique({ where: { id: existing.leadId } });
      if (!lead) {
        throw ApiError.badRequest('Linked lead not found; cannot safely re-render Stage 1 Welcome Email.');
      }

      const recipientEmail = existing.recipientEmail || lead.clientEmail;
      if (!recipientEmail) {
        throw ApiError.badRequest('No valid recipient email address available for resend.');
      }

      const specByStageKey = Object.values(WELCOME_SERVICE_SPECS).find((s) => s.stageKey === tplUpper);
      let serviceSlug = specByStageKey?.slug || null;
      if (!serviceSlug) {
        const resolvedSlug = resolveWelcomeServiceSlug(lead.serviceType);
        serviceSlug = resolvedSlug;
        if (resolvedSlug) {
          const mapping = await getWelcomeServiceMapping();
          if (Object.prototype.hasOwnProperty.call(mapping, resolvedSlug)) {
            serviceSlug = mapping[resolvedSlug];
          }
        }
      }

      if (!serviceSlug || !WELCOME_SERVICE_SPECS[serviceSlug]) {
        throw ApiError.badRequest(
          `Cannot resend Welcome Email: no approved template for service "${lead.serviceType || 'Unknown'}". Update the lead service or send a manual welcome email.`
        );
      }

      const user = await ensureCustomerUser({
        email: recipientEmail,
        name: lead.clientName,
        phone: lead.clientPhone,
      });
      if (!user || !user.id || !user.email) {
        throw ApiError.badRequest('Cannot safely generate portal activation link for resend.');
      }

      const rendered = await renderWelcomeEmailForService({
        serviceSlug,
        lead,
        user,
      });

      if (!rendered?.fullHtml || containsMaskedToken(rendered.fullHtml)) {
        throw ApiError.badRequest('Refusing to resend Welcome Email with an invalid or masked activation link.');
      }
      if (!rendered.isActive && (!rendered.activationUrl || containsMaskedToken(rendered.activationUrl))) {
        throw ApiError.badRequest('Failed to generate a valid portal activation URL for resend.');
      }

      subject = rendered.subject;
      html = rendered.fullHtml;
      attachments = rendered.attachments || [];
      effectiveTemplateKey = rendered.spec.stageKey;
      if (lead.source === 'Local Surveyors Direct' && !lead.propertyAddress) {
        replyTo = 'info@njspropertygroup.com';
      }
    } else if (tplUpper === 'STAGE_2_QUOTE_ISSUED') {
      let quote = null;
      const quoteIdMatch = String(existing.dedupeKey || '').match(/quote:(\d+)/i);
      if (quoteIdMatch) {
        quote = await prisma.quote.findUnique({
          where: { id: parseInt(quoteIdMatch[1], 10) },
          include: { job: true, lead: true },
        }).catch(() => null);
      }
      if (!quote && (existing.jobId || existing.leadId)) {
        quote = await prisma.quote.findFirst({
          where: {
            deletedAt: null,
            ...(existing.jobId ? { jobId: existing.jobId } : { leadId: existing.leadId }),
          },
          orderBy: { createdAt: 'desc' },
          include: { job: true, lead: true },
        }).catch(() => null);
      }

      if (quote) {
        const rendered = await renderStage2QuoteEmail({
          quote,
          clientName: quote.lead?.clientName || quote.job?.clientName || 'Client',
          propertyAddress: quote.job?.propertyAddress || quote.lead?.propertyAddress || '',
          postcode: quote.job?.postcode || quote.lead?.postcode || '',
          serviceType: quote.job?.serviceType || quote.lead?.serviceType || 'RICS Home Survey',
          discount: Number(quote.discount || 0),
          isLsdSource: quote.lead?.source === 'Local Surveyors Direct',
        });
        subject = rendered.subject;
        html = await wrapCustomerEmailHtml(rendered.bodyHtml, false, 'NJS PROPERTY GROUP — OFFICIAL QUOTATION');
        attachments = rendered.attachments || [];
      } else {
        if (!html) {
          throw ApiError.badRequest('No stored HTML body available to resend');
        }
        if (containsMaskedToken(html)) {
          throw ApiError.badRequest('Stored HTML body contains masked security tokens and cannot be resent directly.');
        }
      }
    } else {
      if (!html && EMAIL_EVENTS[existing.templateKey]) {
        const rendered = await renderAutomationTemplate(existing.templateKey, {});
        html = rendered.html;
      }
      if (!html) {
        throw ApiError.badRequest('No stored HTML body available to resend');
      }
      if (containsMaskedToken(html)) {
        throw ApiError.badRequest(
          'Stored HTML body contains masked security tokens and cannot be resent directly.'
        );
      }

      if (tplUpper.includes('WELCOME')) {
        let serviceHint = existing.subject || '';
        if (existing.leadId) {
          const lead = await prisma.lead.findUnique({
            where: { id: existing.leadId },
            select: { serviceType: true },
          }).catch(() => null);
          if (lead?.serviceType) serviceHint = lead.serviceType;
        } else if (existing.jobId) {
          const job = await prisma.job.findUnique({
            where: { id: existing.jobId },
            select: { serviceType: true },
          }).catch(() => null);
          if (job?.serviceType) serviceHint = job.serviceType;
        }
        if (serviceHint) {
          attachments = await loadServiceAttachmentsAsync(serviceHint).catch(() => []);
        }
      }
    }

    const resSend = await sendViaProvider({
      from,
      to: [existing.recipientEmail],
      subject,
      html,
      ...(replyTo ? { replyTo } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      jobId: existing.jobId,
      leadId: existing.leadId,
      templateKey: effectiveTemplateKey,
      recipientRole: existing.recipientRole,
      dedupeKey: existing.dedupeKey,
      skipLog: true,
    }).catch((e) => ({ success: false, provider: existing.provider || null, messageId: null, error: e.message }));

    const sentAt = new Date();
    const updated = await prisma.emailLog.update({
      where: { id },
      data: {
        templateKey: effectiveTemplateKey,
        subject,
        htmlBody: maskSensitiveLinks(html),
        status: resSend?.success ? 'SENT' : 'FAILED',
        provider: resSend?.provider || existing.provider,
        providerId: resSend?.messageId || existing.providerId,
        errorMessage: resSend?.success ? null : (resSend?.error || 'Email resend failed'),
        sentAt,
      },
    });

    if (existing.jobId || existing.leadId) {
      await logActivity({
        jobId: existing.jobId || null,
        leadId: existing.leadId || null,
        type: isStage1WelcomeTemplateKey(effectiveTemplateKey) ? 'WELCOME_EMAIL_SENT' : 'EMAIL_SENT',
        actorType: 'ADMIN',
        actorId: req.user?.id || null,
        summary: `Resent email (${effectiveTemplateKey}): ${subject}`,
        dedupeKey: `email-resend-${updated.id}-${sentAt.getTime()}`,
        metadata: {
          emailLogId: updated.id,
          templateKey: effectiveTemplateKey,
          subject,
          recipientEmail: existing.recipientEmail,
          emailStatus: updated.status,
          resend: true,
        },
      }).catch(() => {});
    }

    return ApiResponse.success(res, { log: updated, sent: Boolean(resSend?.success) }, 'Email resend processed');
  } catch (error) {
    next(error);
  }
};

export const listEmailTemplates = async (req, res, next) => {
  try {
    const templates = await Promise.all(
      Object.keys(EMAIL_EVENTS).map(async (key) => {
        const rendered = await renderAutomationTemplate(key, {});
        return {
          key,
          name: EMAIL_EVENTS[key].name,
          recipientRole: EMAIL_EVENTS[key].recipientRole,
          subject: rendered.subject,
          html: rendered.html,
        };
      })
    );
    return ApiResponse.success(res, { templates, total: templates.length });
  } catch (error) {
    next(error);
  }
};

export const testSendEmailTemplate = async (req, res, next) => {
  try {
    const { eventKey, to } = req.body || {};
    if (!EMAIL_EVENTS[eventKey]) {
      throw ApiError.badRequest('Invalid email eventKey');
    }
    const target = String(to || req.user.email || '').trim();
    const { subject, html } = await renderAutomationTemplate(eventKey, {});
    const company = await getCompanyEmailSettings();
    const from = process.env.EMAIL_FROM || `${company.companyName} <${company.email}>`;

    const result = await sendViaProvider({ from, to: [target], subject: `[TEST] ${subject}`, html });
    return ApiResponse.success(res, { ...result, subject }, 'Test email processed');
  } catch (error) {
    next(error);
  }
};
