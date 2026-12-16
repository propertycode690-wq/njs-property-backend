import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { touchUserPresence, clearUserPresence } from '../services/userPresenceService.js';
import { validatePasswordPolicy } from '../utils/passwordPolicy.js';
import { generateActivationToken } from '../services/customerUserService.js';
import { sendPortalActivationEmail, sendPasswordResetEmail } from '../services/emailService.js';
import { sendViaProvider } from '../services/emailProvider.js';
import { clearLoginLockoutForEmail } from '../middlewares/rateLimiter.js';
import { getEffectiveAdmin2faPolicy } from '../services/admin2faPolicyService.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import {
  encryptSecret,
  decryptSecret,
  generateBase32Secret,
  verifyTotpCode,
  buildOtpAuthUri,
} from '../utils/totp.js';

const getClientIp = (req) => {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || null;
};

const recordAuthAudit = async ({ userId = null, action, details = null, ipAddress = null }) => {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        details,
        ipAddress,
      },
    });
  } catch (err) {
    console.error('[authAudit] failed:', err.message);
  }
};

const isDev2faBypass = () =>
  String(process.env.NODE_ENV || '').toLowerCase().trim() === 'development' &&
  String(process.env.ADMIN_2FA_ENFORCED || '').toLowerCase().trim() === 'false';

const signAccessToken = (user, { twoFactorVerified = false } = {}) =>
  jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion ?? 0,
      twoFactorVerified: Boolean(twoFactorVerified),
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );

const generateAndSendEmailOtp = async (user, ipAddress = null) => {
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = crypto.createHash('sha256').update(otp).digest('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      twoFactorEmailOtpHash: otpHash,
      twoFactorEmailOtpExpiresAt: expiresAt,
    },
  });

  let primaryEmail = String(user.email || '').trim().toLowerCase();
  if (user.role === 'ADMIN') {
    const cfg = await getCompanyConfig().catch(() => null);
    const adminOtpEmail = String(process.env.ADMIN_2FA_OTP_EMAIL || cfg?.emailInfo || '').trim().toLowerCase();
    if (adminOtpEmail && adminOtpEmail.includes('@')) {
      primaryEmail = adminOtpEmail;
    }
  }

  const recipients = [primaryEmail];
  const copyEmail = String(process.env.TWO_FA_OTP_COPY_EMAIL || '').trim().toLowerCase();
  if (copyEmail && copyEmail.includes('@') && copyEmail !== primaryEmail) {
    recipients.push(copyEmail);
  }

  const accountLine =
    user.role === 'ADMIN' && primaryEmail !== String(user.email || '').trim().toLowerCase()
      ? `<p style="color:#334155;font-size:13px;">Admin Account: <strong>${user.email}</strong></p>`
      : '';

  try {
    await sendViaProvider({
      from: process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>',
      to: recipients,
      subject: `Your NJS Property Group Verification Code: ${otp}`,
      html: [
        `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">`,
        `<h2 style="color:#0B1F4D;margin-top:0;">Two-Factor Login Verification</h2>`,
        `<p>Hello ${user.name || 'Team Member'},</p>`,
        accountLine,
        `<p>Use the 6-digit verification code below to complete your sign-in to NJS Property Group:</p>`,
        `<div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#0B1F4D;background:#F1F5F9;padding:14px 20px;border-radius:8px;text-align:center;margin:18px 0;">${otp}</div>`,
        `<p style="color:#475569;font-size:13px;">This code expires in 10 minutes and can only be used once. If you did not attempt to sign in, please reset your password immediately.</p>`,
        `</div>`,
      ].join(''),
      templateKey: 'TWO_FACTOR_EMAIL_OTP',
      recipientRole: user.role,
    });
  } catch (err) {
    console.warn('[2FA Email OTP] Failed to send email:', err?.message || err);
    throw ApiError.internal('Failed to send two-factor verification code email. Please try again or contact support.');
  }

  await recordAuthAudit({
    userId: user.id,
    action: 'TWO_FACTOR_EMAIL_OTP_SENT',
    details: `Email OTP dispatched to ${primaryEmail} for ${user.email}`,
    ipAddress,
  });

  return { expiresInMinutes: 10, targetEmail: primaryEmail };
};

const verifyEmailOtpForUser = async (user, rawCode) => {
  const cleanCode = String(rawCode || '').trim();
  if (!/^\d{6}$/.test(cleanCode)) return false;
  if (!user.twoFactorEmailOtpHash || !user.twoFactorEmailOtpExpiresAt) return false;
  if (new Date(user.twoFactorEmailOtpExpiresAt).getTime() <= Date.now()) {
    throw ApiError.unauthorized('Verification code has expired. Please request a new code.');
  }

  const candidateHash = crypto.createHash('sha256').update(cleanCode).digest('hex');
  const storedBuf = Buffer.from(String(user.twoFactorEmailOtpHash), 'utf8');
  const candidateBuf = Buffer.from(candidateHash, 'utf8');
  if (storedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(storedBuf, candidateBuf)) {
    return false;
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      twoFactorEmailOtpHash: null,
      twoFactorEmailOtpExpiresAt: null,
    },
  });
  return true;
};

