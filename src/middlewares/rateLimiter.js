import rateLimit, { ipKeyGenerator, MemoryStore } from 'express-rate-limit';

const shouldSkipRateLimit = (req) =>
  process.env.NODE_ENV === 'test' && req.headers['x-enable-rate-limit'] !== 'true';

const formatWaitText = (seconds) => {
  const secs = Math.max(1, Math.ceil(Number(seconds) || 60));
  if (secs >= 60) {
    const mins = Math.ceil(secs / 60);
    return `${mins} minute${mins === 1 ? '' : 's'}`;
  }
  return `${secs} second${secs === 1 ? '' : 's'}`;
};

const createRateLimitHandler = (baseMessage) => (req, res, _next, options) => {
  const resetTime = req.rateLimit?.resetTime ? new Date(req.rateLimit.resetTime).getTime() : null;
  const retryAfterSecs = resetTime
    ? Math.max(1, Math.ceil((resetTime - Date.now()) / 1000))
    : Math.ceil((options.windowMs || 15 * 60 * 1000) / 1000);

  res.setHeader('Retry-After', String(retryAfterSecs));
  return res.status(429).json({
    success: false,
    statusCode: 429,
    retryAfter: retryAfterSecs,
    message: `${baseMessage} Please wait ${formatWaitText(retryAfterSecs)} and try again.`,
    errors: [],
  });
};

const loginStore = new MemoryStore();
const trackedLoginKeysByEmail = new Map();

const getNormalizedIp = (req) => ipKeyGenerator(req.ip || req.socket?.remoteAddress || '127.0.0.1');

/**
 * Login brute-force protection:
 * Keyed by IP + lowercase email; counts ONLY failed attempts (skipSuccessfulRequests: true).
 * 10 failed attempts per 15 minutes.
 */
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: loginStore,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').toLowerCase().trim();
    const key = `${getNormalizedIp(req)}:${email}`;
    if (email) {
      if (!trackedLoginKeysByEmail.has(email)) {
        trackedLoginKeysByEmail.set(email, new Set());
      }
      trackedLoginKeysByEmail.get(email).add(key);
    }
    return key;
  },
  handler: createRateLimitHandler('Too many failed login attempts.'),
});

/**
 * Clear login lockout entries for a specific email across all IPs (Admin emergency unlock).
 */
export const clearLoginLockoutForEmail = async (email) => {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) return 0;
  const keys = trackedLoginKeysByEmail.get(cleanEmail);
  if (!keys || keys.size === 0) return 0;
  let cleared = 0;
  for (const key of keys) {
    await loginStore.resetKey(key);
    cleared += 1;
  }
  trackedLoginKeysByEmail.delete(cleanEmail);
  return cleared;
};

/**
 * Registration rate limiter (per IP): 10 requests per 15 minutes.
 */
export const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => getNormalizedIp(req),
  handler: createRateLimitHandler('Too many registration attempts from this IP.'),
});

/**
 * Forgot-password rate limiter (per IP): 5 requests per 15 minutes.
 */
export const forgotPasswordRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => getNormalizedIp(req),
  handler: createRateLimitHandler('Too many password reset requests.'),
});

/**
 * Activation & password-reset token submission limiter (per IP + token): 10 requests per 15 minutes.
 */
export const tokenActionRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => {
    const tokenPrefix = String(req.body?.token || '').trim().slice(0, 24);
    return `${getNormalizedIp(req)}:${tokenPrefix}`;
  },
  handler: createRateLimitHandler('Too many verification or reset attempts.'),
});

/**
 * Backward-compatible alias
 */
export const authRateLimiter = loginRateLimiter;

/**
 * Public enquiry / quote calculator spam protection: 15 requests per 15 minutes
 */
export const publicEnquiryRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => getNormalizedIp(req),
  handler: createRateLimitHandler('Too many enquiry submissions from this IP.'),
});

/**
 * External webhook (LSD) rate limit: 60 requests per 15 minutes
 */
export const webhookRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  keyGenerator: (req) => getNormalizedIp(req),
  handler: createRateLimitHandler('Webhook rate limit exceeded.'),
});
