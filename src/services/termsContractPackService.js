import { prisma } from '../config/db.js';

export const CONTRACT_PACK_SECTION_TYPES = [
  'ORDER_FORM',
  'VALUATION_SCHEDULE',
  'CONFIRMATIONS',
  'EARLY_START_REQUEST',
  'ACCEPTANCE',
  'PAYMENT',
  'CANCELLATION_FORM',
  'TERMS_CLAUSES',
  'COMPLAINTS_CHP',
  'PRIVACY_NOTICE',
  'INTERNAL_REVIEW_CHECKLIST',
];

export const VALUATION_PACK_TEMPLATE_IDS = new Set([
  'level_2_and_valuation_07',
  'level_3_with_valuation',
  'level_2_with_valuation',
  'rics_standard_valuation',
]);

export const OWNER_APPROVAL_CHECKLIST_ITEMS = [
  { key: 'professional_approval', label: 'Professional approval' },
  { key: 'named_professionals', label: 'Named professionals' },
  { key: 'instruction_approval', label: 'Instruction approval' },
  { key: 'legal_review', label: 'Legal review' },
  { key: 'business_particulars_and_insurance', label: 'Business particulars and insurance' },
  { key: 'complaints', label: 'Complaints' },
  { key: 'privacy', label: 'Privacy' },
  { key: 'final_issue', label: 'Final issue' },
];

export const VALUATION_SCHEDULE_FIELDS = [
  { key: 'jobReference', label: 'Job reference' },
  { key: 'propertyExtent', label: 'Property extent' },
  { key: 'intendedUsers', label: 'Intended users' },
  { key: 'purpose', label: 'Valuation purpose' },
  { key: 'basisCurrency', label: 'Basis of value & currency' },
  { key: 'tenure', label: 'Tenure' },
  { key: 'leaseTerms', label: 'Lease terms (or N/A if freehold)' },
  { key: 'specialAssumptions', label: 'Special assumptions (or none)' },
  { key: 'restrictions', label: 'Restrictions & limitations (or none)' },
  { key: 'conflictsAndReferrals', label: 'Conflicts & referrals disclosure (or none)' },
];

export const REQUIRED_CONFIRMATIONS = [
  'I have read and accept this Order, the service description and terms, including the scope, exclusions and reliance arrangements.',
  'I have supplied accurate information and have authority to instruct and arrange access. All named clients accept, personally or through an authorised representative.',
  'I have received the privacy notice. This acknowledgement is not marketing consent.',
];

/**
 * Strips INTERNAL_REVIEW_CHECKLIST and any internal "Review required before client issue"
 * / "Review checklist before client issue" notes from customer-facing text.
 */