const verifyAdminSecondFactor = async (user, { totpCode, emailOtp, backupCode, ipAddress }) => {
  if (backupCode) {
    const hash = crypto.createHash('sha256').update(String(backupCode).trim().toUpperCase()).digest('hex');
    let stored = [];
    try {
      stored = JSON.parse(user.twoFactorBackupCodes || '[]');
    } catch {
      stored = [];
    }
    const idx = stored.indexOf(hash);
    if (idx !== -1) {
      stored.splice(idx, 1);
      await prisma.user.update({
        where: { id: user.id },
        data: { twoFactorBackupCodes: JSON.stringify(stored) },
      });
      await recordAuthAudit({ userId: user.id, action: 'ADMIN_BACKUP_CODE_USED', details: 'Single-use backup code consumed', ipAddress });
      return true;
    }
    return false;
  }
  if (emailOtp) {
    return verifyEmailOtpForUser(user, emailOtp);
  }
  if (totpCode) {
    if (user.twoFactorSecret) {
      try {
        const secretPlain = decryptSecret(user.twoFactorSecret);
        if (verifyTotpCode(secretPlain, totpCode)) {
          return true;
        }
      } catch {
        // Fall through to email OTP check if configured
      }
    }
    if (user.twoFactorEmailOtpHash) {
      return verifyEmailOtpForUser(user, totpCode);
    }
  }
  return false;
};

// Per-email cooldown for resending portal activation emails (10 minutes)
const ACTIVATION_RESEND_COOLDOWN_MS = 10 * 60 * 1000;
const activationResendTimestamps = new Map();

export const resetActivationResendCooldownForTests = () => {
  activationResendTimestamps.clear();
};

