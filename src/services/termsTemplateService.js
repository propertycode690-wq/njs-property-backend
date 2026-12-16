import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import PDFDocument from 'pdfkit';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import {
  STORAGE_ROOT,
  buildDocumentDownloadUrl,
  ensureDir,
  toRelativeStoragePath,
} from '../utils/fileStorage.js';
import {
  stripInternalReviewContent,
  parseContractPackSections,
} from './termsContractPackService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATES_DIR = path.resolve(__dirname, '../templates/terms');

export const TERMS_TEMPLATE_CATALOG = [
  {
    templateId: 'level_2_and_3_2026',
    version: '2026-12',
    effectiveFrom: '2026-12-10',
    title: 'RICS Level 2 & Level 3 Survey Terms of Engagement (2026)',
    sourceDoc: 'level 2 and 3 - 2026.docx',
    file: 'level_2_and_3_2026.md',
  },
  {
    templateId: 'snagging_terms',
    version: '2026-12',
    effectiveFrom: '2026-12-10',
    title: 'Snagging Inspection Terms and Conditions',
    sourceDoc: 'SNAGGING TERMS AND CONDITIONS.docx',
    file: 'snagging_terms.md',
  },
  {
    templateId: 'terms_l2_l3_nov_2024',
    version: '2024-11',
    effectiveFrom: '2024-11-01',
    archived: true,
    title: 'RICS Level 2 / Level 3 Survey Terms of Engagement (Archived)',
    sourceDoc: 'TERMS OF ENGAGEMENT - L2_ L3 - NOV 2024.docx',
    file: 'terms_l2_l3_nov_2024.md',
  },
  {
    templateId: 'level_2_with_valuation',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'RICS Level 2 Home Survey with Valuation Terms of Engagement',
    sourceDoc: 'NJS_Level_2_With_Valuation_Terms.docx',
    file: 'level_2_with_valuation.md',
  },
  {
    templateId: 'level_2_and_valuation_07',
    version: '2026-11-10',
    effectiveFrom: '2026-11-10',
    title: 'RICS Level 2 and Valuation Terms (07)',
    sourceDoc: '07_Level_2_and_Valuation.docx',
    file: 'level_2_and_valuation_07.md',
  },
  {
    templateId: 'level_3_with_valuation',
    version: '2026-11-13',
    effectiveFrom: '2026-11-13',
    title: 'RICS Level 3 Building Survey with Valuation Terms of Engagement',
    sourceDoc: 'NJS_Level_3_With_Valuation_Terms.docx',
    file: 'level_3_with_valuation.md',
  },
  {
    templateId: 'rics_standard_valuation',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'RICS Standard Valuation Terms and Conditions',
    sourceDoc: 'RICS Standard Valuation Terms and Conditions.docx',
    file: 'rics_standard_valuation.md',
  },
  {
    templateId: 'damp_and_timber',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'Damp and Timber Survey Terms and Conditions',
    sourceDoc: 'Damp And Timber Survey T_Cs (1).docx',
    file: 'damp_and_timber.md',
  },
  {
    templateId: 'defect_report',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'Specific Defect Report Terms of Engagement',
    sourceDoc: 'Specific Defect Report Terms',
    file: 'defect_report.md',
  },
  {
    templateId: 'cpr_part_35_expert_witness',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'CPR Part 35 Expert Witness Mandate & Terms',
    sourceDoc: 'NJS_CPR_Part_35_Expert_Witness_Mandate.docx',
    file: 'cpr_part_35_expert_witness.md',
  },
  {
    templateId: 'survey_terms_google_docs',
    version: '2026-11',
    effectiveFrom: '2026-11-01',
    title: 'Survey Terms of Engagement (Google Docs)',
    sourceDoc: 'Survey Terms Of Engagement - Google Docs.html',
    file: 'terms_l2_l3_nov_2024.md',
  },
];

