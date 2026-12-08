/** The single positions behind a combination of the account mapping (`accountMappingPositions`). */
import { describe, expect, it } from 'vitest';
import { accountCombinations, combinationKey, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { accountMappingPositions, POSITIONS_LIMIT } from './mapping-context.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { samplePdf } from '@marie/files/testing';
import { fileChecksOf, openYearExport, toExportData } from './testing.js';

const code = (key: string): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, label: null });
const country: OpenYearCountry = {
  knowledgeFrom: '2026-01-01',
  knowledgeUntil: '2026-12-31',
  taxCodes: () => [code('XX:std')],
  expenseCategories: () => [{ key: 'XX:office', label: 'Office' }],
  incomeCategories: () => [{ key: 'XX:sales', label: 'Sales' }],
  rateDate: (input) => input.supplyDate ?? input.paymentDate,
};
const plan: ImportPlan = buildPlan(toExportData(openYearExport()), fileChecksOf(openYearExport()), { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' });

describe('accountMappingPositions', () => {
  it('lists as many positions as the combination counts, newest first, with a stable id', () => {
    const combinations = accountCombinations(plan, country);
    expect(combinations.length).toBeGreaterThan(0);
    for (const combination of combinations) {
      const found = accountMappingPositions(plan, country, combinationKey(combination.accountId, combination.taxType, combination.taxSetId, combination.rateBp));
      expect(found.total).toBe(combination.positions);
      expect(found.positions).toHaveLength(combination.positions);
      const dates = found.positions.map((position) => position.date);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(new Set(found.positions.map((position) => position.sourceId)).size).toBe(found.positions.length);
    }
  });

  it('carries what the export knows of a position', () => {
    const combination = accountCombinations(plan, country).find((entry) => entry.accountId === '101' && entry.taxType === 'custom' && entry.rateBp === 2000);
    expect(combination).toBeDefined();
    const { positions } = accountMappingPositions(plan, country, combinationKey('101', 'custom', null, 2000));
    const paid = positions.find((position) => position.voucherId === '7002');
    expect(paid).toMatchObject({ sourceId: '7002:0', date: '2026-03-05', text: 'Bürobedarf Marke Foo', net: 10000, tax: 2000, gross: 12000, currency: 'EUR', payment: 'paid', hasFile: true });
    expect(positions.find((position) => position.voucherId === '7015')?.hasFile).toBe(false);
  });

  it('gives at most the limit and still counts all; an unknown combination is empty', () => {
    const key = combinationKey('101', 'custom', null, 2000);
    const all = accountMappingPositions(plan, country, key);
    expect(all.total).toBeGreaterThan(1);
    const cut = accountMappingPositions(plan, country, key, 1);
    expect(cut.total).toBe(all.total);
    expect(cut.positions).toEqual(all.positions.slice(0, 1));
    expect(POSITIONS_LIMIT).toBe(500);
    expect(accountMappingPositions(plan, country, combinationKey('nope', 'custom', null, 2000))).toEqual({ total: 0, positions: [] });
  });
});

describe('a voucher made from a template of recurring vouchers', () => {
  const made = (own: boolean): ImportPlan => {
    const exported = openYearExport((b) => {
      // the template lies in a closed year and carries the contract; the voucher made from it has no file of its own (or, in the second case, its own)
      b.recurringVoucher({ id: 7100, interval: 'P0Y1M', start: '2023-01-10', supplier: 'Zzyzx Papier', description: 'Miete Lager', file: samplePdf('template') });
      b.voucher({ id: 7101, date: '2026-03-06', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 7100, ...(own && { file: samplePdf('own') }) });
    });
    return buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' });
  };
  const find = (built: ImportPlan) => accountMappingPositions(built, country, combinationKey('101', 'custom', null, 2000)).positions.find((position) => position.voucherId === '7101');

  it('names the template and says it carries the file', () => {
    expect(find(made(false))).toMatchObject({ hasFile: false, template: { voucherId: '7100', name: 'Zzyzx Papier – Miete Lager', intervalMonths: 1, hasFile: true } });
  });

  it('names the template also when the voucher has a file of its own', () => {
    expect(find(made(true))).toMatchObject({ hasFile: true, template: { voucherId: '7100', hasFile: true } });
  });

  it('has no template for an ordinary voucher', () => {
    expect(accountMappingPositions(plan, country, combinationKey('101', 'custom', null, 2000)).positions.every((position) => position.template === null)).toBe(true);
  });
});
