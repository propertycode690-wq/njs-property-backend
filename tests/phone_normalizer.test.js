import { describe, it, expect } from 'vitest';
import {
  normalizePhoneDigits,
  normalizeUkPhoneForStorage,
  buildPhoneSearchVariants,
} from '../src/utils/phoneNormalizer.js';

describe('UK Phone Normalization & Search Variants', () => {
  it('normalizes +44, 0044, spaces, and 0 prefixes consistently', () => {
    expect(normalizePhoneDigits('+44 7700 900123')).toBe('07700900123');
    expect(normalizePhoneDigits('0044 7700-900123')).toBe('07700900123');
    expect(normalizePhoneDigits('07700 900 123')).toBe('07700900123');

    expect(normalizeUkPhoneForStorage('+44 7700 900123')).toBe('07700 900123');
    expect(normalizeUkPhoneForStorage('07700900123')).toBe('07700 900123');
  });

  it('builds search variants covering spaces, +44, 44, and 0 prefixes', () => {
    const variantsFromPlus44 = buildPhoneSearchVariants('+44 7700 900123');
    expect(variantsFromPlus44).toContain('07700900123');
    expect(variantsFromPlus44).toContain('07700 900123');
    expect(variantsFromPlus44).toContain('+447700900123');
    expect(variantsFromPlus44).toContain('447700900123');

    const variantsFromLocal = buildPhoneSearchVariants('07700 900123');
    expect(variantsFromLocal).toContain('+447700900123');
    expect(variantsFromLocal).toContain('07700900123');
  });
});
