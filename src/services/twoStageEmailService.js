import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import {
  buildEmailHeader,
  buildEmailFooter,
  escapeHtml,
  getFrontendBaseUrl,
  handleUnconfiguredOrFailedEmail,
} from './emailService.js';
import { sendViaProvider, maskSensitiveLinks } from './emailProvider.js';
import { isUserInactiveByEmail } from './emailAutomationService.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { ensureCustomerUser, generateActivationToken } from './customerUserService.js';
import { STORAGE_ROOT } from '../utils/fileStorage.js';
import {
  renderWelcomeHeaderHtml,
  renderActivationBlockHtml,
  renderLoginToBookButtonHtml,
  renderSignatureBlockHtml,
  renderWelcomeFooterLogosHtml,
} from '../templates/emails/welcome/_partials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const WELCOME_TEMPLATES_DIR = path.resolve(__dirname, '../templates/emails/welcome');
export const PROTECTED_ATTACHMENTS_DIR = path.join(STORAGE_ROOT, 'email-attachments');
export const BUNDLED_SAMPLE_REPORTS_DIR = path.resolve(__dirname, '../../assets/sample-reports');

const BUNDLED_SAMPLE_REPORT_MAP = {
  'level-2': { file: 'level-2-sample-report.pdf', originalName: 'NJS Level 2 Sample Report.pdf' },
  'level-3': { file: 'level-3-sample-report.pdf', originalName: 'NJS Level 3 Sample Report.pdf' },
  damp: { file: 'damp-survey-sample-report.pdf', originalName: 'NJS Damp Survey Sample Report.pdf' },
  defect: { file: 'defect-report-sample-report.pdf', originalName: 'NJS Defect Report Sample Report.pdf' },
  snagging: { file: 'snagging-survey-sample-report.pdf', originalName: 'NJS Snagging Survey Sample Report.pdf' },
};

const loadWelcomeHtmlFile = (filename) => {
  const filePath = path.join(WELCOME_TEMPLATES_DIR, filename);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
};

export const ATTACHMENT_CATEGORIES = [
  { slug: 'valuation', label: 'RICS Red Book Valuation', mappedSurveyTypes: 'RICS Valuation / Red Book Valuation (No auto-attachment)', noAutoAttachment: true },
  { slug: 'damp', label: 'Damp Survey', mappedSurveyTypes: 'Damp Survey / Damp & Timber Survey' },
  { slug: 'defect', label: 'Defect Inspection', mappedSurveyTypes: 'Defect Inspection / Defect Report' },
  { slug: 'snagging', label: 'Snagging Inspection', mappedSurveyTypes: 'Snagging / New Build Inspection' },
  { slug: 'expert-witness', label: 'Expert Witness', mappedSurveyTypes: 'Expert Witness / CPR Part 35 (No auto-attachment)', noAutoAttachment: true },
  { slug: 'level-2', label: 'Level 2 Home Survey', mappedSurveyTypes: 'Level 2 / Homebuyer Survey (Sample report attached)' },
  { slug: 'level-3', label: 'Level 3 Building Survey', mappedSurveyTypes: 'Level 3 / Building Survey (Sample report attached)' },
];

export const WELCOME_SERVICE_SPECS = {
  valuation: {
    slug: 'valuation',
    stageKey: 'STAGE_1_WELCOME_VALUATION',
    name: 'Stage 1 Welcome — RICS Red Book Valuation',
    subject: 'Your RICS Red Book Valuation | {{propertyAddress}}',
    subjectAssumed: false,
    templateFile: 'valuation.html',
    attachmentSlug: null,
    requiresAttachment: false,
    sampleSentence: '',
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your instruction and contact our team whenever convenient. Once your valuer is assigned, you can contact them directly too - no need to chase us for updates.</p>",
  },
  damp: {
    slug: 'damp',
    stageKey: 'STAGE_1_WELCOME_DAMP',
    name: 'Stage 1 Welcome — Damp Survey (Subject assumed)',
    subject: 'Your Damp Survey | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'damp.html',
    attachmentSlug: 'damp',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample damp survey report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient. Once your surveyor is assigned, you can contact them directly too—no need to chase us for updates.</p>",
  },
  snagging: {
    slug: 'snagging',
    stageKey: 'STAGE_1_WELCOME_SNAGGING',
    name: 'Stage 1 Welcome — Snagging Inspection',
    subject: 'Your Snagging Inspection | {{propertyAddress}}',
    subjectAssumed: false,
    templateFile: 'snagging.html',
    attachmentSlug: 'snagging',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample snagging report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient. Once your surveyor is assigned, you can contact them directly too - no need to chase us for updates.</p>",
  },
  'expert-witness': {
    slug: 'expert-witness',
    stageKey: 'STAGE_1_WELCOME_EXPERT_WITNESS',
    name: 'Stage 1 Welcome — Expert Witness',
    subject: 'Expert Witness Enquiry | {{propertyAddress}}',
    subjectAssumed: false,
    templateFile: 'expert-witness.html',
    attachmentSlug: null,
    requiresAttachment: false,
    sampleSentence: '',
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can track your instruction, share relevant documents and contact our team. Once an expert is appointed, you'll have a direct way to contact them about the agreed instruction.</p>",
  },
  defect: {
    slug: 'defect',
    stageKey: 'STAGE_1_WELCOME_DEFECT',
    name: 'Stage 1 Welcome — Defect Inspection',
    subject: 'Your Defect Inspection | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'defect.html',
    attachmentSlug: 'defect',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample defect inspection report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient.</p>",
  },
  'level-2': {
    slug: 'level-2',
    stageKey: 'STAGE_1_WELCOME_LEVEL_2',
    name: 'Stage 1 Welcome — RICS Level 2 Home Survey',
    subject: 'Your RICS Level 2 Home Survey | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'level-2.html',
    attachmentSlug: 'level-2',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample RICS Level 2 survey report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient.</p>",
  },
  'level-2-valuation': {
    slug: 'level-2-valuation',
    stageKey: 'STAGE_1_WELCOME_LEVEL_2_VALUATION',
    name: 'Stage 1 Welcome — RICS Level 2 with Valuation',
    subject: 'Your RICS Level 2 Home Survey & Valuation | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'level-2-valuation.html',
    attachmentSlug: 'level-2',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample RICS Level 2 survey report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient.</p>",
  },
  'level-3': {
    slug: 'level-3',
    stageKey: 'STAGE_1_WELCOME_LEVEL_3',
    name: 'Stage 1 Welcome — RICS Level 3 Building Survey',
    subject: 'Your RICS Level 3 Building Survey | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'level-3.html',
    attachmentSlug: 'level-3',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample RICS Level 3 building survey report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient.</p>",
  },
  'level-3-valuation': {
    slug: 'level-3-valuation',
    stageKey: 'STAGE_1_WELCOME_LEVEL_3_VALUATION',
    name: 'Stage 1 Welcome — RICS Level 3 with Valuation',
    subject: 'Your RICS Level 3 Building Survey & Valuation | {{propertyAddress}}',
    subjectAssumed: true,
    templateFile: 'level-3-valuation.html',
    attachmentSlug: 'level-3',
    requiresAttachment: true,
    sampleSentence: "<p>We've attached a sample RICS Level 3 building survey report for your reference.</p>",
    portalDescriptionHtml:
      "<p>Click the button above to create your password and access your secure client portal. It's available 24/7, so you can view your quotation, complete documents, track your request and contact our team whenever convenient.</p>",
  },
};

