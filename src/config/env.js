import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const jwtSecret = process.env.JWT_SECRET?.trim();
if (!jwtSecret || jwtSecret === 'njs_secret_default_key') {
  console.error('[FATAL] JWT_SECRET environment variable is missing or insecure. Server cannot start.');
  process.exit(1);
}

/**
 * Validates all required production security & infrastructure settings.
 * Throws an Error with a clear list of issues when NODE_ENV === 'production' and config is unsafe.
 */
export function validateProductionEnv(targetEnv = process.env) {
  const nodeEnv = String(targetEnv.NODE_ENV || '').toLowerCase().trim();
  if (nodeEnv !== 'production') {
    return { valid: true, errors: [] };
  }

  const errors = [];
  const secret = String(targetEnv.JWT_SECRET || '').trim();
  if (!secret || secret.length < 32 || /default|change_me|njs_secret/i.test(secret)) {
    errors.push('JWT_SECRET must be a strong random secret (>= 32 characters) in production.');
  }

  const dbUrl = String(targetEnv.DATABASE_URL || '').trim();
  if (!dbUrl || /localhost|127\.0\.0\.1/i.test(dbUrl)) {
    errors.push('DATABASE_URL must point to the managed production database (not localhost).');
  }

  const clientUrl = String(targetEnv.CLIENT_URL || '').trim();
  if (!clientUrl || clientUrl.includes('*') || /localhost|127\.0\.0\.1/i.test(clientUrl)) {
    errors.push('CLIENT_URL must be set to explicit production origin(s) without wildcards or localhost.');
  }

  const emailProvider = String(targetEnv.EMAIL_PROVIDER || '').toLowerCase().trim();
  const hasResend = Boolean(targetEnv.RESEND_API_KEY && String(targetEnv.RESEND_API_KEY).startsWith('re_'));
  const hasSmtp = Boolean(targetEnv.SMTP_HOST && targetEnv.SMTP_USER && targetEnv.SMTP_PASS);
  const hasGmailApi = Boolean(
    targetEnv.GMAIL_CLIENT_ID && targetEnv.GMAIL_CLIENT_SECRET && targetEnv.GMAIL_REFRESH_TOKEN
  );
  if (emailProvider === 'gmail_api' || emailProvider === 'gmail') {
    if (!hasGmailApi) {
      errors.push('EMAIL_PROVIDER=gmail_api requires GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN.');
    }
  } else if (emailProvider === 'smtp' && !hasSmtp) {
    errors.push('EMAIL_PROVIDER=smtp requires SMTP_HOST, SMTP_USER, and SMTP_PASS.');
  } else if (!hasResend && !hasSmtp && !hasGmailApi) {
    errors.push('Email provider is not configured (set RESEND_API_KEY, SMTP_*, or GMAIL_*).');
  }

  if (
    String(targetEnv.ADMIN_2FA_ENFORCED || '').toLowerCase().trim() === 'false' ||
    String(targetEnv.ENABLE_ADMIN_2FA || '').toLowerCase().trim() === 'false'
  ) {
    errors.push('ADMIN_2FA_ENFORCED cannot be disabled in production. Admin 2FA is mandatory.');
  }

  if (errors.length > 0) {
    throw new Error(`Production configuration validation failed:\n - ${errors.join('\n - ')}`);
  }

  return { valid: true, errors: [] };
}

if (String(process.env.NODE_ENV || '').toLowerCase().trim() === 'production') {
  try {
    validateProductionEnv(process.env);
  } catch (err) {
    console.error(`[FATAL] ${err.message}`);
    process.exit(1);
  }
}

const nodeEnvLower = String(process.env.NODE_ENV || 'development').toLowerCase().trim();
const admin2faEnforced =
  nodeEnvLower === 'production'
    ? true
    : !(nodeEnvLower === 'development' && String(process.env.ADMIN_2FA_ENFORCED || '').toLowerCase().trim() === 'false') &&
      process.env.ENABLE_ADMIN_2FA !== 'false';

export const env = {
  PORT: process.env.PORT || 5000,
  NODE_ENV: process.env.NODE_ENV || 'development',
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_SECRET: jwtSecret,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '8h',
  ENABLE_ADMIN_2FA: admin2faEnforced,
  ADMIN_2FA_ENFORCED: admin2faEnforced,
  CLIENT_URL: (process.env.CLIENT_URL || 'http://localhost:5175,http://localhost:5173')
    .split(',')
    .map((url) => url.trim()),
  ENABLE_CLIENT_PORTAL_LOGIN: process.env.ENABLE_CLIENT_PORTAL_LOGIN !== 'false',
  ENABLE_BOOKING_REMINDER_JOB: process.env.ENABLE_BOOKING_REMINDER_JOB !== 'false',
  BOOKING_REMINDER_INTERVAL_MS: parseInt(process.env.BOOKING_REMINDER_INTERVAL_MS || String(6 * 60 * 60 * 1000), 10),
  BOOKING_REMINDER_MIN_AGE_HOURS: parseInt(process.env.BOOKING_REMINDER_MIN_AGE_HOURS || '48', 10),
  ENQUIRY_NOTIFICATION_EMAIL: process.env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com',
};
