import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendViaProvider } from '../services/emailProvider.js';
import {
  getEffectiveAdmin2faPolicy,
  normalizeAdmin2faPolicy,
  invalidateAdmin2faPolicyCache,
} from '../services/admin2faPolicyService.js';

/**
 * POST /api/v1/users-and-roles/admin-team/invite (OWNER only)
 * Creates an individual ADMIN account (OWNER or STAFF) with forced password change & 2FA setup.
 */
export const inviteAdminUser = async (req, res, next) => {
  try {
    const { name, email, adminLevel = 'STAFF' } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!name || !cleanEmail) {
      throw ApiError.badRequest('Name and email are required.');
    }
    const level = adminLevel === 'OWNER' ? 'OWNER' : 'STAFF';

    const existing = await prisma.user.findUnique({
      where: { email_role: { email: cleanEmail, role: 'ADMIN' } },
    });
    if (existing) {
      throw ApiError.badRequest('An admin account with this email already exists.');
    }

    const tempPassword = crypto.randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    const user = await prisma.user.create({
      data: {
        name: String(name).trim(),
        email: cleanEmail,
        password: passwordHash,
        role: 'ADMIN',
        adminLevel: level,
        status: 'ACTIVE',
        mustChangePassword: true,
        twoFactorEnabled: true,
        twoFactorMethod: 'EMAIL',
        require2faSetup: false,
      },
      select: { id: true, name: true, email: true, role: true, adminLevel: true, status: true, require2faSetup: true },
    });

    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const frontendBase = (process.env.CLIENT_URL || process.env.FRONTEND_URL || 'http://localhost:5175').split(',')[0];
    const setupUrl = `${frontendBase}/reset-password?token=${rawToken}`;

    await sendViaProvider({
      from: process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>',
      to: [cleanEmail],
      subject: 'Your NJS Property Group Admin Account Invitation',
      html: `<p>Hello ${user.name},</p><p>You have been invited as an Admin (${level}). Set your password here: <a href="${setupUrl}">Set Password</a> (expires in 24 hours). You will be required to configure 2FA on first login.</p>`,
      templateKey: 'ADMIN_INVITE',
      recipientRole: 'ADMIN',
    }).catch(() => {});

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'ADMIN_INVITED',
        details: `${req.user.email} invited ${cleanEmail} as ADMIN (${level})`,
      },
    });

    return ApiResponse.created(res, { user }, 'Admin user invited');
  } catch (err) {
    return next(err);
  }
};

export const setAdminStatus = (active) => async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid user ID');
    if (!active && id === req.user.id) {
      throw ApiError.badRequest('You cannot disable your own active owner account.');
    }

    const updated = await prisma.user.update({
      where: { id },
      data: {
        status: active ? 'ACTIVE' : 'INACTIVE',
        ...(active ? {} : { tokenVersion: { increment: 1 } }),
      },
      select: { id: true, email: true, status: true, adminLevel: true, tokenVersion: true },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: active ? 'ADMIN_REACTIVATED' : 'ADMIN_DISABLED',
        details: `${req.user.email} ${active ? 'reactivated' : 'disabled'} admin ${updated.email} (#${id})`,
      },
    });

    return ApiResponse.success(res, { user: updated }, active ? 'Admin reactivated' : 'Admin disabled & sessions revoked');
  } catch (err) {
    return next(err);
  }
};

export const resetAdmin2fa = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid user ID');

    const updated = await prisma.user.update({
      where: { id },
      data: {
        twoFactorEnabled: false,
        twoFactorSecret: null,
        twoFactorBackupCodes: null,
        require2faSetup: true,
        tokenVersion: { increment: 1 },
      },
      select: { id: true, email: true, twoFactorEnabled: true, require2faSetup: true },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'ADMIN_2FA_RESET',
        details: `${req.user.email} reset 2FA for admin ${updated.email} (#${id})`,
      },
    });

    return ApiResponse.success(res, { user: updated }, 'Admin 2FA reset; re-setup required on next login');
  } catch (err) {
    return next(err);
  }
};

export const getAdminActivityLogs = async (req, res, next) => {
  try {
    const { action, userId, dateFrom, dateTo } = req.query;
    const where = {};
    if (action) where.action = { contains: String(action).trim() };
    if (userId) {
      const uid = parseInt(userId, 10);
      if (!Number.isNaN(uid)) where.userId = uid;
    }
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom);
      if (dateTo) where.createdAt.lte = new Date(dateTo);
    }

    const logs = await prisma.auditLog.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true, role: true, adminLevel: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return ApiResponse.success(res, { logs, total: logs.length });
  } catch (err) {
    return next(err);
  }
};

export const getAdmin2faPolicySetting = async (_req, res, next) => {
  try {
    const info = await getEffectiveAdmin2faPolicy();
    return ApiResponse.success(res, info);
  } catch (err) {
    return next(err);
  }
};

export const updateAdmin2faPolicySetting = async (req, res, next) => {
  try {
    const normalizedPolicy = normalizeAdmin2faPolicy(req.body?.policy);
    if (!normalizedPolicy) {
      throw ApiError.badRequest('policy must be OFF, OPTIONAL, or REQUIRED.');
    }

    const password = String(req.body?.password || '');
    if (!password) {
      throw ApiError.badRequest('Owner password is required to change the Admin 2FA policy.');
    }

    const ownerUser = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, email: true, password: true },
    });
    if (!ownerUser || !(await bcrypt.compare(password, ownerUser.password))) {
      throw ApiError.unauthorized('Invalid owner password.');
    }

    const previous = await getEffectiveAdmin2faPolicy();

    await prisma.systemSetting.upsert({
      where: { key: 'admin_2fa_policy' },
      update: { value: normalizedPolicy, category: 'SECURITY' },
      create: { key: 'admin_2fa_policy', value: normalizedPolicy, category: 'SECURITY' },
    });
    invalidateAdmin2faPolicyCache();

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'ADMIN_2FA_POLICY_CHANGED',
        details: `${ownerUser.email} changed admin_2fa_policy from ${previous.policy} to ${normalizedPolicy}`,
      },
    });

    const updated = await getEffectiveAdmin2faPolicy();
    return ApiResponse.success(
      res,
      { ...updated, previousPolicy: previous.policy },
      `Admin 2FA policy updated to ${normalizedPolicy}`
    );
  } catch (err) {
    return next(err);
  }
};