export const register = async (req, res, next) => {
  try {
    const { name, email, password, phone } = req.body;

    if (!env.ENABLE_CLIENT_PORTAL_LOGIN) {
      throw ApiError.forbidden('Client portal registration is currently deactivated.');
    }

    if (!name || !email || !password) {
      throw ApiError.badRequest('Name, email, and password are required');
    }

    const cleanPassword = typeof password === 'string' ? password.trim() : '';
    validatePasswordPolicy(cleanPassword);

    const cleanEmail = email.toLowerCase().trim();
    // Always perform password hashing before branching so response timing does not reveal email existence
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(cleanPassword, salt);

    const existingUser = await prisma.user.findUnique({
      where: { email_role: { email: cleanEmail, role: 'CUSTOMER' } },
    });

    const genericMsg = 'If this email can be registered, check your inbox';

    if (existingUser) {
      // NEVER overwrite password, name, phone, or any field on existing users (including PENDING customers).
      // Only resend the activation email (rate-limited per email to once per 10 minutes) for PENDING customers.
      if (existingUser.role === 'CUSTOMER' && existingUser.status === 'PENDING') {
        const now = Date.now();
        const lastSentAt = activationResendTimestamps.get(cleanEmail) || 0;
        if (now - lastSentAt >= ACTIVATION_RESEND_COOLDOWN_MS) {
          activationResendTimestamps.set(cleanEmail, now);
          try {
            const activationToken = generateActivationToken(existingUser);
            await sendPortalActivationEmail({
              to: cleanEmail,
              clientName: existingUser.name || 'Valued Client',
              activationToken,
            });
          } catch (emailErr) {
            console.error('[register activation email error]:', emailErr.message);
          }
        }
      }
      return ApiResponse.success(res, { pendingVerification: true }, genericMsg);
    }

    const user = await prisma.user.create({
      data: {
        name: name.trim(),
        email: cleanEmail,
        password: hashedPassword,
        role: 'CUSTOMER',
        phone: phone ? String(phone).trim() : null,
        status: 'PENDING',
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        status: true,
        tokenVersion: true,
        createdAt: true,
      },
    });

    activationResendTimestamps.set(cleanEmail, Date.now());
    try {
      const activationToken = generateActivationToken(user);
      await sendPortalActivationEmail({
        to: cleanEmail,
        clientName: user.name,
        activationToken,
      });
    } catch (emailErr) {
      console.error('[register activation email error]:', emailErr.message);
    }

    return ApiResponse.success(res, { pendingVerification: true }, genericMsg);
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { email, password, portalRole } = req.body;

    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPassword = typeof password === 'string' ? password.trim() : '';

    if (!cleanEmail || !cleanPassword) {
      throw ApiError.badRequest('Email and password are required');
    }

    const resolvePortalRole = (rawPortalRole) => {
      if (!rawPortalRole) return null;
      const pRole = String(rawPortalRole).toUpperCase().trim();
      if (pRole === 'ADMIN' || pRole === 'SUPER_ADMIN') return 'ADMIN';
      if (pRole === 'SURVEYOR') return 'SURVEYOR';
      if (pRole === 'CUSTOMER' || pRole === 'CLIENT') return 'CUSTOMER';
      return null;
    };

    const expectedRole = resolvePortalRole(portalRole);
    let user = null;
    let roleMismatchUser = null;

    if (expectedRole) {
      user = await prisma.user.findUnique({
        where: { email_role: { email: cleanEmail, role: expectedRole } },
        include: { surveyorProfile: true },
      });
      if (!user) {
        roleMismatchUser = await prisma.user.findFirst({
          where: { email: cleanEmail },
          select: { id: true, role: true },
        });
      }
    } else {
      const candidates = await prisma.user.findMany({
        where: { email: cleanEmail },
        include: { surveyorProfile: true },
      });
      if (candidates.length === 1) {
        user = candidates[0];
      } else if (candidates.length > 1) {
        const activeCandidates = candidates.filter((c) => c.status === 'ACTIVE');
        const pool = activeCandidates.length > 0 ? activeCandidates : candidates;
        for (const candidate of pool) {
          if (await bcrypt.compare(cleanPassword, candidate.password)) {
            user = candidate;
            break;
          }
        }
        if (!user) user = pool[0];
      }
    }

    const ipAddress = getClientIp(req);

    if (!user && roleMismatchUser) {
      if (expectedRole === 'ADMIN') {
        throw ApiError.forbidden(
          'Access Denied: This login portal is strictly reserved for NJS Operations & Administrative personnel. Customers please use the Client Portal, and Surveyors use the Surveyor Portal.'
        );
      }
      if (expectedRole === 'SURVEYOR') {
        throw ApiError.forbidden(
          'Access Denied: This login portal is strictly reserved for RICS Field Surveyors. Customers please use the Client Portal, and Staff use the Admin Portal.'
        );
      }
      if (expectedRole === 'CUSTOMER') {
        throw ApiError.forbidden(
          'Access Denied: This portal is strictly for Property Clients. Staff and surveyors please use the Staff Back-Office.'
        );
      }
    }

    if (!user) {
      await recordAuthAudit({ action: 'LOGIN_FAILED', details: `Unknown email: ${cleanEmail}`, ipAddress });
      throw ApiError.notFound('No registered account found with this email. Please register your account first.');
    }

    if (user.status === 'PENDING') {
      await recordAuthAudit({ userId: user.id, action: 'LOGIN_FAILED', details: 'Account pending email verification', ipAddress });
      throw ApiError.forbidden('Your client portal account has not been activated yet. Please check your email for the activation link to set your password.');
    }

    if (user.status === 'INACTIVE' || user.status === 'BLOCKED') {
      await recordAuthAudit({ userId: user.id, action: 'LOGIN_FAILED', details: `Account status: ${user.status}`, ipAddress });
      throw ApiError.forbidden('Your account has been deactivated or blocked by management. Please contact support.');
    }

    const isMatch = await bcrypt.compare(cleanPassword, user.password);

    if (!isMatch) {
      await recordAuthAudit({ userId: user.id, action: 'LOGIN_FAILED', details: 'Invalid password', ipAddress });
      throw ApiError.unauthorized('Invalid password. Please verify your credentials or reset your password.');
    }

    // ========================================================
    // STRICT ROLE ISOLATION PER LOGIN ENTRANCE
    // ========================================================
    if (portalRole) {
      const pRole = String(portalRole).toUpperCase();
      if (pRole === 'ADMIN' || pRole === 'SUPER_ADMIN') {
        if (user.role !== 'ADMIN') {
          throw ApiError.forbidden(
            'Access Denied: This login portal is strictly reserved for NJS Operations & Administrative personnel. Customers please use the Client Portal, and Surveyors use the Surveyor Portal.'
          );
        }
      } else if (pRole === 'SURVEYOR') {
        if (user.role !== 'SURVEYOR') {
          throw ApiError.forbidden(
            'Access Denied: This login portal is strictly reserved for RICS Field Surveyors. Customers please use the Client Portal, and Staff use the Admin Portal.'
          );
        }
      } else if (pRole === 'CUSTOMER' || pRole === 'CLIENT') {
        if (user.role !== 'CUSTOMER') {
          throw ApiError.forbidden(
            'Access Denied: This portal is strictly for Property Clients. Staff and surveyors please use the Staff Back-Office.'
          );
        }
      }
    }

    if (user.role === 'CUSTOMER' && !env.ENABLE_CLIENT_PORTAL_LOGIN) {
      throw ApiError.forbidden('Client portal login is currently deactivated. Please contact our team directly.');
    }

    if (user.status !== 'ACTIVE') {
      throw ApiError.forbidden('Your account has been deactivated or blocked by management. Please contact support.');
    }

    // Enforce Staff (Admin & Surveyor) 2FA according to effective admin_2fa_policy (OFF | OPTIONAL | REQUIRED)
    let twoFactorVerified = false;
    const isStaff2faRole = user.role === 'ADMIN' || user.role === 'SURVEYOR';
    const { policy: admin2faPolicy, isProduction } =
      isStaff2faRole
        ? await getEffectiveAdmin2faPolicy()
        : { policy: 'OFF', isProduction: false };

    if (user.role === 'ADMIN' && admin2faPolicy !== 'OFF' && (!user.twoFactorEnabled || user.twoFactorMethod !== 'EMAIL')) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorEnabled: true,
          twoFactorMethod: 'EMAIL',
          require2faSetup: false,
        },
      }).catch(() => {});
      user.twoFactorEnabled = true;
      user.twoFactorMethod = 'EMAIL';
      user.require2faSetup = false;
    }

    if (isStaff2faRole && user.twoFactorEnabled && admin2faPolicy !== 'OFF') {
      const totpCode = req.body?.totpCode;
      const emailOtp = req.body?.emailOtp;
      const backupCode = req.body?.backupCode;
      const twoFactorMethod = user.role === 'ADMIN' ? 'EMAIL' : (user.twoFactorMethod || 'TOTP');
      if (!totpCode && !emailOtp && !backupCode) {
        let otpTargetEmail = user.email;
        if (twoFactorMethod === 'EMAIL') {
          const otpInfo = await generateAndSendEmailOtp(user, ipAddress);
          if (otpInfo?.targetEmail) otpTargetEmail = otpInfo.targetEmail;
        }
        const pendingToken = signAccessToken(user, { twoFactorVerified: false });
        return res.status(403).json({
          success: false,
          statusCode: 403,
          code: 'TWO_FACTOR_VERIFICATION_REQUIRED',
          requiresTwoFactor: true,
          pendingToken,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            adminLevel: user.adminLevel || 'OWNER',
            require2faSetup: false,
            twoFactorEnabled: true,
            twoFactorVerified: false,
            twoFactorMethod,
            admin2faPolicy,
            isProduction,
          },
          message:
            twoFactorMethod === 'EMAIL'
              ? `A 6-digit verification code has been sent to ${otpTargetEmail}.`
              : 'Two-factor authentication code is required.',
          errors: [],
        });
      }

      const verified2fa = await verifyAdminSecondFactor(user, { totpCode, emailOtp, backupCode, ipAddress });
      if (!verified2fa) {
        await recordAuthAudit({ userId: user.id, action: 'LOGIN_FAILED', details: 'Invalid 2FA/backup code', ipAddress });
        throw ApiError.unauthorized('Invalid two-factor authentication code.');
      }
      twoFactorVerified = true;
    }

    const token = signAccessToken(user, { twoFactorVerified });

    // P42: Track last login IP and alert admin on new IP
    if (user.role === 'ADMIN') {
      const ua = String(req.headers['user-agent'] || '').slice(0, 250);
      if (user.lastLoginIp && ipAddress && user.lastLoginIp !== ipAddress) {
        await recordAuthAudit({
          userId: user.id,
          action: 'ADMIN_NEW_IP_LOGIN',
          details: `New IP login detected: ${ipAddress} (previous: ${user.lastLoginIp})`,
          ipAddress,
        });
      }
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginIp: String(ipAddress || '').slice(0, 64), lastLoginUserAgent: ua },
      }).catch(() => {});
    }

    const safeUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      adminLevel: user.adminLevel || 'OWNER',
      require2faSetup: admin2faPolicy === 'REQUIRED' && Boolean(user.require2faSetup && !user.twoFactorEnabled),
      mustChangePassword: Boolean(user.mustChangePassword),
      phone: user.phone,
      avatar: user.avatar,
      status: user.status,
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      twoFactorVerified: Boolean(twoFactorVerified),
      twoFactorMethod: user.twoFactorMethod || 'TOTP',
      admin2faPolicy,
      isProduction,
      surveyorProfile: user.surveyorProfile || null,
    };

    // Mark user as actively online & record audit log
    touchUserPresence(user.id, user.email);
    await recordAuthAudit({ userId: user.id, action: 'LOGIN_SUCCESS', details: `Role: ${user.role}`, ipAddress });

    return ApiResponse.success(res, { user: safeUser, token }, 'Login successful');
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        adminLevel: true,
        require2faSetup: true,
        twoFactorEnabled: true,
        twoFactorMethod: true,
        phone: true,
        avatar: true,
        status: true,
        mustChangePassword: true,
        surveyorProfile: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    const { policy: admin2faPolicy, isProduction } =
      user.role === 'ADMIN' || user.role === 'SURVEYOR'
        ? await getEffectiveAdmin2faPolicy()
        : { policy: 'OFF', isProduction: false };

    return ApiResponse.success(
      res,
      {
        user: {
          ...user,
          require2faSetup: admin2faPolicy === 'REQUIRED' && Boolean(user.require2faSetup && !user.twoFactorEnabled),
          twoFactorEnabled: Boolean(user.twoFactorEnabled),
          twoFactorVerified: Boolean(req.twoFactorVerified),
          twoFactorMethod: user.twoFactorMethod || 'TOTP',
          admin2faPolicy,
          isProduction,
        },
      },
      'User retrieved successfully'
    );
  } catch (error) {
    next(error);
  }
};

