import { prisma } from '../config/db.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { sendViaProvider } from './emailProvider.js';
import { getLogoUrl, renderEmailLogoHtml } from '../utils/emailLogo.js';

const escapeHtml = (str = '') =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export async function getCompanyEmailSettings() {
  const cfg = await getCompanyConfig();
  return {
    companyName: cfg.companyLegalName,
    email: cfg.emailInfo,
    phone: cfg.phoneMain,
    address: cfg.registeredOfficeAddress,
    tradingAddress: cfg.tradingAddress,
    ricsFirmNumber: cfg.ricsFirmNumber,
    logoUrl: getLogoUrl(),
  };
}

export const EMAIL_EVENTS = {
  ENQUIRY_RECEIVED: {
    key: 'ENQUIRY_RECEIVED',
    name: 'New Enquiry Received',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Enquiry Received (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Thank you for your survey enquiry for <strong>${escapeHtml(ctx.propertyAddress)}</strong> (${escapeHtml(ctx.postcode)}). Your reference is <strong>${escapeHtml(ctx.reference)}</strong>.</p>`,
  },
  QUOTE_ISSUED: {
    key: 'QUOTE_ISSUED',
    name: 'Quote Issued',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Your Formal Survey Quotation (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Your formal quotation for <strong>${escapeHtml(ctx.serviceType)}</strong> at <strong>${escapeHtml(ctx.propertyAddress)}</strong> is ready (£${escapeHtml(ctx.totalAmount)} incl. VAT).</p>`,
  },
  QUOTE_ACCEPTED: {
    key: 'QUOTE_ACCEPTED',
    name: 'Quote Accepted',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Quotation Accepted (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Thank you for accepting quotation <strong>${escapeHtml(ctx.reference)}</strong>. Please sign your Terms of Engagement in the client portal.</p>`,
  },
  TERMS_READY: {
    key: 'TERMS_READY',
    name: 'Terms Ready for Signature',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Terms of Engagement Ready to Sign (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Your Terms of Engagement for <strong>${escapeHtml(ctx.propertyAddress)}</strong> are ready for electronic signature.</p>`,
  },
  TERMS_SIGNED: {
    key: 'TERMS_SIGNED',
    name: 'Terms Signed Confirmation',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Terms of Engagement Signed (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>We confirm your signed Terms of Engagement for <strong>${escapeHtml(ctx.propertyAddress)}</strong> have been recorded.</p>`,
  },
  PAYMENT_RECEIVED: {
    key: 'PAYMENT_RECEIVED',
    name: 'Payment Received & VAT Receipt',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Payment Confirmed (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>We have verified your bank transfer payment of <strong>£${escapeHtml(ctx.totalAmount)}</strong> for <strong>${escapeHtml(ctx.propertyAddress)}</strong>.</p>`,
  },
  APPOINTMENT_CONFIRMED: {
    key: 'APPOINTMENT_CONFIRMED',
    name: 'Appointment Confirmed',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Survey Appointment Confirmed (${ctx.inspectionDate}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Your inspection at <strong>${escapeHtml(ctx.propertyAddress)}</strong> is confirmed for <strong>${escapeHtml(ctx.inspectionDate)} (${escapeHtml(ctx.inspectionTime)})</strong>.</p>`,
  },
  APPOINTMENT_REMINDER: {
    key: 'APPOINTMENT_REMINDER',
    name: 'Appointment Reminder',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Reminder: Survey Inspection on ${ctx.inspectionDate} — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>This is a reminder of your upcoming survey inspection at <strong>${escapeHtml(ctx.propertyAddress)}</strong> on <strong>${escapeHtml(ctx.inspectionDate)}</strong>.</p>`,
  },
  SURVEY_COMPLETED: {
    key: 'SURVEY_COMPLETED',
    name: 'Survey Completed On Site',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Site Inspection Completed (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Our chartered surveyor has completed the physical inspection at <strong>${escapeHtml(ctx.propertyAddress)}</strong>.</p>`,
  },
  REPORT_BEING_PREPARED: {
    key: 'REPORT_BEING_PREPARED',
    name: 'Report Being Prepared',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Your Survey Report is Being Prepared (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Your RICS survey report for <strong>${escapeHtml(ctx.propertyAddress)}</strong> is now in drafting and quality review.</p>`,
  },
  REPORT_AVAILABLE: {
    key: 'REPORT_AVAILABLE',
    name: 'Report Available for Download',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Your Official RICS Report is Ready (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Your final QA-approved survey report for <strong>${escapeHtml(ctx.propertyAddress)}</strong> is ready to download in your client portal.</p>`,
  },
  NEW_CUSTOMER_MESSAGE: {
    key: 'NEW_CUSTOMER_MESSAGE',
    name: 'New Customer Message (Admin Alert)',
    recipientRole: 'ADMIN',
    subject: (ctx) => `[CLIENT MESSAGE] ${ctx.clientName} (${ctx.reference}) — NJS Property Group`,
    body: (ctx) =>
      `<p>New message from <strong>${escapeHtml(ctx.clientName)}</strong> regarding <strong>${escapeHtml(ctx.reference)}</strong>. Log in to the Admin Inbox to view and reply.</p>`,
  },
  ADMIN_RESPONSE: {
    key: 'ADMIN_RESPONSE',
    name: 'Admin Reply Notification',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `New Message from NJS Property Group (${ctx.reference})`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>You have a new reply from NJS Property Group regarding <strong>${escapeHtml(ctx.reference)}</strong>. Please sign in to your client portal to read it.</p>`,
  },
  REVIEW_INVITATION: {
    key: 'REVIEW_INVITATION',
    name: 'Trustpilot Review Invitation',
    recipientRole: 'CUSTOMER',
    subject: (ctx) => `Share your feedback on your NJS Survey (${ctx.reference})`,
    body: (ctx) =>
      `<p>Dear ${escapeHtml(ctx.clientName)},</p><p>Thank you for choosing NJS Property Group for <strong>${escapeHtml(ctx.propertyAddress)}</strong>. We welcome your review on Trustpilot.</p>`,
  },
};

export async function renderAutomationTemplate(eventKey, rawContext = {}) {
  const def = EMAIL_EVENTS[eventKey];
  if (!def) {
    throw new Error(`Unknown email event: ${eventKey}`);
  }
  const company = await getCompanyEmailSettings();
  const ctx = {
    reference: rawContext.reference || 'NJS-2026-0001',
    clientName: rawContext.clientName || 'Valued Client',
    propertyAddress: rawContext.propertyAddress || 'Subject Property',
    postcode: rawContext.postcode || 'UK',
    serviceType: rawContext.serviceType || 'RICS Level 2 Home Survey',
    totalAmount: rawContext.totalAmount || '0.00',
    inspectionDate: rawContext.inspectionDate || 'TBC',
    inspectionTime: rawContext.inspectionTime || '09:00 - 11:00',
    ...rawContext,
  };

  const subject = def.subject(ctx);
  const inner = def.body(ctx);

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
      <div style="background: #ffffff; padding: 18px 24px; border-bottom: 1px solid #e2e8f0;">
        ${renderEmailLogoHtml({ width: 180, height: 60, companyName: company.companyName })}
      </div>
      <div style="background: #0B1F4D; color: #ffffff; padding: 14px 24px;">
        <strong style="font-size: 15px;">${escapeHtml(def.name)}</strong>
      </div>
      <div style="padding: 22px 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        ${inner}
      </div>
      <div style="background: #f8fafc; padding: 14px 24px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b;">
        <strong>${escapeHtml(company.companyName)}</strong>${company.ricsFirmNumber ? ` &bull; ${escapeHtml(company.ricsFirmNumber)}` : ''} &bull; Tel: ${escapeHtml(company.phone)} &bull; ${escapeHtml(company.email)}${company.address ? ` &bull; ${escapeHtml(company.address)}` : ''}
      </div>
    </div>
  `;

  return { subject, html, recipientRole: def.recipientRole };
}

/**
 * Returns true if a User record exists for `email` with status INACTIVE or BLOCKED.
 */
export async function isUserInactiveByEmail(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return false;
  try {
    const user = await prisma.user.findFirst({
      where: { email: cleanEmail, role: 'CUSTOMER' },
      select: { status: true },
    });
    return Boolean(user && (user.status === 'INACTIVE' || user.status === 'BLOCKED'));
  } catch {
    return false;
  }
}

/**
 * Idempotent event email dispatch with EmailLog persistence.
 * Sending the same (eventKey, jobId, to) twice produces only 1 email.
 */
export async function dispatchAutomatedEventEmail({ eventKey, to, jobId = null, context = {}, dedupeKey = null }) {
  const recipient = String(to || '').trim().toLowerCase();
  if (!recipient || !recipient.includes('@')) {
    return { sent: false, skipped: true, reason: 'INVALID_RECIPIENT' };
  }
  if (await isUserInactiveByEmail(recipient)) {
    return { sent: false, skipped: true, reason: 'USER_INACTIVE' };
  }

  const resolvedDedupeKey = dedupeKey || `${eventKey}_job_${jobId ?? 'none'}_${recipient}`;
  const existing = await prisma.emailLog.findUnique({ where: { dedupeKey: resolvedDedupeKey } });
  if (existing) {
    return { sent: false, deduplicated: true, emailLogId: existing.id };
  }

  const { subject, html, recipientRole } = await renderAutomationTemplate(eventKey, context);
  const company = await getCompanyEmailSettings();
  const from = process.env.EMAIL_FROM || `${company.companyName} <${company.email}>`;

  const providerRes = await sendViaProvider({
    from,
    to: [recipient],
    subject,
    html,
  }).catch((e) => ({ success: false, messageId: null, error: e.message }));

  const log = await prisma.emailLog.create({
    data: {
      jobId,
      recipientEmail: recipient,
      recipientRole,
      templateKey: eventKey,
      dedupeKey: resolvedDedupeKey,
      status: providerRes?.success ? 'SENT' : 'FAILED',
      providerId: providerRes?.messageId || null,
      subject,
      htmlBody: html,
      errorMessage: providerRes?.error || null,
    },
  });

  return {
    sent: Boolean(providerRes?.success),
    deduplicated: false,
    emailLogId: log.id,
    status: log.status,
    error: log.errorMessage,
  };
}
