/**
 * PROPOSED Local Surveyors Direct (LSD) -> NJS Property Group Service Mapping.
 * Editable config; client must confirm final mappings before go-live.
 *
 * Matching is case-insensitive and ignores extra whitespace (including inside parentheses,
 * e.g. "Valuation Surveys ( Domestic)" == "Valuation Surveys (Domestic)").
 * Unknown or unmapped services never fail webhook ingestion; they map to
 * "General / needs review" with needsReview = true.
 */

export const normalizeLsdServiceName = (name) =>
  String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .toLowerCase();

const RAW_LSD_SERVICE_MAP = [
  ['Homebuyer Survey', { serviceType: 'Level 2 Home Survey', needsReview: false }],
  ['Building Surveys', { serviceType: 'Level 3 Building Survey', needsReview: false }],
  ['Home Survey and Valuation', { serviceType: 'General / needs review', needsReview: true }],
  ['Valuation Surveys ( Domestic)', { serviceType: 'Valuation', needsReview: false }],
  ['Valuation Survey - Home Reinstatement', { serviceType: 'Valuation', needsReview: false }],
  ['Valuation Survey - Shared Ownership', { serviceType: 'Valuation', needsReview: false }],
  ['Snagging Survey', { serviceType: 'Snagging', needsReview: false }],
  ['Damp and Timber Report', { serviceType: 'Damp', needsReview: false }],
  ['Expert Witness Surveyor', { serviceType: 'Expert Witness', needsReview: false }],
];

const NORMALIZED_MAP = new Map(
  RAW_LSD_SERVICE_MAP.map(([key, val]) => [normalizeLsdServiceName(key), val])
);

export function mapLsdService(rawService) {
  const key = normalizeLsdServiceName(rawService);
  if (key && NORMALIZED_MAP.has(key)) {
    return { ...NORMALIZED_MAP.get(key), rawService: String(rawService || '').trim() };
  }
  return {
    serviceType: 'General / needs review',
    needsReview: true,
    rawService: String(rawService || '').trim(),
  };
}