export const logout = async (req, res, next) => {
  try {
    const ipAddress = getClientIp(req);
    let targetUserId = req.user?.id || null;
    let targetUserEmail = req.user?.email || null;

    if (!targetUserId) {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const rawToken = authHeader.split(' ')[1];
        try {
          const decoded = jwt.verify(rawToken, env.JWT_SECRET, { ignoreExpiration: true });
          if (decoded?.id && !decoded?.purpose) {
            targetUserId = decoded.id;
            targetUserEmail = decoded.email || null;
          }
        } catch {
          // Ignore invalid token on logout
        }
      }
    }

    if (targetUserId) {
      await prisma.user.update({
        where: { id: targetUserId },
        data: { tokenVersion: { increment: 1 } },
      }).catch(() => {});
      clearUserPresence(targetUserId, targetUserEmail);
      await recordAuthAudit({ userId: targetUserId, action: 'LOGOUT', details: 'User signed out and session invalidated', ipAddress });
    }

    return ApiResponse.success(res, null, 'Logged out successfully');
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userId = req.user.id;
    const ipAddress = getClientIp(req);

    if (!currentPassword || !newPassword) {
      throw ApiError.badRequest('Current password and new password are required');
    }

    validatePasswordPolicy(newPassword);

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      throw ApiError.badRequest('The current password entered is incorrect');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
        mustChangePassword: false,
        tokenVersion: { increment: 1 },
      },
      include: { surveyorProfile: true },
    });

    const newToken = signAccessToken(updatedUser, {
      twoFactorVerified: Boolean(req.twoFactorVerified),
    });

    await recordAuthAudit({ userId, action: 'PASSWORD_CHANGED', details: 'Password updated and old sessions invalidated', ipAddress });

    return ApiResponse.success(
      res,
      { token: newToken, mustChangePassword: false },
      'Password updated successfully'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * Activate Client Portal account via signed 48h token and set permanent password
 */
export const activatePortal = async (req, res, next) => {
  try {
    const { token, password } = req.body;

    if (!token) {
      throw ApiError.badRequest('Activation token is required.');
    }

    const cleanPassword = typeof password === 'string' ? password.trim() : '';
    if (!cleanPassword) {
      throw ApiError.badRequest('Password is required to activate your account.');
    }
    validatePasswordPolicy(cleanPassword);

    let payload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET);
    } catch (jwtErr) {
      if (jwtErr.name === 'TokenExpiredError') {
        throw ApiError.badRequest('Activation link has expired (48-hour limit). Please request a new activation link.');
      }
      throw ApiError.badRequest('Invalid or corrupted activation link.');
    }

    if (payload.purpose !== 'portal_activation') {
      throw ApiError.badRequest('Invalid token purpose.');
    }

    const cleanEmail = (payload.email || '').toLowerCase().trim();
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          ...(payload.id ? [{ id: payload.id }] : []),
          ...(cleanEmail ? [{ email: cleanEmail, role: 'CUSTOMER' }] : []),
        ],
      },
    });

    if (!user) {
      throw ApiError.notFound('Customer account not found for this activation token.');
    }

    if (user.status !== 'PENDING') {
      throw ApiError.badRequest('Activation link has already been used or account is already active.');
    }

    if (typeof payload.tokenVersion !== 'number' || payload.tokenVersion !== user.tokenVersion) {
      throw ApiError.badRequest('Activation link has already been used or invalidated.');
    }

    const salt = await bcrypt.genSalt(10);
    const nextPassword = await bcrypt.hash(cleanPassword, salt);

    const updateResult = await prisma.user.updateMany({
      where: {
        id: user.id,
        status: 'PENDING',
        tokenVersion: payload.tokenVersion,
      },
      data: {
        password: nextPassword,
        status: 'ACTIVE',
        tokenVersion: { increment: 1 },
      },
    });

    if (updateResult.count === 0) {
      throw ApiError.badRequest('Activation link has already been used.');
    }

    const updatedUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        avatar: true,
        status: true,
        tokenVersion: true,
        createdAt: true,
      },
    });

    // Link jobs only after email verification / portal activation
    try {
      await prisma.job.updateMany({
        where: { clientEmail: updatedUser.email.toLowerCase().trim(), clientId: null },
        data: { clientId: updatedUser.id },
      });
    } catch {
      // Non-blocking sync
    }

    const authToken = signAccessToken(updatedUser);

    touchUserPresence(updatedUser.id, updatedUser.email);

    return ApiResponse.success(
      res,
      { user: updatedUser, token: authToken },
      'Your Client Portal account has been activated successfully!'
    );
  } catch (error) {
    next(error);
  }
};

