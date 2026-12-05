import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mammoth from 'mammoth';
import PDFDocument from 'pdfkit';
import { prisma } from '../src/config/db.js';
import { PROTECTED_ATTACHMENTS_DIR } from '../src/services/twoStageEmailService.js';
import { ensureDir, toRelativeStoragePath } from '../src/utils/fileStorage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const CLIENT_REQ_DIR = path.join(REPO_ROOT, 'client_requirements');
const LOGO_PATH = path.join(REPO_ROOT, 'frontend/public/images/njs-official-logo.png');

const CATEGORY_SOURCES = [
  {
    slug: 'level-2',
    title: 'RICS Level 2 Home Survey — Information & Terms',
    filename: 'NJS_Level_2_Survey_Information.pdf',
    sourceFile: 'NJS_Level_2_With_Valuation_Terms.docx',
  },
  {
    slug: 'level-3',
    title: 'RICS Level 3 Building Survey — Information & Terms',
    filename: 'NJS_Level_3_Survey_Information.pdf',
    sourceFile: 'NJS_Level_3_With_Valuation_Terms.docx',
  },
  {
    slug: 'valuation',
    title: 'RICS Red Book Valuation — Information & Terms',
    filename: 'NJS_RICS_Valuation_Information.pdf',
    sourceFile: 'RICS Standard Valuation Terms and Conditions.docx',
  },
  {
    slug: 'damp',
    title: 'Damp & Timber / Defect Survey — Information & Terms',
    filename: 'NJS_Damp_And_Timber_Information.pdf',
    sourceFile: 'Damp And Timber Survey T_Cs (1).docx',
  },
  {
    slug: 'snagging',
    title: 'Snagging & Defect Report — Information & Terms',
    filename: 'NJS_Snagging_Defect_Information.pdf',
    sourceFile: 'natasha2798-attachments/Defect Report Terms - Google Docs.html',
  },
  {
    slug: 'general',
    title: 'NJS Property Group — General Survey Terms of Engagement',
    filename: 'NJS_General_Survey_Information.pdf',
    sourceFile: 'natasha2798-attachments/Survey Terms Of Engagement - Google Docs.html',
  },
];

function stripHtmlToText(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractSourceText(relPath) {
  const absPath = path.join(CLIENT_REQ_DIR, relPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Client source file not found: ${absPath}`);
  }
  if (relPath.toLowerCase().endsWith('.docx')) {
    const res = await mammoth.extractRawText({ path: absPath });
    return String(res.value || '').trim();
  }
  const rawHtml = fs.readFileSync(absPath, 'utf8');
  return stripHtmlToText(rawHtml);
}

function buildPdfBuffer(title, bodyText) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    if (fs.existsSync(LOGO_PATH)) {
      try {
        doc.image(LOGO_PATH, 48, 36, { width: 140 });
        doc.moveDown(3.2);
      } catch {
        // Ignore logo draw fallback
      }
    }

    doc.fontSize(15).fillColor('#0B1F4D').text(title, { align: 'left' });
    doc.moveDown(0.5);
    doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#CBD5E1').stroke();
    doc.moveDown(0.8);

    const safeBody = String(bodyText || '').slice(0, 60000);
    doc.fontSize(9.5).fillColor('#1E293B').text(safeBody, {
      align: 'left',
      lineGap: 2.5,
    });

    doc.end();
  });
}

async function main() {
  const owner = await prisma.user.findFirst({
    where: { role: 'ADMIN', status: 'ACTIVE' },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  const results = [];
  for (const cat of CATEGORY_SOURCES) {
    const existing = await prisma.stageEmailAttachment.findFirst({
      where: { serviceSlug: cat.slug },
    });
    if (existing) {
      results.push({ slug: cat.slug, status: 'already_present', filename: existing.originalName });
      continue;
    }

    const text = await extractSourceText(cat.sourceFile);
    const pdfBuf = await buildPdfBuffer(cat.title, text);

    const dir = path.join(PROTECTED_ATTACHMENTS_DIR, cat.slug);
    ensureDir(dir);
    const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${cat.filename}`;
    const absPath = path.join(dir, storedName);
    fs.writeFileSync(absPath, pdfBuf);

    const record = await prisma.stageEmailAttachment.create({
      data: {
        serviceSlug: cat.slug,
        originalName: cat.filename,
        storedName,
        storagePath: toRelativeStoragePath(absPath),
        sizeBytes: pdfBuf.length,
        mimeType: 'application/pdf',
        uploadedById: owner?.id || null,
      },
    });
    results.push({ slug: cat.slug, status: 'uploaded', id: record.id, filename: record.originalName, sizeBytes: record.sizeBytes });
  }

  console.log(JSON.stringify(results, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