export function stripInternalReviewContent(text = '') {
  const raw = String(text || '');
  if (!raw) return '';

  // Remove everything from "Review checklist before client issue" onwards
  const checklistIdx = raw.search(/Review checklist before client issue/i);
  let cleaned = checklistIdx >= 0 ? raw.slice(0, checklistIdx) : raw;

  // Remove any standalone "Review required before client issue..." paragraphs/sentences
  cleaned = cleaned
    .split(/\r?\n/)
    .filter((line) => !/Review required before client issue/i.test(line) && !/Review checklist before client issue/i.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

/**
 * Parses a contract pack text into typed sections, preserving original wording verbatim.
 */
export function parseContractPackSections(contentText = '', templateId = '') {
  const raw = String(contentText || '');
  if (!raw.trim()) return {};

  const lines = raw.split(/\r?\n/);
  const markers = [
    { key: 'ORDER_FORM', re: /^(SURVEY ORDER FORM|ORDER FORM)\b/i },
    { key: 'VALUATION_SCHEDULE', re: /^VALUATION SCHEDULE\b/i },
    { key: 'CONFIRMATIONS', re: /^(YOU CONFIRM THAT|CONFIRMATIONS)\b/i },
    { key: 'EARLY_START_REQUEST', re: /^OPTIONAL EARLY START REQUEST\b/i },
    { key: 'ACCEPTANCE', re: /^(Client acceptance|ACCEPTANCE|YOU HAVE READ AND UNDERSTOOD THIS ORDER)\b/i },
    { key: 'PAYMENT', re: /^(PAYMENT|UPON SIGNING DOCUMENT, PAYMENT)\b/i },
    { key: 'CANCELLATION_FORM', re: /^(OPTIONAL CANCELLATION FORM|SUBJECT:\s*SURVEY CANCELLATION NOTICE)\b/i },
    {
      key: 'TERMS_CLAUSES',
      re: /^(NJS PROPERTY GROUP LTD(?:\s+STANDARD)?\s+TERMS OF ENGAGEMENT|NJS PROPERTY GROUP LTD\s*-\s*TERMS AND CONDITIONS|RICS STANDARD VALUATION TERMS AND CONDITIONS|1\s+Our agreement|TERMS AND CONDITIONS)\b/i,
    },
    { key: 'COMPLAINTS_CHP', re: /^(Complaints|COMPLAINTS HANDLING|Complaints handling)\b/i },
    { key: 'PRIVACY_NOTICE', re: /^(PRIVACY AND CLIENT INFORMATION|PRIVACY NOTICE|Data protection and privacy)\b/i },
    { key: 'INTERNAL_REVIEW_CHECKLIST', re: /^Review checklist before client issue\b/i },
  ];

  const sections = {};
  let currentKey = 'ORDER_FORM';
  let buffer = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const matched = markers.find((m) => m.re.test(trimmed));
    if (matched && matched.key !== currentKey) {
      if (buffer.length > 0) {
        sections[currentKey] = [sections[currentKey], buffer.join('\n').trim()].filter(Boolean).join('\n\n');
      }
      currentKey = matched.key;
      buffer = [line];
    } else {
      buffer.push(line);
    }
  }
  if (buffer.length > 0) {
    sections[currentKey] = [sections[currentKey], buffer.join('\n').trim()].filter(Boolean).join('\n\n');
  }

  // Extract inline "Review required before client issue" sentences into INTERNAL_REVIEW_CHECKLIST
  const reviewLines = lines.filter((l) => /Review required before client issue/i.test(l));
  if (reviewLines.length > 0 && !sections.INTERNAL_REVIEW_CHECKLIST) {
    sections.INTERNAL_REVIEW_CHECKLIST = reviewLines.join('\n').trim();
  }

  return sections;
}

/**
 * Returns customer-safe sections (never includes INTERNAL_REVIEW_CHECKLIST).
 */
export function getCustomerSafeSections(sectionsJson) {
  if (!sectionsJson || typeof sectionsJson !== 'object') return {};
  const safe = {};
  for (const [k, v] of Object.entries(sectionsJson)) {
    if (k === 'INTERNAL_REVIEW_CHECKLIST') continue;
    safe[k] = stripInternalReviewContent(String(v || ''));
  }
  return safe;
}

export function buildDefaultApprovalChecklist() {
  return OWNER_APPROVAL_CHECKLIST_ITEMS.map((item) => ({
    key: item.key,
    label: item.label,
    checked: false,
    checkedById: null,
    checkedByName: null,
    checkedAt: null,
  }));
}

export function validateApprovalChecklistComplete(checklist) {
  if (!Array.isArray(checklist) || checklist.length === 0) {
    return { complete: false, missing: OWNER_APPROVAL_CHECKLIST_ITEMS.map((i) => i.label) };
  }
  const byKey = new Map(checklist.map((item) => [item.key, item]));
  const missing = [];
  for (const reqItem of OWNER_APPROVAL_CHECKLIST_ITEMS) {
    const entry = byKey.get(reqItem.key);
    if (!entry || !entry.checked || !String(entry.checkedByName || '').trim() || !entry.checkedAt) {
      missing.push(reqItem.label);
    }
  }
  return { complete: missing.length === 0, missing };
}

/**
 * Checks required valuation schedule fields on a job; no implied defaults for blanks.
 */
export function getMissingValuationScheduleFields(job) {
  const schedule = job?.valuationScheduleJson && typeof job.valuationScheduleJson === 'object'
    ? job.valuationScheduleJson
    : {};
  const missing = [];
  for (const f of VALUATION_SCHEDULE_FIELDS) {
    const val = schedule[f.key];
    if (val === undefined || val === null || String(val).trim() === '') {
      missing.push(f);
    }
  }
  return missing;
}

/**
 * Verifies an explicitly assigned, verified RICS Registered Valuer exists for valuation packs.
 * Never defaults to the principal's name unless explicitly selected on job.valuerId / surveyorId.
 */
export async function validateVerifiedValuerForPack(job) {
  const targetUserId = job?.valuerId || job?.surveyorId || null;
  if (!targetUserId) {
    return {
      valid: false,
      reason: 'A verified RICS Registered Valuer must be explicitly assigned before sending a valuation contract pack.',
      valuer: null,
    };
  }

  const valuer = await prisma.user.findUnique({
    where: { id: Number(targetUserId) },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      surveyorProfile: {
        select: {
          accreditation: true,
          ricsNumber: true,
          isVerifiedValuer: true,
          valuerRegistrationNumber: true,
        },
      },
    },
  });

  if (!valuer || !valuer.surveyorProfile?.isVerifiedValuer || !String(valuer.surveyorProfile?.valuerRegistrationNumber || '').trim()) {
    return {
      valid: false,
      reason: 'Assigned professional is not a verified RICS Registered Valuer (isVerifiedValuer and valuerRegistrationNumber required).',
      valuer: null,
    };
  }

  return { valid: true, reason: null, valuer };
}