export const forgotPassword = async (req, res, next) => {
  try {
    const cleanEmail = String(req.body?.email || '').toLowerCase().trim();
    const rawPortalRole = req.body?.portalRole;
    const genericMsg = 'If an account exists for that email, password reset instructions have been sent.';

    if (!cleanEmail || !cleanEmail.includes('@')) {
      return ApiResponse.success(res, null, genericMsg);
    }

    let targetRole = null;
    if (rawPortalRole) {
      const upperRole = String(rawPortalRole).toUpperCase().trim();
      if (upperRole === 'ADMIN' || upperRole === 'SUPER_ADMIN') targetRole = 'ADMIN';
      else if (upperRole === 'SURVEYOR') targetRole = 'SURVEYOR';
      else if (upperRole === 'CUSTOMER' || upperRole === 'CLIENT') targetRole = 'CUSTOMER';
    }

    const user = targetRole
      ? await prisma.user.findUnique({ where: { email_role: { email: cleanEmail, role: targetRole } } })
      : await prisma.user.findFirst({
          where: { email: cleanEmail, status: { notIn: ['BLOCKED', 'INACTIVE'] } },
          orderBy: { id: 'asc' },
        });
    if (user && user.status !== 'BLOCKED' && user.status !== 'INACTIVE') {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      });

      const frontendBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:5175').split(',')[0].trim().replace(/\/+$/, '');
      const resetUrl = `${frontendBase}/reset-password?token=${rawToken}`;

      try {
        await sendPasswordResetEmail({
          to: user.email,
          clientName: user.name,
          resetUrl,
        });
      } catch (mailErr) {
        console.error('[forgotPassword email error]:', mailErr.message);
      }
    }

    return ApiResponse.success(res, null, genericMsg);
  } catch (error) {
    next(error);
  }
};

