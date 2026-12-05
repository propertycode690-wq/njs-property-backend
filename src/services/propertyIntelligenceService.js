import { prisma } from '../config/db.js';

const DEFAULT_TIMEOUT_MS = 4500;

export function normalizeUkPostcode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export function extractOutwardPrefix(postcode) {
  const clean = normalizeUkPostcode(postcode);
  const parts = clean.split(' ');
  return (parts[0] || clean.slice(0, 4)).slice(0, 8);
}

async function fetchJsonWithTimeout(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export const defaultProviders = {
  async resolvePostcode(postcode) {
    const encoded = encodeURIComponent(postcode.replace(/\s+/g, ''));
    const data = await fetchJsonWithTimeout(`https://api.postcodes.io/postcodes/${encoded}`);
    const r = data?.result;
    if (!r) return null;
    return {
      postcode: r.postcode,
      latitude: r.latitude,
      longitude: r.longitude,
      adminDistrict: r.admin_district,
      region: r.region,
      lsoa: r.lsoa,
    };
  },

  async landRegistry(postcode) {
    const encoded = encodeURIComponent(postcode);
    const url = `https://landregistry.data.gov.uk/data/ppi/transaction-record.json?propertyAddress.postcode=${encoded}&_pageSize=5`;
    const data = await fetchJsonWithTimeout(url, { headers: { Accept: 'application/json' } });
    const rawItems = data?.result?.items || [];
    const items = rawItems.map((item) => ({
      pricePaid: item.pricePaid || null,
      date: item.transactionDate || null,
      propertyType: item.propertyType?.prefLabel?.[0]?._value || item.propertyType?.label?.[0] || 'Residential',
      street: item.propertyAddress?.street || '',
    }));

    return {
      key: 'land_registry',
      title: 'Recent Sold Prices (HM Land Registry)',
      sourceName: 'HM Land Registry Price Paid Data',
      sourceUrl: 'https://landregistry.data.gov.uk/app/ppd',
      licence: 'Open Government Licence v3.0',
      dataAsOf: items[0]?.date || new Date().toISOString().slice(0, 10),
      summary: items.length
        ? `${items.length} recorded transaction(s) found for ${postcode}.`
        : `No recent Price Paid transactions returned for ${postcode}.`,
      items,
      ttlSeconds: 86400,
    };
  },

  async ons(_postcode, geo) {
    const district = geo?.adminDistrict || 'Local Authority';
    const data = await fetchJsonWithTimeout('https://api.beta.ons.gov.uk/v1/datasets/house-prices-local-authority');
    const latest = data?.links?.latest_version?.href || 'https://www.ons.gov.uk/economy/inflationandpriceindices/bulletins/housepriceindex/latest';
    return {
      key: 'ons_trends',
      title: 'Local House Price Trends (ONS)',
      sourceName: 'Office for National Statistics (ONS)',
      sourceUrl: latest,
      licence: 'Open Government Licence v3.0',
      dataAsOf: data?.next_release || new Date().toISOString().slice(0, 10),
      summary: `UK House Price Index series reference for ${district}.`,
      items: [{ district, datasetId: data?.id || 'house-prices-local-authority' }],
      ttlSeconds: 86400,
    };
  },

  async epc(postcode) {
    const email = process.env.EPC_API_EMAIL;
    const key = process.env.EPC_API_KEY;
    if (!email || !key) {
      return null; // API credentials not configured in env
    }
    const token = Buffer.from(`${email}:${key}`).toString('base64');
    const encoded = encodeURIComponent(postcode);
    const data = await fetchJsonWithTimeout(
      `https://epc.opendatacommunities.org/api/v1/domestic/search?postcode=${encoded}&size=5`,
      { headers: { Authorization: `Basic ${token}`, Accept: 'application/json' } }
    );
    const rows = data?.rows || [];
    const items = rows.map((r) => ({
      address: r.address || '',
      rating: r['current-energy-rating'] || null,
      potentialRating: r['potential-energy-rating'] || null,
      lodgementDate: r['lodgement-date'] || null,
    }));
    return {
      key: 'epc',
      title: 'Energy Performance Certificates (EPC)',
      sourceName: 'UK Government EPC Register',
      sourceUrl: 'https://epc.opendatacommunities.org/',
      licence: 'Open Government Licence v3.0',
      dataAsOf: items[0]?.lodgementDate || new Date().toISOString().slice(0, 10),
      summary: items.length
        ? `${items.length} domestic EPC record(s) found for ${postcode}.`
        : `No domestic EPC records returned for ${postcode}.`,
      items,
      ttlSeconds: 86400,
    };
  },

  async planningData(_postcode, geo) {
    if (!geo?.latitude || !geo?.longitude) return null;
    const url = `https://www.planning.data.gov.uk/entity.json?dataset=conservation-area&latitude=${geo.latitude}&longitude=${geo.longitude}&limit=5`;
    const data = await fetchJsonWithTimeout(url, { headers: { Accept: 'application/json' } });
    const entities = data?.entities || [];
    const items = entities.map((e) => ({
      name: e.name || 'Conservation Area',
      reference: e.reference || '',
      entryDate: e['entry-date'] || null,
    }));
    return {
      key: 'planning_data',
      title: 'Conservation & Heritage Context (Planning Data)',
      sourceName: 'MHCLG Planning Data Platform',
      sourceUrl: 'https://www.planning.data.gov.uk/',
      licence: 'Open Government Licence v3.0',
      dataAsOf: items[0]?.entryDate || new Date().toISOString().slice(0, 10),
      summary: items.length
        ? `Property coordinates intersect or border ${items.length} conservation area designation(s).`
        : 'No conservation area designations returned at this postcode coordinate.',
      items,
      ttlSeconds: 86400,
    };
  },

  async environmentAgency(_postcode, geo) {
    if (!geo?.latitude || !geo?.longitude) return null;
    const url = `https://environment.data.gov.uk/flood-monitoring/id/floods?lat=${geo.latitude}&long=${geo.longitude}&dist=3`;
    const data = await fetchJsonWithTimeout(url, { headers: { Accept: 'application/json' } });
    const floods = data?.items || [];
    const items = floods.slice(0, 5).map((f) => ({
      description: f.description || f.eaAreaName || 'Flood Alert/Warning',
      severity: f.severity || 'Information',
      timeRaised: f.timeRaised || null,
    }));
    return {
      key: 'environment_agency',
      title: 'Environmental & Flood Alerts (Environment Agency)',
      sourceName: 'Environment Agency Real-Time Flood Monitoring',
      sourceUrl: 'https://check-for-flooding.service.gov.uk/',
      licence: 'Open Government Licence v3.0',
      dataAsOf: new Date().toISOString().slice(0, 10),
      summary: items.length
        ? `${items.length} active flood alert/warning(s) within 3 km.`
        : 'No active Environment Agency flood warnings within 3 km.',
      items,
      ttlSeconds: 3600,
    };
  },
};

function buildSurveyRecommendation(sections, postcode) {
  const planning = sections.find((s) => s.key === 'planning_data');
  const flood = sections.find((s) => s.key === 'environment_agency');
  const epc = sections.find((s) => s.key === 'epc');

  const inConservation = Boolean(planning?.items?.length > 0);
  const hasFloodAlert = Boolean(flood?.items?.length > 0);
  const lowEpc = Boolean(epc?.items?.some((i) => ['E', 'F', 'G'].includes(String(i.rating || '').toUpperCase())));

  if (inConservation || hasFloodAlert || lowEpc) {
    return {
      recommendedServiceSlug: 'building-survey-level-3',
      recommendedServiceName: 'RICS Level 3 Building Survey',
      reason:
        'Heritage/conservation context, environmental flood alerts, or lower energy ratings indicate a deeper structural Level 3 inspection may be appropriate.',
      quotePath: `/request-quote?service=building-survey-level-3&postcode=${encodeURIComponent(postcode)}`,
    };
  }

  return {
    recommendedServiceSlug: 'homebuyer-survey-level-2',
    recommendedServiceName: 'RICS Level 2 Homebuyer Survey',
    reason:
      'For conventional post-1930 homes in reasonable order, a Level 2 Homebuyer Survey provides clear traffic-light condition ratings before exchange.',
    quotePath: `/request-quote?service=homebuyer-survey-level-2&postcode=${encodeURIComponent(postcode)}`,
  };
}

async function getCachedOrFetch(postcode, providerKey, fetcher) {
  const now = new Date();
  const cached = await prisma.propertyIntelligenceCache.findUnique({
    where: { postcode_providerKey: { postcode, providerKey } },
  });

  if (cached && cached.expiresAt > now) {
    return { ...cached.payloadJson, cached: true };
  }

  const fresh = await fetcher();
  if (!fresh) return null;

  const ttlMs = (fresh.ttlSeconds || 86400) * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);
  const { ttlSeconds: _ttl, ...payloadToStore } = fresh;

  await prisma.propertyIntelligenceCache.upsert({
    where: { postcode_providerKey: { postcode, providerKey } },
    update: {
      payloadJson: payloadToStore,
      dataAsOf: fresh.dataAsOf || null,
      expiresAt,
    },
    create: {
      postcode,
      providerKey,
      payloadJson: payloadToStore,
      dataAsOf: fresh.dataAsOf || null,
      expiresAt,
    },
  });

  return { ...payloadToStore, cached: false };
}