/**
 * Checks whether scheduling an inspection date falls inside the 14-day consumer cooling-off period
 * without an explicit early-start request.
 */
export function checkCoolingOffWarning({ term, quote, inspectionDate }) {
  if (!inspectionDate) return { warningRequired: false };
  const inspDt = new Date(inspectionDate);
  if (isNaN(inspDt.getTime())) return { warningRequired: false };

  if (term?.earlyStartRequested) {
    return { warningRequired: false };
  }

  const acceptanceDate = term?.signedAt || quote?.acceptedAt || term?.createdAt;
  if (!acceptanceDate) return { warningRequired: false };
  const accDt = new Date(acceptanceDate);
  if (isNaN(accDt.getTime())) return { warningRequired: false };

  const earliestStartDate = new Date(accDt.getTime() + 14 * 24 * 60 * 60 * 1000);
  if (inspDt < earliestStartDate) {
    const earliestStr = earliestStartDate.toISOString().slice(0, 10);
    return {
      warningRequired: true,
      earliestStartDate: earliestStr,
      message: `Work must not start before ${earliestStr} unless the client requested early start.`,
    };
  }
  return { warningRequired: false };
}

export function buildCancellationFormPayload({ term, job, company }) {
  return {
    recipientName: company?.legalName || 'NJS Property Group Ltd',
    recipientAddress: company?.registeredOfficeAddress || 'The Belmont, Belmont Road, Uxbridge, UB8 1HE',
    recipientEmail: company?.email || 'info@njspropertygroup.com',
    service: job?.serviceType || term?.documentTitle || 'Survey & Valuation',
    orderedDate: (term?.signedAt || term?.createdAt || new Date()).toISOString().slice(0, 10),
    clientName: term?.clientName || job?.clientName || '',
    propertyAddress: job?.propertyAddress || '',
    orderReference: term?.reference || job?.reference || '',
    noticeText:
      `To ${company?.legalName || 'NJS Property Group Ltd'}, ${company?.registeredOfficeAddress || 'The Belmont, Belmont Road, Uxbridge, UB8 1HE'}; ${company?.email || 'info@njspropertygroup.com'}.\n` +
      `I/We hereby give notice that I/We cancel my/our contract for ${job?.serviceType || 'the survey service'}, ordered on ${(term?.signedAt || term?.createdAt || new Date()).toISOString().slice(0, 10)}.\n` +
      `Client name(s): ${term?.clientName || job?.clientName || ''}\n` +
      `Address: ${job?.propertyAddress || ''}\n` +
      `Order reference: ${term?.reference || job?.reference || ''}\n` +
      `Date: ${new Date().toISOString().slice(0, 10)}\n`,
  };
}
