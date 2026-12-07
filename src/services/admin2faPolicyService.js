import { prisma } from '../config/db.js';
import { env } from '../config/env.js';

export const VALID_ADMIN_2FA_POLICIES = new Set(['OFF', 'OPTIONAL', 'REQUIRED']);

const ADMIN_2FA_POLICY_TTL_MS = 30_000;
let cached2faPolicy = { key: null, result: null, expiresAt: 0 };

export function invalidateAdmin2faPolicyCache() {
  cached2faPolicy = { key: null, result: null, expiresAt: 0 };
}

export function normalizeAdmin2faPolicy(val) {
  const upper = String(val || '').trim().toUpperCase();
  return VALID_ADMIN_2FA_POLICIES.has(upper) ? upper : null;
}

/**
 * Resolves the effective Admin 2FA policy:
 * - NODE_ENV === 'production': uses database setting `admin_2fa_policy`, defaulting to 'REQUIRED'.
 *   Env var ADMIN_2FA_POLICY is ignored in production.
 * - NODE_ENV === 'development': defaults to 'OFF', unless env ADMIN_2FA_POLICY overrides it.
 * - Other (e.g. 'test'): uses database setting if set, otherwise 'REQUIRED' (unless env.ADMIN_2FA_ENFORCED is false).
 */
export async function getEffectiveAdmin2faPolicy({ bypassCache = false } = {}) {
  const nodeEnv = String(process.env.NODE_ENV || env.NODE_ENV || 'development').toLowerCase().trim();
  const isProd = nodeEnv === 'production';
  const isDev = nodeEnv === 'development';
  const useCache = !bypassCache && nodeEnv !== 'test';
  const cacheScope = `${nodeEnv}|${process.env.ADMIN_2FA_POLICY || ''}|${process.env.ADMIN_2FA_ENFORCED || ''}`;

  if (useCache && cached2faPolicy.result && cached2faPolicy.key === cacheScope && Date.now() < cached2faPolicy.expiresAt) {
    return cached2faPolicy.result;
  }

  const storeResult = (result) => {
    if (useCache) {
      cached2faPolicy = { key: cacheScope, result, expiresAt: Date.now() + ADMIN_2FA_POLICY_TTL_MS };
    }
    return result;
  };

  if (isDev) {
    const envOverride = normalizeAdmin2faPolicy(process.env.ADMIN_2FA_POLICY);
    if (envOverride) {
      return storeResult({ policy: envOverride, source: 'env', isProduction: false });
    }
  }

  let dbPolicy = null;
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: 'admin_2fa_policy' },
      select: { value: true },
    });
    dbPolicy = normalizeAdmin2faPolicy(row?.value);
  } catch {
    dbPolicy = null;
  }

  if (isProd) {
    return storeResult({
      policy: dbPolicy || 'REQUIRED',
      source: dbPolicy ? 'database' : 'default',
      isProduction: true,
    });
  }

  if (isDev) {
    if (String(process.env.ADMIN_2FA_ENFORCED || '').toLowerCase().trim() === 'false') {
      return storeResult({ policy: 'OFF', source: 'env', isProduction: false });
    }
    return storeResult({
      policy: dbPolicy || 'OFF',
      source: dbPolicy ? 'database' : 'default',
      isProduction: false,
    });
  }

  // Test / staging fallback: respect explicit DB policy, else REQUIRED (unless ENABLE_ADMIN_2FA=false)
  if (!env.ADMIN_2FA_ENFORCED) {
    return storeResult({ policy: 'OFF', source: 'env', isProduction: false });
  }
  return storeResult({
    policy: dbPolicy || 'REQUIRED',
    source: dbPolicy ? 'database' : 'default',
    isProduction: false,
  });
}
