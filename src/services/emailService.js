import { prisma } from '../config/db.js';
import { Resend } from 'resend';
import { env } from '../config/env.js';
import { DEFAULT_COMPANY_CONFIG, getCompanyConfig } from '../config/companyConfig.js';
import { sendViaProvider } from './emailProvider.js';
import { getLogoUrl, renderEmailLogoHtml } from '../utils/emailLogo.js';

export { getLogoUrl, renderEmailLogoHtml };

export const getFrontendBaseUrl = () => {
  const raw =
    process.env.FRONTEND_URL ||
    process.env.CLIENT_URL ||
    env.CLIENT_URL ||
    (process.env.NODE_ENV === 'production' ? 'https://njspropertygroup.com' : 'http://localhost:5175');
  return String(raw).split(',')[0].trim().replace(/\/+$/, '');
};

export const getResend = () => {
  const key = (process.env.RESEND_API_KEY || '').trim();
  if (key && key.startsWith('re_') && key.length >= 12) {
    return new Resend(key);
  }
  return null;
};

/**
 * Log email failure and persist admin notification and audit log
 */
export const recordEmailFailure = async ({ to, subject, error, jobId = null, userId = null }) => {
  const recipient = Array.isArray(to) ? to.join(', ') : (to || 'Unknown recipient');
  console.error(`[EMAIL DELIVERY FAILURE] Failed to send email to ${recipient}: ${error} (Subject: "${subject}")`);
  try {
    await prisma.notification.create({
      data: {
        role: 'ADMIN',
        title: `Email delivery failed to ${recipient}`,
        desc: `Subject: "${subject || 'System Notification'}". Reason: ${error || 'Email provider not configured'}`,
        type: 'alert',
        read: false,
      },
    });
    if (jobId || userId) {
      await prisma.auditLog.create({
        data: {
          jobId: jobId ? parseInt(jobId, 10) : undefined,
          userId: userId ? parseInt(userId, 10) : undefined,
          action: 'EMAIL_DELIVERY_FAILED',
          details: JSON.stringify({ to: recipient, subject, error: error || 'Email provider not configured' }),
        },
      });
    }
  } catch (dbErr) {
    console.error('Failed to record email failure in DB:', dbErr.message);
  }
};

/**
 * Handle unconfigured or failed email dispatch
 */
