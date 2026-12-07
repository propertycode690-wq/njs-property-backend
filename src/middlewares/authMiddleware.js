import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { touchUserPresence } from '../services/userPresenceService.js';
import { getEffectiveAdmin2faPolicy } from '../services/admin2faPolicyService.js';

export const verifyJWT = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Authentication required. Missing Bearer token.');
    }

    const token = authHeader.split(' ')[1];
    if (!token || token.trim() === '') {
      throw ApiError.unauthorized('Authentication required. Security token is empty.');
    }

    let decoded;
    try {
      decoded = jwt.verify(token, env.JWT_SECRET);
    } catch (tokenErr) {
      if (tokenErr.name === 'TokenExpiredError') {
        throw ApiError.unauthorized('Token expired. Please login again.');
      }
      throw ApiError.unauthorized('Invalid security token.');
    }

    if (!decoded || !decoded.id) {
      throw ApiError.unauthorized('Invalid security token payload.');
    }

    if (decoded.purpose) {
      throw ApiError.unauthorized('Invalid security token purpose.');
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        adminLevel: true,
        require2faSetup: true,
        twoFactorEnabled: true,
        status: true,
        avatar: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      throw ApiError.unauthorized('User not found or account no longer exists.');
    }

    if (typeof decoded.tokenVersion !== 'number' || decoded.tokenVersion !== user.tokenVersion) {
      throw ApiError.unauthorized('Session has expired or been logged out. Please login again.');
    }

    if (user.status !== 'ACTIVE') {
      throw ApiError.forbidden('Your account has been deactivated or blocked by management.');
    }

    if (user.role === 'CUSTOMER' && !env.ENABLE_CLIENT_PORTAL_LOGIN && !req.originalUrl?.includes('/messages')) {
      throw ApiError.forbidden('Client portal access is currently deactivated');
    }

    // P42 / P55 / P57: Enforce Admin 2FA according to effective admin_2fa_policy (OFF | OPTIONAL | REQUIRED)
    const cleanPath = String(req.originalUrl || '').split('?')[0];
    const isAuthAllowedBefore2fa =
      (req.method === 'GET' && cleanPath.endsWith('/auth/me')) ||
      (req.method === 'POST' && cleanPath.endsWith('/auth/logout')) ||
      cleanPath.includes('/auth/2fa/');

    const isStaff2faRole = user.role === 'ADMIN' || user.role === 'SURVEYOR';
    const { policy: admin2faPolicy, isProduction } =
      isStaff2faRole
        ? await getEffectiveAdmin2faPolicy()
        : { policy: 'OFF', isProduction: false };

    if (isStaff2faRole && admin2faPolicy !== 'OFF' && !isAuthAllowedBefore2fa) {
      if (admin2faPolicy === 'REQUIRED' && user.require2faSetup && !user.twoFactorEnabled) {
        throw ApiError.forbidden(
          'Two-factor authentication setup is required before accessing the portal.',
          'TWO_FACTOR_SETUP_REQUIRED'
        );
      }
      if (user.twoFactorEnabled && decoded.twoFactorVerified !== true) {
        throw ApiError.forbidden(
          'Two-factor authentication verification is required for this session.',
          'TWO_FACTOR_VERIFICATION_REQUIRED'
        );
      }
    }

    touchUserPresence(user.id, user.email);

    req.user = user;
    req.twoFactorVerified = Boolean(decoded.twoFactorVerified);
    req.admin2faPolicy = admin2faPolicy;
    req.isProduction = isProduction;
    next();
  } catch (error) {
    next(error);
  }
};

export const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return next(
        ApiError.forbidden(
          `Access denied. Role '${req.user?.role || 'Guest'}' is not authorized to access this resource.`
        )
      );
    }
    next();
  };
};

export const authorizeOwner = (req, res, next) => {
  if (!req.user || req.user.role !== 'ADMIN' || req.user.adminLevel === 'STAFF') {
    return next(ApiError.forbidden('Owner permission required. Staff admins cannot perform this action.'));
  }
  return next();
};

const IP_ALLOWLIST_TTL_MS = 30_000;
let cachedIpAllowlist = { enabled: false, allowedIps: [], expiresAt: 0 };

export const invalidateAdminIpAllowlistCache = () => {
  cachedIpAllowlist = { enabled: false, allowedIps: [], expiresAt: 0 };
};

export const enforceAdminIpAllowlist = async (req, res, next) => {
  try {
    if (String(process.env.ADMIN_IP_ALLOWLIST_BYPASS || '').toLowerCase() === 'true') {
      return next();
    }
    const useCache = String(process.env.NODE_ENV || '').toLowerCase().trim() !== 'test';
    const now = Date.now();
    let allowlistConfig;

    if (useCache && now < cachedIpAllowlist.expiresAt) {
      allowlistConfig = cachedIpAllowlist;
    } else {
      const settingEnabled = await prisma.systemSetting.findUnique({ where: { key: 'admin_ip_allowlist_enabled' } });
      const enabled = Boolean(settingEnabled && String(settingEnabled.value).toLowerCase() === 'true');
      let allowedIps = [];
      if (enabled) {
        const settingList = await prisma.systemSetting.findUnique({ where: { key: 'admin_ip_allowlist' } });
        allowedIps = String(settingList?.value || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      allowlistConfig = { enabled, allowedIps, expiresAt: now + IP_ALLOWLIST_TTL_MS };
      if (useCache) {
        cachedIpAllowlist = allowlistConfig;
      }
    }

    if (!allowlistConfig.enabled) {
      return next();
    }
    const allowedIps = [...allowlistConfig.allowedIps];
    const emergencyIp = (process.env.ADMIN_EMERGENCY_IP || '').trim();
    if (emergencyIp) allowedIps.push(emergencyIp);

    const clientIp = (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    if (allowedIps.length > 0 && !allowedIps.includes(clientIp)) {
      return next(ApiError.forbidden(`Admin access blocked from IP ${clientIp} by IP allow-list.`));
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

