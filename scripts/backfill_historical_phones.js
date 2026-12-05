import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { prisma } from '../src/config/db.js';
import { normalizeUkPhoneForStorage } from '../src/utils/phoneNormalizer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAPPING_PATH = path.resolve(__dirname, 'surveybooker_mapping.json');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function cleanEmail(val) {
  const s = String(val ?? '').trim().toLowerCase();
  return s && s.includes('@') ? s : '';
}

function cleanValidPhone(val) {
  const s = normalizeUkPhoneForStorage(val);
  const digits = s.replace(/\D/g, '');
  if (!digits || digits.length < 7) return '';
  if (/^(\d)\1+$/.test(digits)) return '';
  return s;
}

function resolveCol(rowObj, aliases = []) {
  const keys = Object.keys(rowObj);
  for (const alias of aliases) {
    const target = alias.trim().toLowerCase();
    const hit = keys.find((k) => k.trim().toLowerCase() === target);
    if (hit && String(rowObj[hit] ?? '').trim()) {
      return String(rowObj[hit]).trim();
    }
  }
  return '';
}

/**
 * Parses a SurveyBooker CSV export (e.g. Customers/Contacts export or Survey export with Phone column)
 * into email -> phone and externalRef -> phone maps.
 */
export function extractCsvPhoneMappings(csvText, mappingPath = DEFAULT_MAPPING_PATH) {
  const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
  const lines = String(csvText || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { phoneByEmail: new Map(), phoneByRef: new Map(), rowsParsed: 0 };
  }

  const headers = parseCsvLine(lines[0].replace(/^\uFEFF/, ''));
  const emailAliases = mapping.columns?.clientEmail || ['Email', 'Customer Email Address'];
  const phoneAliases = mapping.columns?.clientPhone || ['Phone', 'Telephone', 'Mobile'];
  const refAliases = [
    ...(mapping.columns?.surveyId || ['SurveyID', 'Survey ID']),
    ...(mapping.columns?.yourId || ['Ref', 'Reference']),
  ];

  const phoneByEmail = new Map();
  const phoneByRef = new Map();
  let rowsParsed = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const vals = parseCsvLine(lines[i]);
    const rowObj = {};
    for (let c = 0; c < headers.length; c += 1) {
      rowObj[headers[c]] = vals[c] ?? '';
    }
    rowsParsed += 1;

    const phone = cleanValidPhone(resolveCol(rowObj, phoneAliases));
    if (!phone) continue;

    const email = cleanEmail(resolveCol(rowObj, emailAliases));
    if (email && !phoneByEmail.has(email)) {
      phoneByEmail.set(email, phone);
    }

    const ref = resolveCol(rowObj, refAliases);
    if (ref && !phoneByRef.has(ref)) {
      phoneByRef.set(ref, phone);
    }
  }

  return { phoneByEmail, phoneByRef, rowsParsed };
}

/**
 * Idempotent historical phone backfill (dry-run by default).
 * Never overwrites existing non-empty phone numbers.
 */
export async function runHistoricalPhoneBackfill({ dryRun = true, csvPath = null } = {}) {
  let csvMappings = { phoneByEmail: new Map(), phoneByRef: new Map(), rowsParsed: 0 };
  if (csvPath) {
    const absCsv = path.resolve(csvPath);
    if (!fs.existsSync(absCsv)) {
      throw new Error(`CSV file not found: ${absCsv}`);
    }
    csvMappings = extractCsvPhoneMappings(fs.readFileSync(absCsv, 'utf8'));
  }

  const [contacts, jobs, leads, users] = await Promise.all([
    prisma.contact.findMany({ select: { id: true, email: true, phone: true } }),
    prisma.job.findMany({
      select: { id: true, clientEmail: true, clientPhone: true, contactId: true, leadId: true, externalRef: true },
    }),
    prisma.lead.findMany({ select: { id: true, clientEmail: true, clientPhone: true, externalRef: true } }),
    prisma.user.findMany({ select: { id: true, email: true, phone: true } }),
  ]);

  // Build master email -> phone and ref -> phone lookup from all existing DB records + CSV
  const phoneByEmail = new Map(csvMappings.phoneByEmail);
  const phoneByRef = new Map(csvMappings.phoneByRef);

  const registerEmailPhone = (email, phone) => {
    const e = cleanEmail(email);
    const p = cleanValidPhone(phone);
    if (e && p && !phoneByEmail.has(e)) phoneByEmail.set(e, p);
  };

  for (const c of contacts) registerEmailPhone(c.email, c.phone);
  for (const u of users) registerEmailPhone(u.email, u.phone);
  for (const l of leads) {
    registerEmailPhone(l.clientEmail, l.clientPhone);
    const p = cleanValidPhone(l.clientPhone);
    if (l.externalRef && p && !phoneByRef.has(l.externalRef)) phoneByRef.set(l.externalRef, p);
  }
  for (const j of jobs) {
    registerEmailPhone(j.clientEmail, j.clientPhone);
    const p = cleanValidPhone(j.clientPhone);
    if (j.externalRef && p && !phoneByRef.has(j.externalRef)) phoneByRef.set(j.externalRef, p);
  }

  let contactsUpdated = 0;
  let jobsUpdated = 0;
  let leadsUpdated = 0;

  for (const c of contacts) {
    if (cleanValidPhone(c.phone)) continue;
    const found = phoneByEmail.get(cleanEmail(c.email));
    if (!found) continue;
    contactsUpdated += 1;
    if (!dryRun) {
      await prisma.contact.update({ where: { id: c.id }, data: { phone: found } });
    }
  }

  for (const j of jobs) {
    if (cleanValidPhone(j.clientPhone)) continue;
    const found =
      (j.externalRef && phoneByRef.get(j.externalRef)) ||
      phoneByEmail.get(cleanEmail(j.clientEmail));
    if (!found) continue;
    jobsUpdated += 1;
    if (!dryRun) {
      await prisma.job.update({ where: { id: j.id }, data: { clientPhone: found } });
    }
  }

  for (const l of leads) {
    if (cleanValidPhone(l.clientPhone)) continue;
    const found =
      (l.externalRef && phoneByRef.get(l.externalRef)) ||
      phoneByEmail.get(cleanEmail(l.clientEmail));
    if (!found) continue;
    leadsUpdated += 1;
    if (!dryRun) {
      await prisma.lead.update({ where: { id: l.id }, data: { clientPhone: found } });
    }
  }

  return {
    dryRun,
    csvRowsParsed: csvMappings.rowsParsed,
    contactsUpdated,
    jobsUpdated,
    leadsUpdated,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply');
  const csvIdx = process.argv.indexOf('--csv');
  const csvPath = csvIdx !== -1 ? process.argv[csvIdx + 1] : null;

  runHistoricalPhoneBackfill({ dryRun: !apply, csvPath })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error('Historical phone backfill failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
