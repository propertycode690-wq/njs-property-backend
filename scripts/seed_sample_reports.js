import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { prisma } from '../src/config/db.js';
import { PROTECTED_ATTACHMENTS_DIR } from '../src/services/twoStageEmailService.js';
import { ensureDir, toRelativeStoragePath } from '../src/utils/fileStorage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const SAMPLE_REPORTS_DIR = path.join(REPO_ROOT, 'docs', 'client', 'sample_reports');

export const SAMPLE_REPORT_MAPPINGS = [
  {
    serviceSlug: 'level-2',
    fileName: 'level-2-sample-report.pdf',
    originalName: 'NJS_Level_2_Sample_Report.pdf',
  },
  {
    serviceSlug: 'level-3',
    fileName: 'level-3-sample-report.pdf',
    originalName: 'NJS_Level_3_Sample_Report.pdf',
  },
  {
    serviceSlug: 'damp',
    fileName: 'damp-survey-sample-report.pdf',
    originalName: 'NJS_Damp_Survey_Sample_Report.pdf',
  },
  {
    serviceSlug: 'defect',
    fileName: 'defect-report-sample-report.pdf',
    originalName: 'NJS_Defect_Report_Sample_Report.pdf',
  },
  {
    serviceSlug: 'snagging',
    fileName: 'snagging-survey-sample-report.pdf',
    originalName: 'NJS_Snagging_Survey_Sample_Report.pdf',
  },
  {
    serviceSlug: 'valuation',
    fileName: 'valuation-sample-report.pdf',
    originalName: 'NJS_RICS_Valuation_Sample_Report.pdf',
  },
];

export async function seedClientSampleReports(prismaClient = prisma) {
  const owner = await prismaClient.user.findFirst({
    where: { role: 'ADMIN' },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  const summary = [];
  for (const item of SAMPLE_REPORT_MAPPINGS) {
    const srcPath = path.join(SAMPLE_REPORTS_DIR, item.fileName);
    if (!fs.existsSync(srcPath)) {
      // Remove any stale/wrong non-sample attachment for valuation if sample PDF hasn't arrived yet
      if (item.serviceSlug === 'valuation') {
        await prismaClient.stageEmailAttachment.deleteMany({
          where: {
            serviceSlug: 'valuation',
            originalName: { contains: 'Information' },
          },
        });
      }
      summary.push({ serviceSlug: item.serviceSlug, status: 'MISSING_FILE', fileName: item.fileName });
      continue;
    }

    const buf = fs.readFileSync(srcPath);
    const serviceDir = path.join(PROTECTED_ATTACHMENTS_DIR, item.serviceSlug);
    ensureDir(serviceDir);

    const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${item.originalName}`;
    const destPath = path.join(serviceDir, storedName);
    fs.writeFileSync(destPath, buf);

    const relPath = toRelativeStoragePath(destPath);
    const existing = await prismaClient.stageEmailAttachment.findFirst({
      where: { serviceSlug: item.serviceSlug },
      orderBy: { id: 'desc' },
    });
    if (existing) {
      await prismaClient.stageEmailAttachment.update({
        where: { id: existing.id },
        data: {
          originalName: item.originalName,
          storedName,
          storagePath: relPath,
          mimeType: 'application/pdf',
          sizeBytes: buf.length,
          uploadedById: owner?.id || null,
        },
      });
    } else {
      await prismaClient.stageEmailAttachment.create({
        data: {
          serviceSlug: item.serviceSlug,
          originalName: item.originalName,
          storedName,
          storagePath: relPath,
          mimeType: 'application/pdf',
          sizeBytes: buf.length,
          uploadedById: owner?.id || null,
        },
      });
    }

    summary.push({
      serviceSlug: item.serviceSlug,
      status: 'ATTACHED',
      originalName: item.originalName,
      sizeBytes: buf.length,
    });
  }

  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__dirname, 'seed_sample_reports.js')) {
  seedClientSampleReports()
    .then((summary) => {
      console.table(summary);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Failed to seed sample reports:', err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