export const SERVICE_GROUPS = [
  { key: 'LEVEL_2_AND_3', label: 'Level 2 & Level 3 Home Surveys' },
  { key: 'LEVEL_2_VALUATION', label: 'Level 2 Home Survey with Valuation' },
  { key: 'LEVEL_3_VALUATION', label: 'Level 3 Building Survey with Valuation' },
  { key: 'VALUATION', label: 'RICS Standard / Red Book Valuation' },
  { key: 'DAMP_TIMBER', label: 'Damp & Timber Survey' },
  { key: 'SNAGGING', label: 'Snagging Inspection' },
  { key: 'DEFECT_SNAGGING', label: 'Specific Defect Report' },
  { key: 'EXPERT_WITNESS', label: 'CPR Part 35 Expert Witness' },
];

export const PROPOSED_SERVICE_MAPPING = {
  LEVEL_2_AND_3: 'level_2_and_3_2026',
  LEVEL_2_VALUATION: 'level_2_with_valuation',
  LEVEL_3_VALUATION: 'level_3_with_valuation',
  VALUATION: 'rics_standard_valuation',
  DAMP_TIMBER: 'damp_and_timber',
  SNAGGING: 'snagging_terms',
  DEFECT_SNAGGING: 'defect_report',
  EXPERT_WITNESS: 'cpr_part_35_expert_witness',
};

export function classifyServiceGroup(serviceType = '') {
  const lower = String(serviceType || '').toLowerCase();
  if (lower.includes('expert') || lower.includes('part 35') || lower.includes('cpr')) {
    return 'EXPERT_WITNESS';
  }
  if (lower.includes('damp') || lower.includes('timber')) {
    return 'DAMP_TIMBER';
  }
  if (lower.includes('snagging') || lower.includes('snag')) {
    return 'SNAGGING';
  }
  if (lower.includes('defect')) {
    return 'DEFECT_SNAGGING';
  }
  if (lower.includes('level 3') || lower.includes('building survey')) {
    return lower.includes('valuation') ? 'LEVEL_3_VALUATION' : 'LEVEL_2_AND_3';
  }
  if (lower.includes('level 2') || lower.includes('homebuyer')) {
    return lower.includes('valuation') ? 'LEVEL_2_VALUATION' : 'LEVEL_2_AND_3';
  }
  if (lower.includes('valuation') || lower.includes('red book')) {
    return 'VALUATION';
  }
  return 'LEVEL_2_AND_3';
}

export async function getTermsConfig() {
  let serviceMapping = { ...PROPOSED_SERVICE_MAPPING };
  let templateVersions = {};
  try {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: ['terms_service_mapping', 'terms_template_versions'] } },
    });
    for (const r of rows) {
      if (r.key === 'terms_service_mapping' && r.value) {
        serviceMapping = { ...serviceMapping, ...JSON.parse(r.value) };
      }
      if (r.key === 'terms_template_versions' && r.value) {
        templateVersions = JSON.parse(r.value);
      }
    }
  } catch {
    // Fall back to proposed defaults if settings not yet seeded
  }
  return { serviceMapping, templateVersions };
}

export async function updateTermsConfig({ serviceMapping, templateVersions, userId = null, ipAddress = null }) {
  const ops = [];
  if (serviceMapping && typeof serviceMapping === 'object') {
    ops.push(
      prisma.systemSetting.upsert({
        where: { key: 'terms_service_mapping' },
        update: { value: JSON.stringify(serviceMapping) },
        create: { key: 'terms_service_mapping', value: JSON.stringify(serviceMapping), category: 'TERMS' },
      })
    );
  }
  if (templateVersions && typeof templateVersions === 'object') {
    ops.push(
      prisma.systemSetting.upsert({
        where: { key: 'terms_template_versions' },
        update: { value: JSON.stringify(templateVersions) },
        create: { key: 'terms_template_versions', value: JSON.stringify(templateVersions), category: 'TERMS' },
      })
    );
  }
  if (ops.length > 0) {
    await Promise.all(ops);
    await prisma.auditLog.create({
      data: {
        userId,
        action: 'TERMS_CONFIG_UPDATED',
        details: JSON.stringify({ serviceMapping, templateVersions }),
        ipAddress,
      },
    }).catch(() => { });
  }
  return getTermsConfig();
}

