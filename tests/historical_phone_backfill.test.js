import { describe, it, expect } from 'vitest';
import { extractCsvPhoneMappings } from '../scripts/backfill_historical_phones.js';

describe('Historical SurveyBooker Phone Backfill CSV Parser', () => {
  it('extracts and normalizes phone numbers from SurveyBooker CSV columns by email and ref', () => {
    const csv = [
      'SurveyID,Customer Email Address,Name,Mobile Number',
      'SB-1001,alice@example.co.uk,Alice Smith,+44 7700 900111',
      'SB-1002,bob@example.co.uk,Bob Jones,07700900222',
      'SB-1003,invalid@example.co.uk,No Phone,0000000',
    ].join('\n');

    const { phoneByEmail, phoneByRef, rowsParsed } = extractCsvPhoneMappings(csv);
    expect(rowsParsed).toBe(3);
    expect(phoneByEmail.get('alice@example.co.uk')).toBe('07700 900111');
    expect(phoneByRef.get('SB-1001')).toBe('07700 900111');
    expect(phoneByEmail.get('bob@example.co.uk')).toBe('07700 900222');
    expect(phoneByEmail.has('invalid@example.co.uk')).toBe(false);
  });
});
