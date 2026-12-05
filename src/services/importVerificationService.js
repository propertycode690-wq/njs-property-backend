import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { prisma } from '../config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAPPING_PATH = path.resolve(__dirname, '../../scripts/surveybooker_mapping.json');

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
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function cleanCellValue(val) {
  if (val === undefined || val === null) return '';
  const trimmed = String(val).trim();
  if (!trimmed || trimmed === '-' || trimmed.toUpperCase() === 'N/A') return '';
  return trimmed;
}

function resolveField(rowObj, aliases) {
  for (const alias of aliases || []) {
    const direct = cleanCellValue(rowObj[alias]);
    if (direct) return direct;
    const lower = alias.toLowerCase();
    for (const k of Object.keys(rowObj)) {
      if (k.toLowerCase() === lower) {
        const matched = cleanCellValue(rowObj[k]);
        if (matched) return matched;
      }
    }
  }
  return '';
}

function extractPostcodeFromAddress(addr) {
  if (!addr) return '';
  const full = String(addr).match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i);
  if (full) return full[1].toUpperCase().replace(/\s+/, ' ').trim();
  const outward = String(addr).match(/,\s*([A-Z]{1,2}\d[A-Z\d]?)\s*$/i);
  if (outward) return outward[1].toUpperCase().trim();
  return '';
}

function parseCsvRowsSync(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(cur.trim());
      cur = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cur.trim());
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  row.push(cur.trim());
  if (row.some((c) => c !== '')) records.push(row);
  if (records.length === 0) return [];
  const headers = records[0];
  return records.slice(1).map((cols) => {
    const obj = {};
    for (let i = 0; i < headers.length; i += 1) {
      obj[headers[i]] = cols[i] ?? '';
    }
    return obj;
  });
}

