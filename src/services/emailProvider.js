import fs from 'fs';
import { Resend } from 'resend';
import nodemailer from 'nodemailer';
import { prisma } from '../config/db.js';
import { logActivity } from './activityService.js';

let cachedTransporter = null;
let cachedTransporterKey = '';
let cachedGmailToken = null;
let cachedGmailTokenKey = '';
let cachedGmailTokenExpiresAt = 0;

function getOrCreateSmtpTransporter() {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true';
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  const key = `${host}|${port}|${secure}|${user}|${pass ? '1' : '0'}:${pass.length}`;

  if (cachedTransporter && cachedTransporterKey === key) {
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    host,
    port,
    secure,
    family: 4,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 120000,
    auth: user ? { user, pass } : undefined,
  });
  cachedTransporterKey = key;
  return cachedTransporter;
}

function normalizeAttachmentsForResend(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  const out = [];
  for (const att of attachments) {
    if (!att) continue;
    if (att.content) {
      out.push({ filename: att.filename || 'attachment.pdf', content: att.content });
    } else if (att.path && fs.existsSync(att.path)) {
      try {
        out.push({
          filename: att.filename || 'attachment.pdf',
          content: fs.readFileSync(att.path),
        });
      } catch {
        // skip unreadable attachment
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

function normalizeAttachmentsForNodemailer(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  const out = attachments.filter((att) => att && (att.content || att.path));
  return out.length > 0 ? out : undefined;
}

/**
 * Mask sensitive tokens/passwords in stored HTML bodies so secrets are never persisted in EmailLog.
 */
export const maskSensitiveLinks = (html) => {
  if (!html) return html;
  return String(html)
    .replace(/([?&](?:token|activationToken|resetToken|password|secret)=)([^&"'\s<>]+)/gi, '$1***MASKED***')
    .replace(/(\/(?:activate|reset-password)\/)([A-Za-z0-9._-]{12,})/gi, '$1***MASKED***');
};

/**
 * Email Provider Abstraction (Gmail API, SMTP, or Resend via env vars).
 * Allows switching providers without code changes:
 *   EMAIL_PROVIDER=gmail_api | smtp | resend
 *   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_USER
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM
 *   RESEND_API_KEY, EMAIL_FROM
 */
export const getActiveEmailProvider = () => {
  const explicit = (process.env.EMAIL_PROVIDER || '').toLowerCase().trim();
  if (explicit === 'gmail_api' || explicit === 'gmail') return 'gmail_api';
  if (explicit === 'smtp') return 'smtp';
  if (explicit === 'resend') return 'resend';
  if (process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN) {
    return 'gmail_api';
  }
  if (process.env.SMTP_HOST) return 'smtp';
  return 'resend';
};

export const isEmailProviderConfigured = () => {
  const provider = getActiveEmailProvider();
  if (provider === 'gmail_api') {
    return Boolean(
      (process.env.GMAIL_CLIENT_ID || '').trim() &&
        (process.env.GMAIL_CLIENT_SECRET || '').trim() &&
        (process.env.GMAIL_REFRESH_TOKEN || '').trim()
    );
  }
  if (provider === 'smtp') {
    return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  }
  const key = (process.env.RESEND_API_KEY || '').trim();
  return Boolean(key && key.startsWith('re_') && key.length >= 12);
};

async function getGmailAccessToken() {
  const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.GMAIL_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, or GMAIL_REFRESH_TOKEN is missing');
  }

  const cacheKey = `${clientId}|${refreshToken.slice(-8)}`;
  if (cachedGmailToken && cachedGmailTokenKey === cacheKey && Date.now() < cachedGmailTokenExpiresAt) {
    return cachedGmailToken;
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || tokenJson.error || `Gmail OAuth token error (${tokenRes.status})`);
  }

  const expiresInMs = Math.max(60, Number(tokenJson.expires_in || 3600) - 60) * 1000;
  cachedGmailToken = tokenJson.access_token;
  cachedGmailTokenKey = cacheKey;
  cachedGmailTokenExpiresAt = Date.now() + expiresInMs;
  return cachedGmailToken;
}

const STAGE_1_WELCOME_TEMPLATE_KEYS = new Set([
  'STAGE_1_WELCOME',
  'STAGE_1_WELCOME_VALUATION',
  'STAGE_1_WELCOME_DAMP',
  'STAGE_1_WELCOME_SNAGGING',
  'STAGE_1_WELCOME_EXPERT_WITNESS',
  'STAGE_1_WELCOME_DEFECT',
  'STAGE_1_WELCOME_LEVEL_2',
  'STAGE_1_WELCOME_LEVEL_2_VALUATION',
  'STAGE_1_WELCOME_LEVEL_3',
  'STAGE_1_WELCOME_LEVEL_3_VALUATION',
]);

export const isStage1WelcomeTemplateKey = (templateKey = '') => {
  const normalized = String(templateKey || '').trim().toUpperCase();
  return STAGE_1_WELCOME_TEMPLATE_KEYS.has(normalized);
};

function ensureFullHtmlDocument(rawHtml) {
  const s = String(rawHtml || '').trim();
  if (!s) return s;
  if (/<html[\s>]/i.test(s)) return s;
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body style="margin:0;padding:0;background:#f8fafc;">${s}</body></html>`;
}

export const sendViaProvider = async ({
  from,
  to,
  subject,
  html,
  replyTo,
  attachments,
  jobId = null,
  leadId = null,
  templateKey = null,
  recipientRole = null,
  dedupeKey = null,
  skipLog = false,
}) => {
  const provider = getActiveEmailProvider();
  const recipients = Array.isArray(to) ? to : [to];
  html = ensureFullHtmlDocument(html);

  const writeLog = async (result) => {
    if (skipLog) return null;
    const resolvedTemplateKey = templateKey || 'GENERAL';
    const key =
      dedupeKey ||
      `${resolvedTemplateKey}:${recipients[0] || 'unknown'}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
    try {
      const createdLog = await prisma.emailLog.create({
        data: {
          jobId,
          leadId,
          recipientEmail: recipients[0] || 'unknown',
          recipientRole,
          templateKey: resolvedTemplateKey,
          dedupeKey: key,
          status: result.success ? 'SENT' : 'FAILED',
          provider: result.provider || provider,
          providerId: result.messageId || null,
          subject,
          htmlBody: maskSensitiveLinks(html),
          errorMessage: result.error || null,
        },
      });
      if (jobId || leadId) {
        await logActivity({
          jobId,
          leadId,
          type: isStage1WelcomeTemplateKey(resolvedTemplateKey) ? 'WELCOME_EMAIL_SENT' : 'EMAIL_SENT',
          actorType: 'SYSTEM',
          summary: `Email (${resolvedTemplateKey}): ${subject}`,
          dedupeKey: `email-${createdLog.id}`,
          metadata: {
            emailLogId: createdLog.id,
            templateKey: resolvedTemplateKey,
            subject,
            recipientEmail: recipients[0] || 'unknown',
            emailStatus: createdLog.status,
          },
        }).catch(() => {});
      }
      return createdLog.id;
    } catch (dbErr) {
      if (dbErr?.code !== 'P2002') {
        console.error('[emailProvider EmailLog DB error]:', dbErr?.message || String(dbErr));
      }
      return null;
    }
  };

  const sendViaResend = async (fallbackReason = null, originProvider = 'smtp') => {
    const key = (process.env.RESEND_API_KEY || '').trim();
    if (!key || !key.startsWith('re_') || key.length < 12) {
      const originLabel = originProvider === 'gmail_api' ? 'Gmail API' : 'SMTP';
      const errMsg = fallbackReason
        ? `${originLabel} failed (${fallbackReason}); RESEND_API_KEY missing or invalid`
        : 'RESEND_API_KEY missing or invalid';
      const resObj = { success: false, provider: fallbackReason ? originProvider : 'not_configured', error: errMsg, messageId: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    }
    try {
      const resend = new Resend(key);
      const resendAttachments = normalizeAttachmentsForResend(attachments);
      const res = await resend.emails.send({
        from,
        to: recipients,
        subject,
        html,
        reply_to: replyTo,
        ...(resendAttachments ? { attachments: resendAttachments } : {}),
      });
      if (res?.error) {
        const resObj = {
          success: false,
          provider: 'resend',
          error: res.error.message || JSON.stringify(res.error),
          messageId: null,
        };
        const emailLogId = await writeLog(resObj);
        return { ...resObj, emailLogId };
      }
      const resObj = { success: true, provider: 'resend', messageId: res?.data?.id || null, error: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    } catch (err) {
      const resObj = { success: false, provider: 'resend', error: err?.message || 'Resend request failed', messageId: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    }
  };

  if (provider === 'gmail_api') {
    try {
      const accessToken = await getGmailAccessToken();
      const mimeTransporter = nodemailer.createTransport({
        streamTransport: true,
        newline: 'unix',
        buffer: true,
      });
      const mimeAttachments = normalizeAttachmentsForNodemailer(attachments);
      const resolvedFrom =
        process.env.SMTP_FROM ||
        (process.env.GMAIL_USER ? `NJS Property Group <${process.env.GMAIL_USER.trim()}>` : null) ||
        from;
      const compiled = await mimeTransporter.sendMail({
        from: resolvedFrom,
        to: recipients.join(', '),
        subject,
        html,
        replyTo,
        ...(mimeAttachments ? { attachments: mimeAttachments } : {}),
      });
      const rawBuffer = Buffer.isBuffer(compiled?.message)
        ? compiled.message
        : Buffer.from(String(compiled?.message || ''), 'utf8');
      const raw = rawBuffer.toString('base64url');

      const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
      });
      const sendJson = await sendRes.json().catch(() => ({}));
      if (!sendRes.ok) {
        throw new Error(sendJson?.error?.message || `Gmail API send failed (${sendRes.status})`);
      }

      const resObj = { success: true, provider: 'gmail_api', messageId: sendJson?.id || null, error: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    } catch (gmailErr) {
      const safeErr = gmailErr?.message || 'Gmail API send failed';
      console.error('[emailProvider Gmail API error]:', safeErr);
      const resendKey = (process.env.RESEND_API_KEY || '').trim();
      const hasValidResendKey = Boolean(resendKey && resendKey.startsWith('re_') && resendKey.length >= 12);
      if (process.env.ALLOW_RESEND_FALLBACK === 'true' && hasValidResendKey) {
        return await sendViaResend(safeErr, 'gmail_api');
      }
      const resObj = { success: false, provider: 'gmail_api', error: safeErr, messageId: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    }
  }

  if (provider === 'smtp') {
    if (!process.env.SMTP_HOST) {
      return await sendViaResend('SMTP_HOST is not configured');
    }
    try {
      const transporter = getOrCreateSmtpTransporter();
      const smtpAttachments = normalizeAttachmentsForNodemailer(attachments);
      const info = await transporter.sendMail({
        from: process.env.SMTP_FROM || from,
        to: recipients.join(', '),
        subject,
        html,
        replyTo,
        ...(smtpAttachments ? { attachments: smtpAttachments } : {}),
      });
      const resObj = { success: true, provider: 'smtp', messageId: info?.messageId || null, error: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    } catch (smtpErr) {
      const safeErr = smtpErr?.message || 'SMTP send failed';
      console.error('[emailProvider SMTP error]:', safeErr);
      const resendKey = (process.env.RESEND_API_KEY || '').trim();
      const hasValidResendKey = Boolean(resendKey && resendKey.startsWith('re_') && resendKey.length >= 12);
      if (hasValidResendKey) {
        return await sendViaResend(safeErr);
      }
      const resObj = { success: false, provider: 'smtp', error: safeErr, messageId: null };
      const emailLogId = await writeLog(resObj);
      return { ...resObj, emailLogId };
    }
  }

  return await sendViaResend();
};
