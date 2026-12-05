import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';

const SERVICE_ALIASES = {
  'level-2-with-valuation': 'RICS Level 2 Home Survey (with Valuation)',
  'level 2 with valuation': 'RICS Level 2 Home Survey (with Valuation)',
  'level 2 home survey (with valuation)': 'RICS Level 2 Home Survey (with Valuation)',
  'level-3-with-valuation': 'RICS Level 3 Building Survey (with Valuation)',
  'level 3 with valuation': 'RICS Level 3 Building Survey (with Valuation)',
  'level 3 building survey (with valuation)': 'RICS Level 3 Building Survey (with Valuation)',
  'level-2': 'RICS Level 2 Home Survey',
  'level 2': 'RICS Level 2 Home Survey',
  'homebuyer': 'RICS Level 2 Home Survey',
  'level-3': 'RICS Level 3 Building Survey',
  'level 3': 'RICS Level 3 Building Survey',
  'building survey': 'RICS Level 3 Building Survey',
  'valuation': 'Residential Property Valuation',
  'red book': 'Residential Property Valuation',
  'damp': 'Damp Survey',
  'defect': 'Defect Inspection',
  'snagging': 'New Build Snagging Report',
  'expert-witness': 'Expert Witness (CPR Part 35)',
  'expert witness': 'Expert Witness (CPR Part 35)',
};

export function normalizeServiceName(raw = '') {
  const s = String(raw || '').trim();
  const lower = s.toLowerCase();
  for (const [alias, canonical] of Object.entries(SERVICE_ALIASES)) {
    if (lower === alias || lower.includes(alias)) return canonical;
  }
  return s;
}

export async function getPricingSettings() {
  const keys = ['vat_rate', 'vat_registered', 'quote_valid_days', 'coverage_postcode_prefixes'];
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: keys } },
  });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

  const vatRegistered = map.vat_registered !== 'false';
  const rawVat = Number(map.vat_rate ?? 20);
  const vatRate = vatRegistered && Number.isFinite(rawVat) && rawVat >= 0 ? new Prisma.Decimal(rawVat) : new Prisma.Decimal(0);
  const validDays = Math.max(1, parseInt(map.quote_valid_days || '14', 10) || 14);
  const coveragePrefixes = (map.coverage_postcode_prefixes || '')
    .split(',')
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);

  return { vatRegistered, vatRate, validDays, coveragePrefixes };
}

function parseValueBand(approxValue) {
  if (approxValue === undefined || approxValue === null || approxValue === '') return null;
  if (typeof approxValue === 'number' && Number.isFinite(approxValue)) return new Prisma.Decimal(approxValue);
  const s = String(approxValue).toLowerCase().trim();
  if (s === 'under-350k') return new Prisma.Decimal(250000);
  if (s === '350-500k') return new Prisma.Decimal(425000);
  if (s === '500-750k') return new Prisma.Decimal(625000);
  if (s === '750-1m') return new Prisma.Decimal(875000);
  if (s === 'over-1m') return new Prisma.Decimal(1250000);
  const numeric = Number(s.replace(/[^0-9.]/g, ''));
  return Number.isFinite(numeric) && numeric > 0 ? new Prisma.Decimal(numeric) : null;
}

