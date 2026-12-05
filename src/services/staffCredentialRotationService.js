import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { sendViaProvider } from './emailProvider.js';

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*-_';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

function pickChar(charset) {
  return charset[crypto.randomInt(0, charset.length)];
}

/**
 * Generates a cryptographically random 16-character strong password
 * guaranteed to include uppercase, lowercase, digit, and symbol characters.
 */
export function generateStrongPassword(length = 16) {
  const required = [pickChar(UPPER), pickChar(LOWER), pickChar(DIGITS), pickChar(SYMBOLS)];
  const rest = Array.from({ length: Math.max(8, length) - required.length }, () => pickChar(ALL_CHARS));
  const combined = [...required, ...rest];
  for (let i = combined.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined.join('');
}

/**
 * Rotates passwords, revokes active JWT sessions (tokenVersion++),
 * clears old 2FA secrets, and enforces require2faSetup + mustChangePassword
 * for all ADMIN and SURVEYOR accounts (or a filtered subset).
 */
export async function rotateStaffCredentials(
  prisma,
  {
    apply = false,
    roles = ['ADMIN', 'SURVEYOR'],
    emails = null,
    sendEmails = false,
    frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173',
    actorUserId = null,
  } = {}
) {
  const normalizedRoles = Array.isArray(roles) && roles.length > 0 ? roles : ['ADMIN', 'SURVEYOR'];
  const where = {
    role: { in: normalizedRoles },
  };
  if (Array.isArray(emails) && emails.length > 0) {
    where.email = { in: emails.map((e) => String(e).trim().toLowerCase()) };
  }

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      adminLevel: true,
      status: true,
      twoFactorEnabled: true,
      require2faSetup: true,
      mustChangePassword: true,
    },
    orderBy: [{ role: 'asc' }, { id: 'asc' }],
  });

  if (!apply) {
    return {
      dryRun: true,
      totalMatched: users.length,
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        adminLevel: u.adminLevel,
        status: u.status,
      })),
    };
  }

  const rotated = [];
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  for (const user of users) {
    const tempPassword = generateStrongPassword(16);
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawResetToken).digest('hex');

    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          password: passwordHash,
          mustChangePassword: true,
          require2faSetup: true,
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorBackupCodes: null,
          tokenVersion: { increment: 1 },
        },
      }),
      prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      }),
      prisma.auditLog.create({
        data: {
          userId: actorUserId || user.id,
          action: 'STAFF_CREDENTIALS_ROTATED',
          details: `Rotated password, revoked active sessions, and enforced 2FA re-setup for ${user.role} ${user.email} (#${user.id})`,
        },
      }),
    ]);

    const resetUrl = `${String(frontendUrl).replace(/\/+$/, '')}/reset-password?token=${rawResetToken}`;
    let emailSent = false;
    if (sendEmails) {
      try {
        const emailRes = await sendViaProvider({
          from: process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>',
          to: [user.email],
          subject: 'NJS Property Group — Action Required: Set New Password & 2FA',
          html: [
            `<p>Hello ${user.name || 'Team Member'},</p>`,
            `<p>As part of our account security hardening, your NJS Property Group (${user.role}) password has been rotated and all previous sessions have been signed out.</p>`,
            `<p>Please set your new private password using the link below (valid for 24 hours):</p>`,
            `<p><a href="${resetUrl}">Set New Password</a></p>`,
            `<p>On your next sign-in, you will also be guided to configure Two-Factor Authentication (2FA) using an authenticator app.</p>`,
          ].join(''),
          templateKey: 'STAFF_CREDENTIALS_ROTATED',
          recipientRole: user.role,
        });
        emailSent = Boolean(emailRes?.success);
        if (!emailSent) {
          console.warn(`[rotateStaffCredentials] Email not sent to ${user.email}:`, emailRes?.error || 'unknown error');
        }
      } catch (err) {
        console.warn(`[rotateStaffCredentials] Failed to email ${user.email}:`, err?.message || err);
      }
    }

    rotated.push({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      adminLevel: user.adminLevel,
      temporaryPassword: tempPassword,
      resetUrl,
      emailSent,
    });
  }

  return {
    dryRun: false,
    totalRotated: rotated.length,
    users: rotated,
  };
}