export const handleUnconfiguredOrFailedEmail = async ({
  to,
  subject,
  html,
  error,
  isUnconfigured = false,
  jobId = null,
  userId = null,
}) => {
  const isDev = (process.env.NODE_ENV || 'development') === 'development';
  const recipient = Array.isArray(to) ? to.join(', ') : (to || 'Unknown');
  const errMessage = error || (isUnconfigured ? 'Email provider not configured' : 'Email delivery failed');

  if (isDev) {
    console.log('\n========== [EMAIL SERVICE SIMULATED (NOT SENT)] ==========');
    console.log(`To: ${recipient}`);
    console.log(`Subject: ${subject}`);
    console.log(`Reason: ${errMessage}`);
    const plainText = (html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    console.log(`Preview: ${plainText.slice(0, 300)}...`);
    console.log('==========================================================\n');
  }

  await recordEmailFailure({ to, subject, error: errMessage, jobId, userId });

  return {
    success: false,
    emailSent: false,
    messageId: null,
    provider: isUnconfigured ? 'not_configured' : 'email_error',
    error: errMessage,
    simulated: true,
  };
};
const SENDER_EMAIL = process.env.EMAIL_FROM || `${DEFAULT_COMPANY_CONFIG.companyName} <${DEFAULT_COMPANY_CONFIG.email}>`;
const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || DEFAULT_COMPANY_CONFIG.email;

export const NJS_OFFICIAL_LOGO_URL = getLogoUrl();

export const escapeHtml = (value = '') =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const sanitizeSurveyStandard = (text) => {
  if (!text) return '';
  return String(text)
    .replace(/\s*\(\s*Full\s+Structural\s*\)/gi, '')
    .replace(/\s*Full\s+Structural\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
};

export const capitalizeName = (str) => {
  if (!str || typeof str !== 'string') return 'Valued Client';
  const trimmed = str.trim();
  if (!trimmed) return 'Valued Client';
  return trimmed
    .split(/\s+/)
    .map((word) => {
      if (word.includes('-')) {
        return word
          .split('-')
          .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
          .join('-');
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
};

export const buildEmailHeader = (
  title = DEFAULT_COMPANY_CONFIG.companyName.toUpperCase(),
  subtitle = DEFAULT_COMPANY_CONFIG.ricsFirmNumber
    ? `Independent RICS-Regulated Practice • Firm #${DEFAULT_COMPANY_CONFIG.ricsFirmNumber}`
    : 'Independent RICS-Regulated Surveying Practice'
) => `
  <div style="background: #ffffff; padding: 20px 26px; border-bottom: 1px solid #e2e8f0; text-align: left;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse;">
      <tr>
        <td align="left" style="vertical-align: middle; padding: 0;">
          ${renderEmailLogoHtml({ width: 220, height: 73, companyName: DEFAULT_COMPANY_CONFIG.companyName })}
        </td>
        <td align="right" style="vertical-align: middle; padding: 0; text-align: right;">
          <div style="display: inline-block; font-size: 11px; font-weight: 700; color: #0B1F4D; background: #f8fafc; border: 1px solid #cbd5e1; padding: 6px 14px; border-radius: 6px; letter-spacing: 0.3px; white-space: nowrap;">
            Regulated by RICS
          </div>
        </td>
      </tr>
    </table>
  </div>
  <div style="background: #0B1F4D; padding: 13px 26px; text-align: left; border-bottom: 3px solid #C5A059;">
    <h1 style="color: #ffffff; margin: 0; font-size: 16px; font-weight: 800; letter-spacing: 0.5px; text-transform: uppercase;">${escapeHtml(title)}</h1>
    ${subtitle ? `<p style="color: #cbd5e1; margin: 3px 0 0 0; font-size: 11.5px;">${escapeHtml(subtitle)}</p>` : ''}
  </div>
`;

export const buildEmailFooter = () => `
  <div style="background: #f8fafc; padding: 18px 26px; text-align: center; font-size: 11.5px; color: #64748b; border-top: 1px solid #e2e8f0; line-height: 1.6;">
    <div style="font-weight: 700; color: #0B1F4D; margin-bottom: 4px; font-size: 12px; line-height: 1.4;">${escapeHtml(DEFAULT_COMPANY_CONFIG.legalName)} &bull; Independent Surveying Practice</div>
    <div>${escapeHtml(DEFAULT_COMPANY_CONFIG.displayAddress)}</div>
    <div>Regulated by RICS${DEFAULT_COMPANY_CONFIG.ricsFirmNumber ? ` &bull; Firm #${escapeHtml(DEFAULT_COMPANY_CONFIG.ricsFirmNumber)}` : ''} &bull; Phone: <a href="tel:${escapeHtml(DEFAULT_COMPANY_CONFIG.telephone)}" style="color: #0B1F4D; font-weight: 700; text-decoration: none;">${escapeHtml(DEFAULT_COMPANY_CONFIG.telephoneDisplay)}</a> &bull; Email: <a href="mailto:${escapeHtml(DEFAULT_COMPANY_CONFIG.email)}" style="color: #2563EB; text-decoration: none;">${escapeHtml(DEFAULT_COMPANY_CONFIG.email)}</a></div>
    <div style="color: #94a3b8; font-size: 10.5px; margin-top: 6px;">&copy; ${new Date().getFullYear()} ${escapeHtml(DEFAULT_COMPANY_CONFIG.legalName)}. All rights reserved under UK Law.</div>
  </div>
`;

/**
 * Send instant website enquiry / quotation notification to info@njspropertygroup.com
 */
export const sendWebsiteEnquiryNotificationEmail = async ({
  referenceId,
  enquiryCategory = 'SURVEY_QUOTE',
  customerName,
  customerEmail,
  customerPhone,
  serviceName,
  propertyType,
  propertyAddress,
  propertyPostcode,
  approxBedrooms,
  timescale,
  additionalNotes,
  lawFirmName,
  disputeType,
  courtDeadline,
  isSingleJointExpert,
  sourcePage,
}) => {
  const formattedCustomerName = capitalizeName(customerName);
  const isExpertWitness = enquiryCategory === 'EXPERT_WITNESS';
  const subjectTag = isExpertWitness ? 'Expert Witness Enquiry' : 'New Survey Quote Request';
  const subject = `[${subjectTag}] ${serviceName || disputeType || 'Property Enquiry'} — ${propertyPostcode || propertyAddress || formattedCustomerName} (${referenceId})`;

  const detailRows = [
    ['Reference ID', referenceId],
    ['Client Name', formattedCustomerName],
    ['Client Email', customerEmail],
    ['Phone Number', customerPhone || 'Not provided'],
    ['Service Requested', serviceName || disputeType || 'Property Survey'],
    ['Property Location / Postcode', [propertyAddress, propertyPostcode].filter(Boolean).join(', ') || 'Not specified'],
  ];

  if (!isExpertWitness) {
    detailRows.push(
      ['Property Type', propertyType || 'Not specified'],
      ['Bedrooms', approxBedrooms || 'Not specified'],
      ['Target Timescale', timescale || 'Standard']
    );
  } else {
    detailRows.push(
      ['Law Firm / Instructing Party', lawFirmName || 'Direct / Litigant'],
      ['Court / Pre-Action Deadline', courtDeadline || 'Not specified'],
      ['Single Joint Expert (SJE)', isSingleJointExpert === 'yes' ? 'Yes' : 'No / Party-Appointed']
    );
  }

  const rowsHtml = detailRows
    .map(
      ([label, val]) => `
        <tr>
          <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9; width: 42%;">${escapeHtml(label)}:</td>
          <td style="padding: 8px 0; font-weight: 700; color: #0f172a; border-bottom: 1px solid #f1f5f9; text-align: right;">${escapeHtml(val)}</td>
        </tr>`
    )
    .join('');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — NEW WEBSITE ENQUIRY', `Submitted via ${escapeHtml(sourcePage || 'Website Contact / Quote Form')}`)}
      <div style="padding: 26px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">A visitor has submitted an enquiry requesting a formal survey quotation or consultation. Details below:</p>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            ${rowsHtml}
          </table>
        </div>
        ${
          additionalNotes
            ? `<div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
                <strong style="display: block; font-size: 12px; color: #92400e; margin-bottom: 4px;">Client Notes / Case Summary:</strong>
                <p style="margin: 0; font-size: 13px; color: #451a03; white-space: pre-wrap;">${escapeHtml(additionalNotes)}</p>
              </div>`
            : ''
        }
        <p style="font-size: 12px; color: #64748b; margin: 18px 0 0 0;">Reply directly to this email to respond to <strong>${escapeHtml(formattedCustomerName)}</strong> (${escapeHtml(customerEmail)}).</p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';

  const adminRes = await sendViaProvider({
    from: SENDER_EMAIL,
    to: ENQUIRY_INBOX,
    replyTo: customerEmail || undefined,
    subject,
    html,
    templateKey: 'WEBSITE_ENQUIRY_ADMIN',
    recipientRole: 'ADMIN',
  });

  // 2. Dispatch official acknowledgment receipt to Customer's registered email
  if (customerEmail && customerEmail.includes('@')) {
    const formattedCustomerName = capitalizeName(customerName);
    const customerHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
        ${buildEmailHeader('NJS PROPERTY GROUP — ENQUIRY ACKNOWLEDGMENT', 'Official Quotation Request Acknowledgment')}
        
        <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Dear ${escapeHtml(formattedCustomerName)},</h2>
          <p>Thank you for requesting a survey quote with NJS Property Group. We have successfully logged your enquiry and our chartered surveying team has begun assessment.</p>
          
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 6px 0; color: #64748b; width: 42%;">Instruction Reference:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(referenceId)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Survey Standard:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(serviceName)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Target Property:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml([propertyAddress, propertyPostcode].filter(Boolean).join(', ') || 'Specified Location')}</td>
              </tr>
              ${timescale ? `<tr>
                <td style="padding: 6px 0; color: #64748b;">Timescale:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right; text-transform: capitalize;">${escapeHtml(timescale)}</td>
              </tr>` : ''}
            </table>
          </div>

          <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 12px; padding: 14px 16px; margin: 18px 0;">
            <strong style="color: #065f46; font-size: 13px; display: block; margin-bottom: 3px;">What Happens Next?</strong>
            <p style="margin: 0; color: #047857; font-size: 13px; line-height: 1.5;">
              Our RICS Registered Surveying Firm are reviewing historical sales records and physical property traits to calculate your bespoke, fixed-fee quotation. Your formal quotation proposal will be delivered directly to <strong>${escapeHtml(customerEmail)}</strong> within 24 business hours.
            </p>
          </div>

          <p style="font-size: 13px; color: #334155;">
            Your Customer Portal account is active with this email address (<strong>${escapeHtml(customerEmail)}</strong>). You can log in at any time to monitor your survey progress and access digital copies:
          </p>

          <div style="text-align: center; margin: 24px 0;">
            <a href="${getFrontendBaseUrl()}/login?email=${encodeURIComponent(customerEmail || '')}" style="background: #0B1F4D; color: #ffffff; padding: 12px 26px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">Open Customer Portal &rarr;</a>
          </div>

          <p style="font-size: 12px; color: #64748b; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px;">
            For urgent questions, contact our operations desk at <strong>0333 305 2777</strong> or reply directly to this email.
          </p>
        </div>
        
        ${buildEmailFooter()}
      </div>
    `;

    await sendViaProvider({
      from: SENDER_EMAIL,
      to: customerEmail,
      subject: `Your Survey Quotation Request Received (${referenceId}) — NJS Property Group`,
      html: customerHtml,
      templateKey: 'WEBSITE_ENQUIRY_CUSTOMER',
      recipientRole: 'CUSTOMER',
    }).catch((cErr) => console.error('Customer acknowledgment email error:', cErr.message));
  }

  if (adminRes?.success) {
    return {
      success: true,
      emailSent: true,
      notifiedEmail: ENQUIRY_INBOX,
      customerNotified: customerEmail,
      messageId: adminRes.messageId || null,
      emailLogId: adminRes.emailLogId || null,
      error: null,
      provider: adminRes.provider || 'provider',
      simulated: false,
    };
  }

  return await handleUnconfiguredOrFailedEmail({
    to: [ENQUIRY_INBOX, customerEmail].filter(Boolean),
    subject,
    html,
    isUnconfigured: adminRes?.provider === 'not_configured',
    error: adminRes?.error || 'Enquiry notification email failed',
  });
};

/**
 * Resend Email Notification Service
 * Sends automated RICS fee proposals, invoices, and signed terms receipts
 */

export const sendQuoteProposalEmail = async ({
  to,
  clientName,
  quoteAmount,
  surveyType,
  propertyAddress,
  quoteLink,
  jobId = null,
  leadId = null,
}) => {
  const company = await getCompanyConfig();
  const cleanSurveyType = sanitizeSurveyStandard(surveyType) || 'RICS Home Survey';
  const resolvedLink = quoteLink || `${getFrontendBaseUrl()}/customer/my-quotations?email=${encodeURIComponent(to || '')}`;
  const numericAmount = parseFloat(String(quoteAmount || '770.00').replace(/[^0-9.]/g, '')) || 770.0;

  const { renderStage2QuoteEmail } = await import('./twoStageEmailService.js');
  const rendered = await renderStage2QuoteEmail({
    clientName: capitalizeName(clientName),
    propertyAddress: propertyAddress || 'Subject Property',
    serviceType: cleanSurveyType,
    quoteLink: resolvedLink,
    vatStatus: company.vatStatus,
    totalAmount: numericAmount,
  });

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const sendRes = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject: rendered.subject,
    html: rendered.html,
    jobId,
    leadId,
    templateKey: 'STAGE_2_QUOTE_ISSUED',
    recipientRole: 'CUSTOMER',
    attachments: rendered.attachments,
  });

  if (sendRes?.success) {
    return {
      success: true,
      emailSent: true,
      messageId: sendRes.messageId || null,
      error: null,
      provider: sendRes.provider || 'provider',
      simulated: false,
    };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    isUnconfigured: sendRes?.provider === 'not_configured',
    error: sendRes?.error || 'Quote proposal email failed',
    jobId,
  });
  return { ...fallbackRes, subject: rendered.subject, html: rendered.html };
};