function parseInclusions(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // plain text fallback
  }
  return String(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Compute an authoritative quote estimate strictly from DB RateCard + PricingRule + SystemSetting.
 * Never trusts any client-supplied price or fee.
 */
export async function calculateQuoteEstimate(input = {}) {
  const { vatRegistered, vatRate, validDays, coveragePrefixes } = await getPricingSettings();
  const validUntil = new Date(Date.now() + validDays * 24 * 60 * 60 * 1000);

  const postcode = String(input.postcode || '').trim().toUpperCase();
  const propertyType = String(input.propertyType || 'all').trim().toLowerCase();
  const bedrooms = parseInt(input.bedrooms ?? 3, 10) || 3;
  const ageBand = String(input.ageBand || 'all').trim().toLowerCase();
  const propertyAge = input.propertyAge !== undefined && input.propertyAge !== '' ? parseInt(input.propertyAge, 10) : null;
  const propertyValue = parseValueBand(input.propertyValue ?? input.approxValue);
  const listedBuilding = Boolean(input.listedBuilding);
  const unusualProperty = Boolean(input.unusualProperty);
  const extras = Array.isArray(input.extras) ? input.extras.map((e) => String(e).toLowerCase().trim()) : [];
  const canonicalService = normalizeServiceName(input.serviceType || input.service || '');

  const manualReviewResponse = (reason) => ({
    manualReviewRequired: true,
    reason,
    rateCardId: null,
    service: canonicalService || String(input.serviceType || ''),
    priceExclVat: null,
    vatRegistered,
    vatRate: vatRate.toFixed(2),
    vatAmount: null,
    totalInclVat: null,
    validForDays: validDays,
    validUntil: validUntil.toISOString(),
    inclusions: [],
    breakdown: [],
  });

  if (!postcode || postcode.length < 3) {
    return manualReviewResponse('A valid UK postcode is required to check coverage and pricing.');
  }

  if (unusualProperty) {
    return manualReviewResponse('Unusual or non-standard property flagged for bespoke surveyor review.');
  }

  if (coveragePrefixes.length > 0) {
    const inCoverage = coveragePrefixes.some((prefix) => postcode.startsWith(prefix));
    if (!inCoverage) {
      return manualReviewResponse(`Postcode ${postcode} is outside our standard instant-quote coverage area.`);
    }
  }

  const now = new Date();
  const candidates = await prisma.rateCard.findMany({
    where: {
      active: true,
      validFrom: { lte: now },
      OR: [{ validTo: null }, { validTo: { gte: now } }],
      bedroomsMin: { lte: bedrooms },
      bedroomsMax: { gte: bedrooms },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });

  const matchingCard = candidates.find((c) => {
    const cardService = normalizeServiceName(c.service).toLowerCase();
    if (cardService !== canonicalService.toLowerCase()) return false;

    const cardPropType = String(c.propertyType || 'all').toLowerCase();
    if (cardPropType !== 'all' && cardPropType !== propertyType) return false;

    const cardAgeBand = String(c.ageBand || 'all').toLowerCase();
    if (cardAgeBand !== 'all' && ageBand !== 'all' && cardAgeBand !== ageBand) return false;

    if (propertyValue !== null) {
      if (c.valueBandMin !== null && propertyValue.lessThan(c.valueBandMin)) return false;
      if (c.valueBandMax !== null && propertyValue.greaterThan(c.valueBandMax)) return false;
    }

    return true;
  });

  if (!matchingCard) {
    return manualReviewResponse(
      'No approved rate card matches this property/service combination. Request a manual review for a bespoke fixed-fee quotation.'
    );
  }

  const baseFee = new Prisma.Decimal(matchingCard.baseFee).toDecimalPlaces(2);
  const activeRules = await prisma.pricingRule.findMany({
    where: { active: true },
    orderBy: { id: 'asc' },
  });

  const breakdown = [
    {
      label: `Base Fee (${matchingCard.service})`,
      type: 'BASE',
      amount: baseFee.toFixed(2),
    },
  ];

  let surchargeTotal = new Prisma.Decimal(0);
  let hasListedRule = false;

  for (const rule of activeRules) {
    const rType = String(rule.ruleType || '').toUpperCase();
    const matchVal = String(rule.matchValue || '').trim();
    let applies = false;

    if (rType === 'POSTCODE_PREFIX' && matchVal) {
      const prefixes = matchVal.split(',').map((p) => p.trim().toUpperCase()).filter(Boolean);
      applies = prefixes.some((p) => postcode.startsWith(p));
    } else if (rType === 'LISTED_BUILDING') {
      hasListedRule = true;
      applies = listedBuilding;
    } else if (rType === 'AGE_OVER' && matchVal) {
      const thresholdYear = parseInt(matchVal, 10);
      if (Number.isFinite(thresholdYear) && propertyAge !== null && propertyAge < thresholdYear) {
        applies = true;
      } else if (ageBand === 'pre-1900' && thresholdYear >= 1900) {
        applies = true;
      }
    } else if (rType === 'EXTRA' && matchVal) {
      applies = extras.includes(matchVal.toLowerCase());
    }

    if (applies) {
      const ruleVal = new Prisma.Decimal(rule.amount);
      const added =
        String(rule.surchargeType).toUpperCase() === 'PERCENT'
          ? baseFee.mul(ruleVal).div(100).toDecimalPlaces(2)
          : ruleVal.toDecimalPlaces(2);
      surchargeTotal = surchargeTotal.add(added);
      breakdown.push({
        label: rule.name,
        type: rType,
        amount: added.toFixed(2),
      });
    }
  }

  if (listedBuilding && !hasListedRule) {
    return manualReviewResponse('Listed buildings require manual surveyor assessment.');
  }

  const priceExclVat = baseFee.add(surchargeTotal).toDecimalPlaces(2);
  const vatAmount = vatRegistered
    ? priceExclVat.mul(vatRate).div(100).toDecimalPlaces(2)
    : new Prisma.Decimal(0);
  const totalInclVat = priceExclVat.add(vatAmount).toDecimalPlaces(2);

  return {
    manualReviewRequired: false,
    reason: null,
    rateCardId: matchingCard.id,
    service: matchingCard.service,
    priceExclVat: priceExclVat.toFixed(2),
    vatRegistered,
    vatRate: vatRate.toFixed(2),
    vatAmount: vatAmount.toFixed(2),
    totalInclVat: totalInclVat.toFixed(2),
    validForDays: validDays,
    validUntil: validUntil.toISOString(),
    inclusions: parseInclusions(matchingCard.inclusions),
    breakdown,
  };
}
