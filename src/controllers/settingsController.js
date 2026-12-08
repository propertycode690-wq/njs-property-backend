import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { validateTrustpilotUrl } from '../services/trustpilotService.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { getActiveEmailProvider, isEmailProviderConfigured, sendViaProvider } from '../services/emailProvider.js';
import { buildEmailHeader, buildEmailFooter } from '../services/emailService.js';
import { getLogoReachabilityStatus } from '../utils/emailLogo.js';

const FORBIDDEN_DB_SECRET_KEYS = new Set([
  'resend_api_key',
  'smtp_password',
  'email_status',
  'email_last_verified',
  'smtp_status',
  'smtp_last_verified',
]);

const DEFAULT_PRACTICE_SETTINGS = [
  { key: 'company_legal_name', value: 'NJS Property Group Ltd', category: 'COMPANY' },
  { key: 'company_number', value: '14367377', category: 'COMPANY' },
  { key: 'registered_office_address', value: 'The Belmont, Belmont Road, Uxbridge, UB8 1HE', category: 'COMPANY' },
  { key: 'trading_address', value: 'The Belmont, Belmont Road, Uxbridge, UB8 1HE', category: 'COMPANY' },
  { key: 'phone_main', value: '0333 305 2777', category: 'COMPANY' },
  { key: 'phone_mobile', value: '07444 918809', category: 'COMPANY' },
  { key: 'email_info', value: 'info@njspropertygroup.com', category: 'COMPANY' },
  { key: 'rics_firm_number', value: '', category: 'RICS' },
  { key: 'vat_status', value: '', category: 'FINANCIAL' },
  { key: 'vat_number', value: '', category: 'FINANCIAL' },
  { key: 'opening_hours', value: 'Monday-Friday 08:30-18:00, Saturday by appointment', category: 'COMPANY' },
  { key: 'default_turnaround_days', value: '5', category: 'GENERAL' },
  { key: 'data_retention_months', value: '72', category: 'DATA_PROTECTION' },
  { key: 'email_notifications_active', value: 'true', category: 'NOTIFICATION' },
  { key: 'sms_reminders_active', value: 'true', category: 'NOTIFICATION' },
];

const COMPANY_AUDIT_KEYS = new Set([
  'company_legal_name',
  'company_number',
  'registered_office_address',
  'trading_address',
  'phone_main',
  'phone_mobile',
  'email_info',
  'rics_firm_number',
  'vat_status',
  'vat_number',
  'opening_hours',
]);

const ALLOWED_SETTINGS_KEYS = new Set([
  ...COMPANY_AUDIT_KEYS,
  'default_turnaround_days',
  'data_retention_months',
  'email_notifications_active',
  'sms_reminders_active',
  'from_name',
  'email_from',
  'reply_to',
  'footer_text',
  'smtp_from_name',
  'smtp_from_email',
  'smtp_reply_to',
  'smtp_footer_text',
  'practice_name',
  'operations_email',
  'operations_phone',
  'trustpilot_review_url',
  'trustpilot_enabled',
  'cancellation_fee_percent',
  'cancellation_notice_hours',
  'cancellation_policy_summary',
  'dashboard_show_money_to_staff',
  'bank_account_name',
  'bank_sort_code',
  'bank_account_number',
  'early_start_default_behaviour',
  'payment_reference_format',
  'follow_up_after_days',
  'follow_up_digest_enabled',
]);

const UK_POSTCODE_IN_TEXT_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const UK_PHONE_RE = /^(?:(?:\+44\s?|0)(?:7\d{3}|[123]\d{3}|[1-9]\d{2})\s?\d{3}\s?\d{3,4})$/;

function getMaxUpdatedAtIso(rows = []) {
  let maxMs = 0;
  for (const r of rows) {
    if (r?.updatedAt) {
      const t = new Date(r.updatedAt).getTime();
      if (!isNaN(t) && t > maxMs) maxMs = t;
    }
  }
  return maxMs > 0 ? new Date(maxMs).toISOString() : new Date(0).toISOString();
}

/**
 * Superadmin Menu 11: Settings (Practice Config, UK VAT Status, RICS Credentials)
 */
