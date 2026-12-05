import { describe, expect, it } from 'vitest';
import { parseTaxOfficeRemittance as parse, recogniseTaxOffice as recognise } from './tax-office.js';
import { BMF_IBANS_FROM_2027, BMF_IBANS_UNTIL_2026 } from './tax-office-ibans.js';
import { austria } from './index.js';

describe('recognising the tax office', () => {
  it('knows the name, in any case and as part of a longer name', () => {
    expect(recognise({ name: 'Finanzamt Österreich', iban: null }, '2026-05-01')).toEqual({ recognised: true, basis: 'name' });
    expect(recognise({ name: 'FINANZAMT ÖSTERREICH DIENSTSTELLE WIEN 1/23', iban: null }, '2026-05-01').basis).toBe('name');
    expect(recognise({ name: 'Finanzamt', iban: 'DE89370400440532013000' }, '2026-05-01').basis).toBe('name');
  });

  it('knows the numbers of the list, with blanks and in lower case', () => {
    expect(recognise({ name: null, iban: 'AT88 0100 0000 0550 4116' }, '2026-05-01')).toEqual({ recognised: true, basis: 'iban' });
    expect(recognise({ name: 'BMF', iban: 'at880100000005504116' }, '2027-02-01').basis).toBe('iban');
  });

  it('chooses the table by date and tolerates a number of the other one', () => {
    const retired = [...BMF_IBANS_UNTIL_2026].find((iban) => !BMF_IBANS_FROM_2027.has(iban));
    expect(retired).toBeDefined();
    expect(recognise({ name: null, iban: retired as string }, '2026-12-31').basis).toBe('iban');
    expect(recognise({ name: null, iban: retired as string }, '2027-01-02').basis).toBe('iban_other_period');
    expect(BMF_IBANS_UNTIL_2026.size).toBe(36);
    expect(BMF_IBANS_FROM_2027.size).toBe(26);
  });

  it('marks a number that only has the form of the list', () => {
    expect(recognise({ name: null, iban: 'AT00 0100 0000 0550 9999' }, '2026-05-01')).toEqual({ recognised: true, basis: 'iban_form' });
  });

  it('does not recognise others', () => {
    expect(recognise({ name: 'Muster GmbH', iban: 'AT611904300234573201' }, '2026-05-01')).toEqual({ recognised: false, basis: null });
    expect(recognise({ name: null, iban: null }, '2026-05-01').recognised).toBe(false);
    expect(recognise({ name: 'Finanz Amt', iban: 'AT02 0100 0000 1234 5678' }, '2026-05-01').recognised).toBe(false);
  });

  it('is offered by the country module', () => {
    expect(austria.taxOffice?.recognition?.recognise({ name: 'Finanzamt', iban: null }, '2026-05-01').recognised).toBe(true);
  });
});

const seg = (code: string, kind: string, period: unknown = null) => ({ code, kind, period });

describe('reading the remittance', () => {
  it('reads the code of one segment, with and without the first part', () => {
    expect(parse(['123456789/0123+0456U'])).toEqual([seg('U', 'vat')]);
    expect(parse(['0123+0456E'])).toEqual([seg('E', 'income_tax')]);
    expect(parse(['123456789/0123+0456 SZA'])).toEqual([seg('SZA', 'charges')]);
    expect(parse(['09/8765+4321ZI'])).toEqual([seg('ZI', 'income_tax_charges')]);
    expect(parse(['09/8765+4321st'])).toEqual([seg('ST', 'charges')]);
  });

  it('reads two segments of one text (U and E)', () => {
    expect(parse(['123456789/0123+0456U 123456789/0123+0789E'])).toEqual([seg('U', 'vat'), seg('E', 'income_tax')]);
    expect(parse(['12/345+678U,12/345+901E'])).toEqual([seg('U', 'vat'), seg('E', 'income_tax')]);
    expect(parse(['1/2+3SZB4/5+6SZC'])).toEqual([seg('SZB', 'charges'), seg('SZC', 'charges')]);
  });

  it('reads the code across several texts and each pair once', () => {
    expect(parse(['12/345+678U', 'Finanzamt 12/345+678U', '12/345+901E'])).toEqual([seg('U', 'vat'), seg('E', 'income_tax')]);
  });

  it('returns a period only for an unambiguous pattern', () => {
    expect(parse(['12/345+678U 03/2026'])).toEqual([seg('U', 'vat', { kind: 'month', year: 2026, month: 3 })]);
    expect(parse(['12/345+678U Q1/2026'])).toEqual([seg('U', 'vat', { kind: 'quarter', year: 2026, quarter: 1 })]);
    expect(parse(['12/345+678U 2. Quartal 2026'])).toEqual([seg('U', 'vat', { kind: 'quarter', year: 2026, quarter: 2 })]);
    expect(parse(['12/345+678E 2025'])).toEqual([seg('E', 'income_tax', { kind: 'year', year: 2025 })]);
    expect(parse(['12/345+678ZI 2024'])).toEqual([seg('ZI', 'income_tax_charges', { kind: 'year', year: 2024 })]);
    expect(parse(['12/345+678U 03/2026 12/345+679E 2025'])).toEqual([seg('U', 'vat', { kind: 'month', year: 2026, month: 3 }), seg('E', 'income_tax', { kind: 'year', year: 2025 })]);
  });

  it('leaves the period null when it is not clear', () => {
    expect(parse(['12/345+678U 3/2026'])[0]?.period).toBeNull();
    expect(parse(['12/345+678U 03/2026 04/2026'])[0]?.period).toBeNull();
    expect(parse(['12/345+678U 13/2026'])[0]?.period).toBeNull();
    expect(parse(['12/345+678U 01.03.2026'])[0]?.period).toBeNull();
    expect(parse(['12/345+678E 03/2026'])[0]?.period).toBeNull();
    expect(parse(['12/345+678E 2025 2026'])[0]?.period).toBeNull();
    // the digits of the segment are never read as a period
    expect(parse(['03/2026+0456U'])).toEqual([seg('U', 'vat')]);
  });

  it('reads the form of the literature: a code first, then the period', () => {
    expect(parse(['E 01-12/2000'])).toEqual([seg('E', 'income_tax', { kind: 'year', year: 2000 })]);
    expect(parse(['U 04/2026'])).toEqual([seg('U', 'vat', { kind: 'month', year: 2026, month: 4 })]);
    expect(parse(['U 01-03/2026'])).toEqual([seg('U', 'vat', { kind: 'quarter', year: 2026, quarter: 1 })]);
    expect(parse(['U 02-05/2026'])).toEqual([]);
    expect(parse(['ZI 2025'])).toEqual([seg('ZI', 'income_tax_charges', { kind: 'year', year: 2025 })]);
  });

  it('keeps an unknown code and gives it no meaning', () => {
    expect(parse(['12/345+678KST'])).toEqual([seg('KST', 'other')]);
    expect(parse(['12/345+678L'])).toEqual([seg('L', 'other')]);
  });

  it('reads nothing from empty or foreign text', () => {
    for (const text of ['', '   ', 'Umsatzsteuer', 'Rechnung RE-2026-0042 U', 'E Rechnung 2026', 'Miete Mai 2026', '12/345 678U', '+++', 'U', 'ST 12', '1234567890123456789012345678901234567890', '<script>alert(1)</script>']) {
      expect(parse([text])).toEqual([]);
    }
    expect(parse([])).toEqual([]);
  });
});