export const DEFAULT_STAGE_TEMPLATES = {
  STAGE_1_WELCOME_VALUATION: {
    stageKey: 'STAGE_1_WELCOME_VALUATION',
    name: WELCOME_SERVICE_SPECS.valuation.name,
    subject: WELCOME_SERVICE_SPECS.valuation.subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('valuation.html'),
  },
  STAGE_1_WELCOME_DAMP: {
    stageKey: 'STAGE_1_WELCOME_DAMP',
    name: WELCOME_SERVICE_SPECS.damp.name,
    subject: WELCOME_SERVICE_SPECS.damp.subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('damp.html'),
  },
  STAGE_1_WELCOME_SNAGGING: {
    stageKey: 'STAGE_1_WELCOME_SNAGGING',
    name: WELCOME_SERVICE_SPECS.snagging.name,
    subject: WELCOME_SERVICE_SPECS.snagging.subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('snagging.html'),
  },
  STAGE_1_WELCOME_EXPERT_WITNESS: {
    stageKey: 'STAGE_1_WELCOME_EXPERT_WITNESS',
    name: WELCOME_SERVICE_SPECS['expert-witness'].name,
    subject: WELCOME_SERVICE_SPECS['expert-witness'].subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('expert-witness.html'),
  },
  STAGE_1_WELCOME_DEFECT: {
    stageKey: 'STAGE_1_WELCOME_DEFECT',
    name: WELCOME_SERVICE_SPECS.defect.name,
    subject: WELCOME_SERVICE_SPECS.defect.subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('defect.html'),
  },
  STAGE_1_WELCOME_LEVEL_2: {
    stageKey: 'STAGE_1_WELCOME_LEVEL_2',
    name: WELCOME_SERVICE_SPECS['level-2'].name,
    subject: WELCOME_SERVICE_SPECS['level-2'].subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('level-2.html'),
  },
  STAGE_1_WELCOME_LEVEL_2_VALUATION: {
    stageKey: 'STAGE_1_WELCOME_LEVEL_2_VALUATION',
    name: WELCOME_SERVICE_SPECS['level-2-valuation'].name,
    subject: WELCOME_SERVICE_SPECS['level-2-valuation'].subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('level-2-valuation.html'),
  },
  STAGE_1_WELCOME_LEVEL_3: {
    stageKey: 'STAGE_1_WELCOME_LEVEL_3',
    name: WELCOME_SERVICE_SPECS['level-3'].name,
    subject: WELCOME_SERVICE_SPECS['level-3'].subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('level-3.html'),
  },
  STAGE_1_WELCOME_LEVEL_3_VALUATION: {
    stageKey: 'STAGE_1_WELCOME_LEVEL_3_VALUATION',
    name: WELCOME_SERVICE_SPECS['level-3-valuation'].name,
    subject: WELCOME_SERVICE_SPECS['level-3-valuation'].subject,
    enabled: true,
    bodyHtml: loadWelcomeHtmlFile('level-3-valuation.html'),
  },
  STAGE_2_QUOTE_ISSUED: {
    stageKey: 'STAGE_2_QUOTE_ISSUED',
    name: 'Stage 2 — Quote Issued (With Fee & Portal Link)',
    subject: 'Official RICS Home Survey Quotation — {{propertyAddress}}',
    enabled: true,
    bodyHtml: `<p>Dear {{customerName}},</p>
<p>Thank you for your enquiry. We are pleased to provide your formal quotation for an independent <strong>{{service}}</strong> at <strong>{{propertyAddress}}</strong>.</p>`,
  },
  STAGE_3_QUOTE_REMINDER: {
    stageKey: 'STAGE_3_QUOTE_REMINDER',
    name: 'Stage 3 — Optional Quote Follow-Up Reminder',
    subject: 'Reminder: Your Survey Quotation for {{propertyAddress}}',
    enabled: false,
    bodyHtml: `<p>Dear {{customerName}},</p>
<p>This is a polite reminder regarding your quotation of <strong>{{fee}}</strong> for {{service}} at <strong>{{propertyAddress}}</strong>.</p>
<p>If you would like to proceed or have any questions, please use your secure portal link below:</p>
<p style="text-align:center;margin:24px 0;"><a href="{{link}}" style="background:#2563EB;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;">View Quotation</a></p>`,
  },
};

export function resolveWelcomeServiceSlug(serviceName = '') {
  const s = String(serviceName || '').toLowerCase().trim();
  if (!s) return null;
  if (s === 'valuation' || s.includes('red book') || (s.includes('valuation') && !s.includes('level 2') && !s.includes('level 3'))) {
    return 'valuation';
  }
  if (s === 'damp' || s.includes('damp')) {
    return 'damp';
  }
  if (s === 'snagging' || s.includes('snagging')) {
    return 'snagging';
  }
  if (s === 'defect' || s.includes('defect')) {
    return 'defect';
  }
  if (s === 'expert-witness' || s.includes('expert witness') || s.includes('part 35') || s.includes('cpr')) {
    return 'expert-witness';
  }
  if (s === 'level-2-valuation' || (s.includes('level 2') && s.includes('valuation'))) {
    return 'level-2-valuation';
  }
  if (s === 'level-2' || s.includes('level 2') || s.includes('homebuyer')) {
    return 'level-2';
  }
  if (s === 'level-3-valuation' || (s.includes('level 3') && s.includes('valuation'))) {
    return 'level-3-valuation';
  }
  if (s === 'level-3' || s.includes('level 3') || s.includes('building survey')) {
    return 'level-3';
  }
  return null;
}

