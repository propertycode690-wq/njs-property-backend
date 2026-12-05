import 'dotenv/config';
import { prisma } from '../src/config/db.js';

const nodeEnv = String(process.env.NODE_ENV || 'development').toLowerCase().trim();
if (nodeEnv === 'production') {
  console.error('[dev_set_admin_2fa_off] REFUSED: This script must NEVER be run when NODE_ENV=production.');
  process.exit(1);
}

async function main() {
  await prisma.systemSetting.upsert({
    where: { key: 'admin_2fa_policy' },
    update: { value: 'OFF', category: 'SECURITY' },
    create: { key: 'admin_2fa_policy', value: 'OFF', category: 'SECURITY' },
  });
  console.log(`[dev_set_admin_2fa_off] Set admin_2fa_policy=OFF in system_settings (NODE_ENV=${nodeEnv}).`);
}

main()
  .catch((err) => {
    console.error('[dev_set_admin_2fa_off] Error:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