function parseMoney(val) {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = String(val).replace(/[£$,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

function parseDateSafe(val) {
  if (!val) return null;
  const ukMatch = String(val).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (ukMatch) {
    const d = new Date(`${ukMatch[3]}-${ukMatch[2].padStart(2, '0')}-${ukMatch[1].padStart(2, '0')}T12:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toYmd(d) {
  if (!d) return '';
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
}

function toYm(d) {
  const ymd = toYmd(d);
  return ymd ? ymd.slice(0, 7) : 'unknown';
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function csvCell(v) {
  const str = String(v ?? '');
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export async function verifySurveyBookerImport(arg = {}) {
  const opts = typeof arg === 'string' ? { csvPath: arg } : (arg || {});
  const {
    csvPath,
    batchId = null,
    mappingPath = DEFAULT_MAPPING_PATH,
    writeReports = false,
    reportsDir = path.resolve(__dirname, '../../../reports'),
    sampleSize = 25,
  } = opts;
  const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
  const colCfg = mapping.columns || {};
  const statusMap = mapping.statusMap || {};

  const exportRows = [];
  const exportIdCounts = new Map();

  if (csvPath) {
    const rawPaths = Array.isArray(csvPath) ? csvPath : [csvPath];
    const csvFiles = [];
    for (const p of rawPaths) {
      if (!fs.existsSync(p)) {
        throw new Error(`CSV file not found: ${p}`);
      }
      if (fs.statSync(p).isDirectory()) {
        const dirFiles = fs
          .readdirSync(p)
          .filter((f) => f.toLowerCase().endsWith('.csv'))
          .sort()
          .map((f) => path.join(p, f));
        csvFiles.push(...dirFiles);
      } else {
        csvFiles.push(p);
      }
    }

    for (const file of csvFiles) {
      for (const obj of parseCsvRowsSync(file)) {
        const surveyId = resolveField(obj, colCfg.surveyId) || resolveField(obj, colCfg.yourId);
        if (surveyId) {
          exportIdCounts.set(surveyId, (exportIdCounts.get(surveyId) || 0) + 1);
        }
        const createdAt = parseDateSafe(resolveField(obj, colCfg.createdAt));
        const rawStatus = resolveField(obj, colCfg.status).toLowerCase();
        const mappedStatus = statusMap[rawStatus] || { quoteStatus: 'SENT', jobStage: 'ENQUIRY', leadStatus: 'NEW' };
        const propertyAddress = resolveField(obj, colCfg.propertyAddress) || 'Unknown Address';
        const postcode = (
          resolveField(obj, colCfg.postcode) ||
          extractPostcodeFromAddress(propertyAddress) ||
          'UNKNOWN'
        ).toUpperCase();
        const rawEmail = resolveField(obj, colCfg.clientEmail).toLowerCase();

        exportRows.push({
          externalRef: surveyId,
          clientName: resolveField(obj, colCfg.clientName) || 'Imported Client',
          clientEmail: rawEmail || (surveyId ? `imported-${surveyId}@historical.local` : ''),
          clientPhone: resolveField(obj, colCfg.clientPhone),
          propertyAddress,
          postcode,
          serviceType: resolveField(obj, colCfg.serviceType) || 'RICS Level 2 Home Survey',
          baseFee: parseMoney(resolveField(obj, colCfg.baseFee)) ?? 0,
          totalAmount: parseMoney(resolveField(obj, colCfg.totalAmount)) ?? parseMoney(resolveField(obj, colCfg.baseFee)) ?? 0,
          rawStatus,
          expectedQuoteStatus: mappedStatus.quoteStatus,
          expectedJobStage: mappedStatus.jobStage,
          createdYmd: toYmd(createdAt),
          createdYm: toYm(createdAt),
        });
      }
    }
  }

  const batchFilter = batchId ? { importBatchId: Number(batchId) } : { externalSource: 'SurveyBooker' };

  const [dbQuotes, dbJobs, dbLeads, dbContacts, dbProperties, dbCompanies, dbNotes] = await Promise.all([
    prisma.quote.findMany({
      where: batchFilter,
      include: { job: true, lead: true },
    }),
    prisma.job.findMany({ where: batchFilter }),
    prisma.lead.findMany({ where: batchFilter }),
    prisma.contact.count(batchId ? { where: { importBatchId: Number(batchId) } } : undefined),
    prisma.property.count(batchId ? { where: { importBatchId: Number(batchId) } } : undefined),
    prisma.company.count(),
    prisma.jobNote.count(),
  ]);

  const dbByRef = new Map();
  const duplicateDbIds = [];
  for (const q of dbQuotes) {
    const ref = q.externalRef || q.job?.externalRef || q.lead?.externalRef;
    if (!ref) continue;
    if (dbByRef.has(ref)) duplicateDbIds.push(ref);
    dbByRef.set(ref, q);
  }

  const duplicateExportIds = [];
  for (const [id, cnt] of exportIdCounts.entries()) {
    if (cnt > 1) duplicateExportIds.push(id);
  }

  const missingIds = [];
  const fieldMismatches = [];
  const monthlyExport = new Map();
  const monthlyDb = new Map();

  for (const exp of exportRows) {
    monthlyExport.set(exp.createdYm, Number(((monthlyExport.get(exp.createdYm) || 0) + exp.totalAmount).toFixed(2)));
    const dbQ = dbByRef.get(exp.externalRef);
    if (!dbQ) {
      missingIds.push(exp.externalRef);
      continue;
    }
    const dbJob = dbQ.job || {};
    const dbLead = dbQ.lead || {};
    const dbYm = toYm(dbQ.createdAt || dbJob.createdAt);
    monthlyDb.set(dbYm, Number(((monthlyDb.get(dbYm) || 0) + Number(dbQ.totalAmount || 0)).toFixed(2)));

    const checks = [
      ['clientName', exp.clientName, dbJob.clientName || dbLead.clientName || ''],
      ['clientEmail', exp.clientEmail, (dbJob.clientEmail || dbLead.clientEmail || '').toLowerCase()],
      ['clientPhone', exp.clientPhone, dbJob.clientPhone || dbLead.clientPhone || ''],
      ['propertyAddress', exp.propertyAddress, dbJob.propertyAddress || dbLead.propertyAddress || ''],
      ['postcode', exp.postcode, (dbJob.postcode || dbLead.postcode || '').toUpperCase()],
      ['serviceType', exp.serviceType, dbJob.serviceType || dbLead.serviceType || ''],
      ['totalAmount', exp.totalAmount.toFixed(2), Number(dbQ.totalAmount || 0).toFixed(2)],
      ['status', exp.expectedQuoteStatus, String(dbQ.status || '')],
      ['createdDate', exp.createdYmd, toYmd(dbQ.createdAt || dbJob.createdAt)],
    ];

    for (const [field, expVal, dbVal] of checks) {
      if (String(expVal || '').trim() !== String(dbVal || '').trim()) {
        fieldMismatches.push({
          externalRef: exp.externalRef,
          field,
          exportValue: expVal,
          dbValue: dbVal,
        });
      }
    }
  }

  // If no CSV was supplied (UI-only inspection of DB batch), build monthlyDb from DB
  if (exportRows.length === 0) {
    for (const q of dbQuotes) {
      const ym = toYm(q.createdAt);
      monthlyDb.set(ym, Number(((monthlyDb.get(ym) || 0) + Number(q.totalAmount || 0)).toFixed(2)));
    }
  }

  const allMonths = Array.from(new Set([...monthlyExport.keys(), ...monthlyDb.keys()])).sort();
  const monthlyFees = allMonths.map((month) => {
    const exportSum = monthlyExport.get(month) || 0;
    const dbSum = monthlyDb.get(month) || 0;
    return { month, exportSum, dbSum, diff: Number((dbSum - exportSum).toFixed(2)) };
  });
  const feeMonthlyMismatches = csvPath ? monthlyFees.filter((m) => Math.abs(m.diff) > 0.01) : [];

  const needsReviewCount = dbLeads.filter((l) => l.needsPropertyDetails).length;

  // Pick up to `sampleSize` deterministic-random sample records for side-by-side spot check
  const samplePool = exportRows.length > 0 ? exportRows : dbQuotes;
  const step = Math.max(1, Math.floor(samplePool.length / Math.max(1, sampleSize)));
  const samples = [];
  for (let i = 0; i < samplePool.length && samples.length < sampleSize; i += step) {
    if (exportRows.length > 0) {
      const exp = exportRows[i];
      const dbQ = dbByRef.get(exp.externalRef);
      samples.push({
        externalRef: exp.externalRef,
        exportValues: {
          name: exp.clientName,
          email: exp.clientEmail,
          phone: exp.clientPhone,
          address: exp.propertyAddress,
          postcode: exp.postcode,
          service: exp.serviceType,
          fee: exp.totalAmount.toFixed(2),
          status: exp.rawStatus || exp.expectedQuoteStatus,
          createdDate: exp.createdYmd,
        },
        crmValues: dbQ
          ? {
              name: dbQ.job?.clientName || dbQ.lead?.clientName || '',
              email: dbQ.job?.clientEmail || dbQ.lead?.clientEmail || '',
              phone: dbQ.job?.clientPhone || dbQ.lead?.clientPhone || '',
              address: dbQ.job?.propertyAddress || dbQ.lead?.propertyAddress || '',
              postcode: dbQ.job?.postcode || dbQ.lead?.postcode || '',
              service: dbQ.job?.serviceType || dbQ.lead?.serviceType || '',
              fee: Number(dbQ.totalAmount || 0).toFixed(2),
              status: dbQ.status,
              createdDate: toYmd(dbQ.createdAt),
            }
          : null,
      });
    } else {
      const dbQ = dbQuotes[i];
      const ref = dbQ.externalRef || dbQ.reference;
      samples.push({
        externalRef: ref,
        exportValues: null,
        crmValues: {
          name: dbQ.job?.clientName || dbQ.lead?.clientName || '',
          email: dbQ.job?.clientEmail || dbQ.lead?.clientEmail || '',
          phone: dbQ.job?.clientPhone || dbQ.lead?.clientPhone || '',
          address: dbQ.job?.propertyAddress || dbQ.lead?.propertyAddress || '',
          postcode: dbQ.job?.postcode || dbQ.lead?.postcode || '',
          service: dbQ.job?.serviceType || dbQ.lead?.serviceType || '',
          fee: Number(dbQ.totalAmount || 0).toFixed(2),
          status: dbQ.status,
          createdDate: toYmd(dbQ.createdAt),
        },
      });
    }
  }

  const passed =
    missingIds.length === 0 &&
    duplicateDbIds.length === 0 &&
    duplicateExportIds.length === 0 &&
    fieldMismatches.length === 0 &&
    feeMonthlyMismatches.length === 0;

  const report = {
    passed,
    csvRows: exportRows.length,
    exportRows: exportRows.length,
    dbCounts: {
      quotes: dbQuotes.length,
      jobs: dbJobs.length,
      leads: dbLeads.length,
      contacts: dbContacts,
      properties: dbProperties,
      companies: dbCompanies,
      notes: dbNotes,
    },
    missingIds,
    missingSampleRefs: missingIds,
    duplicateExportIds,
    duplicateDbIds,
    fieldMismatches,
    needsReviewCount,
    monthlyFees,
    feeMonthlyMismatches,
    samples,
  };

  if (writeReports) {
    fs.mkdirSync(reportsDir, { recursive: true });

    // CSV report
    const csvLines = ['Section,ExternalRef,Field,ExportValue,DatabaseValue'];
    for (const m of fieldMismatches) {
      csvLines.push(['MISMATCH', m.externalRef, m.field, m.exportValue, m.dbValue].map(csvCell).join(','));
    }
    for (const id of missingIds) {
      csvLines.push(['MISSING_IN_DB', id, 'externalRef', id, ''].map(csvCell).join(','));
    }
    for (const mf of monthlyFees) {
      csvLines.push(['MONTHLY_FEE', mf.month, 'totalAmount', mf.exportSum, mf.dbSum].map(csvCell).join(','));
    }
    fs.writeFileSync(path.join(reportsDir, 'import_verification.csv'), csvLines.join('\n'), 'utf8');

    // HTML report
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>SurveyBooker Import Verification Report</title>
<style>body{font-family:Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#0f172a}
table{border-collapse:collapse;width:100%;margin:16px 0;font-size:13px}
th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}
.pass{color:#047857;font-weight:bold}.fail{color:#b91c1c;font-weight:bold}</style></head>
<body>
<h1>SurveyBooker Import Verification Report</h1>
<p>Status: <span class="${passed ? 'pass' : 'fail'}">${passed ? 'PASSED (100% MATCH)' : 'FAILED (EXCEPTIONS FOUND)'}</span></p>
<h2>Entity Counts</h2>
<table><tr><th>Export Rows</th><th>Quotes</th><th>Jobs</th><th>Leads</th><th>Contacts</th><th>Properties</th><th>Companies</th><th>Notes</th><th>Needs Review</th></tr>
<tr><td>${exportRows.length}</td><td>${dbQuotes.length}</td><td>${dbJobs.length}</td><td>${dbLeads.length}</td><td>${dbContacts}</td><td>${dbProperties}</td><td>${dbCompanies}</td><td>${dbNotes}</td><td>${needsReviewCount}</td></tr></table>
<h2>Monthly Fee Totals</h2>
<table><tr><th>Month</th><th>Export Sum (£)</th><th>DB Sum (£)</th><th>Diff (£)</th></tr>
${monthlyFees.map((m) => `<tr><td>${escapeHtml(m.month)}</td><td>${m.exportSum.toFixed(2)}</td><td>${m.dbSum.toFixed(2)}</td><td>${m.diff.toFixed(2)}</td></tr>`).join('')}
</table>
<h2>Field Mismatches (${fieldMismatches.length})</h2>
<table><tr><th>SB ID</th><th>Field</th><th>Export</th><th>Database</th></tr>
${fieldMismatches.slice(0, 200).map((m) => `<tr><td>${escapeHtml(m.externalRef)}</td><td>${escapeHtml(m.field)}</td><td>${escapeHtml(m.exportValue)}</td><td>${escapeHtml(m.dbValue)}</td></tr>`).join('')}
</table>
</body></html>`;
    fs.writeFileSync(path.join(reportsDir, 'import_verification.html'), html, 'utf8');
  }

  return report;
}