export async function getWelcomeServiceMapping() {
  const defaults = {
    valuation: 'valuation',
    damp: 'damp',
    snagging: 'snagging',
    defect: 'defect',
    'expert-witness': 'expert-witness',
    'level-2': 'level-2',
    'level-2-valuation': 'level-2-valuation',
    'level-3': 'level-3',
    'level-3-valuation': 'level-3-valuation',
  };
  const stageKeyToSlug = Object.fromEntries(
    Object.values(WELCOME_SERVICE_SPECS).map((spec) => [spec.stageKey, spec.slug])
  );
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key: 'welcome_service_mapping' } });
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (parsed && typeof parsed === 'object') {
        const normalized = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (v === null || v === '') {
            normalized[k] = null;
          } else if (WELCOME_SERVICE_SPECS[v]) {
            normalized[k] = v;
          } else if (stageKeyToSlug[v]) {
            normalized[k] = stageKeyToSlug[v];
          }
        }
        return { ...defaults, ...normalized };
      }
    }
  } catch {
    // use defaults
  }
  return defaults;
}

/**
 * Maps a service name or slug strictly to its explicit attachment slug.
 * Never falls back to 'general' or 'level-2'.
 */
export function mapServiceToAttachmentSlug(serviceName = '') {
  const s = String(serviceName || '').toLowerCase().trim();
  if (!s) return null;
  if (s === 'valuation' || s.includes('red book') || (s.includes('valuation') && !s.includes('level 2') && !s.includes('level 3'))) {
    return null;
  }
  if (s === 'damp' || s.includes('damp')) return 'damp';
  if (s === 'defect' || s.includes('defect')) return 'defect';
  if (s === 'snagging' || s.includes('snagging')) return 'snagging';
  if (s === 'level-2' || s.includes('level 2') || s.includes('homebuyer')) return 'level-2';
  if (s === 'level-3' || s.includes('level 3') || s.includes('building survey')) return 'level-3';
  return null;
}

export function stripAttachmentMentionWhenEmpty(bodyHtml = '', attachmentsCount = 0) {
  if (attachmentsCount > 0) return bodyHtml;
  return String(bodyHtml || '').replace(
    /<p[^>]*>[^<]*(?:enclosed|attached)[^<]*(?:sample[^<]*report|example report|overview)[^<]*<\/p>/gi,
    ''
  );
}

export async function loadServiceAttachmentsAsync(serviceNameOrSlug) {
  const slug = mapServiceToAttachmentSlug(serviceNameOrSlug);
  if (!slug || slug === 'expert-witness') return [];
  const loaded = [];

  try {
    const dbRows = await prisma.stageEmailAttachment.findMany({
      where: { serviceSlug: slug },
      orderBy: { createdAt: 'asc' },
    });
    for (const row of dbRows) {
      const absPath = path.resolve(STORAGE_ROOT, row.storagePath);
      if (absPath.startsWith(path.resolve(STORAGE_ROOT)) && fs.existsSync(absPath)) {
        loaded.push({
          filename: row.originalName,
          content: fs.readFileSync(absPath),
        });
      }
    }
  } catch {
    // DB unavailable
  }

  // Fallback to bundled client sample reports when ephemeral storage lacks the uploaded file
  if (loaded.length === 0 && BUNDLED_SAMPLE_REPORT_MAP[slug]) {
    const bundled = BUNDLED_SAMPLE_REPORT_MAP[slug];
    const bundledPath = path.join(BUNDLED_SAMPLE_REPORTS_DIR, bundled.file);
    if (fs.existsSync(bundledPath)) {
      loaded.push({
        filename: bundled.originalName,
        content: fs.readFileSync(bundledPath),
      });
    }
  }

  return loaded;
}

export function renderTemplateStrict(templateStr, vars = {}, { allowFallback = false, fallbackValue = 'your enquiry' } = {}) {
  let out = String(templateStr || '');
  for (const [k, v] of Object.entries(vars)) {
    if (v !== undefined && v !== null) {
      out = out.replaceAll(`{{${k}}}`, String(v));
    }
  }
  const unresolved = out.match(/\{\{[^}]+\}\}/g);
  if (unresolved && unresolved.length > 0) {
    if (allowFallback) {
      return out.replace(/\{\{[^}]+\}\}/g, fallbackValue);
    }
    throw ApiError.badRequest(`Unresolved template variable(s): ${[...new Set(unresolved)].join(', ')}`);
  }
  return out;
}

export async function ensureStageTemplatesSeeded() {
  const results = [];
  for (const def of Object.values(DEFAULT_STAGE_TEMPLATES)) {
    const existing = await prisma.emailTemplate.findUnique({ where: { stageKey: def.stageKey } });
    if (existing) {
      const isLegacyDraftWelcome =
        def.stageKey.startsWith('STAGE_1_WELCOME_') &&
        (String(existing.name || '').includes('Draft') ||
          String(existing.bodyHtml || '').includes('Our team holds accreditations') ||
          (def.stageKey === 'STAGE_1_WELCOME_DEFECT' &&
            !String(existing.bodyHtml || '').includes('How Does the Defect Inspection Process Work')));

      if (isLegacyDraftWelcome && def.bodyHtml) {
        const updated = await prisma.emailTemplate.update({
          where: { stageKey: def.stageKey },
          data: {
            name: def.name,
            subject: def.subject,
            bodyHtml: def.bodyHtml,
          },
        });
        results.push(updated);
      } else {
        results.push(existing);
      }
    } else {
      const created = await prisma.emailTemplate.create({ data: def });
      results.push(created);
    }
  }
  return results;
}

export async function getStageTemplate(stageKey) {
  const existing = await prisma.emailTemplate.findUnique({ where: { stageKey } });
  if (existing) return existing;
  const def = DEFAULT_STAGE_TEMPLATES[stageKey];
  if (!def) throw ApiError.notFound(`Unknown email template stageKey: ${stageKey}`);
  return prisma.emailTemplate.create({ data: def });
}