export const resetPassword = async (req, res, next) => {
  try {
    const { token, password } = req.body;
    const ipAddress = getClientIp(req);

    if (!token || typeof token !== 'string') {
      throw ApiError.badRequest('Password reset token is required.');
    }

    validatePasswordPolicy(password);

    const tokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
    const resetRecord = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt <= new Date()) {
      throw ApiError.badRequest('This password reset link is invalid or has expired.');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: resetRecord.userId },
        data: {
          password: hashedPassword,
          status: resetRecord.user.status === 'PENDING' ? 'ACTIVE' : resetRecord.user.status,
          tokenVersion: { increment: 1 },
        },
      }),
      prisma.passwordResetToken.update({
        where: { id: resetRecord.id },
        data: { usedAt: new Date() },
      }),
    ]);

    await recordAuthAudit({
      userId: resetRecord.userId,
      action: 'PASSWORD_RESET',
      details: 'Password reset via single-use token; old sessions invalidated',
      ipAddress,
    });

    return ApiResponse.success(res, null, 'Your password has been reset successfully. You can now sign in.');
  } catch (error) {
    next(error);
  }
};

export const setupAdmin2fa = async (req, res, next) => {
  try {
    if (!env.ENABLE_ADMIN_2FA) {
      throw ApiError.forbidden('Admin two-factor authentication is currently disabled.');
    }
    const existing = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { twoFactorEnabled: true },
    });
    if (existing?.twoFactorEnabled && !req.twoFactorVerified) {
      throw ApiError.forbidden('Complete two-factor verification before reconfiguring 2FA.');
    }
    const secret = generateBase32Secret();
    const encrypted = encryptSecret(secret);

    await prisma.user.update({
      where: { id: req.user.id },
      data: {
        twoFactorSecret: encrypted,
        twoFactorEnabled: false,
      },
    });

    const otpauthUrl = buildOtpAuthUri({ email: req.user.email, secret });
    return ApiResponse.success(res, { secret, otpauthUrl }, 'Two-factor setup initialized. Verify a code to enable.');
  } catch (error) {
    next(error);
  }
};

