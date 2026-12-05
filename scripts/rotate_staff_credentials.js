import 'dotenv/config';
import { prisma } from '../src/config/db.js';
import { rotateStaffCredentials } from '../src/services/staffCredentialRotationService.js';

function parseArgs(argv) {
  const args = new Set(argv);
  const roleArg = argv.find((a) => a.startsWith('--role='));
  const emailArg = argv.find((a) => a.startsWith('--email='));
  const roles = roleArg ? roleArg.replace('--role=', '').split(',').map((r) => r.trim().toUpperCase()).filter(Boolean) : ['ADMIN', 'SURVEYOR'];
  const emails = emailArg ? emailArg.replace('--email=', '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean) : null;

  return {
    apply: args.has('--apply'),
    sendEmails: args.has('--send-emails'),
    roles,
    emails,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = await rotateStaffCredentials(prisma, opts);

  if (result.dryRun) {
    console.log(`[DRY RUN] Matched ${result.totalMatched} staff account(s). Re-run with --apply to rotate passwords & enforce 2FA.`);
    console.table(result.users);
    return;
  }

  console.log(`[APPLIED] Rotated credentials and enforced 2FA setup for ${result.totalRotated} staff account(s):`);
  console.table(
    result.users.map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      temporaryPassword: u.temporaryPassword,
      emailSent: u.emailSent,
    }))
  );
}

main()
  .catch((err) => {
    console.error('Staff credential rotation failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