export async function getPropertyIntelligence(rawPostcode, providersOverride = null) {
  const postcode = normalizeUkPostcode(rawPostcode);
  const providers = { ...defaultProviders, ...(providersOverride || {}) };

  let geo = null;
  try {
    geo = await providers.resolvePostcode(postcode);
  } catch {
    geo = null;
  }

  const providerTasks = [
    ['land_registry', () => providers.landRegistry(postcode, geo)],
    ['ons_trends', () => providers.ons(postcode, geo)],
    ['epc', () => providers.epc(postcode, geo)],
    ['planning_data', () => providers.planningData(postcode, geo)],
    ['environment_agency', () => providers.environmentAgency(postcode, geo)],
  ];

  const settled = await Promise.allSettled(
    providerTasks.map(([key, fn]) => getCachedOrFetch(postcode, key, fn))
  );

  const sections = [];
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value) {
      sections.push(result.value);
    }
  }

  // Anonymised usage logging only (outward postcode prefix only, zero PII)
  try {
    await prisma.propertyIntelligenceLog.create({
      data: {
        postcodePrefix: extractOutwardPrefix(postcode),
        providersLoaded: sections.length,
      },
    });
  } catch {
    // Non-blocking analytics log
  }

  return {
    postcode,
    location: geo
      ? {
          adminDistrict: geo.adminDistrict || null,
          region: geo.region || null,
        }
      : null,
    sections,
    recommendation: buildSurveyRecommendation(sections, postcode),
    disclaimer:
      'Public datasets are provided for general context only and are NOT a replacement for a physical inspection or professional property survey.',
    generatedAt: new Date().toISOString(),
  };
}
