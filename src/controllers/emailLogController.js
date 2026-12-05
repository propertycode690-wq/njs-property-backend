import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  EMAIL_EVENTS,
  renderAutomationTemplate,
  getCompanyEmailSettings,
} from '../services/emailAutomationService.js';
import { sendViaProvider } from '../services/emailProvider.js';
import { loadServiceAttachmentsAsync } from '../services/twoStageEmailService.js';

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

export const resendEmailLog = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.emailLog.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Email log not found');

    const company = await getCompanyEmailSettings();
    const from = process.env.EMAIL_FROM || `${company.companyName} <${company.email}>`;
    const subject = existing.subject || `NJS Property Group Notification (${existing.templateKey})`;
    let html = existing.htmlBody;
    if (!html && EMAIL_EVENTS[existing.templateKey]) {
      const rendered = await renderAutomationTemplate(existing.templateKey, {});
      html = rendered.html;
    }
    if (!html) {
      throw ApiError.badRequest('No stored HTML body available to resend');
    }

    let attachments = [];
    const tplUpper = String(existing.templateKey || '').toUpperCase();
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

    const resSend = await sendViaProvider({
      from,
      to: [existing.recipientEmail],
      subject,
      html,
      ...(attachments.length > 0 ? { attachments } : {}),
    }).catch((e) => ({ success: false, messageId: null, error: e.message }));

    const updated = await prisma.emailLog.update({
      where: { id },
      data: {
        status: resSend?.success ? 'SENT' : 'FAILED',
        providerId: resSend?.messageId || existing.providerId,
        errorMessage: resSend?.error || null,
        sentAt: new Date(),
      },
    });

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