export const sendInvoiceReceiptEmail = async ({
  to,
  clientName,
  invoiceRef,
  amount,
  paymentMethod = 'Bank Transfer (BACS)',
  propertyAddress,
}) => {
  const company = await getCompanyConfig();
  const isVatReg = company.vatStatus === 'REGISTERED';
  const formattedClientName = capitalizeName(clientName);
  const subject = isVatReg
    ? `Payment Confirmation & Official VAT Receipt: ${invoiceRef} — ${company.companyName}`
    : `Payment Confirmation & Official Receipt: ${invoiceRef} — ${company.companyName}`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader(isVatReg ? 'NJS PROPERTY GROUP — OFFICIAL VAT RECEIPT' : 'NJS PROPERTY GROUP — PAYMENT RECEIPT', isVatReg ? 'HMRC-Compliant Invoice Settlement' : 'Official Payment Settlement')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #059669; font-size: 18px; margin-top: 0;">✓ Payment Confirmed</h2>
        <p>Dear ${escapeHtml(formattedClientName)}, thank you for settling your survey invoice. Your payment has been received and verified.</p>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Receipt Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(invoiceRef)}</td>
            </tr>
            ${
              propertyAddress
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Property:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(propertyAddress)}</td>
            </tr>`
                : ''
            }
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Total Settled${isVatReg ? ' (inc. VAT)' : ''}:</td>
              <td style="padding: 6px 0; font-weight: 900; color: #059669; font-size: 15px; text-align: right;">£${escapeHtml(amount)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Settlement Method:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(paymentMethod)}</td>
            </tr>
          </table>
        </div>
        <p style="font-size: 13px; color: #334155;"><strong>Payment received. Next: choose your inspection date</strong> to allocate your chartered surveyor and schedule on-site attendance. You can also download your ${isVatReg ? 'official HMRC 20% VAT receipt' : 'official payment receipt'} directly from your Customer Portal.</p>
        <div style="text-align: center; margin: 24px 0;">
          <a href="${getFrontendBaseUrl()}/customer/my-bookings" style="background: #0B1F4D; color: #ffffff; padding: 12px 26px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">Choose Inspection Date &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';

  const res = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    templateKey: 'PAYMENT_RECEIVED',
    recipientRole: 'CUSTOMER',
  });

  if (to && to.toLowerCase() !== ENQUIRY_INBOX.toLowerCase()) {
    await sendViaProvider({
      from: SENDER_EMAIL,
      to: ENQUIRY_INBOX,
      subject: `[PAYMENT CONFIRMED] £${amount} Received from ${clientName || 'Client'} (Inv #${invoiceRef})`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
          ${buildEmailHeader('NJS PROPERTY GROUP — PAYMENT CONFIRMED', 'Invoice Settled & Cleared')}
          <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
            <p><strong>Accounts Notice:</strong> Payment has been verified and settled for invoice <strong>${escapeHtml(invoiceRef)}</strong>.</p>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
              <tr><td style="padding: 6px 0; color: #64748b; width: 40%;">Client:</td><td style="font-weight: 700; color: #0B1F4D;">${escapeHtml(clientName)} &lt;${escapeHtml(to)}&gt;</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;">Property:</td><td style="font-weight: 600;">${escapeHtml(propertyAddress || 'Subject Property')}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;">Amount Settled:</td><td style="font-weight: 800; color: #059669; font-size: 15px;">£${escapeHtml(amount)}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;">Method:</td><td>${escapeHtml(paymentMethod)}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;">Invoice Reference:</td><td style="font-family: monospace;">${escapeHtml(invoiceRef)}</td></tr>
            </table>
            <div style="margin-top: 20px;">
              <a href="${getFrontendBaseUrl()}/admin/quotes-and-payments" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">View in Accounts Ledger &rarr;</a>
            </div>
          </div>
          ${buildEmailFooter()}
        </div>
      `,
      templateKey: 'PAYMENT_CONFIRMED_ADMIN',
      recipientRole: 'ADMIN',
    }).catch((err) => console.warn('Admin payment alert error:', err.message));
  }

  if (res?.success) {
    return {
      success: true,
      emailSent: true,
      subject,
      html,
      messageId: res.messageId || null,
      emailLogId: res.emailLogId || null,
      error: null,
      provider: res.provider || 'provider',
      simulated: false,
    };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: res?.provider === 'not_configured',
    error: res?.error || 'Invoice receipt email failed',
  });
  return { ...fallbackRes, subject, html };
};

/**
 * Dispatch Quote Acceptance Email to Customer & CC Admin
 */
export const sendQuoteAcceptedEmail = async ({
  to,
  clientName,
  quoteRef,
  surveyType,
  propertyAddress,
  totalAmount,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `Survey Quotation Accepted (Ref: ${quoteRef}) — NJS Property Group`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — QUOTATION ACCEPTED', 'RICS Chartered Surveying Instruction Confirmed')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Dear ${escapeHtml(formattedClientName)},</h2>
        <p>Thank you for accepting your formal quotation with NJS Property Group. Your instruction is now officially registered in our system.</p>
        
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Quotation Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(quoteRef)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Survey Standard:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(surveyType || 'RICS Survey')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Target Property:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(propertyAddress || 'Subject Property')}</td>
            </tr>
            ${
              totalAmount
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Agreed Fee (inc. VAT):</td>
              <td style="padding: 6px 0; font-weight: 800; color: #059669; text-align: right;">£${escapeHtml(totalAmount)}</td>
            </tr>`
                : ''
            }
          </table>
        </div>

        <div style="background: #eff6ff; border-left: 4px solid #2563EB; padding: 14px 16px; border-radius: 8px; margin: 18px 0;">
          <strong style="color: #1e40af; font-size: 13px; display: block; margin-bottom: 4px;">Next Steps to Lock in Inspection:</strong>
          <ol style="margin: 0; padding-left: 18px; color: #1e3a8a; font-size: 13px; line-height: 1.5;">
            <li>Review &amp; Digitally Sign your <strong>RICS Terms of Engagement</strong> in your client portal.</li>
            <li>Settle invoice securely to lock in your priority surveyor inspection slot.</li>
          </ol>
        </div>

        <div style="text-align: center; margin: 26px 0;">
          <a href="${getFrontendBaseUrl()}/customer/terms-to-sign" style="background: #2563EB; color: #ffffff; padding: 13px 28px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">Sign Terms &amp; Proceed &rarr;</a>
        </div>

        <p style="font-size: 12px; color: #64748b; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px;">
          Questions? Reply directly to this email or speak with our operations desk at <strong>0333 305 2777</strong>.
        </p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';

  if (to && to.includes('@')) {
    const res = await sendViaProvider({
      from: SENDER_EMAIL,
      to,
      subject,
      html,
      templateKey: 'QUOTE_ACCEPTED',
      recipientRole: 'CUSTOMER',
    });

    if (to.toLowerCase() !== ENQUIRY_INBOX.toLowerCase()) {
      await sendViaProvider({
        from: SENDER_EMAIL,
        to: ENQUIRY_INBOX,
        subject: `[ACTION REQUIRED] Quote Accepted by ${clientName || 'Client'}: ${quoteRef} (£${totalAmount || ''})`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
            ${buildEmailHeader('NJS PROPERTY GROUP — QUOTE ACCEPTED', 'Client Instruction Confirmed')}
            <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <p><strong>Instruction Confirmed:</strong> Client <strong>${escapeHtml(clientName)}</strong> has accepted quotation <strong>${escapeHtml(quoteRef)}</strong>.</p>
              <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
                <tr><td style="padding: 6px 0; color: #64748b; width: 40%;">Quote Reference:</td><td style="font-weight: 700; color: #0B1F4D;">${escapeHtml(quoteRef)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Client:</td><td>${escapeHtml(clientName)} &lt;${escapeHtml(to)}&gt;</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Property:</td><td style="font-weight: 600;">${escapeHtml(propertyAddress || 'Subject Property')}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Survey Standard:</td><td>${escapeHtml(surveyType || 'RICS Survey')}</td></tr>
                ${totalAmount ? `<tr><td style="padding: 6px 0; color: #64748b;">Agreed Fee:</td><td style="font-weight: 800; color: #059669; font-size: 15px;">£${escapeHtml(totalAmount)}</td></tr>` : ''}
                <tr><td style="padding: 6px 0; color: #64748b;">Next Action:</td><td>Generate RICS Terms of Engagement and allocate chartered surveyor.</td></tr>
              </table>
              <div style="margin-top: 20px;">
                <a href="${getFrontendBaseUrl()}/admin/jobs" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">Manage Instruction in Admin Portal &rarr;</a>
              </div>
            </div>
            ${buildEmailFooter()}
          </div>
        `,
        templateKey: 'QUOTE_ACCEPTED_ADMIN',
        recipientRole: 'ADMIN',
      }).catch((err) => console.error('Admin quote accepted notice error:', err.message));
    }

    if (res?.success) {
      return {
        success: true,
        emailSent: true,
        subject,
        html,
        messageId: res.messageId || null,
        emailLogId: res.emailLogId || null,
        error: null,
        provider: res.provider || 'provider',
        simulated: false,
      };
    }

    const failRes = await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: res?.provider === 'not_configured',
      error: res?.error || 'Quote accepted email failed',
    });
    return { ...failRes, subject, html };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: true,
  });
  return { ...fallbackRes, subject, html };
};

/**
 * Dispatch Terms of Engagement Signed Confirmation Email to Customer & CC Admin
 */
export const sendTermsSignedEmail = async ({
  to,
  clientName,
  jobRef,
  surveyType,
  propertyAddress,
  signedAt,
  signerIp,
  tamperAuditHash,
  totalFee,
  signedPdfUrl,
  attachments = [],
  jobId = null,
  dedupeKey = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const formattedDate = signedAt ? new Date(signedAt).toLocaleString('en-GB') : new Date().toLocaleString('en-GB');
  const subject = `Terms accepted and signed: ${propertyAddress || jobRef} — NJS Property Group`;
  const feeDisplay =
    totalFee !== undefined && totalFee !== null && Number(totalFee) > 0
      ? `£${Number(totalFee).toFixed(2)}`
      : null;
  const resolvedPdfLink = signedPdfUrl
    ? signedPdfUrl.startsWith('http')
      ? signedPdfUrl
      : `${getFrontendBaseUrl()}${signedPdfUrl.startsWith('/') ? '' : '/'}${signedPdfUrl}`
    : `${getFrontendBaseUrl()}/customer/terms-to-sign`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — TERMS ACCEPTED & SIGNED', 'Legally Binding RICS Mandate Completed')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #059669; font-size: 18px; margin-top: 0;">✓ Terms accepted and signed</h2>
        <p>Dear ${escapeHtml(formattedClientName)}, thank you for accepting your quotation and executing your RICS Terms of Engagement. Your signed agreement is now confirmed and archived.</p>
        
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Instruction Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(jobRef)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Survey Standard:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(surveyType || 'RICS Property Survey')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Target Property:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(propertyAddress || 'Subject Property')}</td>
            </tr>
            ${
              feeDisplay
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Agreed Fee (inc. VAT):</td>
              <td style="padding: 6px 0; font-weight: 800; color: #059669; text-align: right;">${escapeHtml(feeDisplay)}</td>
            </tr>`
                : ''
            }
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Execution Timestamp:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(formattedDate)}</td>
            </tr>
            ${
              tamperAuditHash
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Digital Audit Hash:</td>
              <td style="padding: 6px 0; font-family: monospace; font-size: 11px; color: #64748b; text-align: right;">${escapeHtml(tamperAuditHash.slice(0, 16))}...</td>
            </tr>`
                : ''
            }
          </table>
        </div>

        <p style="font-size: 13px; color: #334155;">
          <strong>Next steps:</strong> Please settle your survey invoice via BACS / Faster Payments in your client portal so we can confirm access and book your inspection date.
        </p>

        <div style="text-align: center; margin: 22px 0;">
          <a href="${escapeHtml(resolvedPdfLink)}" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px; margin-right: 8px;">Download Signed Terms PDF</a>
          <a href="${getFrontendBaseUrl()}/customer/invoices-and-payments" style="background: #059669; color: #ffffff; padding: 12px 24px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">Proceed to Payment &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';

  if (to && to.includes('@')) {
    const res = await sendViaProvider({
      from: SENDER_EMAIL,
      to,
      subject,
      html,
      attachments: Array.isArray(attachments) && attachments.length > 0 ? attachments : undefined,
      jobId,
      templateKey: 'TERMS_SIGNED',
      recipientRole: 'CUSTOMER',
      dedupeKey,
    });

    if (res?.success) {
      return {
        success: true,
        emailSent: true,
        subject,
        html,
        messageId: res.messageId || null,
        emailLogId: res.emailLogId || null,
        error: null,
        provider: res.provider || 'provider',
        simulated: false,
      };
    }

    const failRes = await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      jobId,
      isUnconfigured: res?.provider === 'not_configured',
      error: res?.error || 'Terms signed email failed',
    });
    return { ...failRes, subject, html, emailLogId: res?.emailLogId || null };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: true,
  });
  return { ...fallbackRes, subject, html };
};

/**
 * Dispatch Terms of Engagement for Digital Signature to Customer & CC Admin
 */
export const sendTermsProposalEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  documentTitle,
  termsLink,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `RICS Terms of Engagement for Signature: ${propertyAddress || jobRef} — NJS Property Group`;
  const cleanLink = termsLink || `${getFrontendBaseUrl()}/customer/terms-to-sign?email=${encodeURIComponent(to || '')}`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — TERMS OF ENGAGEMENT', 'Mandatory RICS Statutory Mandate')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Dear ${escapeHtml(formattedClientName)},</h2>
        <p>Your formal <strong>${escapeHtml(documentTitle || 'RICS Terms of Engagement')}</strong> contract has been prepared and is ready for your digital signature.</p>
        
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Instruction Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(jobRef)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Target Property:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(propertyAddress || 'Subject Property')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Survey Standard:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(surveyType || 'RICS Survey')}</td>
            </tr>
          </table>
        </div>

        <p style="font-size: 13px; color: #334155;">
          Under RICS regulations, we require signed terms prior to conducting the physical inspection. Please click below to review clauses and apply your electronic signature:
        </p>

        <div style="text-align: center; margin: 26px 0;">
          <a href="${cleanLink}" style="background: #2563EB; color: #ffffff; padding: 13px 28px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">Review &amp; Sign Terms Online &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';

  const res = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    templateKey: 'TERMS_PROPOSAL',
    recipientRole: 'CUSTOMER',
  });

  if (res?.success) {
    return {
      success: true,
      emailSent: true,
      messageId: res.messageId || null,
      emailLogId: res.emailLogId || null,
      error: null,
      provider: res.provider || 'provider',
      simulated: false,
    };
  }

  return await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: res?.provider === 'not_configured',
    error: res?.error || 'Terms proposal email failed',
  });
};

/**
 * Dispatch Inspection Confirmed Email to Customer & CC Admin
 */
export const sendInspectionBookedEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  inspectionDate,
  inspectionTime,
  surveyorName,
  surveyorPhone,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const formattedSurveyorName = capitalizeName(surveyorName);
  const formattedDate = inspectionDate
    ? new Date(inspectionDate).toLocaleDateString('en-GB', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : 'Scheduled Date';
  const subject = `Site Inspection Confirmed: ${formattedDate} — NJS Property Group`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — INSPECTION CONFIRMED', 'Surveyor Allocation & Key Logistics Locked')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Dear ${escapeHtml(formattedClientName)},</h2>
        <p>Your property inspection appointment has been locked in the calendar with chartered surveyor <strong>${escapeHtml(formattedSurveyorName)}</strong>.</p>
        
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; font-family: monospace; text-align: right;">${escapeHtml(jobRef)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Target Property:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(propertyAddress || 'Subject Property')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Confirmed Inspection Date:</td>
              <td style="padding: 6px 0; font-weight: 800; color: #059669; font-size: 14px; text-align: right;">${escapeHtml(formattedDate)}</td>
            </tr>
            ${
              inspectionTime
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Arrival Window:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(inspectionTime)}</td>
            </tr>`
                : ''
            }
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Assigned Surveyor:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D; text-align: right;">${escapeHtml(formattedSurveyorName)}</td>
            </tr>
            ${
              surveyorPhone
                ? `<tr>
              <td style="padding: 6px 0; color: #64748b;">Surveyor Contact:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0f172a; text-align: right;">${escapeHtml(surveyorPhone)}</td>
            </tr>`
                : ''
            }
          </table>
        </div>

        <p style="font-size: 13px; color: #334155;">
          Your chartered surveyor carries verified RICS photo identification. If you have any specific defect concerns or questions to raise before the inspection, you can leave a note directly in your portal:
        </p>

        <div style="text-align: center; margin: 26px 0;">
          <a href="${getFrontendBaseUrl()}/customer/my-bookings" style="background: #0B1F4D; color: #ffffff; padding: 13px 28px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">View Booking &amp; Add Notes &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';

  if (to && to.includes('@')) {
    const res = await sendViaProvider({
      from: SENDER_EMAIL,
      to,
      subject,
      html,
      templateKey: 'APPOINTMENT_CONFIRMED',
      recipientRole: 'CUSTOMER',
    });

    if (to.toLowerCase() !== ENQUIRY_INBOX.toLowerCase()) {
      await sendViaProvider({
        from: SENDER_EMAIL,
        to: ENQUIRY_INBOX,
        subject: `[INSPECTION CONFIRMED] ${jobRef}: ${propertyAddress || 'Subject Property'} (${formattedDate})`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
            ${buildEmailHeader('NJS PROPERTY GROUP — INSPECTION SCHEDULED', 'Inspection Confirmed')}
            <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <p><strong>Rota Notice:</strong> Physical survey inspection confirmed for <strong>${escapeHtml(propertyAddress || jobRef)}</strong>.</p>
              <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
                <tr><td style="padding: 6px 0; color: #64748b; width: 40%;">Job Reference:</td><td style="font-weight: 700; color: #0B1F4D;">${escapeHtml(jobRef)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Client:</td><td>${escapeHtml(formattedClientName)} &lt;${escapeHtml(to)}&gt;</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Property:</td><td style="font-weight: 600;">${escapeHtml(propertyAddress || 'Subject Property')}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Assigned Surveyor:</td><td style="font-weight: 700;">${escapeHtml(formattedSurveyorName)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Inspection Date:</td><td style="font-weight: 800; color: #059669;">${escapeHtml(formattedDate)}</td></tr>
                ${inspectionTime ? `<tr><td style="padding: 6px 0; color: #64748b;">Arrival Window:</td><td>${escapeHtml(inspectionTime)}</td></tr>` : ''}
              </table>
              <div style="margin-top: 20px;">
                <a href="${getFrontendBaseUrl()}/admin/jobs" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">View in Dispatch Rota &rarr;</a>
              </div>
            </div>
            ${buildEmailFooter()}
          </div>
        `,
        templateKey: 'INSPECTION_CONFIRMED_ADMIN',
        recipientRole: 'ADMIN',
      }).catch((err) => console.error('Admin inspection notice error:', err.message));
    }

    if (res?.success) {
      return {
        success: true,
        emailSent: true,
        subject,
        html,
        messageId: res.messageId || null,
        emailLogId: res.emailLogId || null,
        error: null,
        provider: res.provider || 'provider',
        simulated: false,
      };
    }

    const failRes = await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: res?.provider === 'not_configured',
      error: res?.error || 'Inspection booked email failed',
    });
    return { ...failRes, subject, html };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: true,
  });
  return { ...fallbackRes, subject, html };
};

/**
 * Dispatch Final RICS Report Ready Email to Customer & CC Admin
 */
export const sendReportReadyEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  reportPdfUrl,
  attachments = [],
  jobId = null,
  leadId = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const frontendBase = getFrontendBaseUrl();
  const downloadUrl = reportPdfUrl?.startsWith('http')
    ? reportPdfUrl
    : `${frontendBase}/customer/my-reports`;
  const loginUrl = `${frontendBase}/login?redirect=${encodeURIComponent('/customer/my-reports')}`;
  const trustpilotUrl = 'https://uk.trustpilot.com/review/njspropertygroup.com';
  const subject = `Your Survey Report is Ready: ${propertyAddress || jobRef} — NJS Property Group`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — SURVEY REPORT', escapeHtml(propertyAddress || jobRef || 'Subject Property'))}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.65;">
        <p style="margin-top: 0;">Dear ${escapeHtml(formattedClientName)},</p>

        <p>Your official <strong>${escapeHtml(surveyType || 'RICS Survey Report')}</strong> for <strong>${escapeHtml(propertyAddress || 'Subject Property')}</strong> is now complete and attached to this email for your review.</p>

        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 20px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 42%;">Job Reference:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #0B1F4D;">${escapeHtml(jobRef || 'N/A')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Property Address:</td>
              <td style="padding: 6px 0; font-weight: 600; color: #0f172a;">${escapeHtml(propertyAddress || 'Subject Property')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Survey Type:</td>
              <td style="padding: 6px 0; font-weight: 600; color: #0f172a;">${escapeHtml(surveyType || 'RICS Survey Report')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #64748b;">Status:</td>
              <td style="padding: 6px 0; font-weight: 700; color: #059669;">Final Report Issued</td>
            </tr>
          </table>
        </div>

        <div style="text-align: center; margin: 24px 0;">
          <a href="${downloadUrl}" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px; margin: 4px;">Download Survey Report</a>
          <a href="${loginUrl}" style="background: #2563EB; color: #ffffff; padding: 12px 24px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px; margin: 4px;">Open Client Portal &rarr;</a>
        </div>

        <p style="font-size: 13px; color: #475569;">If you have any questions or would like to discuss any findings in your report, please reply to this email or call our team on <strong>0333 305 2777</strong>.</p>

        <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 14px 18px; margin-top: 20px; font-size: 13px; color: #1e3a8a;">
          <strong>We value your feedback:</strong> Share your experience on Trustpilot and receive a <strong>&pound;10 Amazon voucher</strong>.<br />
          <a href="${trustpilotUrl}" style="color: #2563EB; font-weight: 700; text-decoration: underline; display: inline-block; margin-top: 6px;">Leave a Trustpilot Review &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const ENQUIRY_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';

  if (to && to.includes('@')) {
    const res = await sendViaProvider({
      from: SENDER_EMAIL,
      to,
      subject,
      html,
      attachments: Array.isArray(attachments) && attachments.length > 0 ? attachments : undefined,
      templateKey: 'REPORT_READY',
      recipientRole: 'CUSTOMER',
      jobId,
      leadId,
    });

    if (to.toLowerCase() !== ENQUIRY_INBOX.toLowerCase()) {
      await sendViaProvider({
        from: SENDER_EMAIL,
        to: ENQUIRY_INBOX,
        subject: `[REPORT DELIVERED] Certified RICS Survey Report Dispatched to ${formattedClientName} (${jobRef})`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
            ${buildEmailHeader('NJS PROPERTY GROUP — REPORT DELIVERED', 'Instruction Lifecycle Complete')}
            <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <p><strong>QA Sign-off Notice:</strong> The official certified survey report for <strong>${escapeHtml(propertyAddress || jobRef)}</strong> has been delivered to <strong>${escapeHtml(formattedClientName)}</strong>.</p>
              <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
                <tr><td style="padding: 6px 0; color: #64748b; width: 40%;">Job Reference:</td><td style="font-weight: 700; color: #0B1F4D;">${escapeHtml(jobRef)}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Client:</td><td>${escapeHtml(formattedClientName)} &lt;${escapeHtml(to)}&gt;</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Property:</td><td style="font-weight: 600;">${escapeHtml(propertyAddress || 'Subject Property')}</td></tr>
                <tr><td style="padding: 6px 0; color: #64748b;">Delivered Document:</td><td><a href="${downloadUrl}" style="color: #2563EB; font-weight: 600;">Download Official PDF &rarr;</a></td></tr>
              </table>
              <div style="margin-top: 20px;">
                <a href="${getFrontendBaseUrl()}/admin/reports" style="background: #0B1F4D; color: #ffffff; padding: 12px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">View Reports Repository &rarr;</a>
              </div>
            </div>
            ${buildEmailFooter()}
          </div>
        `,
        templateKey: 'REPORT_DELIVERED_ADMIN',
        recipientRole: 'ADMIN',
      }).catch((err) => console.error('Admin report delivered alert error:', err.message));
    }

    if (res?.success) {
      return {
        success: true,
        emailSent: true,
        subject,
        html,
        messageId: res.messageId || null,
        emailLogId: res.emailLogId || null,
        error: null,
        provider: res.provider || 'provider',
        simulated: false,
      };
    }

    const failRes = await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: res?.provider === 'not_configured',
      error: res?.error || 'Report ready email failed',
    });
    return { ...failRes, subject, html };
  }

  const fallbackRes = await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: true,
  });
  return { ...fallbackRes, subject, html };
};

