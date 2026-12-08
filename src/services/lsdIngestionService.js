import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { notifyAdmins } from './adminNotificationService.js';
import { generateLeadReference } from '../utils/references.js';
import { ensureCustomerUser, ensureContactRecord } from './customerUserService.js';
import { mapLsdService } from '../config/lsdServiceMap.js';
import { sendStage1WelcomeEmail } from './twoStageEmailService.js';
import { normalizeUkPhoneForStorage } from '../utils/phoneNormalizer.js';

export const LSD_SOURCE = 'Local Surveyors Direct';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const UK_POSTCODE_REGEX = /\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i;

/**
 * Parse a Local Surveyors Direct (LSD) notification email body (plain text or stripped HTML)
 * into a raw lead object suitable for `normalizeLsdPayload`.
 */
export const parseLsdEmailText = (rawText = '') => {
  const plain = String(rawText || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n');

  const lines = plain
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const pickField = (patterns) => {
    for (const line of lines) {
      for (const rx of patterns) {
        const m = line.match(rx);
        if (m && m[1]) return m[1].trim();
      }
    }
    return '';
  };

  const externalRef = pickField([
    /^(?:external\s*ref(?:erence)?|lsd\s*ref(?:erence)?|quote\s*ref(?:erence)?|enquiry\s*(?:id|ref(?:erence)?)|reference(?:\s*no)?)\s*[:\-]\s*(.+)$/i,
  ]);
  const clientName = pickField([
    /^(?:client\s*name|customer\s*name|full\s*name|name|contact\s*name)\s*[:\-]\s*(.+)$/i,
  ]);
  let clientEmail = pickField([
    /^(?:client\s*email|customer\s*email|email(?:\s*address)?)\s*[:\-]\s*(.+)$/i,
  ]);
  if (!clientEmail) {
    const emailMatch = plain.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (emailMatch) clientEmail = emailMatch[0];
  }
  const clientPhone = pickField([
    /^(?:client\s*phone|customer\s*phone|telephone|tel|phone(?:\s*number)?|mobile)\s*[:\-]\s*(.+)$/i,
  ]);
  const propertyAddress = pickField([
    /^(?:property\s*address|address|property\s*location|location|property)\s*[:\-]\s*(.+)$/i,
  ]);
  let postcode = pickField([
    /^(?:property\s*postcode|postcode|post\s*code)\s*[:\-]\s*(.+)$/i,
  ]);
  if (!postcode) {
    const pcMatch = (propertyAddress || plain).match(UK_POSTCODE_REGEX);
    if (pcMatch) postcode = pcMatch[1];
  }
  const serviceType = pickField([
    /^(?:survey\s*type|service\s*type|service(?:\s*required)?|survey\s*required|type\s*of\s*survey)\s*[:\-]\s*(.+)$/i,
  ]);
  const propertyType = pickField([
    /^(?:property\s*type|building\s*type)\s*[:\-]\s*(.+)$/i,
  ]);
  const estimatedValueRaw = pickField([
    /^(?:estimated\s*value|property\s*value|value|price)\s*[:\-]\s*(.+)$/i,
  ]);
  const notes = pickField([
    /^(?:notes|additional\s*notes|comments|details|message)\s*[:\-]\s*(.+)$/i,
  ]);

  return {
    externalRef: externalRef || null,
    clientName,
    clientEmail,
    clientPhone,
    propertyAddress,
    postcode,
    serviceType,
    propertyType: propertyType || null,
    estimatedValue: estimatedValueRaw ? parseFloat(estimatedValueRaw.replace(/[^0-9.]/g, '')) || null : null,
    notes,
  };
};

/**
 * Simple RFC-4180-compatible CSV parser for Admin LSD CSV upload/paste.
 */
const parseCsvLine = (line) => {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
};

export const parseLsdCsvText = (csvText = '') => {
  const lines = String(csvText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw ApiError.badRequest('CSV must include a header row and at least one data row');
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const rows = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const getCol = (aliases) => {
      for (const alias of aliases) {
        const idx = headers.indexOf(alias);
        if (idx >= 0 && cols[idx] !== undefined && cols[idx] !== '') {
          return cols[idx];
        }
      }
      return '';
    };

    const rawEst = getCol(['estimatedvalue', 'propertyvalue', 'value', 'price']);
    rows.push({
      externalRef: getCol(['externalref', 'lsdref', 'reference', 'ref', 'enquiryid']) || null,
      clientName: getCol(['clientname', 'customername', 'name', 'fullname', 'contactname']),
      clientEmail: getCol(['clientemail', 'customeremail', 'email', 'emailaddress']),
      clientPhone: getCol(['clientphone', 'customerphone', 'phone', 'telephone', 'mobile']),
      propertyAddress: getCol(['propertyaddress', 'address', 'propertylocation', 'location']),
      postcode: getCol(['postcode', 'propertypostcode', 'zip']),
      serviceType: getCol(['surveytype', 'servicetype', 'service', 'survey']),
      propertyType: getCol(['propertytype', 'buildingtype']) || null,
      estimatedValue: rawEst ? parseFloat(rawEst.replace(/[^0-9.]/g, '')) || null : null,
      notes: getCol(['notes', 'comments', 'details', 'additionalnotes']),
    });
  }
  return rows;
};

/**
 * Shared normalizer + validator for all LSD ingestion paths (webhook, inbound email, admin import).
 */
export const normalizeLsdPayload = (raw = {}) => {
  const clientName = String(
    raw.clientName || raw.name || raw.customerName || raw.contactName || ''
  ).trim();
  const clientEmail = String(
    raw.clientEmail || raw.email || raw.customerEmail || ''
  ).trim().toLowerCase();
  const clientPhone = normalizeUkPhoneForStorage(
    raw.clientPhone || raw.phone || raw.customerPhone || raw.telephone || ''
  );
  const postcode = String(
    raw.postcode || raw.propertyPostcode || ''
  ).trim().toUpperCase();
  const propertyAddress = String(
    raw.propertyAddress || raw.address || raw.propertyLocation || postcode || 'UK Property'
  ).trim();
  const serviceType = String(
    raw.serviceType || raw.surveyType || raw.serviceName || 'RICS Level 2 Home Survey'
  ).trim();
  const propertyType = raw.propertyType ? String(raw.propertyType).trim() : null;
  const parsedVal = raw.estimatedValue !== undefined && raw.estimatedValue !== null && raw.estimatedValue !== ''
    ? parseFloat(String(raw.estimatedValue).replace(/[^0-9.]/g, ''))
    : null;
  const estimatedValue = parsedVal && !Number.isNaN(parsedVal) ? parsedVal : null;
  const notes = String(
    raw.notes || raw.additionalNotes || raw.comments || raw.details || ''
  ).trim();
  const rawExtRef = raw.externalRef || raw.externalReference || raw.lsdRef || raw.enquiryId || null;
  const externalRef = rawExtRef ? String(rawExtRef).trim() : null;

  if (!clientName) {
    throw ApiError.badRequest('Client name is required for LSD ingestion');
  }
  if (!clientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) {
    throw ApiError.badRequest('Valid clientEmail is required for LSD lead ingestion.');
  }

  return {
    externalRef,
    clientName,
    clientEmail,
    clientPhone: clientPhone || null,
    propertyAddress: propertyAddress || postcode || 'UK Property',
    postcode: postcode || 'N/A',
    serviceType,
    propertyType,
    estimatedValue,
    notes,
    source: LSD_SOURCE,
  };
};

/**
 * Ingest one normalized LSD lead:
 * - Dedupe by (source, externalRef) first if externalRef is provided
 * - Else dedupe by (clientEmail + postcode) within 30 days
 * - Returns { lead, duplicate: boolean, duplicateReason }
 * - Notifies admin via notifyAdmins('QUOTE_REQUEST', ...) ONLY for new (non-duplicate) leads
 */
export const ingestNormalizedLsdLead = async (rawPayload, { ingestionChannel = 'LSD' } = {}) => {
  const normalized = normalizeLsdPayload(rawPayload);

  // 1a. Exact externalRef deduplication per source
  if (normalized.externalRef) {
    const byExternalRef = await prisma.lead.findFirst({
      where: {
        source: LSD_SOURCE,
        externalRef: normalized.externalRef,
      },
    });
    if (byExternalRef) {
      return {
        lead: byExternalRef,
        duplicate: true,
        duplicateReason: `Matched existing LSD externalRef "${normalized.externalRef}" (${byExternalRef.reference})`,
        reference: byExternalRef.reference,
      };
    }
  }

  // 1b. Email + postcode deduplication within 30 days
  const thirtyDaysAgo = new Date(Date.now() - THIRTY_DAYS_MS);
  const byEmailPostcode = await prisma.lead.findFirst({
    where: {
      clientEmail: normalized.clientEmail,
      postcode: normalized.postcode,
      createdAt: { gte: thirtyDaysAgo },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (byEmailPostcode) {
    return {
      lead: byEmailPostcode,
      duplicate: true,
      duplicateReason: `Matched existing lead for ${normalized.clientEmail} (${normalized.postcode}) within 30 days (${byEmailPostcode.reference})`,
      reference: byEmailPostcode.reference,
    };
  }

  // 2. Create Lead
  const reference = await generateLeadReference('LSD');
  const lead = await prisma.lead.create({
    data: {
      reference,
      clientName: normalized.clientName,
      clientEmail: normalized.clientEmail,
      clientPhone: normalized.clientPhone,
      propertyAddress: normalized.propertyAddress,
      postcode: normalized.postcode,
      serviceType: normalized.serviceType,
      propertyType: normalized.propertyType,
      estimatedValue: normalized.estimatedValue,
      source: LSD_SOURCE,
      externalRef: normalized.externalRef,
      status: 'NEW',
    },
  });

  // 3. Provision PENDING customer user if missing
  await ensureCustomerUser({
    email: normalized.clientEmail,
    name: normalized.clientName,
    phone: normalized.clientPhone || '',
  }).catch((e) => console.error('[ensureCustomerUser LSD error]:', e.message));

  await ensureContactRecord({
    email: normalized.clientEmail,
    name: normalized.clientName,
    phone: normalized.clientPhone,
  }).catch((e) => console.error('[ensureContactRecord LSD error]:', e.message));

  // 3b. Send Stage 1 Welcome Email + sample report PDF (unless LSD_TEST_MODE=true)
  let emailSent = false;
  const isTestEnv = String(process.env.LSD_TEST_MODE || '').toLowerCase() === 'true';
  if (!isTestEnv && normalized.clientEmail && EMAIL_RX.test(normalized.clientEmail)) {
    const welcomeRes = await sendStage1WelcomeEmail({ lead }).catch((err) => ({
      sent: false,
      skipped: true,
      error: err.message,
    }));
    emailSent = Boolean(welcomeRes?.sent === true);
  }

  // 4. Attach notes if provided
  if (normalized.notes) {
    await prisma.callLog
      .create({
        data: {
          leadId: lead.id,
          callerName: `LSD Ingestion (${ingestionChannel})`,
          summary: `[LSD Enquiry Notes]: ${normalized.notes}`,
          durationMinutes: 0,
          handlerName: 'LSD Ingestion',
        },
      })
      .catch(() => {});
  }

  // 5. Notify Admin via P6 allow-list (1 email + 1 in-app notification)
  const notifResult = await notifyAdmins('QUOTE_REQUEST', {
    customerName: normalized.clientName,
    customerEmail: normalized.clientEmail,
    customerPhone: normalized.clientPhone,
    serviceType: normalized.serviceType,
    propertyAddress: normalized.propertyAddress,
    propertyPostcode: normalized.postcode,
    propertyType: normalized.propertyType,
    bedrooms: normalized.bedrooms,
    estimatedValue: normalized.estimatedValue,
    notes: normalized.notes,
    source: `Local Surveyors Direct (${ingestionChannel})`,
    jobReference: reference,
    summary: `New Local Surveyors Direct (${ingestionChannel}) enquiry for ${normalized.propertyAddress} (${normalized.postcode}) — ${normalized.serviceType}.`,
    link: `/admin/leads?highlight=${encodeURIComponent(reference)}`,
  }).catch((err) => ({ notified: false, emailSent: false, error: err.message }));

  return {
    lead,
    duplicate: false,
    duplicateReason: null,
    reference,
    emailSent,
    notification: notifResult,
  };
};

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const parseOptionalInt = (val) => {
  if (val === null || val === undefined || val === '') return null;
  const n = Number.parseInt(String(val).trim(), 10);
  return Number.isFinite(n) ? n : null;
};

const parseOptionalDecimal = (val) => {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = String(val).replace(/[^0-9.-]/g, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? new Prisma.Decimal(n.toFixed(2)) : null;
};

const cleanLsdPhone = (rawPhone) => {
  const s = normalizeUkPhoneForStorage(rawPhone);
  const digits = s.replace(/\D/g, '');
  if (!digits || digits.length < 7) return null;
  if (/^(\d)\1+$/.test(digits)) return null; // e.g. "0000000" or "0000"
  return s;
};

/**
 * Ingest a Local Surveyors Direct (LSD) Webhook v0.2 JSON payload.
 * Never derives an address from postcode, never drops duff/duplicate/unmapped leads,
 * and stores full raw source metadata in LeadSourceData.
 */
export const ingestLsdWebhookV02 = async (rawPayload = {}) => {
  const trimOrNull = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s.length > 0 ? s : null;
  };

  const externalRef = trimOrNull(rawPayload.id);
  const business = trimOrNull(rawPayload.business);
  const businessPostcode = trimOrNull(rawPayload.business_postcode)?.toUpperCase() || null;
  const account = trimOrNull(rawPayload.account);

  const createdSec = parseOptionalInt(rawPayload.created);
  const lsdCreatedAt = createdSec && createdSec > 0 ? new Date(createdSec * 1000) : null;

  const firstName = String(rawPayload.first_name ?? '').trim();
  const lastName = String(rawPayload.last_name ?? '').trim();
  const clientName = [firstName, lastName].filter(Boolean).join(' ') || 'LSD Client';

  const rawEmail = String(rawPayload.email ?? '').trim().toLowerCase();
  const validEmail = EMAIL_RX.test(rawEmail) ? rawEmail : null;
  const validPhone = cleanLsdPhone(rawPayload.telephone);

  const postcode = (trimOrNull(rawPayload.postcode) || 'N/A').toUpperCase();
  const role = trimOrNull(rawPayload.role);
  const freeholdLeasehold = trimOrNull(rawPayload.freehold_leasehold)?.toLowerCase() || null;
  const bedrooms = parseOptionalInt(rawPayload.bedrooms);
  const estimatedPriceDec = parseOptionalDecimal(rawPayload.price);
  const lsdEstimateDec = parseOptionalDecimal(rawPayload.estimate);
  const lsdEstimate2Dec = parseOptionalDecimal(rawPayload.estimate2);
  const lsdFeeDec = parseOptionalDecimal(rawPayload.fee);
  const ranking = parseOptionalInt(rawPayload.ranking);
  const lsdDuff = Number(rawPayload.duff) === 1;
  const lsdDuplicate = Number(rawPayload.duplicate) === 1;

  const disbursements =
    rawPayload.disbursements && typeof rawPayload.disbursements === 'object' && !Array.isArray(rawPayload.disbursements)
      ? rawPayload.disbursements
      : null;

  const extraText = String(rawPayload.extra ?? '').replace(/\r\n/g, '\n').trim();
  const summaryParts = [
    role ? `Role: ${role}` : null,
    freeholdLeasehold ? `Tenure: ${freeholdLeasehold}` : null,
    bedrooms !== null ? `Bedrooms: ${bedrooms}` : null,
    estimatedPriceDec !== null ? `Est. Property Price: £${estimatedPriceDec.toFixed(0)}` : null,
  ].filter(Boolean);
  const summaryLine = summaryParts.length > 0 ? summaryParts.join(' | ') : null;
  const notes = [extraText || null, summaryLine].filter(Boolean).join('\n\n') || null;

  const mappedService = mapLsdService(rawPayload.service);

  let needsReview = Boolean(mappedService.needsReview);
  if (!validEmail || !validPhone) {
    needsReview = true;
  }

  const allowedAccounts = String(process.env.LSD_ACCOUNT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedAccounts.length > 0 && (!account || !allowedAccounts.includes(account))) {
    needsReview = true;
  }

  // 1. Exact externalRef deduplication per source (duplicate id -> no second lead)
  if (externalRef) {
    const existingById = await prisma.lead.findFirst({
      where: { source: LSD_SOURCE, externalRef },
    });
    if (existingById) {
      return {
        lead: existingById,
        duplicate: true,
        duplicateReason: 'duplicate id',
        processingResult: 'DUPLICATE',
        reference: existingById.reference,
        emailSent: false,
      };
    }
  }

  // 2. Internal 30-day possible duplicate check (email OR phone + postcode) -> link, do not drop
  const thirtyDaysAgo = new Date(Date.now() - THIRTY_DAYS_MS);
  let possibleDuplicateLeadId = null;
  const dupConditions = [];
  if (validEmail) dupConditions.push({ clientEmail: validEmail });
  if (validPhone && postcode && postcode !== 'N/A') {
    dupConditions.push({ clientPhone: validPhone, postcode });
  }
  if (dupConditions.length > 0) {
    const possibleDup = await prisma.lead.findFirst({
      where: {
        createdAt: { gte: thirtyDaysAgo },
        OR: dupConditions,
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (possibleDup) {
      possibleDuplicateLeadId = possibleDup.id;
    }
  }

  const isTestMode = String(process.env.LSD_TEST_MODE || '').toLowerCase().trim() === 'true';
  const reference = await generateLeadReference('LSD');

  // 3. Persist Lead + LeadSourceData atomically
  const lead = await prisma.$transaction(async (tx) => {
    const createdLead = await tx.lead.create({
      data: {
        reference,
        clientName,
        clientEmail: validEmail,
        clientPhone: validPhone,
        propertyAddress: '',
        postcode,
        serviceType: mappedService.serviceType,
        propertyType: freeholdLeasehold,
        estimatedValue: estimatedPriceDec ? Number(estimatedPriceDec) : null,
        notes,
        source: LSD_SOURCE,
        externalRef,
        needsReview,
        needsPropertyDetails: true,
        isTestLead: isTestMode,
        lsdDuplicate,
        lsdDuff,
        possibleDuplicateLeadId,
        lsdFee: lsdFeeDec,
        status: 'NEW',
      },
    });

    await tx.leadSourceData.create({
      data: {
        leadId: createdLead.id,
        role,
        business,
        businessPostcode,
        account,
        lsdCreatedAt,
        lsdEstimate: lsdEstimateDec,
        lsdEstimate2: lsdEstimate2Dec,
        disbursements,
        lsdFee: lsdFeeDec,
        duff: lsdDuff,
        duplicate: lsdDuplicate,
        ranking,
        freeholdLeasehold,
        bedrooms,
        estimatedPrice: estimatedPriceDec,
      },
    });

    return createdLead;
  });

  if (notes) {
    await prisma.callLog
      .create({
        data: {
          leadId: lead.id,
          callerName: 'LSD Webhook v0.2',
          summary: notes,
          durationMinutes: 0,
          handlerName: 'LSD Ingestion',
        },
      })
      .catch(() => {});
  }

  // 4. Notifications & Welcome Email (suppressed in LSD_TEST_MODE, and suppressed for duff/duplicate unless setting enabled)
  let emailSent = false;
  let adminNotified = false;

  if (!isTestMode) {
    let notifyFlagged = false;
    if (lsdDuff || lsdDuplicate) {
      const flagSetting = await prisma.systemSetting
        .findUnique({ where: { key: 'lsd_notify_flagged_leads' }, select: { value: true } })
        .catch(() => null);
      notifyFlagged = String(flagSetting?.value || '').toLowerCase() === 'true';
    }

    const shouldNotify = (!lsdDuff && !lsdDuplicate) || notifyFlagged;

    if (shouldNotify) {
      const notifRes = await notifyAdmins('QUOTE_REQUEST', {
        customerName: clientName,
        customerEmail: validEmail ? lead.clientEmail : null,
        customerPhone: lead.clientPhone || null,
        serviceType: mappedService.serviceType,
        propertyAddress: lead.propertyAddress || null,
        propertyPostcode: lead.postcode || postcode || null,
        bedrooms: bedrooms || null,
        notes: notes || null,
        source: 'Local Surveyors Direct (Webhook)',
        jobReference: reference,
        summary: `New Local Surveyors Direct enquiry (${postcode}) — ${mappedService.serviceType}${needsReview ? ' [Needs Review]' : ''}.`,
        link: `/admin/leads?highlight=${encodeURIComponent(reference)}`,
      }).catch(() => ({ notified: false }));
      adminNotified = Boolean(notifRes?.notified);

      await ensureContactRecord({
        email: validEmail,
        name: clientName,
        phone: validPhone || '',
      }).catch((e) => console.error('[ensureContactRecord LSD v0.2 error]:', e.message));

      if (validEmail) {
        await ensureCustomerUser({
          email: validEmail,
          name: clientName,
          phone: validPhone || '',
        }).catch((e) => console.error('[ensureCustomerUser LSD v0.2 error]:', e.message));

        const welcomeRes = await sendStage1WelcomeEmail({ lead }).catch((err) => ({
          sent: false,
          skipped: true,
          error: err.message,
        }));
        emailSent = Boolean(welcomeRes?.sent === true);
      }
    }
  }

  const processingResult = lsdDuff || lsdDuplicate || needsReview ? 'FLAGGED' : 'PROCESSED';

  return {
    lead,
    duplicate: false,
    duplicateReason: null,
    processingResult,
    reference,
    emailSent,
    adminNotified,
    isTestLead: isTestMode,
  };
};
