import { OutsideKnowledgeError } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from './index.js';
import { publicHolidays } from './due-dates.js';

const rateOf = (key: string, on: string) => austria.tax.codes(on).find((code) => code.key === key)?.rate;
const u30 = (on: string) => austria.forms.versions(on).find((v) => v.purpose === 'periodic_vat_return');
const due = (period: Parameters<typeof austria.forms.dueDate>[1]) => austria.forms.dueDate('AT:U30', period)?.date;
const month = (year: number, m: number) => ({ kind: 'month', year, month: m }) as const;

describe('country module AT in 2027 (rules read at RIS, Fassung 2027-01-01; forms assumed)', () => {
  it('has the rates of 2026, the 4.9 % rate included, on 2027 dates', () => {
    for (const on of ['2027-01-01', '2027-07-01', '2027-12-31']) {
      expect(rateOf('AT:vat.standard', on)).toBe(2000);
      expect(rateOf('AT:vat.reduced_13', on)).toBe(1300);
      expect(rateOf('AT:vat.reduced_10', on)).toBe(1000);
      expect(rateOf('AT:vat.special_19', on)).toBe(1900);
      expect(rateOf('AT:vat.reduced_4_9', on)).toBe(490);
    }
  });

  it('puts the tax of a 2026 supply paid in 2027 on the payment date (cash basis)', () => {
    const result = austria.tax.taxPointDate({ category: 'taxable', side: 'output', vatBasis: 'cash', paymentDate: '2027-01-10', supplyDate: '2026-12-20', invoiceDate: '2026-12-22' });
    expect(result).toMatchObject({ date: '2027-01-10', assumed: false });
  });

  it('accepts an advance invoice issued in 2026 for a supply expected in 2027', () => {
    const seller = { name: 'S', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' }, vatId: 'ATU12345678' };
    const buyer = { name: 'B', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' }, isBusiness: true };
    const advance = {
      type: 'invoice' as const,
      kind: 'advance' as const,
      expectedSupply: 'dated' as const,
      currency: 'EUR',
      issueDate: '2026-12-10',
      serviceFrom: '2027-02-01',
      serviceTo: '2027-02-28',
      seller,
      buyer,
      lines: [{ description: 'x', quantityMilli: 1000, taxCodeKey: 'AT:vat.standard', rateBp: 2000, category: 'taxable' as const, net: 1000_00, tax: 200_00 }],
      netTotal: 1000_00,
      taxTotal: 200_00,
      grossTotal: 1200_00,
    };
    const context = { sellerScheme: 'AT:standard', vatBasis: 'cash' as const, on: '2026-12-10' };
    expect(austria.invoiceRules.advanceFinalSupport(context)).toEqual({ supported: true });
    expect(austria.invoiceRules.validate(advance, context).filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(austria.invoiceRules.advanceFinalSupport({ ...context, on: '2027-02-01' })).toEqual({ supported: true });
    expect(austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2027-02-01', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' }).suggestions[0]?.taxCodeKey).toBe('AT:vat.standard');
  });

  it('picks the U 30 and E 1a version per period: 2026 published, 2027 assumed', () => {
    expect(u30('2026-12-31')).toMatchObject({ version: '2026', status: 'published' });
    expect(u30('2027-01-01')).toMatchObject({ version: '2027', status: 'assumed', assumedFrom: '2026', validUntil: '2027-12-31' });
    expect(austria.forms.versions('2027-06-01').find((v) => v.formKey === 'AT:E1a')).toMatchObject({ version: '2027', status: 'assumed', assumedFrom: '2025' });
    for (const version of austria.forms.versions('2027-06-01')) expect(version.source.reviewedByTaxAdvisor).toBe(false);
  });

  it('gives tax codes U 30 lines of version 2026 in 2026 and of version 2027 in 2027, with the same line keys', () => {
    const lines = (on: string) => austria.tax.codes(on).find((code) => code.key === 'AT:vat.standard')?.reportLines ?? [];
    expect(lines('2026-12-31').map((l) => `${l.formVersion}:${l.lineKey}`)).toEqual(['2026:000', '2026:022', '2026:060']);
    expect(lines('2027-01-01').map((l) => `${l.formVersion}:${l.lineKey}`)).toEqual(['2027:000', '2027:022', '2027:060']);
  });

  it('computes a return for December 2026 (version 2026) and January 2027 (version 2027) and refuses 2028', () => {
    const amounts = [
      { lineKey: '000', amount: 1000_00 },
      { lineKey: '022', amount: 1000_00 },
    ];
    const dec = austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period: month(2026, 12), amounts });
    const jan = austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2027', period: month(2027, 1), amounts });
    expect(jan.lines).toEqual(dec.lines);
    expect(() => austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2027', period: month(2028, 1), amounts })).toThrow(OutsideKnowledgeError);
    expect(() => austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2028', period: month(2027, 1), amounts })).toThrow(/no form/);
  });

  it('knows the public holidays of 2027', () => {
    const holidays = publicHolidays(2027);
    for (const day of ['2027-03-29', '2027-05-06', '2027-05-17', '2027-05-27', '2027-08-15']) expect(holidays.has(day), day).toBe(true);
  });

  it('computes due dates in 2027 with weekends and holidays', () => {
    expect(due(month(2027, 1))).toBe('2027-03-15'); // Monday
    expect(due(month(2026, 12))).toBe('2027-02-15'); // Monday
    expect(due(month(2027, 2))).toBe('2027-04-15'); // Thursday
    expect(due(month(2027, 3))).toBe('2027-05-18'); // Saturday 15 May, Whit Monday 17 May
    expect(due(month(2027, 6))).toBe('2027-08-16'); // Sunday and holiday 15 Aug
    expect(due({ kind: 'quarter', year: 2027, quarter: 2 })).toBe('2027-08-16');
    expect(due(month(2027, 10))).toBe('2027-12-15'); // Wednesday
    expect(due(month(2027, 11))).toBe('2028-01-17'); // Saturday 15 Jan 2028
  });

  it('still refuses 2028', () => {
    expect(() => austria.tax.codes('2028-01-01')).toThrow(OutsideKnowledgeError);
    expect(() => austria.forms.versions('2028-01-01')).toThrow(OutsideKnowledgeError);
    expect(() => austria.tax.resolve({ sellerScheme: 'AT:standard', supplyDate: '2028-01-01', buyerCountry: 'AT', buyerIsBusiness: true, buyerHasVatId: true, kind: 'service' })).toThrow(OutsideKnowledgeError);
  });
});