export const resolveTermsTemplate = (
  serviceType = '',
  explicitTemplateId = null,
  serviceMapping = PROPOSED_SERVICE_MAPPING,
  templateVersions = {}
) => {
  let base = null;
  if (explicitTemplateId) {
    base = TERMS_TEMPLATE_CATALOG.find((t) => t.templateId === explicitTemplateId);
  }
  if (!base) {
    const group = classifyServiceGroup(serviceType);
    const mappedId = serviceMapping[group] || PROPOSED_SERVICE_MAPPING[group];
    base = TERMS_TEMPLATE_CATALOG.find((t) => t.templateId === mappedId) || TERMS_TEMPLATE_CATALOG[0];
  }
  const verOverride = templateVersions[base.templateId];
  return {
    ...base,
    version: verOverride?.templateVersion || base.version,
    effectiveFrom: verOverride?.effectiveFrom || base.effectiveFrom,
  };
};

export function getMissingFieldsForTemplate(rawBody = '', company = {}) {
  const missingFields = [];
  if (company.vatStatus === 'REGISTERED') {
    if (!company.vatNumber) {
      missingFields.push('vat_number (required when VAT status is REGISTERED)');
    }
  } else if (company.vatStatus !== 'NOT_REGISTERED') {
    missingFields.push('vat_status (confirm in Admin Settings)');
  }
  if (String(rawBody).includes('[Confirm firm RICS registration number]') && !company.ricsFirmNumber) {
    missingFields.push('rics_firm_number (required by this template)');
  }
  return missingFields;
}

