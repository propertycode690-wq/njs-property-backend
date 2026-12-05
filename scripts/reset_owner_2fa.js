/**
 * Offline Owner 2FA Recovery CLI Script (requires direct server & DB access).
 * Usage:
 *   node scripts/reset_owner_2fa.js --email owner@njspropertygroup.com --confirm
 */
import 'dotenv/config';
import { prisma } from '../src/config/db.js';

const args = process.argv.slice(2);
const emailIdx = args.indexOf('--email');
const email = emailIdx !== -1 ? String(args[emailIdx + 1] || '').trim().toLowerCase() : '';
const confirmed = args.includes('--confirm');

async function main() {
  if (!email) {
    console.error('Usage: node scripts/reset_owner_2fa.js --email <owner-email> --confirm');
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true, adminLevel: true, twoFactorEnabled: true },
  });

  if (!user || user.role !== 'ADMIN') {
    console.error(`Admin account not found for email: ${email}`);
    process.exit(1);
  }

  if (!confirmed) {
    console.log(`[DRY RUN] Would reset 2FA for ${user.email} (id=${user.id}, adminLevel=${user.adminLevel}). Pass --confirm to execute.`);
    process.exit(0);
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorBackupCodes: null,
      require2faSetup: true,
      tokenVersion: { increment: 1 },
    },
  });

  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: 'ADMIN_2FA_OFFLINE_RESET',
      details: `Offline CLI 2FA reset executed for ${user.email}`,
    },
  });

  console.log(`2FA reset complete for ${user.email}. Active sessions invalidated; user will be prompted to set up 2FA on next login.`);
}

main()
  .catch((err) => {
    console.error('Failed to reset owner 2FA:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