export async function wrapCustomerEmailHtml(bodyHtml, useClientWelcomeChrome = false, headerTitle = 'NJS PROPERTY GROUP') {
  if (useClientWelcomeChrome) {
    const [signatureHtml, footerLogosHtml] = await Promise.all([
      renderSignatureBlockHtml(),
      Promise.resolve(renderWelcomeFooterLogosHtml()),
    ]);
    return `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        ${renderWelcomeHeaderHtml('NJS Property Group', 'WELCOME EMAIL')}
        <div style="padding:26px 28px;color:#1e293b;font-size:14px;line-height:1.65;">
          ${bodyHtml}
          ${signatureHtml}
          ${footerLogosHtml}
        </div>
      </div>
    `;
  }
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      ${buildEmailHeader(headerTitle)}
      <div style="padding:26px;color:#1e293b;font-size:14px;line-height:1.6;">
        ${bodyHtml}
      </div>
      ${buildEmailFooter()}
    </div>
  `;
}

const inFlightStageEmailKeys = new Set();

async function upsertFailedStageEmailLog({
  dedupeKey,
  leadId = null,
  jobId = null,
  to,
  templateKey,
  provider = 'dispatch_blocked',
  subject = null,
  errorMessage,
}) {
  if (!to || !dedupeKey) return { emailLogId: null, deduplicated: false };

  try {
    const existing = await prisma.emailLog.findUnique({ where: { dedupeKey } });
    if (existing) {
      if (existing.status !== 'FAILED') {
        return { emailLogId: existing.id, deduplicated: true };
      }
      const updated = await prisma.emailLog.update({
        where: { id: existing.id },
        data: {
          leadId: leadId ?? existing.leadId,
          jobId: jobId ?? existing.jobId,
          recipientEmail: to,
          recipientRole: 'CUSTOMER',
          templateKey,
          status: 'FAILED',
          provider,
          providerId: null,
          subject,
          htmlBody: null,
          errorMessage,
          sentAt: new Date(),
        },
      });
      return { emailLogId: updated.id, deduplicated: false };
    }

    const created = await prisma.emailLog.create({
      data: {
        jobId,
        leadId,
        recipientEmail: to,
        recipientRole: 'CUSTOMER',
        templateKey,
        dedupeKey,
        status: 'FAILED',
        provider,
        providerId: null,
        subject,
        htmlBody: null,
        errorMessage,
      },
    });
    return { emailLogId: created.id, deduplicated: false };
  } catch (dbErr) {
    if (dbErr?.code === 'P2002') {
      const raced = await prisma.emailLog.findUnique({ where: { dedupeKey } }).catch(() => null);
      return { emailLogId: raced?.id || null, deduplicated: true };
    }
    console.error('[twoStageEmailService EmailLog error]:', dbErr?.message || String(dbErr));
    return { emailLogId: null, deduplicated: false };
  }
}

async function dispatchCustomerStageEmail({
  to,
  subject,
  bodyHtml,
  templateKey,
  dedupeKey,
  jobId = null,
  leadId = null,
  attachments = [],
  replyTo = null,
  warningMessage = null,
  useClientWelcomeChrome = false,
}) {
  if (inFlightStageEmailKeys.has(dedupeKey)) {
    return { sent: false, deduplicated: true, inProgress: true };
  }

  inFlightStageEmailKeys.add(dedupeKey);
  let claimedLogId = null;

  try {
    const existingLog = await prisma.emailLog.findUnique({ where: { dedupeKey } });
    if (existingLog) {
      if (existingLog.status !== 'FAILED') {
        return { sent: false, deduplicated: true, emailLogId: existingLog.id };
      }

      const claim = await prisma.emailLog.updateMany({
        where: { id: existingLog.id, status: 'FAILED' },
        data: { status: 'QUEUED', errorMessage: null },
      });
      if (!claim || claim.count === 0) {
        return { sent: false, deduplicated: true, inProgress: true, emailLogId: existingLog.id };
      }
      claimedLogId = existingLog.id;
    } else {
      try {
        const lockRow = await prisma.emailLog.create({
          data: {
            jobId,
            leadId,
            recipientEmail: to,
            recipientRole: 'CUSTOMER',
            templateKey,
            dedupeKey,
            status: 'QUEUED',
            provider: 'pending',
            subject,
            htmlBody: null,
            errorMessage: null,
          },
        });
        claimedLogId = lockRow.id;
      } catch (createErr) {
        if (createErr?.code === 'P2002') {
          const raced = await prisma.emailLog.findUnique({ where: { dedupeKey } }).catch(() => null);
          return { sent: false, deduplicated: true, inProgress: true, emailLogId: raced?.id || null };
        }
        throw createErr;
      }
    }

    let wrappedHtml = null;
    try {
      const stageHeaderTitle =
        templateKey === 'STAGE_3_QUOTE_REMINDER'
          ? 'NJS PROPERTY GROUP — QUOTATION REMINDER'
          : templateKey === 'STAGE_2_QUOTE_ISSUED'
            ? 'NJS PROPERTY GROUP — OFFICIAL QUOTATION'
            : 'NJS PROPERTY GROUP';
      wrappedHtml = await wrapCustomerEmailHtml(bodyHtml, useClientWelcomeChrome, stageHeaderTitle);

      const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
      const attemptDedupeKey = `${dedupeKey}:attempt:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
      const sendRes = await sendViaProvider({
        from,
        to,
        subject,
        html: wrappedHtml,
        replyTo: replyTo || undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        jobId,
        leadId,
        templateKey,
        recipientRole: 'CUSTOMER',
        dedupeKey: attemptDedupeKey,
      });

      let finalEmailLogId = claimedLogId;
      if (sendRes?.emailLogId && sendRes.emailLogId !== claimedLogId) {
        if (typeof prisma.$transaction === 'function') {
          await prisma.$transaction([
            prisma.emailLog.delete({ where: { id: claimedLogId } }),
            prisma.emailLog.update({
              where: { id: sendRes.emailLogId },
              data: { dedupeKey },
            }),
          ]);
        } else {
          await prisma.emailLog.delete({ where: { id: claimedLogId } });
          await prisma.emailLog.update({
            where: { id: sendRes.emailLogId },
            data: { dedupeKey },
          });
        }
        finalEmailLogId = sendRes.emailLogId;
      } else {
        await prisma.emailLog.update({
          where: { id: claimedLogId },
          data: {
            jobId,
            leadId,
            recipientEmail: to,
            recipientRole: 'CUSTOMER',
            templateKey,
            status: sendRes?.success ? 'SENT' : 'FAILED',
            provider: sendRes?.provider || null,
            providerId: sendRes?.messageId || null,
            subject,
            htmlBody: maskSensitiveLinks(wrappedHtml),
            errorMessage: sendRes?.error || null,
            sentAt: new Date(),
          },
        });
      }

      if (!sendRes?.success) {
        await handleUnconfiguredOrFailedEmail({
          to,
          subject,
          html: wrappedHtml,
          jobId,
          isUnconfigured: sendRes?.provider === 'not_configured',
          error: warningMessage ? `${warningMessage} | ${sendRes?.error || 'Email delivery failed'}` : sendRes?.error,
        });
        return {
          sent: false,
          loggedFallback: sendRes?.provider === 'not_configured',
          error: sendRes?.error || 'Email delivery failed',
          emailLogId: finalEmailLogId,
          attachmentsCount: attachments.length,
          subject,
          html: wrappedHtml,
          warning: warningMessage,
        };
      }

      return {
        sent: true,
        providerId: sendRes?.messageId || null,
        emailLogId: finalEmailLogId,
        attachmentsCount: attachments.length,
        subject,
        html: wrappedHtml,
        warning: warningMessage,
      };
    } catch (dispatchErr) {
      const preErrMsg = `PRE_DISPATCH_ERROR: ${dispatchErr?.message || 'Welcome email dispatch failed'}`;
      if (claimedLogId) {
        await prisma.emailLog
          .update({
            where: { id: claimedLogId },
            data: {
              templateKey,
              subject,
              htmlBody: wrappedHtml ? maskSensitiveLinks(wrappedHtml) : null,
              status: 'FAILED',
              provider: 'pre_dispatch',
              providerId: null,
              errorMessage: preErrMsg,
              sentAt: new Date(),
            },
          })
          .catch(() => { });
      }
      await handleUnconfiguredOrFailedEmail({
        to,
        subject,
        html: wrappedHtml || '',
        jobId,
        error: preErrMsg,
      }).catch(() => { });
      return {
        sent: false,
        preDispatchFailed: true,
        error: preErrMsg,
        emailLogId: claimedLogId,
        attachmentsCount: attachments.length,
        subject,
        html: wrappedHtml,
        warning: warningMessage,
      };
    }
  } finally {
    inFlightStageEmailKeys.delete(dedupeKey);
  }
}