export const renderTermsFromTemplate = async ({
  serviceType = '',
  templateId = null,
  job = {},
  quote = null,
  surveyorName = null,
  customerSupplied = {},
  strict = false,
  preferApproved = false,
} = {}) => {
  const [{ serviceMapping, templateVersions }, company] = await Promise.all([
    getTermsConfig(),
    getCompanyConfig(),
  ]);

  const tmpl = resolveTermsTemplate(
    serviceType || job?.serviceType,
    templateId,
    serviceMapping,
    templateVersions
  );

  // Prefer DB-imported template version when available
  let dbVersion = null;
  try {
    if (preferApproved) {
      dbVersion = await prisma.termsTemplateVersion.findFirst({
        where: { templateId: tmpl.templateId, status: 'APPROVED' },
        orderBy: { versionNumber: 'desc' },
      });
    }
    if (!dbVersion) {
      dbVersion = await prisma.termsTemplateVersion.findFirst({
        where: { templateId: tmpl.templateId },
        orderBy: { versionNumber: 'desc' },
      });
    }
  } catch {
    dbVersion = null;
  }

  const filePath = path.join(TEMPLATES_DIR, tmpl.file);
  const rawLoaded = dbVersion?.contentText || (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '');
  const rawBody = stripInternalReviewContent(rawLoaded);

  const missingFields = getMissingFieldsForTemplate(rawBody, company);

  let vatText = 'VAT status not confirmed';
  if (company.vatStatus === 'REGISTERED') {
    vatText = 'VAT at 20% included';
  } else if (company.vatStatus === 'NOT_REGISTERED') {
    vatText = 'VAT: not registered';
  }

  const clientName = (customerSupplied.clientName || job?.clientName || 'Client').trim();
  const secondClientName = (customerSupplied.secondCustomerName || 'None').trim();
  const clientEmail = (job?.clientEmail || '').trim();
  const clientPhone = (customerSupplied.customerPhone || job?.clientPhone || 'To be confirmed at signing').trim();
  const propertyAddress =
    [job?.propertyAddress, job?.postcode].filter(Boolean).join(', ') || 'Subject Property';
  const correspondenceAddress = (customerSupplied.correspondenceAddress || propertyAddress).trim();
  const jobRef = job?.reference || 'NJS-PENDING';
  const resolvedService = serviceType || job?.serviceType || tmpl.title;
  const resolvedSurveyor = surveyorName || job?.surveyor?.name || 'Assigned Chartered Surveyor';
  const totalAmount = quote?.totalAmount ?? job?.quotes?.[0]?.totalAmount ?? null;
  const feeNumericStr =
    totalAmount !== null && totalAmount !== undefined
      ? Number(totalAmount).toFixed(2)
      : 'As per issued quotation';
  const feeDisplay =
    totalAmount !== null && totalAmount !== undefined
      ? `£${Number(totalAmount).toFixed(2)}`
      : 'As per issued quotation';
  const hasAmount = totalAmount !== null && totalAmount !== undefined && !Number.isNaN(Number(totalAmount));
  const totalNum = hasAmount ? Number(totalAmount) : null;
  const vatNum = hasAmount
    ? quote?.vatAmount !== null && quote?.vatAmount !== undefined
      ? Number(quote.vatAmount)
      : company.vatStatus === 'REGISTERED'
        ? Number((totalNum - totalNum / 1.2).toFixed(2))
        : 0
    : null;
  const netNum = hasAmount
    ? quote?.baseFee !== null && quote?.baseFee !== undefined
      ? Number(quote.baseFee)
      : Number((totalNum - vatNum).toFixed(2))
    : null;
  const netFeeDisplay = netNum !== null ? `£${netNum.toFixed(2)}` : 'As per issued quotation';
  const vatFeeDisplay = vatNum !== null ? `£${vatNum.toFixed(2)}` : 'As per issued quotation';
  const agentSummary =
    [job?.estateAgentName, job?.estateAgentPhone, job?.estateAgentEmail].filter(Boolean).join(', ') ||
    customerSupplied.vendorAgentDetails ||
    '';
  const keyholderSummary = [job?.keyholderName, job?.keyholderPhone, job?.keyholderEmail].filter(Boolean).join(', ');
  const vendorSummary = [job?.vendorName, job?.vendorPhone].filter(Boolean).join(', ');
  const accessDetails =
    [
      agentSummary ? `Agent: ${agentSummary}` : null,
      keyholderSummary ? `Keyholder: ${keyholderSummary}` : null,
      vendorSummary ? `Vendor: ${vendorSummary}` : null,
      job?.accessArrangement,
      job?.accessInstructions,
      job?.keyCollectionDetails,
      job?.clientAccessNote,
    ]
      .filter(Boolean)
      .join(' — ') || 'To be confirmed with agent/vendor';
  const rawPrice = job?.purchasePrice
    ? Number(job.purchasePrice).toLocaleString('en-GB')
    : customerSupplied.purchasePrice
      ? String(customerSupplied.purchasePrice).replace(/^£/, '').trim()
      : '';
  const purchasePrice = rawPrice || 'Not disclosed';
  const resolvedPropertyLink = job?.propertyLink || customerSupplied.propertyLink || 'N/A';
  const resolvedConcerns =
    customerSupplied.clientConcerns ||
    customerSupplied.specificConcerns ||
    'Residential property inspection / valuation';
  const inspectionDate = job?.scheduledDate
    ? new Date(job.scheduledDate).toLocaleDateString('en-GB')
    : 'to be agreed';
  const reportDate = job?.reportTargetDate
    ? new Date(job.reportTargetDate).toLocaleDateString('en-GB')
    : 'Within 5 working days of inspection';
  const currentDateStr = new Date().toLocaleDateString('en-GB');

  // 1. Replace SurveyBooker [[t|...]] merge fields
  let body = rawBody
    .replace(/\[\[t\|[^\]]*id:customer_name[^\]]*\]\]/gi, clientName)
    .replace(/\[\[t\|[^\]]*id:second_customer_name[^\]]*\]\]/gi, secondClientName)
    .replace(/\[\[t\|[^\]]*id:correspondence_address[^\]]*\]\]/gi, correspondenceAddress)
    .replace(/\[\[t\|[^\]]*id:customer_number[^\]]*\]\]/gi, clientPhone)
    .replace(/\[\[t\|[^\]]*id:customer_email[^\]]*\]\]/gi, clientEmail)
    .replace(/\[\[t\|[^\]]*id:property_address[^\]]*\]\]/gi, propertyAddress)
    .replace(/\[\[t\|[^\]]*id:purchase_price[^\]]*\]\]/gi, purchasePrice)
    .replace(/\[\[t\|[^\]]*id:property_link[^\]]*\]\]/gi, resolvedPropertyLink)
    .replace(/\[\[t\|[^\]]*id:access_details[^\]]*\]\]/gi, accessDetails)
    .replace(/\[\[t\|[^\]]*id:survey_purpose[^\]]*\]\]/gi, resolvedConcerns)
    .replace(/\[\[t\|[^\]]*id:survey_type[^\]]*\]\]/gi, resolvedService)
    .replace(/\[\[t\|[^\]]*id:total_quote[^\]]*\]\]/gi, feeNumericStr)
    .replace(/\[\[s\|1\|[^\]]*\]\]/gi, customerSupplied.signatureText || 'Electronic acceptance (signed by Client)')
    .replace(
      /\[\[s\|2\|[^\]]*\]\]/gi,
      secondClientName && secondClientName !== 'None'
        ? 'Electronic acceptance (signed by Additional Client)'
        : 'N/A'
    )
    .replace(/\[\[d\|1\|[^\]]*\]\]/gi, currentDateStr)
    .replace(
      /\[\[d\|2\|[^\]]*\]\]/gi,
      secondClientName && secondClientName !== 'None' ? currentDateStr : 'N/A'
    );

  // Check for any unmapped [[t|...]] merge tags
  const unmappedSb = body.match(/\[\[t\|[^\]]+\]\]/gi);
  if (unmappedSb) {
    for (const tag of [...new Set(unmappedSb)]) {
      missingFields.push(`Unmapped merge tag: ${tag}`);
    }
  }

  // 2. Replace context-labeled [Complete here] fields before generic bracket fallback
  const labeledCompleteReplacements = [
    [/(Full Name\s+)\[Complete here\](\s+)\[Complete here\]/gi, `$1${clientName}$2${secondClientName}`],
    [/(Full Name\s+)\[Complete here\]/gi, `$1${clientName}`],
    [/(\bAddress\s+)\[Complete here\]/gi, `$1${correspondenceAddress}`],
    [/(Telephone\s+)\[Complete here\]/gi, `$1${clientPhone}`],
    [/(Email\s+)\[Complete here\]/gi, `$1${clientEmail || 'N/A'}`],
    [/(Address of the property to be surveyed:\s+)\[Complete here\]/gi, `$1${propertyAddress}`],
    [/(Purchase price\s+)£\[Complete here\]/gi, `$1£${purchasePrice}`],
    [/(Rightmove\/ zoopla\/ property details link\s+)\[Complete here\]/gi, `$1${resolvedPropertyLink}`],
    [/(Estate Agent, Address, Email and telephone number:\s+)\[Complete here\]/gi, `$1${accessDetails}`],
    [/(Purpose of Survey:\s*\(issues\/\s*concerns\)[\s\S]{0,120}?)\[Complete here\]/gi, `$1${resolvedConcerns}`],
    [/(PRINT NAME:\s*)\[Complete here\]/gi, `$1${clientName}`],
    [/(ADD[’']L\. CLIENT NAME:\s*)\[Complete here\]/gi, `$1${secondClientName}`],
    [/(Fees and regulatory monitoring[\s\S]*?\.)\s+\[Complete here\]\s+\[Complete here\]/gi, '$1'],
    [/(Correspondence Address:\s+)\[Complete here\]/gi, `$1${correspondenceAddress}`],
    [/(Job Reference:\s*)\[Complete here\]/gi, `$1${jobRef}`],
    [/(Survey Address:\s*)\[Complete here\]/gi, `$1${propertyAddress}`],
    [/(Client Name:\s+)\[Complete here\]/gi, `$1${clientName}`],
    [/(Additional Client:\s+)\[Complete here\]/gi, `$1${secondClientName}`],
    [
      /(Signature:\s+)\[Complete here\](\s+Signature:\s+)\[Complete here\]/gi,
      `$1${clientName} (Electronic signature on execution)$2${secondClientName && secondClientName !== 'None'
        ? `${secondClientName} (Electronic signature on execution)`
        : 'N/A'
      }`,
    ],
    [/(Signature:\s+)\[Complete here\]/gi, `$1${clientName} (Electronic signature on execution)`],
    [
      /(Date:\s*)\[Complete here\](\s+Date:\s*)\[Complete here\]/gi,
      `$1${currentDateStr}$2${secondClientName && secondClientName !== 'None' ? currentDateStr : 'N/A'}`,
    ],
    [/(Date:\s*)\[Complete here\]/gi, `$1${currentDateStr}`],
  ];

  for (const [rx, val] of labeledCompleteReplacements) {
    body = body.replace(rx, val);
  }

  if (customerSupplied.clientConcerns || customerSupplied.specificConcerns) {
    body = body.replace(/e\.g:\s*cracks to brickwork,\s*damp,\s*roof tiles slipping,\s*etc\.?/gi, '').replace(/\n{3,}/g, '\n\n');
  }

  // 3. Replace bracket placeholders [...]
  const bracketMap = [
    [/\[Confirm firm RICS registration number\]/gi, company.ricsFirmNumber || '[Confirm firm RICS registration number]'],
    [
      /\[VAT number or not registered\]/gi,
      company.vatStatus === 'REGISTERED'
        ? company.vatNumber
        : company.vatStatus === 'NOT_REGISTERED'
          ? 'Not VAT registered'
          : '[VAT number or not registered]',
    ],
    [/\[Client 1\]/gi, clientName],
    [/\[Client 2 or additional clients\]/gi, secondClientName],
    [/\[None or names\]/gi, secondClientName],
    [/\[Address and postcode\]/gi, correspondenceAddress],
    [/\[Full address and postcode\]/gi, propertyAddress],
    [/\[Property address\]/gi, propertyAddress],
    [/\[Confirm address, title extent, included land and outbuildings\]/gi, propertyAddress],
    [/\[Reference\]/gi, jobRef],
    [/\[Order reference\]/gi, jobRef],
    [/\[service\]/gi, resolvedService],
    [/£\[Total fee\]/gi, feeDisplay],
    [/\[Total fee\]/gi, feeDisplay],
    [
      /Survey £\[\s*\];\s*valuation and reinstatement £\[\s*\];\s*net total £\[\s*\]/gi,
      `Combined net total ${netFeeDisplay} (survey & valuation allocation per Order)`,
    ],
    [/VAT £\[\s*\];\s*total £\[\s*\]/gi, `VAT ${vatFeeDisplay}; total ${feeDisplay}`],
    [/\[Date\]/g, inspectionDate],
    [/\[date\]/g, currentDateStr],
    [/\[Confirm exact date before report issue\]/gi, reportDate],
    [/\[Complete here\]/gi, `${jobRef} — ${resolvedService}`],
    [/\[Complete\]/gi, `${jobRef} — ${clientName}`],
    [/\[complete\]/gi, `${jobRef}`],
    [/\[Full name, verified RICS designation and membership number\]/gi, resolvedSurveyor],
    [/\[Name, qualifications, RICS number and contact details\]/gi, resolvedSurveyor],
    [/\[Name, RICS designation and number, Registered Valuer status, contact\]/gi, resolvedSurveyor],
    [/\[Owner or agent name, telephone and email; keys and permissions\]/gi, accessDetails],
    [/\[Consumer or business\]/gi, 'Consumer'],
    [/\[only if sent on paper\]/gi, 'Electronic acceptance'],
    [/\[\s\]/g, jobRef],
  ];

  for (const [rx, val] of bracketMap) {
    body = body.replace(rx, val);
  }

  // Resolve remaining descriptive prompt brackets in CPR Part 35 / 07 template so customer never sees raw [...]
  if (!missingFields.includes('rics_firm_number (required by this template)')) {
    body = body.replace(/\[([^\]]{2,140})\]/g, (full, inner) => {
      if (inner.includes('Confirm firm RICS') || inner.includes('VAT number or not registered')) {
        return full;
      }
      return 'As specified in Order / written instruction';
    });
  }

  const vars = {
    CLIENT_NAME: clientName,
    CLIENT_EMAIL: clientEmail,
    CLIENT_PHONE: clientPhone,
    PROPERTY_ADDRESS: propertyAddress,
    JOB_REFERENCE: jobRef,
    SERVICE_TYPE: resolvedService,
    SURVEYOR_NAME: resolvedSurveyor,
    FEE_TOTAL: feeDisplay,
    VAT_TEXT: vatText,
    COMPANY_PHONE: company.phoneMain,
    VAT_NUMBER: company.vatNumber || vatText,
    TEMPLATE_ID: tmpl.templateId,
    TEMPLATE_VERSION: tmpl.version,
  };

  body = body.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_, key) =>
    vars[key] !== undefined ? String(vars[key]) : 'N/A'
  );

  if (strict && missingFields.length > 0) {
    throw ApiError.badRequest(
      `Cannot send terms: missing or unresolved fields: ${missingFields.join(', ')}`
    );
  }

  const particularsHeader = [
    '====================================================================',
    `SURVEY ENGAGEMENT ORDER SUMMARY (Ref: ${jobRef})`,
    `Company: ${company.companyLegalName} (Company No. ${company.companyNumber})`,
    `Registered Office: ${company.registeredOfficeAddress}`,
    ...(company.ricsFirmNumber ? [`RICS Firm Registration No: ${company.ricsFirmNumber}`] : []),
    `Client: ${clientName}${clientEmail ? ` <${clientEmail}>` : ''}`,
    `Client Phone: ${clientPhone}`,
    `Property: ${propertyAddress}`,
    `Access Details: ${accessDetails}`,
    `Service: ${resolvedService}`,
    `Agreed Fee: ${feeDisplay} (${vatText})`,
    `VAT: ${vatText}${company.vatStatus === 'REGISTERED' && company.vatNumber ? ` (VAT No: ${company.vatNumber})` : ''}`,
    `Inspection Date: ${inspectionDate}`,
    `Assigned Surveyor: ${resolvedSurveyor}`,
    '====================================================================',
    '',
  ].join('\n');

  const renderedContent = `${particularsHeader}${body.trim()}\n`;

  return {
    templateId: tmpl.templateId,
    templateVersion: tmpl.version,
    effectiveFrom: tmpl.effectiveFrom,
    documentTitle: tmpl.title,
    renderedContent,
    missingFields,
    canSend: missingFields.length === 0,
    vatText,
  };
};

