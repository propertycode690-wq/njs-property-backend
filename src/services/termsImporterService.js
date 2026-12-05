import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import mammoth from 'mammoth';
import { prisma } from '../config/db.js';
import {
  parseContractPackSections,
  buildDefaultApprovalChecklist,
} from './termsContractPackService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const CLIENT_REQUIREMENTS_DIR = path.resolve(__dirname, '../../../client_requirements');

export const CLIENT_TERMS_SOURCES = [
  {
    templateId: 'terms_l2_l3_nov_2024',
    title: 'RICS Level 2 & Level 3 Survey Terms of Engagement (Nov 2024)',
    relPath: 'TERMS OF ENGAGEMENT - L2_ L3 - NOV 2024.docx',
    versionLabel: '2024-11',
    effectiveDate: '2024-11-01',
    archived: true,
  },
  {
    templateId: 'level_2_with_valuation',
    title: 'RICS Level 2 Home Survey with Valuation Terms of Engagement',
    relPath: 'NJS_Level_2_With_Valuation_Terms.docx',
    versionLabel: '2026-11',
    effectiveDate: '2026-11-01',
  },
  {
    templateId: 'level_3_with_valuation',
    title: 'RICS Level 3 Building Survey with Valuation Terms of Engagement',
    relPath: 'NJS_Level_3_With_Valuation_Terms.docx',
    versionLabel: '2026-11-13',
    effectiveDate: '2026-11-13',
  },
  {
    templateId: 'level_2_and_valuation_07',
    title: 'RICS Level 2 and Valuation Terms (07)',
    relPath: '07_Level_2_and_Valuation.docx',
    versionLabel: '2026-11-10',
    effectiveDate: '2026-11-10',
  },
  {
    templateId: 'rics_standard_valuation',
    title: 'RICS Standard Valuation Terms and Conditions',
    relPath: 'RICS Standard Valuation Terms and Conditions.docx',
    versionLabel: '2026-11',
    effectiveDate: '2026-11-01',
  },
  {
    templateId: 'damp_and_timber',
    title: 'Damp and Timber Survey Terms and Conditions',
    relPath: 'Damp And Timber Survey T_Cs (1).docx',
    versionLabel: '2026-11',
    effectiveDate: '2026-11-01',
  },
  {
    templateId: 'cpr_part_35_expert_witness',
    title: 'CPR Part 35 Expert Witness Mandate & Terms',
    relPath: 'NJS_CPR_Part_35_Expert_Witness_Mandate.docx',
    versionLabel: '2026-11',
    effectiveDate: '2026-11-01',
  },
  {
    templateId: 'survey_terms_google_docs',
    title: 'Survey Terms of Engagement (Google Docs)',
    relPath: 'Survey Terms Of Engagement - Google Docs.html',
    versionLabel: '2026-11',
    effectiveDate: '2026-11-01',
  },
  {
    templateId: 'defect_report',
    title: 'Defect Report Terms of Engagement',
    relPath: 'Defect Report Terms.docx',
    versionLabel: '2026-12',
    effectiveDate: '2026-12-02',
  },
];

export function sanitizeHtmlVerbatim(rawHtml = '') {
  let html = String(rawHtml || '');
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) html = bodyMatch[1];

  // Strip dangerous tags and event handlers without altering legal wording
  html = html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<(object|embed|link|meta)[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');

  const text = html
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<t[dh][^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { html: html.trim(), text };
}

export async function extractTermsSource(absPath) {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === '.docx') {
    const [htmlRes, textRes] = await Promise.all([
      mammoth.convertToHtml({ path: absPath }),
      mammoth.extractRawText({ path: absPath }),
    ]);
    return {
      contentHtml: String(htmlRes?.value || '').trim(),
      contentText: String(textRes?.value || '').trim(),
    };
  }
  if (ext === '.html' || ext === '.htm') {
    const raw = fs.readFileSync(absPath, 'utf8');
    const { html, text } = sanitizeHtmlVerbatim(raw);
    return { contentHtml: html, contentText: text };
  }
  const rawText = fs.readFileSync(absPath, 'utf8');
  return { contentHtml: null, contentText: rawText.trim() };
}

export async function importClientTermsTemplates({ baseDir = CLIENT_REQUIREMENTS_DIR } = {}) {
  const results = { imported: [], skipped: [], missing: [] };

  for (const src of CLIENT_TERMS_SOURCES) {
    const absPath = path.resolve(baseDir, src.relPath);
    if (!fs.existsSync(absPath)) {
      results.missing.push({ templateId: src.templateId, relPath: src.relPath });
      continue;
    }

    const fileBuf = fs.readFileSync(absPath);
    const fileHash = crypto.createHash('sha256').update(fileBuf).digest('hex');

    const latest = await prisma.termsTemplateVersion.findFirst({
      where: { templateId: src.templateId },
      orderBy: { versionNumber: 'desc' },
    });

    if (latest && latest.fileHash === fileHash) {
      results.skipped.push({
        templateId: src.templateId,
        versionNumber: latest.versionNumber,
        status: latest.status,
      });
      continue;
    }

    const { contentHtml, contentText } = await extractTermsSource(absPath);
    const nextVersionNumber = (latest?.versionNumber || 0) + 1;
    const versionLabel = nextVersionNumber === 1 ? src.versionLabel : `${src.versionLabel}-v${nextVersionNumber}`;
    const sectionsJson = parseContractPackSections(contentText, src.templateId);
    const approvalChecklistJson = buildDefaultApprovalChecklist();

    const created = await prisma.termsTemplateVersion.create({
      data: {
        templateId: src.templateId,
        title: src.title,
        sourceFileName: path.basename(absPath),
        sourceFilePath: src.relPath,
        fileHash,
        versionNumber: nextVersionNumber,
        versionLabel,
        effectiveDate: src.effectiveDate,
        status: src.archived ? 'ARCHIVED' : 'DRAFT',
        archived: Boolean(src.archived),
        contentText,
        contentHtml,
        sectionsJson,
        approvalChecklistJson,
      },
    });

    results.imported.push({
      id: created.id,
      templateId: created.templateId,
      versionNumber: created.versionNumber,
      status: created.status,
    });
  }

  return results;
}

export async function ensureTermsTemplatesSeeded() {
  const count = await prisma.termsTemplateVersion.count();
  if (count === 0) {
    return importClientTermsTemplates();
  }
  return { imported: [], skipped: [], missing: [], alreadySeeded: true };
}
