import { austria } from '@marie/country-at';
import { describe, expect, it } from 'vitest';
import { openYearCountryOf } from './import-open-year-country.js';

describe('the country port of the import plan', () => {
  it('offers no exempt output code of § 6 Abs 1 UStG as a target (ADR-0046), and still the small-business code', () => {
    const keys = openYearCountryOf(austria).taxCodes('2026-06-01').map((code) => code.key);
    expect(keys).toContain('AT:vat.exempt.small_business');
    expect(keys).toContain('AT:vat.standard');
    expect(keys.filter((key) => key.startsWith('AT:vat.exempt.') && key !== 'AT:vat.exempt.small_business')).toEqual([]);
  });
});