export const generateAndStoreSignedTermsPdf = async ({
  term,
  job,
  uploadedById = null,
  customerSupplied = {},
}) => {
  const docsDir = path.join(STORAGE_ROOT, 'documents');
  ensureDir(docsDir);

  const filename = `${crypto.randomUUID()}.pdf`;
  const absPath = path.join(docsDir, filename);

  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const stream = fs.createWriteStream(absPath);
    stream.on('finish', resolve);
    stream.on('error', reject);
    doc.on('error', reject);

    doc.pipe(stream);

    doc.fontSize(15).font('Helvetica-Bold').text('NJS PROPERTY GROUP LTD — SIGNED TERMS OF ENGAGEMENT');
    doc.moveDown(0.5);
    doc.fontSize(10).font('Helvetica');
    doc.text(`Agreement Ref: ${term.reference}`);
    doc.text(`Job Ref: ${job?.reference || term.jobId}`);
    doc.text(`Property: ${job?.propertyAddress || 'Subject Property'}`);
    doc.text(`Client: ${term.clientName} (${term.clientEmail})`);
    doc.moveDown(0.75);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
    doc.moveDown(0.75);

    const cleanedContent = stripInternalReviewContent(String(term.content || ''));
    const pdfBody = cleanedContent || `${term.documentTitle || 'Terms of Engagement'}\n\n${job?.serviceType || ''}`.trim();

    doc.fontSize(9).font('Helvetica').text(pdfBody, {
      align: 'left',
      lineGap: 2,
    });

    doc.addPage();
    doc.fontSize(13).font('Helvetica-Bold').text('ELECTRONIC EXECUTION & AUDIT RECORD');
    doc.moveDown(0.6);
    doc.fontSize(10).font('Helvetica');
    doc.text(`Signed By: ${term.clientName}`);
    if (customerSupplied?.customerPhone || job?.clientPhone) {
      doc.text(`Client Phone: ${customerSupplied?.customerPhone || job?.clientPhone}`);
    }
    if (customerSupplied?.correspondenceAddress) {
      doc.text(`Correspondence Address: ${customerSupplied.correspondenceAddress}`);
    }
    if (Array.isArray(term.confirmationsJson) && term.confirmationsJson.length > 0) {
      doc.moveDown(0.4);
      doc.font('Helvetica-Bold').text('Client Contract Pack Confirmations:');
      doc.font('Helvetica');
      for (const item of term.confirmationsJson) {
        doc.text(`• ${String(item)}`);
      }
    }
    if (term.earlyStartRequested) {
      doc.moveDown(0.3);
      doc.text('Early Start Requested (14-Day Cooling-Off Waiver): Yes');
    }
    doc.moveDown(0.4);
    doc.text(`Signed At (UTC): ${term.signedAt ? new Date(term.signedAt).toISOString() : new Date().toISOString()}`);
    doc.text(`Signer IP: ${term.signerIp || 'Recorded'}`);
    doc.text(`User Agent: ${term.signerUserAgent || 'Recorded'}`);
    doc.text(`Content/Audit Hash (SHA-256): ${term.tamperAuditHash || 'Recorded'}`);
    doc.moveDown(0.8);

    const sig = String(term.signatureData || '');
    if (sig.startsWith('data:image/') && sig.includes('base64,')) {
      try {
        const b64 = sig.split('base64,')[1];
        const imgBuf = Buffer.from(b64, 'base64');
        doc.text('Digital Signature:');
        doc.moveDown(0.3);
        doc.image(imgBuf, { fit: [240, 80] });
      } catch {
        doc.text(`Digital Signature: ${term.clientName} (Electronic Signature)`);
      }
    } else {
      doc.font('Helvetica-Bold').text(`Digital Signature: ${sig || term.clientName}`);
    }

    doc.end();
  });

  const stat = fs.statSync(absPath);
  const existingCount = await prisma.document.count({
    where: { jobId: term.jobId, type: 'SIGNED_TERMS' },
  });

  const createdDoc = await prisma.document.create({
    data: {
      jobId: term.jobId,
      type: 'SIGNED_TERMS',
      storagePath: toRelativeStoragePath(absPath),
      originalName: `Signed_Terms_${job?.reference || term.reference}.pdf`,
      mime: 'application/pdf',
      size: stat.size,
      uploadedById: uploadedById || null,
      visibleToCustomer: true,
      version: existingCount + 1,
    },
  });

  return {
    document: createdDoc,
    downloadUrl: buildDocumentDownloadUrl(createdDoc.id),
  };
};