/**
 * Send operational Gmail notification to Admin desk when a client sends a message in the portal
 * Client Requirement Point 9:
 * "The customer sends a message through their portal. The admin team receives the message, including a Gmail notification, and replies."
 */
export const sendClientMessageToAdminNotificationEmail = async ({
  clientName,
  clientEmail,
  messageContent,
  conversationId,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `[New Client Message] ${formattedClientName} (${clientEmail}) — NJS Property Group Portal`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — NEW CLIENT MESSAGE', 'Customer Portal Direct Communications Desk')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <div style="display: inline-block; padding: 4px 10px; border-radius: 9999px; background: #eff6ff; color: #1d4ed8; font-weight: 700; font-size: 11px; text-transform: uppercase; margin-bottom: 12px;">
          New Client Message Received
        </div>
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Message from ${escapeHtml(formattedClientName)}</h2>
        <p style="color: #64748b; font-size: 13px; margin-bottom: 16px;">
          <strong>Sender:</strong> ${escapeHtml(formattedClientName)} &lt;${escapeHtml(clientEmail)}&gt;<br/>
          <strong>Thread Reference:</strong> ${escapeHtml(conversationId)}
        </p>

        <div style="background: #f8fafc; border-left: 4px solid #2563EB; padding: 16px; border-radius: 8px; margin: 20px 0; font-style: normal; color: #0f172a;">
          <p style="margin: 0; white-space: pre-wrap; font-size: 14px;">"${escapeHtml(messageContent)}"</p>
        </div>

        <div style="margin-top: 24px; text-align: left;">
          <a href="${getFrontendBaseUrl()}/admin/messages?conversationId=${encodeURIComponent(conversationId)}" 
             style="display: inline-block; background: #0B1F4D; color: #ffffff; font-weight: 700; text-decoration: none; padding: 12px 24px; border-radius: 10px; font-size: 13px;">
            Open Admin Inbox &amp; Reply &rarr;
          </a>
        </div>
      </div>
      <div style="background: #f8fafc; padding: 16px 28px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #94a3b8;">
        This is an automated operational notification dispatched to ${ENQUIRY_INBOX}. All messages are stored securely under GDPR and RICS record-keeping rules.
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const res = await sendViaProvider({
    from: SENDER_EMAIL,
    to: ENQUIRY_INBOX,
    subject,
    html,
    templateKey: 'CLIENT_MESSAGE_ADMIN',
    recipientRole: 'ADMIN',
  });

  if (res?.success) {
    return {
      success: true,
      emailSent: true,
      messageId: res.messageId || null,
      emailLogId: res.emailLogId || null,
      error: null,
      provider: res.provider || 'provider',
      simulated: false,
    };
  }

  return await handleUnconfiguredOrFailedEmail({
    to: ENQUIRY_INBOX,
    subject,
    html,
    isUnconfigured: res?.provider === 'not_configured',
    error: res?.error || 'Client message alert failed',
  });
};

/**
 * Send email notification to client when Admin replies to their portal message
 * Client Requirement Point 9:
 * "The customer receives a notification of the reply."
 */
export const sendAdminReplyToClientNotificationEmail = async ({
  to,
  clientName,
  adminSenderName = 'NJS Operations Desk',
  conversationId = null,
  jobReference = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const formattedAdminName = capitalizeName(adminSenderName);
  const subject = jobReference
    ? `New Message from NJS Property Group (${jobReference})`
    : 'New Message from NJS Property Group regarding your Survey';
  const portalUrl = `${getFrontendBaseUrl()}/customer/messages${conversationId ? `?conversationId=${encodeURIComponent(String(conversationId))}` : ''}`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — NEW MESSAGE', 'RICS Regulated Surveying Practice • Secure Message Update')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">Dear ${escapeHtml(formattedClientName)},</p>
        <p>You have received a new message from <strong>${escapeHtml(formattedAdminName)}</strong>${jobReference ? ` regarding survey reference <strong>${escapeHtml(jobReference)}</strong>` : ' regarding your survey instruction'}.</p>
        <p style="color: #475569;">For your security and privacy, please sign in to the NJS Client Portal to view and reply to this message.</p>

        <div style="margin-top: 24px; text-align: left;">
          <a href="${escapeHtml(portalUrl)}" 
             style="display: inline-block; background: #0B1F4D; color: #ffffff; font-weight: 700; text-decoration: none; padding: 12px 24px; border-radius: 10px; font-size: 13px;">
            View Message in Client Portal &rarr;
          </a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  try {
    const result = await sendViaProvider({
      from: SENDER_EMAIL,
      to: [to],
      subject,
      html,
    });
    if (!result.success) {
      return await handleUnconfiguredOrFailedEmail({
        to,
        subject,
        html,
        error: result.error,
        isUnconfigured: result.provider === 'not_configured',
      });
    }
    return {
      success: true,
      emailSent: true,
      messageId: result.messageId,
      error: null,
      provider: result.provider,
      simulated: false,
    };
  } catch (err) {
    console.error('[Email Provider Exception] sendAdminReplyToClientNotificationEmail error:', err.message);
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      error: err.message,
    });
  }
};

