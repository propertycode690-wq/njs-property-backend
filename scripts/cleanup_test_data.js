import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import '../src/config/env.js';
import { prisma } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_DIR = path.resolve(__dirname, '../uploads');

const isConfirmed = process.argv.includes('--confirm');

async function main() {
  console.log('\n=== NJS Property Group — Test/Demo Data Cleanup ===');
  console.log('RECOMMENDED BACKUP FIRST:');
  console.log('  mysqldump -u root -p njs_db > backup_before_cleanup_$(date +%F).sql\n');

  const testUsers = await prisma.user.findMany({
    where: {
      OR: [
        { name: { contains: 'Test Customer' } },
        { name: { contains: 'tanu' } },
        { email: { contains: '@demo.com' } },
        { email: { contains: '@test.local' } },
        { email: { contains: 'tanu' } },
      ],
    },
    select: { id: true, name: true, email: true, role: true },
  });

  const testUserIds = testUsers.map((u) => u.id);

  const testLeads = await prisma.lead.findMany({
    where: {
      OR: [
        { id: 35 },
        { clientName: { contains: 'Test' } },
        { clientEmail: { contains: '@demo.com' } },
        { clientEmail: { contains: '@test.local' } },
      ],
    },
    select: { id: true, reference: true, clientName: true, clientEmail: true },
  });

  const testJobs = await prisma.job.findMany({
    where: {
      OR: [
        { clientId: { in: testUserIds.length ? testUserIds : [-1] } },
        { surveyorId: { in: testUserIds.length ? testUserIds : [-1] } },
        { clientName: { contains: 'Test' } },
        { clientEmail: { contains: '@demo.com' } },
        { clientEmail: { contains: '@test.local' } },
      ],
    },
    select: { id: true, reference: true, clientName: true, propertyAddress: true },
  });

  const uploadFiles = fs.existsSync(UPLOADS_DIR)
    ? fs.readdirSync(UPLOADS_DIR).filter((f) => f !== '.gitkeep' && /demo|test|sample|inv/i.test(f))
    : [];

  console.log('Records matching test/demo criteria:');
  console.log(`  Users (${testUsers.length}):`, testUsers);
  console.log(`  Leads (${testLeads.length}):`, testLeads);
  console.log(`  Jobs (${testJobs.length}):`, testJobs);
  console.log(`  Demo/Test files in backend/uploads (${uploadFiles.length}):`, uploadFiles);

  if (!isConfirmed) {
    console.log('\n[DRY-RUN] No records or files were deleted.');
    console.log('Take a mysqldump backup first, then re-run with `--confirm` to delete the items listed above:');
    console.log('  node scripts/cleanup_test_data.js --confirm\n');
    return;
  }

  const jobIds = testJobs.map((j) => j.id);
  const leadIds = testLeads.map((l) => l.id);

  if (jobIds.length) {
    await prisma.reportVersion.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.payment.deleteMany({ where: { invoice: { jobId: { in: jobIds } } } });
    await prisma.invoice.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.term.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.quote.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.document.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.message.deleteMany({ where: { jobId: { in: jobIds } } });
    await prisma.job.deleteMany({ where: { id: { in: jobIds } } });
  }
  if (leadIds.length) {
    await prisma.quote.deleteMany({ where: { leadId: { in: leadIds } } });
    await prisma.callLog.deleteMany({ where: { leadId: { in: leadIds } } });
    await prisma.complaintLog.deleteMany({ where: { leadId: { in: leadIds } } });
    await prisma.lead.deleteMany({ where: { id: { in: leadIds } } });
  }
  if (testUserIds.length) {
    await prisma.notification.deleteMany({ where: { userId: { in: testUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
  }

  for (const file of uploadFiles) {
    fs.unlinkSync(path.join(UPLOADS_DIR, file));
  }

  console.log('\n[CLEANUP COMPLETE] Deleted test/demo records and files listed above.\n');
}

main()
  .catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
