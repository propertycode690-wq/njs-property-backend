import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { prisma } from '../src/config/db.js';
import {
  LEGACY_UPLOADS_ROOT,
  STORAGE_ROOT,
  buildDocumentDownloadUrl,
  detectMimeFromMagicBytes,
  ensureDir,
  ensureStorageDirs,
} from '../src/utils/fileStorage.js';

dotenv.config();

const walkFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
};

const inferDocType = (relPath, filename) => {
  const lower = `${relPath}/${filename}`.toLowerCase();
  if (lower.includes('vat_invoice') || lower.includes('invoice')) return 'INVOICE';
  if (lower.includes('receipt')) return 'RECEIPT';
  if (lower.includes('site-photo') || lower.includes('photo')) return 'SITE_PHOTO';
  if (lower.includes('payment')) return 'PAYMENT_PROOF';
  if (lower.includes('terms')) return 'SIGNED_TERMS';
  if (lower.includes('final')) return 'REPORT_FINAL';
  if (lower.includes('report')) return 'REPORT_DRAFT';
  return 'MESSAGE_ATTACHMENT';
};

export async function runMigration() {
  ensureStorageDirs();

  const existingFiles = walkFiles(LEGACY_UPLOADS_ROOT);
  const migratedByLegacyUrl = new Map();
  let createdCount = 0;
  let skippedCount = 0;

  for (const absFile of existingFiles) {
    const relFromUploads = path.relative(LEGACY_UPLOADS_ROOT, absFile).replace(/\\/g, '/');
    const legacyUrl = `/uploads/${relFromUploads}`;
    const originalName = path.basename(absFile);

    // Check if already migrated (by originalName + size)
    const stat = fs.statSync(absFile);
    const existingDoc = await prisma.document.findFirst({
      where: { originalName, size: stat.size },
    });

    if (existingDoc) {
      migratedByLegacyUrl.set(legacyUrl, existingDoc);
      skippedCount++;
      continue;
    }

    const subfolder = relFromUploads.split('/')[0] || 'documents';
    const destDir = path.join(STORAGE_ROOT, subfolder);
    ensureDir(destDir);
    const ext = path.extname(originalName).toLowerCase();
    const destName = `${crypto.randomUUID()}${ext}`;
    const destAbs = path.join(destDir, destName);
    fs.copyFileSync(absFile, destAbs);

    const detectedMime = detectMimeFromMagicBytes(destAbs) || 'application/octet-stream';
    const docType = inferDocType(relFromUploads, originalName);

    const doc = await prisma.document.create({
      data: {
        jobId: null,
        type: docType,
        storagePath: `${subfolder}/${destName}`,
        originalName,
        mime: detectedMime,
        size: stat.size,
        visibleToCustomer: false,
        version: 1,
      },
    });

    migratedByLegacyUrl.set(legacyUrl, doc);
    createdCount++;
  }

  // Update Job.reportPdfUrl references & flag Job 16 / VAT invoice mismatches
  const jobsWithReports = await prisma.job.findMany({
    where: { reportPdfUrl: { not: null } },
    select: {
      id: true,
      reference: true,
      stage: true,
      qaApprovedAt: true,
      reportPdfUrl: true,
    },
  });

  const flaggedJobs = [];
  let updatedJobsCount = 0;

  for (const job of jobsWithReports) {
    const url = String(job.reportPdfUrl || '');
    const isVatInvoiceMismatch =
      job.id === 16 || /vat_invoice|invoice|inv-\d+/i.test(url);

    let matchedDoc = null;
    if (url.startsWith('/uploads/')) {
      matchedDoc = migratedByLegacyUrl.get(url) || null;
      if (!matchedDoc) {
        const base = path.basename(url);
        matchedDoc = await prisma.document.findFirst({
          where: { originalName: base },
        });
      }
      if (matchedDoc) {
        await prisma.document.update({
          where: { id: matchedDoc.id },
          data: {
            jobId: job.id,
            visibleToCustomer:
              !isVatInvoiceMismatch &&
              job.stage === 'COMPLETE' &&
              Boolean(job.qaApprovedAt),
            type: isVatInvoiceMismatch
              ? 'INVOICE'
              : job.stage === 'COMPLETE' && job.qaApprovedAt
                ? 'REPORT_FINAL'
                : 'REPORT_DRAFT',
          },
        });
        await prisma.job.update({
          where: { id: job.id },
          data: { reportPdfUrl: buildDocumentDownloadUrl(matchedDoc.id) },
        });
        updatedJobsCount++;
      }
    }

    if (isVatInvoiceMismatch) {
      flaggedJobs.push({ jobId: job.id, reference: job.reference, reportPdfUrl: url });
      const existingFlag = await prisma.auditLog.findFirst({
        where: { jobId: job.id, action: 'REPORT_MISMATCH_FLAGGED' },
      });
      if (!existingFlag) {
        await prisma.auditLog.create({
          data: {
            jobId: job.id,
            action: 'REPORT_MISMATCH_FLAGGED',
            details: `Migration flagged Job #${job.id} (${job.reference}): reportPdfUrl ("${url}") points to a VAT invoice file instead of a survey report. Kept hidden from customer.`,
          },
        });
      }
    }
  }

  return {
    scannedFiles: existingFiles.length,
    createdDocuments: createdCount,
    skippedDocuments: skippedCount,
    updatedJobs: updatedJobsCount,
    flaggedJobs,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runMigration()
    .then((summary) => {
      console.log('Upload-to-Document migration complete:', JSON.stringify(summary, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