/**
 * Dispatches an immediate alert to info@njspropertygroup.com when a customer submits a support ticket
 */
export const sendSupportTicketNotificationEmail = async ({
  ticketNo,
  customerName,
  customerEmail,
  subject,
  category,
  priority,
  message,
}) => {
  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const BUSINESS_INBOX = process.env.ENQUIRY_NOTIFICATION_EMAIL || env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';
  const emailSubject = `[Support Ticket #${ticketNo}] [${priority.toUpperCase()}] ${subject} — ${customerName || customerEmail}`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — NEW SUPPORT TICKET', `Ticket #${ticketNo} • Priority: ${priority}`)}
      <div style="padding: 26px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">A client has submitted a support ticket through the customer portal:</p>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <tr><td style="padding: 6px 0; color: #64748b; width: 35%;">Ticket No:</td><td style="padding: 6px 0; font-weight: 700; color: #0f172a;">#${ticketNo}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Client Name:</td><td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${escapeHtml(customerName || 'Valued Client')}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Client Email:</td><td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${escapeHtml(customerEmail || 'Not specified')}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Category:</td><td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${escapeHtml(category || 'General')}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Priority:</td><td style="padding: 6px 0; font-weight: 700; color: ${priority === 'High' ? '#dc2626' : '#0f172a'};">${escapeHtml(priority || 'Normal')}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Subject:</td><td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${escapeHtml(subject)}</td></tr>
          </table>
        </div>
        <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 14px; margin: 16px 0;">
          <strong style="display: block; font-size: 12px; color: #92400e; margin-bottom: 4px;">Ticket Message:</strong>
          <p style="margin: 0; font-size: 13px; color: #451a03; white-space: pre-wrap;">${escapeHtml(message || '')}</p>
        </div>
        <p style="font-size: 12px; color: #64748b; margin: 18px 0 0 0;">Reply directly to this email to respond to <strong>${escapeHtml(customerName || 'the client')}</strong> (${escapeHtml(customerEmail)}).</p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const response = await sendViaProvider({
    from: SENDER_EMAIL,
    to: BUSINESS_INBOX,
    replyTo: customerEmail || undefined,
    subject: emailSubject,
    html,
    templateKey: 'SUPPORT_TICKET_ADMIN',
    recipientRole: 'ADMIN',
  });

  if (response?.success) {
    return {
      success: true,
      emailSent: true,
      messageId: response.messageId || null,
      emailLogId: response.emailLogId || null,
      error: null,
      provider: response.provider || 'provider',
      simulated: false,
    };
  }

  return await handleUnconfiguredOrFailedEmail({
    to: BUSINESS_INBOX,
    subject: emailSubject,
    html,
    isUnconfigured: response?.provider === 'not_configured',
    error: response?.error || 'Support ticket email failed',
  });
};

