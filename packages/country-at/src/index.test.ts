import { OutsideKnowledgeError, runConformance } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from './index.js';

describe('country module AT', () => {
  it('passes the conformance suite', () => {
    expect(runConformance(austria)).toEqual([]);
  });

  it('refuses dates outside its verified range', () => {
    expect(() => austria.tax.codes('2025-12-31')).toThrow(OutsideKnowledgeError);
    expect(() => austria.tax.codes('2027-01-01')).toThrow(OutsideKnowledgeError);
  });

  it('marks every rule as not yet reviewed by a tax advisor', () => {
    const sources = [
      ...austria.taxProfile.schemes().map((s) => s.source),
      ...austria.tax.codes('2026-12-01').map((c) => c.source),
    ];
    expect(sources.every((s) => s.reviewedByTaxAdvisor === false)).toBe(true);
  });

  it('offers the threshold monitor only for the small-business scheme', () => {
    expect(austria.thresholds.monitors('AT:small_business')).toHaveLength(1);
    expect(austria.thresholds.monitors('AT:standard')).toHaveLength(0);
  });

  it('rejects amounts that are not integer minor units', () => {
    expect(() => austria.thresholds.evaluate('AT:small_business_turnover', 100.5, '2026-05-01')).toThrow(RangeError);
  });
});
