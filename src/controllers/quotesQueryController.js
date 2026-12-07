import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { resolveCanonicalQuoteStatus } from '../utils/quoteStatus.js';

function buildQuotesWhere(query = {}) {
  const {
    status,
    canonicalStatus,
    search,
    clientName,
    address,
    postcode,
    ref,
    importedId,
    source,
    surveyorId,
    dateFrom,
    dateTo,
  } = query;

  const andClauses = [{ deletedAt: null }];

  if (status && status !== 'ALL') {
    andClauses.push({ status: String(status).toUpperCase() });
  }

  if (dateFrom || dateTo) {
    const range = {};
    if (dateFrom) {
      const d = new Date(dateFrom);
      if (!Number.isNaN(d.getTime())) range.gte = d;
    }
    if (dateTo) {
      const d = new Date(dateTo);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(23, 59, 59, 999);
        range.lte = d;
      }
    }
    if (Object.keys(range).length > 0) {
      andClauses.push({ createdAt: range });
    }
  }

  if (importedId && String(importedId).trim()) {
    const q = String(importedId).trim();
    andClauses.push({
      OR: [
        { importedId: { contains: q } },
        { lead: { externalRef: { contains: q } } },
      ],
    });
  }

  if (ref && String(ref).trim()) {
    const q = String(ref).trim();
    andClauses.push({
      OR: [
        { reference: { contains: q } },
        { importedId: { contains: q } },
        { job: { reference: { contains: q } } },
      ],
    });
  }

  if (clientName && String(clientName).trim()) {
    const q = String(clientName).trim();
    andClauses.push({
      OR: [
        { job: { clientName: { contains: q } } },
        { lead: { clientName: { contains: q } } },
      ],
    });
  }

  if (address && String(address).trim()) {
    const q = String(address).trim();
    andClauses.push({
      OR: [
        { job: { propertyAddress: { contains: q } } },
        { lead: { propertyAddress: { contains: q } } },
      ],
    });
  }

  if (postcode && String(postcode).trim()) {
    const q = String(postcode).trim();
    andClauses.push({
      OR: [
        { job: { postcode: { contains: q } } },
        { lead: { postcode: { contains: q } } },
      ],
    });
  }

  if (source && String(source).toUpperCase() !== 'ALL') {
    const srcNorm = String(source).trim();
    const srcUpper = srcNorm.toUpperCase();
    if (srcUpper === 'LSD' || srcUpper === 'LOCAL SURVEYORS DIRECT') {
      andClauses.push({ lead: { source: { in: ['LSD', 'Local Surveyors Direct'] } } });
    } else {
      andClauses.push({ lead: { source: srcNorm } });
    }
  }

  if (surveyorId && surveyorId !== 'ALL') {
    const sId = parseInt(surveyorId, 10);
    if (!Number.isNaN(sId)) {
      andClauses.push({ job: { surveyorId: sId } });
    }
  }

  if (search && String(search).trim()) {
    const q = String(search).trim();
    andClauses.push({
      OR: [
        { reference: { contains: q } },
        { importedId: { contains: q } },
        { job: { reference: { contains: q } } },
        { job: { clientName: { contains: q } } },
        { job: { propertyAddress: { contains: q } } },
        { job: { postcode: { contains: q } } },
        { lead: { clientName: { contains: q } } },
        { lead: { propertyAddress: { contains: q } } },
        { lead: { postcode: { contains: q } } },
        { lead: { externalRef: { contains: q } } },
      ],
    });
  }

  // Canonical status filter mapped to DB predicates for fast indexed querying
  if (canonicalStatus && canonicalStatus !== 'ALL') {
    const cs = String(canonicalStatus).toUpperCase();
    if (cs === 'CANCELLED') {
      andClauses.push({ OR: [{ status: 'REJECTED' }, { job: { cancelled: true } }] });
    } else if (cs === 'BOOKED') {
      andClauses.push({ job: { cancelled: false, stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'] } } });
    } else if (cs === 'PAID') {
      andClauses.push({ job: { cancelled: false, invoices: { some: { status: 'PAID' } } } });
    } else if (cs === 'PAYMENT_CLAIMED') {
      andClauses.push({ job: { cancelled: false, invoices: { some: { status: 'CLAIMED' } } } });
    } else if (cs === 'TERMS_SIGNED') {
      andClauses.push({ job: { cancelled: false, terms: { some: { signed: true } } } });
    } else if (cs === 'TERMS_SENT') {
      andClauses.push({ job: { cancelled: false, terms: { some: { signed: false } } } });
    } else if (cs === 'QUOTE_ACCEPTED') {
      andClauses.push({ status: 'ACCEPTED' });
    } else if (cs === 'QUOTE_SENT') {
      andClauses.push({ status: 'SENT' });
    } else if (cs === 'NEW_VIEWED') {
      andClauses.push({ status: 'DRAFT' });
    }
  }

  return andClauses.length === 1 ? andClauses[0] : { AND: andClauses };
}

const QUOTE_INCLUDE = {
  job: {
    select: {
      id: true,
      reference: true,
      propertyAddress: true,
      postcode: true,
      clientName: true,
      clientEmail: true,
      clientPhone: true,
      serviceType: true,
      stage: true,
      cancelled: true,
      surveyorId: true,
      surveyor: { select: { id: true, name: true } },
      terms: { select: { id: true, signed: true } },
      invoices: { select: { id: true, invoiceNumber: true, status: true, paidAt: true, bacsReference: true } },
    },
  },
  lead: {
    select: {
      id: true,
      reference: true,
      externalRef: true,
      source: true,
      clientName: true,
      clientEmail: true,
      clientPhone: true,
      propertyAddress: true,
      postcode: true,
      serviceType: true,
      viewedAt: true,
    },
  },
};

function enrichQuoteRow(q) {
  const canonical = resolveCanonicalQuoteStatus(q);
  return {
    ...q,
    importedId: q.importedId || q.lead?.externalRef || null,
    clientName: q.job?.clientName || q.lead?.clientName || 'Client',
    clientEmail: q.job?.clientEmail || q.lead?.clientEmail || '',
    propertyAddress: q.job?.propertyAddress || q.lead?.propertyAddress || '',
    postcode: q.job?.postcode || q.lead?.postcode || '',
    serviceType: q.job?.serviceType || q.lead?.serviceType || 'RICS Level 2 Home Survey',
    source: q.lead?.source || 'DIRECT',
    surveyorName: q.job?.surveyor?.name || null,
    canonicalStatus: canonical,
  };
}

async function attachActivityChips(enrichedRows) {
  if (!Array.isArray(enrichedRows) || enrichedRows.length === 0) return enrichedRows;
  const jobIds = [...new Set(enrichedRows.map((r) => r.jobId).filter(Boolean))];
  const leadIds = [...new Set(enrichedRows.map((r) => r.leadId).filter(Boolean))];
  if (jobIds.length === 0 && leadIds.length === 0) return enrichedRows;

  const events = await prisma.activityEvent.findMany({
    where: {
      type: { in: ['QUOTE_VIEWED', 'TERMS_SIGNED'] },
      OR: [
        ...(jobIds.length > 0 ? [{ jobId: { in: jobIds } }] : []),
        ...(leadIds.length > 0 ? [{ leadId: { in: leadIds } }] : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
  });

  return enrichedRows.map((row) => {
    const viewEv = events.find(
      (e) =>
        e.type === 'QUOTE_VIEWED' &&
        (e.metadata?.quoteId === row.id || (row.jobId && e.jobId === row.jobId) || (row.leadId && e.leadId === row.leadId))
    );
    const termsEv = events.find(
      (e) => e.type === 'TERMS_SIGNED' && row.jobId && e.jobId === row.jobId
    );
    return {
      ...row,
      quoteViewedAt: viewEv?.metadata?.firstViewedAt || viewEv?.createdAt || null,
      quoteLastViewedAt: viewEv?.metadata?.lastViewedAt || viewEv?.createdAt || null,
      termsSignedAt: termsEv?.metadata?.signedAt || termsEv?.createdAt || null,
    };
  });
}

export const getQuotesPaginated = async (req, res, next) => {
  try {
    const startMs = Date.now();
    const hasServerQuery = Boolean(
      req.query.page ||
      req.query.limit ||
      req.query.paginated ||
      req.query.search ||
      req.query.clientName ||
      req.query.address ||
      req.query.postcode ||
      req.query.ref ||
      req.query.importedId ||
      req.query.canonicalStatus ||
      req.query.source ||
      req.query.surveyorId ||
      req.query.dateFrom ||
      req.query.dateTo
    );

    const where = buildQuotesWhere(req.query);
    const sortByAllowed = ['createdAt', 'totalAmount', 'status', 'reference'];
    const sortBy = sortByAllowed.includes(req.query.sortBy) ? req.query.sortBy : 'createdAt';
    const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';

    if (!hasServerQuery) {
      const quotes = await prisma.quote.findMany({
        where,
        include: QUOTE_INCLUDE,
        orderBy: { [sortBy]: sortDir },
      });
      const enriched = await attachActivityChips(quotes.map(enrichQuoteRow));
      return ApiResponse.success(res, {
        quotes: enriched,
        total: enriched.length,
      });
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const [rows, total] = await Promise.all([
      prisma.quote.findMany({
        where,
        include: QUOTE_INCLUDE,
        orderBy: { [sortBy]: sortDir },
        skip,
        take: limit,
      }),
      prisma.quote.count({ where }),
    ]);

    const enriched = await attachActivityChips(rows.map(enrichQuoteRow));
    return ApiResponse.success(res, {
      quotes: enriched,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      queryMs: Date.now() - startMs,
    });
  } catch (err) {
    return next(err);
  }
};

function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export const exportQuotesCsv = async (req, res, next) => {
  try {
    const where = buildQuotesWhere(req.query);
    const rows = await prisma.quote.findMany({
      where,
      include: QUOTE_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 20000,
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'QUOTES_CSV_EXPORT',
        details: `${req.user.email} exported ${rows.length} quote(s) (filters: ${JSON.stringify(req.query)})`,
      },
    });

    const header = [
      'Client Name',
      'Property Address',
      'Service',
      'Quote Reference',
      'Imported ID',
      'Fee (ex VAT)',
      'Total (inc VAT)',
      'Date',
      'Postcode',
      'Status',
    ].join(',');

    const lines = rows.map((raw) => {
      const q = enrichQuoteRow(raw);
      return [
        csvEscape(q.clientName),
        csvEscape(q.propertyAddress),
        csvEscape(q.serviceType),
        csvEscape(q.reference),
        csvEscape(q.importedId || ''),
        csvEscape(Number(q.baseFee).toFixed(2)),
        csvEscape(Number(q.totalAmount).toFixed(2)),
        csvEscape(new Date(q.createdAt).toISOString().slice(0, 10)),
        csvEscape(q.postcode),
        csvEscape(q.canonicalStatus.label),
      ].join(',');
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="njs-quotes-export.csv"');
    return res.status(200).send([header, ...lines].join('\n'));
  } catch (err) {
    return next(err);
  }
};

export const listSavedViews = async (req, res, next) => {
  try {
    const scope = String(req.query.scope || 'QUOTES_TABLE');
    const views = await prisma.userPreference.findMany({
      where: { userId: req.user.id, scope },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { views });
  } catch (err) {
    return next(err);
  }
};

export const saveTableView = async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const scope = String(req.body?.scope || 'QUOTES_TABLE');
    const filtersJson = req.body?.filtersJson || {};
    if (!name) throw ApiError.badRequest('View name is required');

    const view = await prisma.userPreference.create({
      data: { userId: req.user.id, scope, name: name.slice(0, 120), filtersJson },
    });
    return ApiResponse.created(res, { view }, 'Saved table view');
  } catch (err) {
    return next(err);
  }
};

export const deleteTableView = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid view ID');
    await prisma.userPreference.deleteMany({
      where: { id, userId: req.user.id },
    });
    return ApiResponse.success(res, { deleted: true });
  } catch (err) {
    return next(err);
  }
};
