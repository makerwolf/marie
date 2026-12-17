import { rulesUseful as ofPackage } from '@marie/extraction';
import { describe, expect, it } from 'vitest';
import { rulesUseful } from './extraction-job.js';

describe('rulesUseful', () => {
  it('is the same test as the one of @marie/extraction (the benchmark uses that one)', () => {
    const cases = [{}, { currency: { value: 'EUR' } }, { gross: { value: 100 } }, { issueDate: { value: null } }, { documentNumber: { value: 'A1' } }, { supplierVatId: {} }];
    for (const fields of cases) expect(rulesUseful(fields)).toBe(ofPackage(fields));
  });
});
