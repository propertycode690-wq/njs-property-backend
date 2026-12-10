import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { sendViaProvider } from './emailProvider.js';
import { buildEmailHeader, buildEmailFooter } from './emailService.js';

export const ADMIN_ALLOWED_EVENTS = [
  'QUOTE_REQUEST',
  'QUOTE_ACCEPTED',
  'TERMS_SIGNED',
  'PAYMENT',
  'CUSTOMER_MESSAGE',
  'RESCHEDULE_REQUESTED',
  'CANCELLATION_REQUESTED',
];

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const getFrontendBaseUrl = () => {
  const raw =
    process.env.FRONTEND_URL ||
    process.env.CLIENT_URL ||
    env.CLIENT_URL ||
    (process.env.NODE_ENV === 'production' ? 'https://njspropertygroup.com' : 'http://localhost:5175');
  return String(raw).split(',')[0].trim().replace(/\/+$/, '');
};

export const getAdminOperationsEmail = async () => {
  try {
    const { getCompanyConfig } = await import('../config/companyConfig.js');
    const cfg = await getCompanyConfig();
    if (cfg?.emailInfo && cfg.emailInfo.includes('@')) return cfg.emailInfo;
  } catch {
    // Fallback to env if settings lookup fails
  }
  return (
    process.env.ENQUIRY_NOTIFICATION_EMAIL ||
    env.ENQUIRY_NOTIFICATION_EMAIL ||
    'info@njspropertygroup.com'
  );
};

const EVENT_CONFIG = {
  QUOTE_REQUEST: {
    notifType: 'ENQUIRY',
    defaultLink: '/admin/leads/enquiries',
    buildTitle: ({ customerName }) => `New Quote Request — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `New quote request from ${customerName} (Ref: ${jobReference}).`,
    buildSubject: ({ customerName, jobReference }) =>
      `[NEW QUOTE REQUEST] ${customerName} (${jobReference}) — NJS Property Group`,
  },
  QUOTE_ACCEPTED: {
    notifType: 'terms',
    defaultLink: '/admin/quotes',
    buildTitle: ({ customerName }) => `Quote Accepted — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `${customerName} accepted quotation (Ref: ${jobReference}).`,
    buildSubject: ({ customerName, jobReference }) =>
      `[QUOTE ACCEPTED] ${customerName} (${jobReference}) — NJS Property Group`,
  },
  TERMS_SIGNED: {
    notifType: 'terms',
    defaultLink: '/admin/terms',
    buildTitle: ({ customerName }) => `Terms Signed — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `${customerName} signed RICS Terms of Engagement (Ref: ${jobReference}).`,
    buildSubject: ({ customerName, jobReference }) =>
      `[TERMS SIGNED] ${customerName} (${jobReference}) — NJS Property Group`,
  },
  PAYMENT: {
    notifType: 'PAYMENT',
    defaultLink: '/admin/finance/invoices',
    buildTitle: ({ customerName, amount }) =>
      amount ? `Payment Activity (${amount}) — ${customerName}` : `Payment Activity — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `Payment update from ${customerName} (Ref: ${jobReference}).`,
    buildSubject: ({ customerName, jobReference, amount }) =>
      `[PAYMENT] ${customerName}${amount ? ` (${amount})` : ''} — ${jobReference}`,
  },
  CUSTOMER_MESSAGE: {
    notifType: 'message',
    defaultLink: '/admin/messages',
    buildTitle: ({ customerName }) => `New Message from ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `New message from ${customerName} (Ref: ${jobReference}).`,
    buildSubject: ({ customerName, jobReference }) =>
      `[CLIENT MESSAGE] ${customerName} (${jobReference}) — NJS Property Group`,
  },
  RESCHEDULE_REQUESTED: {
    notifType: 'booking',
    defaultLink: '/admin/calendar',
    buildTitle: ({ customerName }) => `Reschedule Request — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `${customerName} requested a reschedule for ${jobReference}.`,
    buildSubject: ({ customerName, jobReference }) =>
      `[RESCHEDULE REQUEST] ${customerName} (${jobReference}) — NJS Property Group`,
  },
  CANCELLATION_REQUESTED: {
    notifType: 'booking',
    defaultLink: '/admin/jobs',
    buildTitle: ({ customerName }) => `Cancellation Request — ${customerName}`,
    buildDesc: ({ customerName, jobReference, summary }) =>
      summary || `${customerName} requested cancellation for ${jobReference}.`,
    buildSubject: ({ customerName, jobReference }) =>
      `[CANCELLATION REQUEST] ${customerName} (${jobReference}) — NJS Property Group`,
  },
};

