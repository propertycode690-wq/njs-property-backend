import 'dotenv/config';
import { pathToFileURL } from 'url';
import { prisma } from '../src/config/db.js';
import { isEmailProviderConfigured } from '../src/services/emailProvider.js';

const PLACEHOLDER_RE = /TODO|PENDING|REPLACE_ME|example\.com/i;

/**
 * P43 Final Go-Live Gate.
 * Fails (passed: false) if any production readiness check fails.
 */
export async function runGoLiveCheck() {
  const failures = [];

  // 1. NODE_ENV must be production
  if (process.env.NODE_ENV !== 'production') {
    failures.push(`NODE_ENV is '${process.env.NODE_ENV || 'unset'}' (must be 'production')`);
  }

  // 2. Default secrets check
  const jwtSecret = process.env.JWT_SECRET || '';
  if (!jwtSecret || jwtSecret.length < 32 || jwtSecret.includes('dev-secret') || jwtSecret.includes('changeme')) {
    failures.push('JWT_SECRET is missing, too short (<32 chars), or uses a default value');
  }

  // 3. Email provider configured
  if (!isEmailProviderConfigured()) {
    failures.push('Email provider (RESEND_API_KEY or SMTP_HOST/USER/PASS) is not configured');
  }

  // 4. Webhook secrets
  if (!process.env.RESEND_WEBHOOK_SECRET && !process.env.EMAIL_WEBHOOK_SECRET) {
    failures.push('RESEND_WEBHOOK_SECRET / EMAIL_WEBHOOK_SECRET is missing');
  }

  // 5. No demo users in DB
  const demoCount = await prisma.user.count({
    where: {
      OR: [
        { email: { endsWith: '@demo.com' } },
        { email: { endsWith: '@test.local' } },
      ],
    },
  });
  if (demoCount > 0) {
    failures.push(`Found ${demoCount} demo/test user account(s) (@demo.com / @test.local) in database`);
  }

  // 6. Bank details, Trustpilot, RICS, VAT settings must not be missing or placeholders
  const requiredKeys = [
    'bank_account_name',
    'bank_sort_code',
    'bank_account_number',
    'trustpilot_review_url',
    'rics_firm_number',
    'vat_number',
  ];
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: requiredKeys } } });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

  for (const key of requiredKeys) {
    const val = String(map[key] || '').trim();
    if (!val || PLACEHOLDER_RE.test(val)) {
      failures.push(`system_settings['${key}'] is missing or still a placeholder ('${val}')`);
    }
  }

  return {
    passed: failures.length === 0,
    failures,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runGoLiveCheck()
    .then((res) => {
      console.log('[Go-Live Gate]', JSON.stringify(res, null, 2));
      process.exit(res.passed ? 0 : 1);
    })
    .catch((err) => {
      console.error('[Go-Live Gate Error]', err);
      process.exit(1);
    });
}