export const sendPasswordResetEmail = async ({ to, clientName, resetUrl }) => {
  const cleanName = capitalizeName(clientName || 'Valued User');
  const subject = 'Reset Your Password — NJS Property Group';
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
      ${buildEmailHeader('NJS PROPERTY GROUP — SECURITY', 'Password Reset Request')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Dear ${escapeHtml(cleanName)},</h2>
        <p>We received a request to reset the password for your NJS Property Group account. Click the button below to choose a new password. This link expires in <strong>60 minutes</strong> and can only be used once.</p>
        <div style="margin: 24px 0; text-align: center;">
          <a href="${escapeHtml(resetUrl)}" style="background: #0B1F4D; color: #ffffff; padding: 13px 28px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 14px;">Reset Password &rarr;</a>
        </div>
        <p style="font-size: 12px; color: #64748b;">If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.</p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const response = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    templateKey: 'PASSWORD_RESET',
    recipientRole: 'USER',
  });
  if (response?.success) {
    return { success: true, emailSent: true, messageId: response.messageId || null, emailLogId: response.emailLogId || null, error: null };
  }
  return await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html,
    isUnconfigured: response?.provider === 'not_configured',
    error: response?.error || 'Password reset email failed',
  });
};

/**
 * Dispatch Portal Activation & Password Setup Email to Customer
 * Never logs or prints the token
 */