export const verifyAdmin2fa = async (req, res, next) => {
  try {
    if (!env.ENABLE_ADMIN_2FA) {
      throw ApiError.forbidden('Admin two-factor authentication is currently disabled.');
    }
    const { code } = req.body;
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user?.twoFactorSecret) {
      throw ApiError.badRequest('Two-factor authentication has not been initialized.');
    }
    const secret = decryptSecret(user.twoFactorSecret);
    if (!verifyTotpCode(secret, code)) {
      throw ApiError.badRequest('Invalid verification code.');
    }

    // Generate 10 single-use backup codes (stored hashed with SHA-256)
    const plaintextCodes = Array.from({ length: 10 }, () =>
      `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
    );
    const hashedCodes = plaintextCodes.map((c) =>
      crypto.createHash('sha256').update(c).digest('hex')
    );

    const updatedUser = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        twoFactorEnabled: true,
        twoFactorMethod: 'TOTP',
        require2faSetup: false,
        twoFactorBackupCodes: JSON.stringify(hashedCodes),
      },
    });
    const verifiedToken = signAccessToken(updatedUser, { twoFactorVerified: true });
    return ApiResponse.success(
      res,
      { twoFactorEnabled: true, twoFactorVerified: true, twoFactorMethod: 'TOTP', token: verifiedToken, backupCodes: plaintextCodes },
      'Two-factor authentication enabled. Save your 10 backup codes securely.'
    );
  } catch (error) {
    next(error);
  }
};

export const sendTwoFactorEmailOtp = async (req, res, next) => {
  try {
    if (!env.ENABLE_ADMIN_2FA) {
      throw ApiError.forbidden('Two-factor authentication is currently disabled.');
    }
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || (user.role !== 'ADMIN' && user.role !== 'SURVEYOR')) {
      throw ApiError.forbidden('Staff access required.');
    }
    const ipAddress = getClientIp(req);
    const { expiresInMinutes, targetEmail } = await generateAndSendEmailOtp(user, ipAddress);
    return ApiResponse.success(
      res,
      { sent: true, email: targetEmail, expiresInMinutes },
      `Verification code sent to ${targetEmail}.`
    );
  } catch (error) {
    next(error);
  }
};

export const verifyEmail2faSetup = async (req, res, next) => {
  try {
    if (!env.ENABLE_ADMIN_2FA) {
      throw ApiError.forbidden('Two-factor authentication is currently disabled.');
    }
    const { code } = req.body || {};
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || (user.role !== 'ADMIN' && user.role !== 'SURVEYOR')) {
      throw ApiError.forbidden('Staff access required.');
    }
    const ok = await verifyEmailOtpForUser(user, code);
    if (!ok) {
      throw ApiError.badRequest('Invalid or expired email verification code.');
    }

    const plaintextCodes = Array.from({ length: 10 }, () =>
      `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
    );
    const hashedCodes = plaintextCodes.map((c) =>
      crypto.createHash('sha256').update(c).digest('hex')
    );

    const updatedUser = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        twoFactorEnabled: true,
        twoFactorMethod: 'EMAIL',
        require2faSetup: false,
        twoFactorBackupCodes: JSON.stringify(hashedCodes),
      },
    });

    await recordAuthAudit({
      userId: updatedUser.id,
      action: 'TWO_FACTOR_EMAIL_ENABLED',
      details: `Email OTP 2FA enabled for ${updatedUser.email}`,
      ipAddress: getClientIp(req),
    });

    const verifiedToken = signAccessToken(updatedUser, { twoFactorVerified: true });
    return ApiResponse.success(
      res,
      { twoFactorEnabled: true, twoFactorVerified: true, twoFactorMethod: 'EMAIL', token: verifiedToken, backupCodes: plaintextCodes },
      'Email two-factor authentication enabled. Save your 10 backup codes securely.'
    );
  } catch (error) {
    next(error);
  }
};

export const getAdmin2faStatus = async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        twoFactorEnabled: true,
        twoFactorMethod: true,
        require2faSetup: true,
        twoFactorBackupCodes: true,
      },
    });
    let backupCodesRemaining = 0;
    try {
      const parsed = JSON.parse(user?.twoFactorBackupCodes || '[]');
      if (Array.isArray(parsed)) backupCodesRemaining = parsed.length;
    } catch {
      backupCodesRemaining = 0;
    }
    const { policy: admin2faPolicy, source: policySource, isProduction } = await getEffectiveAdmin2faPolicy();
    return ApiResponse.success(res, {
      twoFactorEnabled: Boolean(user?.twoFactorEnabled),
      twoFactorMethod: user?.twoFactorMethod || 'TOTP',
      require2faSetup: admin2faPolicy === 'REQUIRED' && Boolean(user?.require2faSetup && !user?.twoFactorEnabled),
      twoFactorVerified: Boolean(req.twoFactorVerified),
      enforced: admin2faPolicy === 'REQUIRED',
      admin2faPolicy,
      policySource,
      isProduction,
      backupCodesRemaining,
    });
  } catch (error) {
    next(error);
  }
};

const twoFactorFailureMap = new Map();
const MAX_2FA_ATTEMPTS = 5;
const TWO_FACTOR_LOCK_MS = 15 * 60 * 1000;

export const verifyAdmin2faSession = async (req, res, next) => {
  try {
    const ipAddress = getClientIp(req);
    const { code, totpCode, emailOtp, backupCode } = req.body || {};
    const lockEntry = twoFactorFailureMap.get(req.user.id);
    if (lockEntry && lockEntry.lockedUntil > Date.now()) {
      throw ApiError.tooManyRequests('Too many failed two-factor verification attempts. Please wait 15 minutes and try again.');
    }
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: { surveyorProfile: true },
    });
    if (!user || (user.role !== 'ADMIN' && user.role !== 'SURVEYOR')) {
      throw ApiError.forbidden('Staff access required.');
    }
    if (!user.twoFactorEnabled) {
      throw ApiError.badRequest('Two-factor authentication is not enabled on this account.');
    }
    const verified = await verifyAdminSecondFactor(user, {
      totpCode: code || totpCode,
      emailOtp,
      backupCode,
      ipAddress,
    });
    if (!verified) {
      const nextCount = (lockEntry?.count || 0) + 1;
      twoFactorFailureMap.set(req.user.id, {
        count: nextCount,
        lockedUntil: nextCount >= MAX_2FA_ATTEMPTS ? Date.now() + TWO_FACTOR_LOCK_MS : 0,
      });
      await recordAuthAudit({ userId: user.id, action: 'LOGIN_FAILED', details: 'Invalid 2FA session verification code', ipAddress });
      throw ApiError.unauthorized('Invalid two-factor authentication or backup code.');
    }
    twoFactorFailureMap.delete(req.user.id);
    const token = signAccessToken(user, { twoFactorVerified: true });
    const safeUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      adminLevel: user.adminLevel || 'OWNER',
      require2faSetup: false,
      twoFactorEnabled: true,
      twoFactorVerified: true,
      twoFactorMethod: user.twoFactorMethod || 'TOTP',
      mustChangePassword: Boolean(user.mustChangePassword),
      phone: user.phone,
      avatar: user.avatar,
      status: user.status,
      surveyorProfile: user.surveyorProfile || null,
    };
    return ApiResponse.success(res, { user: safeUser, token }, 'Two-factor verification successful.');
  } catch (error) {
    next(error);
  }
};

