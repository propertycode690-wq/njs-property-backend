/**
 * UK Phone Normalization & Search Variant Helpers
 * Handles spaces, hyphens, parentheses, +44, 0044, and 0 prefixes consistently.
 */

export function normalizePhoneDigits(raw) {
  let digits = String(raw ?? '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('0044') && digits.length >= 13) {
    digits = `0${digits.slice(4)}`;
  } else if (digits.startsWith('44') && digits.length >= 11) {
    digits = `0${digits.slice(2)}`;
  }
  return digits;
}

export function normalizeUkPhoneForStorage(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^\d\s+()-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';

  const digits = normalizePhoneDigits(cleaned);
  // If it's a valid-length UK number (10-11 digits starting with 0), return canonical 0-prefixed digits/spacing
  if (/^0\d{9,10}$/.test(digits)) {
    if (digits.length === 11 && digits.startsWith('07')) {
      return `${digits.slice(0, 5)} ${digits.slice(5)}`;
    }
    return digits;
  }
  return cleaned;
}

export function buildPhoneSearchVariants(rawQuery) {
  const q = String(rawQuery ?? '').trim();
  if (!q) return [];

  const variants = new Set([q]);
  const compact = q.replace(/[\s\-()]+/g, '');
  if (compact) variants.add(compact);

  const rawDigits = q.replace(/\D+/g, '');
  if (!rawDigits) return [...variants];

  variants.add(rawDigits);

  const normalized0 = normalizePhoneDigits(q);
  if (normalized0) {
    variants.add(normalized0);
    if (normalized0.startsWith('0') && normalized0.length >= 2) {
      const national = normalized0.slice(1);
      variants.add(national);
      variants.add(`+44${national}`);
      variants.add(`+44 ${national}`);
      variants.add(`44${national}`);
      if (normalized0.length === 11) {
        variants.add(`${normalized0.slice(0, 5)} ${normalized0.slice(5)}`);
        variants.add(`+44 ${national.slice(0, 4)} ${national.slice(4)}`);
      }
    }
  }

  return [...variants].filter(Boolean);
}