export const getSettings = async (req, res, next) => {
  try {
    let settings = await prisma.systemSetting.findMany();
    const existingKeys = new Set(settings.map((s) => s.key));
    const missingDefaults = DEFAULT_PRACTICE_SETTINGS.filter((d) => !existingKeys.has(d.key));

    if (missingDefaults.length > 0) {
      await prisma.systemSetting.createMany({
        data: missingDefaults,
        skipDuplicates: true,
      });
      settings = await prisma.systemSetting.findMany();
    }

    const settingsObject = {};
    for (const s of settings) {
      if (FORBIDDEN_DB_SECRET_KEYS.has(s.key)) continue;
      settingsObject[s.key] = s.value;
    }

    return ApiResponse.success(res, {
      settings: settingsObject,
      raw: settings.filter((s) => !FORBIDDEN_DB_SECRET_KEYS.has(s.key)),
      updatedAt: getMaxUpdatedAtIso(settings),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Public read-only endpoint returning non-sensitive company, RICS, and VAT settings.
 */
export const getPublicCompanySettings = async (_req, res, next) => {
  try {
    const config = await getCompanyConfig();
    return ApiResponse.success(res, {
      companyLegalName: config.companyLegalName,
      companyName: config.companyName,
      companyNumber: config.companyNumber,
      registeredOfficeAddress: config.registeredOfficeAddress,
      tradingAddress: config.tradingAddress,
      displayAddress: config.displayAddress,
      phoneMain: config.phoneMain,
      phoneMainTel: config.phoneMainTel,
      phoneMobile: config.phoneMobile,
      emailInfo: config.emailInfo,
      openingHours: config.openingHours,
      ricsFirmNumber: config.ricsFirmNumber,
      vatStatus: config.vatStatus,
      vatNumber: config.vatNumber,
      vatRate: config.vatRate,
      vatConfirmed: config.vatConfirmed,
      vatLabel: config.vatLabel,
    });
  } catch (error) {
    next(error);
  }
};

export const updateSettings = async (req, res, next) => {
  try {
    const rawBody = { ...(req.body || {}) };
    const expectedUpdatedAt = rawBody.expectedUpdatedAt;
    delete rawBody.expectedUpdatedAt;

    if (
      (rawBody.resend_api_key !== undefined && String(rawBody.resend_api_key || '').trim() !== '') ||
      (rawBody.smtp_password !== undefined && String(rawBody.smtp_password || '').trim() !== '')
    ) {
      throw ApiError.badRequest('Email provider API keys and passwords must be configured via environment variables, not stored in the database.');
    }
    for (const forbiddenKey of FORBIDDEN_DB_SECRET_KEYS) {
      delete rawBody[forbiddenKey];
    }

    const unknownKeys = Object.keys(rawBody).filter((k) => !ALLOWED_SETTINGS_KEYS.has(k));
    if (unknownKeys.length > 0) {
      throw ApiError.badRequest(`Unknown setting key(s): ${unknownKeys.join(', ')}`);
    }

    const existingRows = await prisma.systemSetting.findMany();
    const currentMaxIso = getMaxUpdatedAtIso(existingRows);
    if (expectedUpdatedAt && new Date(currentMaxIso).getTime() > new Date(expectedUpdatedAt).getTime()) {
      throw ApiError.conflict('Settings were modified by another user. Please reload and try again.');
    }

    const existingMap = new Map(existingRows.map((r) => [r.key, r.value]));
    const updates = {};
    for (const [k, v] of Object.entries(rawBody)) {
      updates[k] = typeof v === 'string' ? v.trim() : String(v ?? '').trim();
    }

    if (updates.trustpilot_review_url !== undefined) {
      updates.trustpilot_review_url = validateTrustpilotUrl(updates.trustpilot_review_url);
    }

    if (updates.company_legal_name !== undefined && !updates.company_legal_name) {
      throw ApiError.badRequest('Legal name cannot be empty.');
    }
    if (updates.company_number !== undefined && !/^[A-Za-z0-9]{8}$/.test(updates.company_number)) {
      throw ApiError.badRequest('Company number must be exactly 8 characters.');
    }
    if (updates.registered_office_address !== undefined && !UK_POSTCODE_IN_TEXT_RE.test(updates.registered_office_address)) {
      throw ApiError.badRequest('Registered office address must include a valid UK postcode.');
    }
    if (updates.trading_address !== undefined && updates.trading_address && !UK_POSTCODE_IN_TEXT_RE.test(updates.trading_address)) {
      throw ApiError.badRequest('Trading address must include a valid UK postcode.');
    }
    if (updates.phone_main !== undefined && updates.phone_main && !UK_PHONE_RE.test(updates.phone_main)) {
      throw ApiError.badRequest('Main phone must be a valid UK phone number.');
    }
    if (updates.phone_mobile !== undefined && updates.phone_mobile && !UK_PHONE_RE.test(updates.phone_mobile)) {
      throw ApiError.badRequest('Mobile phone must be a valid UK phone number.');
    }
    if (updates.email_info !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email_info)) {
      throw ApiError.badRequest('Info email must be a valid email address.');
    }
    if (updates.opening_hours !== undefined && updates.opening_hours.length > 120) {
      throw ApiError.badRequest('Opening hours must be 120 characters or fewer.');
    }
    if (updates.rics_firm_number !== undefined && updates.rics_firm_number !== '' && !/^\d{3,8}$/.test(updates.rics_firm_number)) {
      throw ApiError.badRequest('RICS firm number must be 3 to 8 digits only.');
    }
    if (updates.vat_number !== undefined && updates.vat_number !== '') {
      const normalizedVat = updates.vat_number.replace(/\s+/g, '').toUpperCase();
      if (!/^GB\d{9}$/.test(normalizedVat)) {
        throw ApiError.badRequest('VAT number must be "GB" followed by 9 digits (e.g. GB 123 4567 89).');
      }
      updates.vat_number = normalizedVat;
    }

    const effectiveVatStatus =
      updates.vat_status !== undefined
        ? updates.vat_status.toUpperCase()
        : String(existingMap.get('vat_status') || '').trim().toUpperCase();

    if (updates.vat_status !== undefined) {
      if (!['', 'REGISTERED', 'NOT_REGISTERED'].includes(effectiveVatStatus)) {
        throw ApiError.badRequest('vat_status must be "", "REGISTERED", or "NOT_REGISTERED".');
      }
      updates.vat_status = effectiveVatStatus;
    }

    if (effectiveVatStatus === 'REGISTERED') {
      const candidateVatNum =
        updates.vat_number !== undefined
          ? updates.vat_number
          : String(existingMap.get('vat_number') || '').trim();
      if (!candidateVatNum) {
        throw ApiError.badRequest('vat_number is required when vat_status is REGISTERED.');
      }
    }

    const operations = Object.entries(updates).map(([key, value]) =>
      prisma.systemSetting.upsert({
        where: { key },
        update: { value: String(value ?? '') },
        create: {
          key,
          value: String(value ?? ''),
          category: COMPANY_AUDIT_KEYS.has(key) ? 'COMPANY' : 'GENERAL',
        },
      })
    );

    await Promise.all(operations);

    const changedEntries = Object.entries(updates)
      .filter(([k, v]) => (existingMap.get(k) ?? '') !== String(v ?? ''))
      .map(([k, v]) => ({
        key: k,
        oldValue: existingMap.get(k) ?? '',
        newValue: String(v ?? ''),
      }));

    if (changedEntries.length > 0) {
      await prisma.auditLog.create({
        data: {
          userId: req.user?.id || null,
          action: changedEntries.some((c) => COMPANY_AUDIT_KEYS.has(c.key)) ? 'COMPANY_SETTINGS_UPDATED' : 'SETTINGS_UPDATED',
          details: JSON.stringify({
            updatedBy: req.user?.email || req.user?.id || 'owner',
            changes: changedEntries,
          }),
          ipAddress: req.ip || null,
        },
      }).catch(() => {});
    }

    const latestRows = await prisma.systemSetting.findMany();
    const settingsObject = {};
    for (const s of latestRows) {
      if (FORBIDDEN_DB_SECRET_KEYS.has(s.key)) continue;
      settingsObject[s.key] = s.value;
    }

    return ApiResponse.success(
      res,
      {
        settings: settingsObject,
        updatedAt: getMaxUpdatedAtIso(latestRows),
      },
      'Settings saved successfully'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * Admin-only: Check Email Service configuration status & real EmailLog delivery stats.
 * Never exposes any secret API key.
 */
export const getEmailStatus = async (req, res, next) => {
  try {
    const isConfigured = isEmailProviderConfigured();
    const provider = isConfigured ? getActiveEmailProvider() : 'not_configured';
    const emailFrom = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
    const enquiryInbox = process.env.ENQUIRY_NOTIFICATION_EMAIL || 'info@njspropertygroup.com';
    const gmailUser = (process.env.GMAIL_USER || '').trim() || null;
    const gmailOauthConfigured = Boolean(
      (process.env.GMAIL_CLIENT_ID || '').trim() && (process.env.GMAIL_CLIENT_SECRET || '').trim()
    );
    const gmailRefreshTokenSet = Boolean((process.env.GMAIL_REFRESH_TOKEN || '').trim());
    const sentFolderRecorded =
      provider === 'gmail_api' ||
      (provider === 'smtp' && String(process.env.SMTP_HOST || '').toLowerCase().includes('gmail'));

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const successStatuses = ['SENT', 'DELIVERED', 'OPENED', 'CLICKED'];
    const failedStatuses = ['FAILED', 'BOUNCED', 'COMPLAINED'];

    const logoCheckPromise = Promise.race([
      getLogoReachabilityStatus().catch(() => ({ reachable: false, status: 'error' })),
      new Promise((resolve) => setTimeout(() => resolve({ reachable: false, status: 'timeout' }), 2500)),
    ]);

    const [lastSuccessful, sentLast7Days, failedLast7Days, totalEmails, logoCheck] = await Promise.all([
      prisma.emailLog.findFirst({
        where: { status: { in: successStatuses } },
        orderBy: { sentAt: 'desc' },
        select: { sentAt: true, recipientEmail: true, provider: true },
      }),
      prisma.emailLog.count({
        where: {
          sentAt: { gte: sevenDaysAgo },
          status: { in: successStatuses },
        },
      }),
      prisma.emailLog.count({
        where: {
          sentAt: { gte: sevenDaysAgo },
          status: { in: failedStatuses },
        },
      }),
      prisma.emailLog.count(),
      logoCheckPromise,
    ]);

    return ApiResponse.success(
      res,
      {
        isConfigured,
        provider,
        emailFrom,
        enquiryInbox,
        gmailUser,
        gmailOauthConfigured,
        gmailRefreshTokenSet,
        gmailConnectUrl: '/api/v1/gmail/connect',
        sentFolderRecorded,
        allowResendFallback: process.env.ALLOW_RESEND_FALLBACK === 'true',
        lastSuccessfulSendAt: lastSuccessful?.sentAt || null,
        sentLast7Days,
        failedLast7Days,
        totalEmails,
        logoReachable: Boolean(logoCheck?.reachable),
        logoUrl: logoCheck?.url || null,
        logoStatus: logoCheck?.status ?? null,
        logoCheckedAt: logoCheck?.checkedAt || null,
      },
      'Email provider status retrieved successfully'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * Admin-only: Dispatch a real test email through the configured environment provider (Resend/SMTP).
 * Returns the real provider result or error; never fakes success.
 */
export const sendTestEmail = async (req, res, next) => {
  try {
    const to = String(req.body?.to || '').trim();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      throw ApiError.badRequest('A valid recipient email address is required.');
    }

    const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
    const ukTime = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' });
    const result = await sendViaProvider({
      from,
      to,
      subject: '[Test Email] NJS Property Group Email Delivery Check',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
          ${buildEmailHeader('NJS PROPERTY GROUP — EMAIL DELIVERY CHECK', 'Transactional Email & Logo Verification')}
          <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
            <p>This is a real test email from <strong>NJS Property Group</strong>.</p>
            <p>Sent at: ${ukTime} (UK time)</p>
          </div>
          ${buildEmailFooter()}
        </div>
      `,
      templateKey: 'ADMIN_TEST_EMAIL',
      recipientRole: 'ADMIN',
    });

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: result.error || 'Email provider failed to send test email.',
        data: result,
      });
    }

    return ApiResponse.success(res, result, `Test email sent to ${to}`);
  } catch (error) {
    next(error);
  }
};

export const purgeTestData = async (req, res, next) => {
  try {
    const preservedEmails = ['njsadmin@gmail.com', 'njssurveyor@gmail.com'];

    // Cascade clean all test transactions & activity
    await prisma.notification.deleteMany({});
    await prisma.customerReview.deleteMany({});
    await prisma.supportTicket.deleteMany({});
    await prisma.callLog.deleteMany({});
    await prisma.complaintLog.deleteMany({});
    await prisma.quote.deleteMany({});
    await prisma.term.deleteMany({});
    await prisma.invoice.deleteMany({});
    await prisma.message.deleteMany({});
    await prisma.auditLog.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.lead.deleteMany({});

    // Delete all customer users except primary admin and primary surveyor
    const deletedUsers = await prisma.user.deleteMany({
      where: {
        email: { notIn: preservedEmails },
      },
    });

    // Reset surveyor profile active workload to 0
    await prisma.surveyorProfile.updateMany({
      data: { activeLoad: 0 },
    });

    return ApiResponse.success(
      res,
      {
        deletedUsersCount: deletedUsers.count,
        remainingLeads: 0,
        remainingJobs: 0,
        preservedUsers: preservedEmails,
      },
      'Database cleaned successfully: exactly 0 leads, 0 jobs, 1 admin and 1 surveyor preserved'
    );
  } catch (error) {
    next(error);
  }
};