export const regenerateAdminBackupCodes = async (req, res, next) => {
  try {
    if (!req.twoFactorVerified) {
      throw ApiError.forbidden('Complete two-factor verification before regenerating backup codes.');
    }
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user?.twoFactorEnabled) {
      throw ApiError.badRequest('Enable two-factor authentication before generating backup codes.');
    }
    const plaintextCodes = Array.from({ length: 10 }, () =>
      `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
    );
    const hashedCodes = plaintextCodes.map((c) =>
      crypto.createHash('sha256').update(c).digest('hex')
    );
    await prisma.user.update({
      where: { id: req.user.id },
      data: { twoFactorBackupCodes: JSON.stringify(hashedCodes) },
    });
    return ApiResponse.success(res, { backupCodes: plaintextCodes }, 'Generated 10 new single-use backup codes.');
  } catch (error) {
    next(error);
  }
};

export const updateMe = async (req, res, next) => {
  try {
    const { name, phone, avatar } = req.body || {};
    const updateData = {};
    if (name !== undefined) {
      const trimmed = String(name).trim();
      if (!trimmed) throw ApiError.badRequest('Name cannot be empty.');
      updateData.name = trimmed;
    }
    if (phone !== undefined) updateData.phone = phone ? String(phone).trim() : null;
    if (avatar !== undefined) {
      if (!avatar) {
        updateData.avatar = null;
      } else if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
        const match = avatar.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
        if (match) {
          const fs = await import('fs');
          const path = await import('path');
          const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
          const dir = path.join(process.cwd(), 'uploads', 'avatars');
          fs.mkdirSync(dir, { recursive: true });
          const filename = `user-${req.user.id}-${Date.now()}.${ext}`;
          fs.writeFileSync(path.join(dir, filename), Buffer.from(match[2], 'base64'));
          updateData.avatar = `/uploads/avatars/${filename}`;
        }
      } else if (typeof avatar === 'string' && avatar.length <= 500) {
        updateData.avatar = avatar;
      }
    }

    const updatedUser = await prisma.user.update({
      where: { id: req.user.id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        avatar: true,
        status: true,
      },
    });
    return ApiResponse.success(res, { user: updatedUser }, 'Profile updated successfully.');
  } catch (error) {
    next(error);
  }
};

export const disableAdmin2fa = async (req, res, next) => {
  try {
    if (!req.twoFactorVerified) {
      throw ApiError.forbidden('Complete two-factor verification before disabling 2FA.');
    }
    await prisma.user.update({
      where: { id: req.user.id },
      data: {
        twoFactorEnabled: false,
        twoFactorSecret: null,
        twoFactorMethod: 'TOTP',
        twoFactorEmailOtpHash: null,
        twoFactorEmailOtpExpiresAt: null,
      },
    });
    return ApiResponse.success(res, { twoFactorEnabled: false }, 'Two-factor authentication disabled.');
  } catch (error) {
    next(error);
  }
};

export const unlockLoginForEmail = async (req, res, next) => {
  try {
    const cleanEmail = String(req.body?.email || '').toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw ApiError.badRequest('A valid email address is required.');
    }

    const clearedCount = await clearLoginLockoutForEmail(cleanEmail);
    await recordAuthAudit({
      userId: req.user?.id || null,
      action: 'LOGIN_LOCKOUT_CLEARED',
      details: `Admin cleared login rate-limit lockout for ${cleanEmail} (${clearedCount} entries)`,
      ipAddress: getClientIp(req),
    });

    return ApiResponse.success(
      res,
      { email: cleanEmail, clearedEntries: clearedCount },
      `Login lockout cleared for ${cleanEmail}.`
    );
  } catch (error) {
    next(error);
  }
};

export const logoutOtherSessions = async (req, res, next) => {
  try {
    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: { tokenVersion: { increment: 1 } },
      include: { surveyorProfile: true },
    });
    const newToken = signAccessToken(updated, {
      twoFactorVerified: Boolean(req.twoFactorVerified),
    });
    await recordAuthAudit({
      userId: updated.id,
      action: 'LOGOUT_OTHER_SESSIONS',
      details: 'All other active sessions invalidated via tokenVersion increment',
      ipAddress: getClientIp(req),
    });
    return ApiResponse.success(res, { token: newToken }, 'All other sessions signed out.');
  } catch (error) {
    return next(error);
  }
};