export const sendPortalActivationEmail = async ({
  to,
  clientName,
  activationToken,
  propertyAddress,
  postcode,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `Activate Your NJS Client Portal — NJS Property Group`;
  const frontendBase = getFrontendBaseUrl();
  const activationLink = `${frontendBase}/activate?token=${encodeURIComponent(activationToken)}`;
  const rawAddr = String(propertyAddress || '').trim();
  const isPlaceholderAddr = /^(uk property|uk property enquiry|subject property|n\/a)$/i.test(rawAddr);
  const rawPostcode = String(postcode || '').trim();
  const validPostcode = rawPostcode && rawPostcode.toUpperCase() !== 'N/A' ? rawPostcode : '';
  const resolvedProperty = !isPlaceholderAddr && rawAddr
    ? (validPostcode && !rawAddr.toUpperCase().includes(validPostcode.toUpperCase()) ? `${rawAddr}, ${validPostcode}` : rawAddr)
    : validPostcode;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 12px rgba(11, 31, 77, 0.06);">
      ${buildEmailHeader('NJS PROPERTY GROUP — CLIENT PORTAL', 'Personal Client Portal Activation')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Activate Your Portal &amp; Set Your Password</h2>
        <p>Dear ${escapeHtml(formattedClientName)},</p>
        <p>Your secure NJS Property Group Client Portal account has been created${resolvedProperty ? ` regarding <strong>${escapeHtml(resolvedProperty)}</strong>` : ''}.</p>
        <p>Your portal allows you to easily:</p>
        <ul style="padding-left: 20px; color: #334155; font-size: 13px; line-height: 1.8;">
          <li>Review and accept your formal RICS survey quote</li>
          <li>Review and digitally sign your Terms of Engagement</li>
          <li>Settle survey invoices securely with instant VAT receipts</li>
          <li>Track real-time inspection progress and surveyor diaries</li>
        </ul>
        <div style="text-align: center; margin: 28px 0;">
          <a href="${activationLink}" style="background: #0B1F4D; color: #ffffff; padding: 14px 30px; border-radius: 12px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 14px; box-shadow: 0 4px 10px rgba(11, 31, 77, 0.2);">Set Password &amp; Activate Portal &rarr;</a>
        </div>
        <p style="font-size: 12px; color: #64748b; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 14px;">
          <em>Note: This activation link is valid for 48 hours.</em>
        </p>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  // Ensure token is redacted in console logs/fallbacks
  const safeLoggedHtml = html.replace(/token=[^"&'\s]+/g, 'token=[REDACTED]');
  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';

  const response = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    templateKey: 'PORTAL_ACTIVATION',
    recipientRole: 'CUSTOMER',
  });

  if (response?.success) {
    return {
      success: true,
      emailSent: true,
      messageId: response.messageId || null,
      emailLogId: response.emailLogId || null,
      error: null,
      provider: response.provider || 'provider',
      simulated: false,
    };
  }

  return await handleUnconfiguredOrFailedEmail({
    to,
    subject,
    html: safeLoggedHtml,
    isUnconfigured: response?.provider === 'not_configured',
    error: response?.error || 'Portal activation email failed',
  });
};

/**
 * Dispatch Post-Inspection Update Email when Surveyor marks Site Inspection Complete / Drafting
 */
export const sendPostInspectionUpdateEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  surveyorName,
  jobId = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `Site Inspection Attended Today: ${propertyAddress || jobRef} — NJS Property Group`;
  const frontendBase = getFrontendBaseUrl();
  const trackUrl = `${frontendBase}/customer/track-my-survey`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
      ${buildEmailHeader('NJS PROPERTY GROUP — SITE INSPECTION UPDATE', 'Surveyor Inspection Completed')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Site Inspection Completed</h2>
        <p>Dear ${escapeHtml(formattedClientName)},</p>
        <p>Site inspection attended today by your surveyor <strong>${escapeHtml(surveyorName || 'Assigned Chartered Surveyor')}</strong> for <strong>${escapeHtml(propertyAddress || 'your property')}</strong> (${escapeHtml(jobRef || '')}).</p>
        <p>Findings and photographs are currently being compiled into your formal ${escapeHtml(surveyType || 'RICS Survey Report')}.</p>
        <div style="text-align: center; margin: 24px 0;">
          <a href="${trackUrl}" style="background: #0B1F4D; color: #ffffff; padding: 12px 26px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">Track Live Survey Progress &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  if (!to || !to.includes('@')) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      error: 'Invalid recipient email',
      jobId,
    });
  }

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const sendRes = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    jobId,
    templateKey: 'POST_INSPECTION_UPDATE',
    recipientRole: 'CUSTOMER',
  });

  if (!sendRes?.success) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: sendRes?.provider === 'not_configured',
      error: sendRes?.error || 'Failed to dispatch post-inspection update email',
      jobId,
    });
  }

  return {
    success: true,
    emailSent: true,
    messageId: sendRes.messageId || null,
    error: null,
    provider: sendRes.provider || 'provider',
    simulated: false,
  };
};

