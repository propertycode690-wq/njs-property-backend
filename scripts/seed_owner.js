import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/config/db.js';

/**
 * CLI-only script to seed the initial OWNER admin from environment variables.
 * Never hardcodes demo credentials.
 * Usage: OWNER_EMAIL=natasha@njspropertygroup.com OWNER_PASSWORD=... node scripts/seed_owner.js
 */
async function seedOwner() {
  const email = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
  const password = process.env.OWNER_PASSWORD || '';
  const name = (process.env.OWNER_NAME || 'NJS Practice Owner').trim();

  if (!email || !password || password.length < 12) {
    throw new Error('Set OWNER_EMAIL and OWNER_PASSWORD (min 12 chars) in environment variables.');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const owner = await prisma.user.upsert({
    where: { email },
    update: { role: 'ADMIN', adminLevel: 'OWNER', status: 'ACTIVE' },
    create: {
      name,
      email,
      password: passwordHash,
      role: 'ADMIN',
      adminLevel: 'OWNER',
      status: 'ACTIVE',
      require2faSetup: true,
    },
    select: { id: true, email: true, role: true, adminLevel: true },
  });

  console.log('[seed_owner] Seeded OWNER:', owner);
  process.exit(0);
}

seedOwner().catch((err) => {
  console.error('[seed_owner] Error:', err.message);
  process.exit(1);
});
