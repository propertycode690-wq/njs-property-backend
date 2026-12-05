import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath, pathToFileURL } from 'url';
import { prisma } from '../src/config/db.js';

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

function maskPii(val) {
  if (!val) return '';
  const s = String(val);
  if (s.includes('@')) {
    const [u, d] = s.split('@');
    return `${u.slice(0, 2)}***@${d}`;
  }
  if (s.length <= 3) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function parseMoney(val) {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = String(val).replace(/[£$,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseDateSafe(val) {
  if (!val) return null;
  // Support DD/MM/YYYY or ISO
  const ukMatch = String(val).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (ukMatch) {
    const d = new Date(`${ukMatch[3]}-${ukMatch[2].padStart(2, '0')}-${ukMatch[1].padStart(2, '0')}T12:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function looksLikeMessyAddress(address, clientName) {
  if (!address) return true;
  if (clientName && address.toLowerCase().trim() === clientName.toLowerCase().trim()) return true;
  // No digits and no comma in address often indicates a name-only messy cell
  if (!/\d/.test(address) && !address.includes(',') && address.split(/\s+/).length <= 3) return true;
  return false;
}

async function* streamCsvRows(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  let headers = null;
  let row = [];
  let cur = '';
  let inQuotes = false;

  const emitRow = (cols) => {
    if (!cols.some((c) => c !== '')) return null;
    if (!headers) {
      headers = cols;
      return null;
    }
    const obj = {};
    for (let i = 0; i < headers.length; i += 1) {
      obj[headers[i]] = cols[i] ?? '';
    }
    return { headers, row: obj };
  };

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
      const item = emitRow(row);
      if (item) yield item;
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  row.push(cur.trim());
  const last = emitRow(row);
  if (last) yield last;
}

export async function runSurveyBookerImport({
  filePath,
  mode = 'dry-run',
  mappingPath = DEFAULT_MAPPING_PATH,
  createdBy = 'cli-importer',
  batchSize = 500,
} = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Import file not found: ${filePath}`);
  }
  const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
  const externalSource = mapping.externalSource || 'SurveyBooker';
  const sourceLabel = mapping.sourceLabel || 'SurveyBooker (imported)';

  if (mode === 'inspect') {
    let headers = [];
    let totalRows = 0;
    const samples = [];
    for await (const item of streamCsvRows(filePath)) {
      headers = item.headers;
      totalRows += 1;
      if (samples.length < 5) {
        samples.push({
          ...item.row,
          Name: item.row.Name ? maskPii(item.row.Name) : undefined,
          Email: item.row.Email ? maskPii(item.row.Email) : undefined,
          Phone: item.row.Phone ? maskPii(item.row.Phone) : undefined,
        });
      }
    }
    return { mode: 'inspect', headers, totalRows, samples };
  }

  let batch = null;
  if (mode === 'commit') {
    batch = await prisma.importBatch.create({
      data: {
        fileName: path.basename(filePath),
        source: externalSource,
        status: 'RUNNING',
        createdBy,
      },
    });
  }

  let totalRows = 0;
  let insertedCount = 0;
  let skippedCount = 0;
  let warningCount = 0;
  const warnings = [];

  // In-memory dedupe caches for Contacts, Properties, Companies, and existing externalRefs
  const existingQuotes = await prisma.quote.findMany({
    where: { externalSource },
    select: { externalRef: true },
  });
  const seenRefs = new Set(existingQuotes.map((q) => q.externalRef).filter(Boolean));

  const contactByEmail = new Map();
  for (const c of await prisma.contact.findMany({ select: { id: true, email: true } })) {
    if (c.email) contactByEmail.set(c.email.toLowerCase(), c.id);
  }
  const propByKey = new Map();
  for (const p of await prisma.property.findMany({ select: { id: true, postcode: true, addressLine1: true } })) {
    propByKey.set(`${p.postcode.toUpperCase()}::${p.addressLine1.toLowerCase()}`, p.id);
  }
  const companyByName = new Map();
  for (const co of await prisma.company.findMany({ select: { id: true, name: true } })) {
    companyByName.set(co.name.toLowerCase().trim(), co.id);
  }

  let buffer = [];

  const flushBatch = async (items) => {
    if (items.length === 0) return;
    if (mode !== 'commit') {
      for (const item of items) {
        if (seenRefs.has(item.externalRef)) {
          skippedCount += 1;
        } else {
          seenRefs.add(item.externalRef);
          insertedCount += 1;
        }
      }
      return;
    }

    await prisma.$transaction(
      async (tx) => {
        const toInsert = [];
        const newCompanies = [];
        const newContacts = [];
        const newProps = [];

        for (const item of items) {
          if (seenRefs.has(item.externalRef)) {
            skippedCount += 1;
            continue;
          }
          seenRefs.add(item.externalRef);

          if (item.companyName) {
            const cKey = item.companyName.toLowerCase().trim();
            if (!companyByName.has(cKey)) {
              companyByName.set(cKey, -1);
              newCompanies.push({ name: item.companyName, type: 'AGENCY', status: 'ACTIVE', importBatchId: batch.id });
            }
          }
          if (item.clientEmail) {
            const eKey = item.clientEmail.toLowerCase();
            if (!contactByEmail.has(eKey)) {
              contactByEmail.set(eKey, -1);
              newContacts.push({
                name: item.clientName || 'Imported Client',
                email: eKey,
                phone: item.clientPhone || null,
                type: 'CLIENT',
                importBatchId: batch.id,
              });
            }
          }
          if (item.propertyAddress && item.postcode) {
            const pKey = `${item.postcode.toUpperCase()}::${item.propertyAddress.toLowerCase()}`;
            if (!propByKey.has(pKey)) {
              propByKey.set(pKey, -1);
              newProps.push({
                addressLine1: item.propertyAddress.slice(0, 191),
                postcode: item.postcode.slice(0, 16).toUpperCase(),
                importBatchId: batch.id,
              });
            }
          }
          toInsert.push(item);
        }

        if (toInsert.length === 0) return;

        if (newCompanies.length > 0) {
          await tx.company.createMany({ data: newCompanies });
          const createdComps = await tx.company.findMany({
            where: { importBatchId: batch.id },
            select: { id: true, name: true },
          });
          for (const co of createdComps) companyByName.set(co.name.toLowerCase().trim(), co.id);
        }

        if (newContacts.length > 0) {
          await tx.contact.createMany({ data: newContacts });
          const createdContacts = await tx.contact.findMany({
            where: { importBatchId: batch.id },
            select: { id: true, email: true },
          });
          for (const c of createdContacts) {
            if (c.email) contactByEmail.set(c.email.toLowerCase(), c.id);
          }
        }

        if (newProps.length > 0) {
          await tx.property.createMany({ data: newProps });
          const createdProps = await tx.property.findMany({
            where: { importBatchId: batch.id },
            select: { id: true, postcode: true, addressLine1: true },
          });
          for (const p of createdProps) {
            propByKey.set(`${p.postcode.toUpperCase()}::${p.addressLine1.toLowerCase()}`, p.id);
          }
        }

        const leadRows = toInsert.map((item) => {
          const companyId = item.companyName ? companyByName.get(item.companyName.toLowerCase().trim()) || null : null;
          const njsRef = `SB-${item.externalRef}`;
          return {
            reference: `LD-${njsRef}`,
            clientName: item.clientName || 'Imported Client',
            clientEmail: item.clientEmail || `imported-${item.externalRef}@historical.local`,
            clientPhone: item.clientPhone || null,
            propertyAddress: item.propertyAddress || 'Unknown Address',
            postcode: item.postcode || 'UNKNOWN',
            serviceType: item.serviceType || 'RICS Level 2 Home Survey',
            estimatedValue: item.totalAmount,
            source: sourceLabel,
            externalSource,
            externalRef: item.externalRef,
            isHistorical: true,
            importBatchId: batch.id,
            needsReview: item.needsReview,
            status: item.statusObj.leadStatus,
            companyId: companyId > 0 ? companyId : null,
            createdAt: item.createdAt,
          };
        });
        await tx.lead.createMany({ data: leadRows, skipDuplicates: true });

        const createdLeads = await tx.lead.findMany({
          where: { importBatchId: batch.id, externalRef: { in: toInsert.map((i) => i.externalRef) } },
          select: { id: true, externalRef: true },
        });
        const leadIdByRef = new Map(createdLeads.map((l) => [l.externalRef, l.id]));

        const jobRows = toInsert.map((item) => {
          const companyId = item.companyName ? companyByName.get(item.companyName.toLowerCase().trim()) || null : null;
          const contactId = item.clientEmail ? contactByEmail.get(item.clientEmail.toLowerCase()) || null : null;
          const propertyId =
            item.propertyAddress && item.postcode
              ? propByKey.get(`${item.postcode.toUpperCase()}::${item.propertyAddress.toLowerCase()}`) || null
              : null;
          const njsRef = `SB-${item.externalRef}`;
          return {
            reference: njsRef,
            externalSource,
            externalRef: item.externalRef,
            isHistorical: true,
            importBatchId: batch.id,
            needsReview: item.needsReview,
            stage: item.statusObj.jobStage,
            cancelled: Boolean(item.statusObj.cancelled),
            serviceType: item.serviceType || 'RICS Level 2 Home Survey',
            propertyAddress: item.propertyAddress || 'Unknown Address',
            postcode: item.postcode || 'UNKNOWN',
            clientName: item.clientName || 'Imported Client',
            clientEmail: item.clientEmail || `imported-${item.externalRef}@historical.local`,
            clientPhone: item.clientPhone || null,
            leadId: leadIdByRef.get(item.externalRef) || null,
            companyId: companyId > 0 ? companyId : null,
            agentCompanyId: companyId > 0 ? companyId : null,
            contactId: contactId > 0 ? contactId : null,
            propertyId: propertyId > 0 ? propertyId : null,
            createdAt: item.createdAt,
          };
        });
        await tx.job.createMany({ data: jobRows, skipDuplicates: true });

        const createdJobs = await tx.job.findMany({
          where: { importBatchId: batch.id, externalRef: { in: toInsert.map((i) => i.externalRef) } },
          select: { id: true, externalRef: true },
        });
        const jobIdByRef = new Map(createdJobs.map((j) => [j.externalRef, j.id]));

        const quoteRows = toInsert.map((item) => {
          const njsRef = `SB-${item.externalRef}`;
          return {
            reference: `Q-${njsRef}`,
            importedId: item.yourId || item.externalRef,
            externalSource,
            externalRef: item.externalRef,
            isHistorical: true,
            importBatchId: batch.id,
            needsReview: item.needsReview,
            jobId: jobIdByRef.get(item.externalRef) || null,
            leadId: leadIdByRef.get(item.externalRef) || null,
            baseFee: item.baseFee,
            vatRate: 0,
            vatAmount: item.vatAmount,
            totalAmount: item.totalAmount,
            status: item.statusObj.quoteStatus,
            createdAt: item.createdAt,
          };
        });
        await tx.quote.createMany({ data: quoteRows, skipDuplicates: true });

        insertedCount += toInsert.length;
      },
      { timeout: 60000, maxWait: 10000 }
    );
  };

  try {
    for await (const { row } of streamCsvRows(filePath)) {
      totalRows += 1;
      const surveyId = resolveField(row, mapping.columns.surveyId);
      const yourId = resolveField(row, mapping.columns.yourId);
      const externalRef = surveyId || yourId || `ROW-${totalRows}`;
      const clientName = resolveField(row, mapping.columns.clientName);
      const clientEmail = resolveField(row, mapping.columns.clientEmail);
      const clientPhone = resolveField(row, mapping.columns.clientPhone);
      const propertyAddress = resolveField(row, mapping.columns.propertyAddress);
      const postcode = resolveField(row, mapping.columns.postcode) || extractPostcodeFromAddress(propertyAddress);
      const serviceType = resolveField(row, mapping.columns.serviceType);
      const rawStatus = resolveField(row, mapping.columns.status);
      const companyName = resolveField(row, mapping.columns.companyName);

      const baseFeeRaw = parseMoney(resolveField(row, mapping.columns.baseFee));
      const vatRaw = parseMoney(resolveField(row, mapping.columns.vatAmount));
      const totalRaw = parseMoney(resolveField(row, mapping.columns.totalAmount));
      const baseFee = baseFeeRaw ?? totalRaw ?? 0;
      const vatAmount = vatRaw ?? 0;
      const totalAmount = totalRaw ?? baseFee + vatAmount;

      const createdAt = parseDateSafe(resolveField(row, mapping.columns.createdAt)) || new Date();

      const mappedStatus = mapping.statusMap[rawStatus.toLowerCase()];
      const unknownStatus = !mappedStatus;
      const messyAddr = looksLikeMessyAddress(propertyAddress, clientName);
      const needsReview = unknownStatus || messyAddr;

      if (needsReview) {
        warningCount += 1;
        if (warnings.length < 50) {
          warnings.push({
            row: totalRows,
            externalRef,
            reason: unknownStatus ? `Unknown status '${rawStatus}'` : 'Messy/incomplete address',
          });
        }
      }

      buffer.push({
        externalRef,
        yourId,
        clientName,
        clientEmail,
        clientPhone,
        propertyAddress,
        postcode,
        serviceType,
        baseFee,
        vatAmount,
        totalAmount,
        createdAt,
        companyName,
        needsReview,
        statusObj: mappedStatus || { quoteStatus: 'DRAFT', jobStage: 'QUOTE_ISSUED', leadStatus: 'QUOTE_SENT' },
      });

      if (buffer.length >= batchSize) {
        await flushBatch(buffer);
        buffer = [];
      }
    }

    if (buffer.length > 0) {
      await flushBatch(buffer);
    }

    if (batch) {
      await prisma.importBatch.update({
        where: { id: batch.id },
        data: {
          totalRows,
          insertedCount,
          skippedCount,
          warningCount,
          status: 'COMPLETED',
          finishedAt: new Date(),
        },
      });
    }

    return {
      mode,
      batchId: batch?.id || null,
      totalRows,
      insertedCount,
      skippedCount,
      warningCount,
      warnings,
    };
  } catch (err) {
    if (batch) {
      await prisma.importBatch.update({
        where: { id: batch.id },
        data: { status: 'FAILED', finishedAt: new Date(), notes: err.message },
      });
    }
    throw err;
  }
}

export async function rollbackImportBatch(batchId) {
  const id = parseInt(batchId, 10);
  if (Number.isNaN(id) || id <= 0) {
    throw new Error(`Invalid batchId: ${batchId}`);
  }

  const result = await prisma.$transaction(async (tx) => {
    const quotesDel = await tx.quote.deleteMany({ where: { importBatchId: id } });
    const jobsDel = await tx.job.deleteMany({ where: { importBatchId: id } });
    const leadsDel = await tx.lead.deleteMany({ where: { importBatchId: id } });
    const contactsDel = await tx.contact.deleteMany({ where: { importBatchId: id } });
    const propsDel = await tx.property.deleteMany({ where: { importBatchId: id } });
    const compsDel = await tx.company.deleteMany({ where: { importBatchId: id } });

    await tx.importBatch.update({
      where: { id },
      data: { status: 'ROLLED_BACK', finishedAt: new Date() },
    });

    return {
      batchId: id,
      quotesDeleted: quotesDel.count,
      jobsDeleted: jobsDel.count,
      leadsDeleted: leadsDel.count,
      contactsDeleted: contactsDel.count,
      propertiesDeleted: propsDel.count,
      companiesDeleted: compsDel.count,
    };
  }, { timeout: 60000, maxWait: 10000 });

  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rollbackIdx = args.indexOf('--rollback');
  if (rollbackIdx !== -1) {
    const batchId = args[rollbackIdx + 1];
    rollbackImportBatch(batchId)
      .then((res) => {
        console.log('[SurveyBooker Rollback]', JSON.stringify(res, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error('[SurveyBooker Rollback Error]', err);
        process.exit(1);
      });
  } else {
    const mode = args.includes('--inspect') ? 'inspect' : args.includes('--commit') ? 'commit' : 'dry-run';
    const fileArg = args.find((a) => !a.startsWith('--'));
    runSurveyBookerImport({ filePath: fileArg, mode })
      .then((res) => {
        console.log('[SurveyBooker Import]', JSON.stringify(res, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error('[SurveyBooker Import Error]', err);
        process.exit(1);
      });
  }
}
