import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';
import '../src/config/env.js';
import { prisma } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const generateTempPassword = () => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;
  const pick = (chars) => chars[crypto.randomInt(0, chars.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  for (let i = chars.length; i < 16; i += 1) {
    chars.push(pick(all));
  }
  return chars.sort(() => crypto.randomInt(-1, 2)).join('');
};

async function main() {
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const filePath = fileArg
    ? path.resolve(process.cwd(), fileArg.split('=')[1])
    : path.join(__dirname, 'real_users.local.json');

  if (!fs.existsSync(filePath)) {
    console.error(`[ERROR] Input file not found: ${filePath}`);
    console.error('Copy backend/scripts/real_users.example.json to backend/scripts/real_users.local.json (git-ignored) and fill in real user details.');
    process.exit(1);
  }

  const users = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(users) || users.length === 0) {
    console.error('[ERROR] JSON file must be a non-empty array of users.');
    process.exit(1);
  }

  console.log('\n=== Seeding Real ADMIN / SURVEYOR Accounts ===');
  const credentialsToShare = [];

  for (const entry of users) {
    const email = String(entry.email || '').trim().toLowerCase();
    const name = String(entry.name || '').trim();
    const role = String(entry.role || '').trim().toUpperCase();
    const adminLevel = String(entry.adminLevel || 'STAFF').trim().toUpperCase() === 'OWNER' ? 'OWNER' : 'STAFF';

    if (!email || !name || !['ADMIN', 'SURVEYOR'].includes(role)) {
      console.warn(`[SKIP] Invalid entry (requires name, email, role ADMIN|SURVEYOR): ${JSON.stringify(entry)}`);
      continue;
    }

    const tempPassword = generateTempPassword();
    const hashedPassword = await bcrypt.hash(tempPassword, 12);

    const existing = await prisma.user.findUnique({ where: { email } });
    let userRecord;
    if (existing) {
      userRecord = await prisma.user.update({
        where: { id: existing.id },
        data: {
          name,
          phone: entry.phone || existing.phone,
          role,
          ...(role === 'ADMIN' ? { adminLevel, require2faSetup: true } : {}),
          status: 'ACTIVE',
          password: hashedPassword,
          mustChangePassword: true,
          tokenVersion: { increment: 1 },
        },
      });
    } else {
      userRecord = await prisma.user.create({
        data: {
          name,
          email,
          phone: entry.phone || null,
          role,
          ...(role === 'ADMIN' ? { adminLevel, require2faSetup: true } : {}),
          status: 'ACTIVE',
          password: hashedPassword,
          mustChangePassword: true,
        },
      });
    }

    if (role === 'SURVEYOR') {
      await prisma.surveyorProfile.upsert({
        where: { userId: userRecord.id },
        update: {
          accreditation: entry.accreditation || null,
          ricsNumber: entry.ricsNumber || null,
          piiPolicyNumber: entry.piiPolicyNumber || null,
          piiExpiryDate: entry.piiExpiryDate ? new Date(entry.piiExpiryDate) : null,
          piiValidated: false, // Unverified until admin ticks verification
          postcodesCovered: entry.postcodesCovered || 'SW, W, WC, EC, NW',
          rating: null,
        },
        create: {
          userId: userRecord.id,
          accreditation: entry.accreditation || null,
          ricsNumber: entry.ricsNumber || null,
          piiPolicyNumber: entry.piiPolicyNumber || null,
          piiExpiryDate: entry.piiExpiryDate ? new Date(entry.piiExpiryDate) : null,
          piiValidated: false, // Unverified until admin ticks verification
          postcodesCovered: entry.postcodesCovered || 'SW, W, WC, EC, NW',
          rating: null,
        },
      });
    }

    credentialsToShare.push({
      id: userRecord.id,
      name,
      email,
      role,
      ...(role === 'ADMIN' ? { adminLevel, require2faSetup: true } : {}),
      tempPassword,
      mustChangePassword: true,
    });
  }

  console.log('\nTemporary credentials (printed ONCE — share securely; password change required on first login):');
  for (const c of credentialsToShare) {
    console.log(`  [${c.role}] ${c.name} <${c.email}> -> tempPassword: ${c.tempPassword}`);
  }
  console.log('\nDone.\n');
}

main()
  .catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