export async function renderWelcomeEmailForService({
  serviceSlug,
  lead,
  user = null,
  templateOverride = null,
  attachments = null,
}) {
  const spec = WELCOME_SERVICE_SPECS[serviceSlug];
  if (!spec) {
    throw ApiError.badRequest(`No welcome email template approved for service: ${serviceSlug}`);
  }

  const tpl = templateOverride || (await getStageTemplate(spec.stageKey));
  const company = await getCompanyConfig();
  const frontendBase = getFrontendBaseUrl();

  const fullName = String(lead?.clientName || user?.name || 'Client').trim();
  const customerFirstName = fullName.split(/\s+/)[0] || 'Client';

  const rawAddress = String(lead?.propertyAddress || '').trim();
  const hasAddress = Boolean(rawAddress) && !/^(uk property|uk property enquiry|subject property|n\/a)$/i.test(rawAddress);
  const rawPostcode = String(lead?.postcode || '').trim();
  const validPostcode = rawPostcode && rawPostcode.toUpperCase() !== 'N/A' ? rawPostcode : '';
  const propertyAddress = hasAddress
    ? [rawAddress, validPostcode && !rawAddress.toUpperCase().includes(validPostcode.toUpperCase()) ? validPostcode : ''].filter(Boolean).join(', ')
    : validPostcode || 'your enquiry';

  const isActive = user?.status === 'ACTIVE';
  let activationUrl = '';
  if (!isActive && user?.id && user?.email) {
    const token = generateActivationToken(user);
    activationUrl = `${frontendBase}/activate?token=${encodeURIComponent(token)}`;
  }

  const loginUrl = `${frontendBase}/login?redirect=${encodeURIComponent('/customer/quotations')}`;
  const loadedAttachments =
    attachments !== null
      ? attachments
      : spec.attachmentSlug
        ? await loadServiceAttachmentsAsync(spec.attachmentSlug)
        : [];

  const missingAttachment = Boolean(spec.requiresAttachment && loadedAttachments.length === 0);
  const sampleReportSentence =
    spec.requiresAttachment && loadedAttachments.length > 0 ? spec.sampleSentence : '';

  const activationBlock = renderActivationBlockHtml({
    isActive,
    activationUrl,
    portalDescriptionHtml: spec.portalDescriptionHtml,
    hideButton: true,
  });
  const loginToBookButton = renderLoginToBookButtonHtml(loginUrl, {
    isActive,
    activationUrl,
    showActivateBelow: false,
  });

  const vars = {
    customerFirstName,
    customerName: fullName,
    propertyAddress,
    phoneMain: company.phoneMain || '0333 305 2777',
    activationBlock,
    sampleReportSentence,
    loginToBookButton,
  };

  const rawSubject = renderTemplateStrict(tpl.subject, vars).trim();
  const subject = /^\[WELCOME EMAIL\]/i.test(rawSubject) ? rawSubject : `[WELCOME EMAIL] ${rawSubject}`;
  let bodyHtml = renderTemplateStrict(tpl.bodyHtml, vars);
  bodyHtml = stripAttachmentMentionWhenEmpty(bodyHtml, loadedAttachments.length);

  const [signatureHtml, footerLogosHtml] = await Promise.all([
    renderSignatureBlockHtml(),
    Promise.resolve(renderWelcomeFooterLogosHtml()),
  ]);
  const fullHtml = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        ${renderWelcomeHeaderHtml('NJS Property Group')}
        <div style="padding:26px 28px;color:#1e293b;font-size:14px;line-height:1.65;">
          ${bodyHtml}
          ${signatureHtml}
          ${footerLogosHtml}
        </div>
      </div>
    `;

  return {
    spec,
    tpl,
    subject,
    bodyHtml,
    fullHtml,
    attachments: loadedAttachments,
    missingAttachment,
    isActive,
    activationUrl,
    loginUrl,
  };
}

/**
 * Stage 1: Service-specific Welcome Email (with Activation + Login to Book buttons & per-service sample report)
 */
export async function sendStage1WelcomeEmail({ lead, force = false, manualServiceSlug = null }) {
  if (!lead || !lead.clientEmail) return { skipped: true, reason: 'No recipient email' };
  if (lead.isHistorical && !force) return { skipped: true, reason: 'Historical import suppressed' };
  if (lead.isTestLead && !force) return { skipped: true, reason: 'LSD test lead suppressed' };
  if (!force && (await isUserInactiveByEmail(lead.clientEmail))) {
    return { skipped: true, reason: 'User is inactive/archived' };
  }

  const dedupeKey = force
    ? `STAGE_1_WELCOME:lead:${lead.id}:resend:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`
    : `STAGE_1_WELCOME:lead:${lead.id}`;

  let resolvedSlug = null;
  let serviceSlug = null;
  let activeSpec = null;

  try {
    resolvedSlug = manualServiceSlug || resolveWelcomeServiceSlug(lead.serviceType);
    serviceSlug = resolvedSlug;
    if (!manualServiceSlug && resolvedSlug) {
      const mapping = await getWelcomeServiceMapping();
      if (Object.prototype.hasOwnProperty.call(mapping, resolvedSlug)) {
        serviceSlug = mapping[resolvedSlug];
      }
    }

    if (!serviceSlug || !WELCOME_SERVICE_SPECS[serviceSlug]) {
      const serviceLabel = lead.serviceType || 'Unknown service';
      const blockedReason = `NO_APPROVED_TEMPLATE_FOR_SERVICE: Manual service/template review required for "${serviceLabel}" (Lead ${lead.reference || lead.id}).`;
      const logResult = await upsertFailedStageEmailLog({
        dedupeKey,
        leadId: lead.id || null,
        to: lead.clientEmail,
        templateKey: 'STAGE_1_WELCOME_UNMAPPED',
        provider: 'dispatch_blocked',
        subject: `Welcome Email Blocked — Manual Service Review Required (${serviceLabel})`,
        errorMessage: blockedReason,
      });

      if (!logResult.deduplicated) {
        await prisma.notification
          .create({
            data: {
              role: 'ADMIN',
              title: `Manual service/template review required: ${serviceLabel}`,
              desc: `Welcome email dispatch blocked (NO_APPROVED_TEMPLATE_FOR_SERVICE) for "${serviceLabel}" (Lead ${lead.reference || lead.id}). Lead preserved with needsReview=true; review service mapping or send a manual welcome email.`,
              type: 'enquiry',
              link: lead.reference ? `/admin/leads?highlight=${encodeURIComponent(lead.reference)}` : '/admin/leads',
            },
          })
          .catch(() => { });
      }

      return {
        sent: false,
        skipped: true,
        dispatchBlocked: true,
        reason: 'NO_APPROVED_TEMPLATE_FOR_SERVICE',
        service: serviceLabel,
        error: blockedReason,
        emailLogId: logResult.emailLogId,
        deduplicated: logResult.deduplicated,
      };
    }

    activeSpec = WELCOME_SERVICE_SPECS[serviceSlug];
    const tpl = await getStageTemplate(activeSpec.stageKey);
    if (!tpl.enabled && !force) {
      const disabledReason = `TEMPLATE_DISABLED: Stage 1 template ${activeSpec.stageKey} is disabled.`;
      const logResult = await upsertFailedStageEmailLog({
        dedupeKey,
        leadId: lead.id || null,
        to: lead.clientEmail,
        templateKey: activeSpec.stageKey,
        provider: 'dispatch_blocked',
        subject: tpl.subject || activeSpec.subject,
        errorMessage: disabledReason,
      });
      return {
        sent: false,
        skipped: true,
        dispatchBlocked: true,
        reason: 'Template disabled',
        error: disabledReason,
        emailLogId: logResult.emailLogId,
        deduplicated: logResult.deduplicated,
      };
    }

    const user = await ensureCustomerUser({
      email: lead.clientEmail,
      name: lead.clientName,
      phone: lead.clientPhone,
    }).catch(() => null);

    const rendered = await renderWelcomeEmailForService({
      serviceSlug,
      lead,
      user,
      templateOverride: tpl,
    });

    let warningMessage = null;
    if (rendered.missingAttachment) {
      warningMessage = `Sample report PDF missing for service "${serviceSlug}" — sent without attachment sentence.`;
      await prisma.notification
        .create({
          data: {
            role: 'ADMIN',
            title: `Missing sample report attachment (${serviceSlug})`,
            desc: `Welcome email for ${lead.reference || lead.clientEmail} was sent without a sample report because no PDF is uploaded for "${serviceSlug}".`,
            type: 'enquiry',
            link: '/admin/settings',
          },
        })
        .catch(() => { });
    }

    const dispatchResult = await dispatchCustomerStageEmail({
      to: lead.clientEmail,
      subject: rendered.subject,
      bodyHtml: rendered.bodyHtml,
      templateKey: activeSpec.stageKey,
      dedupeKey,
      leadId: lead.id,
      attachments: rendered.attachments,
      warningMessage,
      useClientWelcomeChrome: true,
      ...(lead.source === 'Local Surveyors Direct' && !lead.propertyAddress
        ? { replyTo: 'info@njspropertygroup.com' }
        : {}),
    });

    return {
      ...dispatchResult,
      missingAttachment: rendered.missingAttachment,
      serviceSlug,
    };
  } catch (prepErr) {
    const preErrMsg = `PRE_DISPATCH_ERROR: ${prepErr?.message || 'Welcome email preparation failed'}`;
    const fallbackTemplateKey = activeSpec?.stageKey || 'STAGE_1_WELCOME';
    const fallbackSubject = `Welcome Email Preparation Failed (${lead.serviceType || 'Enquiry'})`;
    const logResult = await upsertFailedStageEmailLog({
      dedupeKey,
      leadId: lead.id || null,
      to: lead.clientEmail,
      templateKey: fallbackTemplateKey,
      provider: 'pre_dispatch',
      subject: fallbackSubject,
      errorMessage: preErrMsg,
    });

    if (!logResult.deduplicated) {
      await handleUnconfiguredOrFailedEmail({
        to: lead.clientEmail,
        subject: fallbackSubject,
        html: '',
        error: preErrMsg,
      }).catch(() => { });
    }

    return {
      sent: false,
      preDispatchFailed: true,
      error: preErrMsg,
      emailLogId: logResult.emailLogId,
      deduplicated: logResult.deduplicated,
    };
  }
}

/**
 * Single unified renderer for Stage 2 Quote Issued Email AND SendQuoteModal Preview.
 * Guarantees Preview HTML === Sent Email HTML === EmailLog.htmlBody.
 */
export async function renderStage2QuoteEmail({
  quote = null,
  clientName = 'Client',
  propertyAddress = 'Subject Property',
  postcode = '',
  serviceType = 'RICS Home Survey',
  quoteLink = '',
  vatStatus = null,
  baseFee = null,
  discount = 0,
  vatAmount = null,
  totalAmount = null,
  isLsdSource = false,
  lsdEstimate = null,
  templateOverride = null,
} = {}) {
  const loadedCompany = await getCompanyConfig().catch(() => ({}));
  const company = {
    ...loadedCompany,
    ...(vatStatus ? { vatStatus } : {}),
  };
  const resolvedTotal =
    totalAmount !== null && totalAmount !== undefined
      ? Number(totalAmount)
      : quote?.totalAmount !== null && quote?.totalAmount !== undefined
        ? Number(quote.totalAmount)
        : 0;
  const resolvedBase =
    baseFee !== null && baseFee !== undefined
      ? Number(baseFee)
      : quote?.baseFee !== null && quote?.baseFee !== undefined
        ? Number(quote.baseFee)
        : null;
  const resolvedVat =
    vatAmount !== null && vatAmount !== undefined
      ? Number(vatAmount)
      : quote?.vatAmount !== null && quote?.vatAmount !== undefined
        ? Number(quote.vatAmount)
        : null;
  const resolvedDiscount = Number(discount || 0);
  const feeStr = `£${resolvedTotal.toFixed(2)}`;
  const vatLabel = company.vatStatus === 'REGISTERED' ? 'inc. 20% UK VAT' : 'VAT not applicable';
  const rawAddr = String(propertyAddress || '').trim();
  const isPlaceholderAddr = /^(uk property|uk property enquiry|subject property|n\/a)$/i.test(rawAddr);
  const rawPostcode = String(postcode || '').trim();
  const validPostcode = rawPostcode && rawPostcode.toUpperCase() !== 'N/A' ? rawPostcode : '';
  const safeAddress = !isPlaceholderAddr && rawAddr
    ? (validPostcode && !rawAddr.toUpperCase().includes(validPostcode.toUpperCase()) ? `${rawAddr}, ${validPostcode}` : rawAddr)
    : validPostcode || 'your property enquiry';
  const safeService = String(serviceType || 'RICS Home Survey')
    .replace(/\s*\(Matrimonial\/Tax\/Probate\)/gi, '')
    .replace(/\s*\((with\s+(?:RICS\s+)?Valuation)\)/gi, ' $1')
    .trim();
  const safeName = String(clientName || 'Client').trim();
  const safeLink = quoteLink || `${getFrontendBaseUrl()}/customer/my-quotations`;
  const companyPhone = company.telephoneDisplay || company.phoneMain || process.env.COMPANY_PHONE_DISPLAY || '';

  const tpl = templateOverride || (await getStageTemplate('STAGE_2_QUOTE_ISSUED'));
  const vars = {
    customerName: safeName,
    propertyAddress: safeAddress,
    service: safeService.toUpperCase(),
    fee: feeStr,
    link: safeLink,
  };

  const subject = renderTemplateStrict(tpl.subject, vars);

  const serviceLower = safeService.toLowerCase();
  const isAlreadyValuation = serviceLower.includes('valuation');
  const isUpsellExcludedService =
    serviceLower.includes('defect') ||
    serviceLower.includes('expert witness') ||
    serviceLower.includes('expert-witness') ||
    serviceLower.includes('expert_witness') ||
    serviceLower.includes('part 35') ||
    serviceLower.includes('cpr');
  const attachments = await loadServiceAttachmentsAsync(safeService).catch(() => []);
  const sampleAttachmentNote =
    attachments.length > 0
      ? `<p style="margin:0 0 14px;color:#334155;font-size:13px;line-height:1.6;">We have attached a sample report for your reference.</p>`
      : '';
  const combinedTotal = resolvedTotal + 120;
  const netDisplay =
    resolvedBase !== null
      ? `Net: £${Math.max(0, resolvedBase - resolvedDiscount).toFixed(2)}${resolvedVat !== null && company.vatStatus === 'REGISTERED' ? ` + VAT @ 20%: £${resolvedVat.toFixed(2)}` : ''}${resolvedDiscount > 0 ? ` (Discount: -£${resolvedDiscount.toFixed(2)})` : ''}`
      : escapeHtml(vatLabel);

  const lsdNote =
    isLsdSource && lsdEstimate
      ? `<p style="margin:8px 0 0;font-size:11px;color:#64748b;">Reference: Initial Local Surveyors Direct (LSD ESTIMATE) guide figure was ${escapeHtml(String(lsdEstimate))}.</p>`
      : '';

  const combinedUpsellHtml = !isAlreadyValuation && !isUpsellExcludedService
    ? `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin:16px 0;font-size:13px;color:#334155;">
        <strong>Need a formal Market Valuation too?</strong> We can provide a combined <strong>${escapeHtml(safeService)}</strong> and <strong>RICS Red Book Valuation</strong> for <strong>£${combinedTotal.toFixed(2)}</strong>.
      </div>
    `
    : '';

  const introHtml = renderTemplateStrict(tpl.bodyHtml, vars);

  const bodyHtml = `
    <div style="background:#0B1F4D;color:#ffffff;border-radius:14px;padding:22px 20px;text-align:center;margin-bottom:20px;">
      <div style="margin:0 0 8px;font-size:20px;line-height:1.35;font-weight:800;color:#ffffff;">
        <div style="margin:0;">Here is your official</div>
        <div style="margin:2px 0;">${escapeHtml(String(safeService || 'Home Survey').replace(/\b\w/g, (c) => c.toUpperCase()))}</div>
        <div style="margin:0;">Quotation</div>
      </div>
      <div style="font-size:12px;color:#e2e8f0;">
        Rated <strong>EXCELLENT</strong> on Trustpilot ⭐️⭐️⭐️⭐️⭐️
      </div>
    </div>

    <div style="margin:0 0 14px;color:#334155;font-size:14px;line-height:1.6;">
      ${introHtml}
    </div>

    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:11px 14px;margin:0 0 16px;font-size:13px;font-weight:700;color:#0B1F4D;">
      📍 ${escapeHtml(safeAddress)}
    </div>

    <div style="background:#ecfdf5;border:1.5px solid #a7f3d0;border-radius:14px;padding:18px 16px;text-align:center;margin:16px 0;">
      <div style="font-size:11px;font-weight:800;letter-spacing:0.06em;color:#065f46;text-transform:uppercase;">
        TOTAL FIXED QUOTATION FEE (${escapeHtml(vatLabel.toUpperCase())})
      </div>
      <div style="font-size:32px;font-weight:900;color:#047857;margin:6px 0 4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${feeStr}
      </div>
      <div style="font-size:12px;color:#065f46;font-weight:600;">
        ${netDisplay}
      </div>
      ${lsdNote}
    </div>

    ${combinedUpsellHtml}

    <div style="margin:18px 0;">
      <div style="font-size:11px;font-weight:800;letter-spacing:0.06em;color:#0B1F4D;text-transform:uppercase;margin-bottom:10px;">
        WHAT IS INCLUDED IN YOUR SURVEY SERVICE
      </div>
      <ul style="margin:0;padding-left:18px;color:#334155;font-size:13px;line-height:1.75;">
        ${getQuoteServiceInclusions(safeService).map((item) => `<li>${escapeHtml(item)}</li>`).join('\n        ')}
      </ul>
    </div>

    <p style="text-align:center;margin:22px 0;">
      <a href="${escapeHtml(safeLink)}" style="display:inline-block;background:#2563EB;color:#ffffff;padding:13px 26px;border-radius:10px;text-decoration:none;font-weight:800;font-size:14px;">
        Review &amp; Accept Your Quote
      </a>
    </p>

    ${sampleAttachmentNote}

    <div style="background:#0B1F4D;color:#ffffff;border-radius:12px;padding:14px 16px;text-align:center;margin-top:18px;">
      <div style="font-size:13px;font-weight:800;color:#fde68a;margin-bottom:4px;">Ready to book your survey date?</div>
      <div style="font-size:12px;color:#e2e8f0;line-height:1.5;">
        ${companyPhone ? `Call our survey coordinators directly on <strong>${escapeHtml(companyPhone)}</strong> or reply` : 'Reply'} to this email to confirm your preferred inspection date.
      </div>
    </div>
  `;

  const html = await wrapCustomerEmailHtml(bodyHtml, false);

  return {
    subject,
    bodyHtml,
    html,
    attachments,
    totalAmount: resolvedTotal,
    vatLabel,
  };
}

const QUOTE_SERVICE_INCLUSIONS = {
  'level-2': [
    'Comprehensive physical on-site inspection by an accredited RICS surveyor',
    'Detailed condition rating for all visible roof structures, walls, timbers, and joinery',
    'Damp and moisture profiling using calibrated digital Protimeters',
    'Color-coded Traffic-Light defect severity ratings (Condition 1, 2, and 3)',
    'High-resolution photographic schedule of all identified issues',
    'Professional surveyor commentary on maintenance risks & remediation advice',
    'Guidance on potential legal and building regulations questions for your conveyancer',
  ],
  'level-2-valuation': [
    'Comprehensive physical on-site inspection by an accredited RICS surveyor',
    'Detailed condition rating for all visible roof structures, walls, timbers, and joinery',
    'Damp and moisture profiling using calibrated digital Protimeters',
    'Color-coded Traffic-Light defect severity ratings (Condition 1, 2, and 3)',
    'Formal RICS Market Valuation and Insurance Reinstatement Cost figure',
    'High-resolution photographic schedule of all identified issues',
    'Guidance on potential legal and building regulations questions for your conveyancer',
  ],
  'level-3': [
    'Detailed, in-depth visual inspection of accessible structure, fabric, roof spaces, walls, and joinery',
    'Thorough analysis of construction materials, building defects, and structural or maintenance risks',
    'Damp and moisture profiling using calibrated digital Protimeters',
    'Clear defect severity ratings (Condition 1, 2, and 3) with high-resolution photographic evidence',
    'Practical repair, maintenance, and further-investigation recommendations',
    'Guidance on potential legal, boundary, and building regulations matters for your conveyancer',
  ],
  'level-3-valuation': [
    'Detailed, in-depth visual inspection of accessible structure, fabric, roof spaces, walls, and joinery',
    'Thorough analysis of construction materials, building defects, and structural or maintenance risks',
    'Damp and moisture profiling using calibrated digital Protimeters',
    'Clear defect severity ratings (Condition 1, 2, and 3) with high-resolution photographic evidence',
    'Formal RICS Market Valuation and Insurance Reinstatement Cost figure',
    'Guidance on potential legal, boundary, and building regulations matters for your conveyancer',
  ],
  valuation: [
    'Independent RICS Red Book compliant Market Valuation prepared by a RICS Registered Valuer',
    'Physical visual inspection of readily accessible areas and property measurement assessment',
    'Comparable market evidence and local market analysis supporting the valuation figure',
    'Formal written valuation report prepared in accordance with RICS Standard Valuation Terms',
  ],
  damp: [
    'Targeted visual and non-intrusive inspection of reported damp, condensation, mould, or timber concerns',
    'Moisture profiling and digital Protimeter readings across affected walls, floors, and accessible timbers',
    'Identification of likely moisture mechanisms (rising damp, penetrating damp, condensation, or leaks)',
    'Photographic schedule and clear recommendations for remedial works, monitoring, or specialist follow-up',
  ],
  defect: [
    'Visual, non-intrusive inspection limited to readily accessible areas (no opening up or destructive testing)',
    'Focused assessment of the specific observable building defects identified at the time of inspection',
    'High-resolution photographic schedule and commentary on the nature and apparent significance of defects',
    'Practical recommendations for repair, maintenance, or further specialist investigation',
  ],
  snagging: [
    'Visual, non-intrusive inspection of readily accessible internal and external areas of the new-build property',
    'Identification of observable workmanship defects, unfinished items, cosmetic snags, and fitting issues',
    'High-resolution photographic snagging schedule detailing each item and its location',
    'Clear, actionable snagging list to share with your developer or builder prior to completion/handover',
  ],
  'expert-witness': [
    'Independent, impartial expert opinion prepared to assist the Court under CPR Part 35 and Practice Direction 35',
    'Non-destructive visual inspection limited to safe access and the agreed scope of instruction',
    'Structured CPR Part 35 compliant Expert Witness Report addressing the agreed issues',
    'Availability to respond to proportionate written clarification questions under CPR 35.6 where instructed',
  ],
};

function getQuoteServiceInclusions(serviceName = '') {
  const slug = resolveWelcomeServiceSlug(serviceName);
  return QUOTE_SERVICE_INCLUSIONS[slug] || QUOTE_SERVICE_INCLUSIONS['level-2'];
}

/**
 * Stage 2: Quote Issued (Customer ONLY, stored fee + secure portal link)
 */
export async function sendStage2QuoteIssuedEmail({
  quote,
  to,
  clientName,
  propertyAddress,
  postcode = '',
  serviceType,
  quoteLink,
  discount = 0,
  isExplicitResend = false,
  isLsdSource = false,
  lsdEstimate = null,
}) {
  if (!to || !quote) return { skipped: true, reason: 'Missing quote or recipient' };
  if (quote.isHistorical && !isExplicitResend) return { skipped: true, reason: 'Historical import suppressed' };
  if (!isExplicitResend && (await isUserInactiveByEmail(to))) {
    return { skipped: true, reason: 'User is inactive/archived' };
  }

  const rendered = await renderStage2QuoteEmail({
    quote,
    clientName: clientName || 'Client',
    propertyAddress: propertyAddress || '',
    postcode,
    serviceType: serviceType || 'RICS Home Survey',
    quoteLink,
    discount,
    isLsdSource,
    lsdEstimate,
  });

  const dedupeKey = isExplicitResend
    ? `STAGE_2_QUOTE_ISSUED:quote:${quote.id}:resend:${Date.now()}`
    : `STAGE_2_QUOTE_ISSUED:quote:${quote.id}`;

  return dispatchCustomerStageEmail({
    to,
    subject: rendered.subject,
    bodyHtml: rendered.bodyHtml,
    templateKey: 'STAGE_2_QUOTE_ISSUED',
    dedupeKey,
    jobId: quote.jobId || null,
    leadId: quote.leadId || null,
    attachments: rendered.attachments,
  });
}