const defaultSendEmail = async ({ to, subject, html, replyTo, templateKey, jobId, leadId }) => {
  const from =
    process.env.INBOUND_NOTIFICATION_FROM ||
    process.env.EMAIL_FROM ||
    'NJS Property Group <info@njspropertygroup.com>';
  const result = await sendViaProvider({
    from,
    to: [to],
    subject,
    html,
    recipientRole: 'ADMIN',
    templateKey: templateKey || 'ADMIN_NOTIFICATION',
    jobId: jobId || null,
    leadId: leadId || null,
    ...(replyTo ? { replyTo } : {}),
  });
  return { emailSent: result.success, error: result.error };
};

/**
 * Central Admin Notification Dispatcher.
 * Enforces the 5-event allow-list: QUOTE_REQUEST, QUOTE_ACCEPTED, TERMS_SIGNED, PAYMENT, CUSTOMER_MESSAGE.
 * Any other event is ignored so admins are never spammed on outbound quotes or internal actions.
 */
export const notifyAdmins = async (event, payload = {}, options = {}) => {
  if (!ADMIN_ALLOWED_EVENTS.includes(event)) {
    return {
      notified: false,
      emailSent: false,
      notificationCreated: false,
      reason: 'EVENT_NOT_ALLOWLISTED',
    };
  }

  const config = EVENT_CONFIG[event];
  const customerName = String(payload.customerName || payload.clientName || 'Client').trim();
  const jobReference = String(payload.jobReference || payload.reference || 'N/A').trim();
  const amount = payload.amount ? String(payload.amount) : null;
  const relativeLink = payload.link || config.defaultLink;
  const secureLink = relativeLink.startsWith('http')
    ? relativeLink
    : `${getFrontendBaseUrl()}${relativeLink.startsWith('/') ? '' : '/'}${relativeLink}`;

  const title = payload.title || config.buildTitle({ customerName, jobReference, amount });
  const desc = config.buildDesc({ customerName, jobReference, summary: payload.summary || payload.desc });
  const subject = config.buildSubject({ customerName, jobReference, amount });

  let notification = null;
  try {
    notification = await prisma.notification.create({
      data: {
        role: 'ADMIN',
        title,
        desc,
        type: config.notifType,
        amount,
        link: relativeLink,
      },
    });
  } catch (err) {
    console.error('[notifyAdmins] Notification DB error:', err.message);
  }

  const recipient = await getAdminOperationsEmail();
  const customerEmail = payload.customerEmail ? String(payload.customerEmail).trim() : null;
  const customerPhone = payload.customerPhone ? String(payload.customerPhone).trim() : null;
  const serviceType = payload.serviceType ? String(payload.serviceType).trim() : null;
  const propertyAddress = payload.propertyAddress ? String(payload.propertyAddress).trim() : null;
  const propertyPostcode = payload.propertyPostcode ? String(payload.propertyPostcode).trim() : null;
  const propertyLocation =
    propertyAddress && propertyPostcode && !propertyAddress.toUpperCase().includes(propertyPostcode.toUpperCase())
      ? `${propertyAddress}, ${propertyPostcode}`
      : propertyAddress || propertyPostcode || null;
  const propertyType = payload.propertyType ? String(payload.propertyType).trim() : null;
  const bedrooms =
    payload.bedrooms !== undefined && payload.bedrooms !== null && payload.bedrooms !== ''
      ? String(payload.bedrooms).trim()
      : null;
  const estimatedValue =
    payload.estimatedValue !== undefined && payload.estimatedValue !== null && payload.estimatedValue !== ''
      ? String(payload.estimatedValue).trim()
      : null;
  const timescale = payload.timescale ? String(payload.timescale).trim() : null;
  const notes = payload.notes || payload.message || payload.specialRequests || null;
  const cleanNotes = notes ? String(notes).trim() : null;

  const detailRow = (label, valueHtml) =>
    `<tr><td style="padding: 8px 0; color: #64748b; width: 42%; border-bottom: 1px solid #f1f5f9; vertical-align: top;">${escapeHtml(label)}</td><td style="padding: 8px 0; font-weight: 700; color: #0B1F4D; text-align: right; border-bottom: 1px solid #f1f5f9;">${valueHtml}</td></tr>`;

  const detailRows = [
    detailRow('Reference ID:', escapeHtml(jobReference)),
    detailRow('Client Name:', escapeHtml(customerName)),
    customerEmail
      ? detailRow(
          'Client Email:',
          `<a href="mailto:${escapeHtml(customerEmail)}" style="color:#2563EB;text-decoration:underline;">${escapeHtml(customerEmail)}</a>`
        )
      : '',
    customerPhone ? detailRow('Phone Number:', escapeHtml(customerPhone)) : '',
    serviceType ? detailRow('Service Requested:', escapeHtml(serviceType)) : '',
    propertyLocation ? detailRow('Property Location / Postcode:', escapeHtml(propertyLocation)) : '',
    propertyType ? detailRow('Property Type:', escapeHtml(propertyType)) : '',
    bedrooms ? detailRow('Bedrooms:', escapeHtml(bedrooms)) : '',
    estimatedValue ? detailRow('Estimated Value:', escapeHtml(estimatedValue)) : '',
    timescale ? detailRow('Target Timescale:', escapeHtml(timescale)) : '',
    amount
      ? detailRow('Amount:', `<span style="color:#059669;">${escapeHtml(amount)}</span>`)
      : '',
  ]
    .filter(Boolean)
    .join('');

  const isLsdSource =
    String(payload.source || '').toLowerCase().includes('local surveyors direct') ||
    String(payload.source || '').toUpperCase().includes('LSD');

  const bannerTitle =
    event === 'QUOTE_REQUEST'
      ? isLsdSource
        ? 'NJS PROPERTY GROUP — NEW LSD ENQUIRY'
        : 'NJS PROPERTY GROUP — NEW WEBSITE ENQUIRY'
      : event === 'QUOTE_ACCEPTED'
      ? 'NJS PROPERTY GROUP — QUOTE ACCEPTED'
      : `NJS PROPERTY GROUP — ${title.toUpperCase()}`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; color: #1e293b;">
      ${buildEmailHeader(bannerTitle, payload.source ? `Submitted via ${payload.source}` : 'Full Client Enquiry Details')}
      <div style="padding: 24px 28px;">
        <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.55; color: #334155;">${escapeHtml(desc)}</p>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 18px; margin-bottom: 18px;">
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            ${detailRows}
          </table>
        </div>
        ${
          cleanNotes
            ? `<div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; padding: 12px 16px; margin-bottom: 18px;">
                <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #1e40af; margin-bottom: 4px;">Customer Message / Special Requests</div>
                <div style="font-size: 13px; color: #0f172a; white-space: pre-wrap;">${escapeHtml(cleanNotes)}</div>
              </div>`
            : ''
        }
        ${
          customerEmail
            ? `<p style="margin: 0 0 18px; font-size: 13px; color: #475569;">Reply directly to this email to respond to <strong>${escapeHtml(customerName)}</strong> (<a href="mailto:${escapeHtml(customerEmail)}" style="color:#2563EB;">${escapeHtml(customerEmail)}</a>).</p>`
            : ''
        }
        <a href="${escapeHtml(secureLink)}" style="background: #0B1F4D; color: #ffffff; padding: 10px 20px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13px;">Open in NJS Admin Portal &rarr;</a>
      </div>
      ${buildEmailFooter()}
    </div>
  `;

  const sendFn = options.sendEmailFn || defaultSendEmail;
  let emailResult = { emailSent: false, error: null };
  if (!options.skipEmail) {
    try {
      emailResult = await sendFn({
        to: recipient,
        subject,
        html,
        templateKey: `ADMIN_${event}`,
        jobId: payload.jobId || null,
        leadId: payload.leadId || null,
        replyTo: customerEmail || undefined,
      });
    } catch (err) {
      emailResult = { emailSent: false, error: err.message };
    }
  }

  return {
    notified: true,
    notificationCreated: Boolean(notification),
    notificationId: notification?.id || null,
    emailSent: Boolean(emailResult?.emailSent),
    recipient,
    subject,
    html,
  };
};