/**
 * Dispatch "Confirm Inspection Went Ahead" Email (exact client wording)
 */
export const sendInspectionWentAheadEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  surveyorName,
  jobId = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `Inspection Confirmed: ${propertyAddress || jobRef} — NJS Property Group`;
  const frontendBase = getFrontendBaseUrl();
  const trackUrl = `${frontendBase}/customer/track-my-survey`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
      ${buildEmailHeader('NJS PROPERTY GROUP — INSPECTION CONFIRMED', 'Survey Inspection Completed')}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Inspection Went Ahead</h2>
        <p>Dear ${escapeHtml(formattedClientName)},</p>
        <p><strong>The inspection went ahead and the report will be with you within 4-5 working days.</strong></p>
        <p>Property: <strong>${escapeHtml(propertyAddress || 'your property')}</strong> (${escapeHtml(jobRef || '')})<br/>
        Survey Type: ${escapeHtml(surveyType || 'RICS Property Survey')}<br/>
        Surveyor: ${escapeHtml(surveyorName || 'Assigned Chartered Surveyor')}</p>
        <div style="text-align: center; margin: 24px 0;">
          <a href="${trackUrl}" style="background: #0B1F4D; color: #ffffff; padding: 12px 26px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">Track Live Survey Progress &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  if (!to || !to.includes('@')) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      error: 'Invalid recipient email',
      jobId,
    });
  }

  const dedupeKey = jobId ? `INSPECTION_WENT_AHEAD_job_${jobId}` : null;
  if (dedupeKey) {
    const existingLog = await prisma.emailLog.findUnique({
      where: { dedupeKey },
      select: { id: true, status: true, providerId: true, provider: true },
    }).catch(() => null);
    if (existingLog?.status === 'SENT') {
      return {
        success: true,
        emailSent: true,
        deduplicated: true,
        messageId: existingLog.providerId || null,
        error: null,
        provider: existingLog.provider || 'email_log',
        simulated: false,
      };
    }
  }

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const sendRes = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    jobId,
    templateKey: 'INSPECTION_WENT_AHEAD',
    recipientRole: 'CUSTOMER',
    dedupeKey,
  });

  if (!sendRes?.success) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: sendRes?.provider === 'not_configured',
      error: sendRes?.error || 'Failed to dispatch inspection confirmation email',
      jobId,
    });
  }

  return {
    success: true,
    emailSent: true,
    messageId: sendRes.messageId || null,
    error: null,
    provider: sendRes.provider || 'provider',
    simulated: false,
  };
};

/**
 * Dispatch Unbooked Survey Booking Reminder Email (max 2 reminders)
 */
export const sendBookingReminderEmail = async ({
  to,
  clientName,
  jobRef,
  propertyAddress,
  surveyType,
  reminderNumber = 1,
  jobId = null,
}) => {
  const formattedClientName = capitalizeName(clientName);
  const subject = `Gentle Reminder (${reminderNumber}/2): Secure your surveyor inspection slot for ${propertyAddress || jobRef}`;
  const frontendBase = getFrontendBaseUrl();
  const bookingUrl = `${frontendBase}/customer/my-bookings`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
      ${buildEmailHeader('NJS PROPERTY GROUP — BOOKING REMINDER', `Reminder ${reminderNumber} of 2`)}
      <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        <h2 style="color: #0B1F4D; font-size: 18px; margin-top: 0;">Your Survey Slot Is Ready to Schedule</h2>
        <p>Dear ${escapeHtml(formattedClientName)},</p>
        <p>Thank you for completing your Terms of Engagement and payment for <strong>${escapeHtml(propertyAddress || 'your property')}</strong> (${escapeHtml(surveyType || 'RICS Survey')}, Ref: <strong>${escapeHtml(jobRef || '')}</strong>).</p>
        <p>Your inspection date has not yet been confirmed on our surveyor diary. Please view your portal or contact our Operations Desk on <strong>0333 305 2777</strong> so we can allocate your preferred inspection window.</p>
        <div style="text-align: center; margin: 24px 0;">
          <a href="${bookingUrl}" style="background: #2563EB; color: #ffffff; padding: 12px 26px; border-radius: 10px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px;">View My Booking Status &rarr;</a>
        </div>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  if (!to || !to.includes('@')) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      error: 'Invalid recipient email',
      jobId,
    });
  }

  const SENDER_EMAIL = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const sendRes = await sendViaProvider({
    from: SENDER_EMAIL,
    to,
    subject,
    html,
    jobId,
    templateKey: 'BOOKING_REMINDER',
    recipientRole: 'CUSTOMER',
  });

  if (!sendRes?.success) {
    return await handleUnconfiguredOrFailedEmail({
      to,
      subject,
      html,
      isUnconfigured: sendRes?.provider === 'not_configured',
      error: sendRes?.error || 'Failed to dispatch booking reminder email',
      jobId,
    });
  }

  return {
    success: true,
    emailSent: true,
    messageId: sendRes.messageId || null,
    error: null,
    provider: sendRes.provider || 'provider',
    simulated: false,
  };
};
