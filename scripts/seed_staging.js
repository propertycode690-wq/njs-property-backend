import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';
import { prisma } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HANDOVER_PATH = path.resolve(__dirname, '../data/private_staging_handover.txt');

function genPassword() {
  return `Njs!${crypto.randomBytes(8).toString('hex')}9`;
}

export async function seedStaging() {
  const ownerPass = genPassword();
  const staffPass = genPassword();
  const surveyorPass = genPassword();
  const customerPass = genPassword();

  const [ownerHash, staffHash, survHash, custHash] = await Promise.all([
    bcrypt.hash(ownerPass, 10),
    bcrypt.hash(staffPass, 10),
    bcrypt.hash(surveyorPass, 10),
    bcrypt.hash(customerPass, 10),
  ]);

  const owner = await prisma.user.upsert({
    where: { email: 'uat-owner@njs-staging.local' },
    update: { password: ownerHash, role: 'ADMIN', adminLevel: 'OWNER', status: 'ACTIVE', require2faSetup: false, twoFactorEnabled: false },
    create: { name: 'Natasha (UAT Owner)', email: 'uat-owner@njs-staging.local', password: ownerHash, role: 'ADMIN', adminLevel: 'OWNER', status: 'ACTIVE' },
  });

  const staff = await prisma.user.upsert({
    where: { email: 'uat-staff@njs-staging.local' },
    update: { password: staffHash, role: 'ADMIN', adminLevel: 'STAFF', status: 'ACTIVE', require2faSetup: false, twoFactorEnabled: false },
    create: { name: 'Admin Staff (UAT)', email: 'uat-staff@njs-staging.local', password: staffHash, role: 'ADMIN', adminLevel: 'STAFF', status: 'ACTIVE' },
  });

  const surveyor = await prisma.user.upsert({
    where: { email: 'uat-surveyor@njs-staging.local' },
    update: { password: survHash, role: 'SURVEYOR', status: 'ACTIVE' },
    create: { name: 'UAT Surveyor MRICS', email: 'uat-surveyor@njs-staging.local', password: survHash, role: 'SURVEYOR', status: 'ACTIVE' },
  });

  await prisma.surveyorProfile.upsert({
    where: { userId: surveyor.id },
    update: { accreditation: 'MRICS', piiValidated: true, postcodesCovered: 'W, SW, PO, UB', available: true },
    create: { userId: surveyor.id, accreditation: 'MRICS', piiValidated: true, postcodesCovered: 'W, SW, PO, UB', available: true },
  });

  const customer = await prisma.user.upsert({
    where: { email: 'uat-customer@njs-staging.local' },
    update: { password: custHash, role: 'CUSTOMER', status: 'ACTIVE' },
    create: { name: 'UAT Customer', email: 'uat-customer@njs-staging.local', password: custHash, role: 'CUSTOMER', status: 'ACTIVE', phone: '07700900123' },
  });

  // Ensure staging VAT setting is set so UAT quote/terms flows work immediately
  await prisma.systemSetting.upsert({
    where: { key: 'vat_status' },
    update: { value: 'NOT_REGISTERED' },
    create: { key: 'vat_status', value: 'NOT_REGISTERED', category: 'FINANCIAL' },
  });

  // Sample historical imported record for UAT-16 (no customer user, no notifications)
  const existingHist = await prisma.quote.findFirst({ where: { reference: 'SB-HIST-UAT-001' } });
  if (!existingHist) {
    const histJob = await prisma.job.create({
      data: {
        reference: 'SB-HIST-UAT-001',
        clientName: 'Historical SB Client',
        clientEmail: 'historical-sb-uat@example.invalid',
        propertyAddress: '99 Archive Lane, Fareham',
        postcode: 'PO16 0EN',
        serviceType: 'RICS Level 2 Home Survey',
        stage: 'COMPLETE',
        importBatchId: 'UAT-STAGING-BATCH',
      },
    });
    await prisma.quote.create({
      data: {
        reference: 'SB-HIST-UAT-001',
        jobId: histJob.id,
        baseFee: 550,
        vatRate: 0,
        vatAmount: 0,
        totalAmount: 550,
        status: 'ACCEPTED',
        importBatchId: 'UAT-STAGING-BATCH',
      },
    });
  }

  const handoverDir = path.dirname(HANDOVER_PATH);
  if (!fs.existsSync(handoverDir)) fs.mkdirSync(handoverDir, { recursive: true });
  fs.writeFileSync(
    HANDOVER_PATH,
    [
      'NJS PROPERTY GROUP — STAGING UAT CREDENTIALS (PRIVATE — DO NOT COMMIT)',
      `Generated: ${new Date().toISOString()}`,
      '',
      `OWNER ADMIN:  ${owner.email}  /  ${ownerPass}`,
      `STAFF ADMIN:  ${staff.email}  /  ${staffPass}`,
      `SURVEYOR:     ${surveyor.email}  /  ${surveyorPass}`,
      `CUSTOMER:     ${customer.email}  /  ${customerPass}`,
      '',
      'Historical Record Ref for UAT-16: SB-HIST-UAT-001',
    ].join('\n'),
    'utf8'
  );

  return { handoverPath: HANDOVER_PATH, accounts: [owner.email, staff.email, surveyor.email, customer.email] };
}

if (process.argv[1] && process.argv[1].endsWith('seed_staging.js')) {
  seedStaging()
    .then((res) => {
      console.log('[Staging Seed Complete]', JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Staging Seed Failed]', err);
      process.exit(1);
    });
}
