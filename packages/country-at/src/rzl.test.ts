import type { BookingFileEntry, BookingFileLine } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from './index.js';
import { rzl, rzlKnowsTaxCode, textLines, windows1252 } from './rzl.js';

const line = (accountNumber: number | null, amount: number, extra: Partial<BookingFileLine> = {}): BookingFileLine => ({ accountNumber, amount, role: 'other', side: 'input', tax: null, ...extra });
const bank = (amount: number): BookingFileLine => line(2800, amount, { role: 'money' });
const vat = (amount: number, tax: BookingFileLine['tax'] = null): BookingFileLine => line(null, amount, { role: 'vat', tax });
const tax = (codeKey: string, base: number, amount: number): Partial<BookingFileLine> => ({ tax: { codeKey, base, amount } });
const entry = (lines: BookingFileLine[], extra: Partial<BookingFileEntry> = {}): BookingFileEntry => ({
  number: 105, date: '2025-01-27', text: 'Bankzahlung', reference: null, money: 'bank', opening: false, partnerVatId: null, documentName: null, lines, ...extra,
});
const build = (...entries: BookingFileEntry[]) => {
  const result = rzl.build(entries);
  return { ...result, rows: new TextDecoder('windows-1252').decode(result.content).split('\r\n').slice(0, -1).map((row) => row.split(';')) };
};
/** Account, counter account, debit, credit, tax, key, code, special code, Buchungsart. */
const core = (row: string[] | undefined) => [0, 1, 6, 7, 8, 16, 17, 18, 19].map((index) => row?.[index]);

describe('the booking file for RZL', () => {
  it('writes an expense paid from the bank as in example 19 of the manual', () => {
    const { rows, written, skipped } = build(entry([line(7270, 100000, tax('AT:vat.standard', 100000, 20000)), vat(20000), bank(-120000)]));
    expect(rows.map(core)).toEqual([
      ['7270', '2800', '1000,00', '0,00', '200,00', '20', '1', '0', '1'],
      ['2800', '7270', '0,00', '1200,00', '0,00', '20', '1', '0', '1'],
    ]);
    expect(rows[0]?.slice(2, 6)).toEqual(['0', '27012025', '', 'EUR']);
    expect(rows[0]?.slice(13, 16)).toEqual(['BA', '105', '1']);
    expect(rows.every((row) => row.length === 37)).toBe(true);
    expect([written, skipped]).toEqual([[105], []]);
  });

  it('writes income, and money paid back with a negative tax as in example 7', () => {
    const income = line(4120, -100000, { side: 'output', ...tax('AT:vat.standard', 100000, 20000) });
    expect(build(entry([income, vat(-20000), bank(120000)])).rows.map(core)).toEqual([
      ['4120', '2800', '0,00', '1000,00', '200,00', '20', '2', '0', '1'],
      ['2800', '4120', '1200,00', '0,00', '0,00', '20', '2', '0', '1'],
    ]);
    const back = line(4120, 100000, { side: 'output', ...tax('AT:vat.standard', -100000, -20000) });
    expect(core(build(entry([back, vat(20000), bank(-120000)])).rows[0])).toEqual(['4120', '2800', '1000,00', '0,00', '-200,00', '20', '2', '0', '1']);
  });

  it('writes several categories as a split, the money first (example 32b)', () => {
    const { rows } = build(entry([line(5100, 1000000, tax('AT:vat.standard', 1000000, 200000)), line(5300, 1181818, tax('AT:vat.reduced_10', 1181818, 118182)), vat(318182), bank(-2500000)]));
    expect(rows.map(core)).toEqual([
      ['2800', '0', '0,00', '25000,00', '0,00', '', '', '', '4'],
      ['5100', '2800', '10000,00', '0,00', '2000,00', '20', '1', '0', '3'],
      ['5300', '2800', '11818,18', '0,00', '1181,82', '10', '1', '0', '3'],
    ]);
  });

  it('gives the money line of a split the key when all lines have the same one (example 32a)', () => {
    const { rows } = build(entry([line(5100, 2000000, tax('AT:vat.standard', 2000000, 400000)), line(5200, 3000000, tax('AT:vat.standard', 3000000, 600000)), vat(1000000), bank(-6000000)]));
    expect(rows.map(core)).toEqual([
      ['2800', '0', '0,00', '60000,00', '0,00', '20', '1', '0', '4'],
      ['5100', '2800', '20000,00', '0,00', '4000,00', '20', '1', '0', '3'],
      ['5200', '2800', '30000,00', '0,00', '6000,00', '20', '1', '0', '3'],
    ]);
  });

  it('writes tax the recipient owes with its special code and without changing what was paid (examples 28 and 30)', () => {
    const service = build(entry([line(5100, 100000, tax('AT:vat.reverse_charge.foreign_service', 100000, 20000)), vat(20000), vat(-20000), bank(-100000)]));
    expect(service.rows.map(core)).toEqual([
      ['5100', '2800', '1000,00', '0,00', '200,00', '20', '1', '5', '1'],
      ['2800', '5100', '0,00', '1000,00', '0,00', '20', '1', '5', '1'],
    ]);
    expect(core(build(entry([line(5100, 1000000, tax('AT:vat.intra_community_acquisition', 1000000, 200000)), vat(200000), vat(-200000), bank(-1000000)])).rows[0])).toEqual(['5100', '2800', '10000,00', '0,00', '2000,00', '20', '3', '0', '1']);
  });

  it('writes the gross amount without a key where no input tax was deducted', () => {
    for (const code of ['AT:vat.input.non_deductible', 'AT:vat.standard']) {
      expect(core(build(entry([line(7320, 12000, tax(code, 10000, 2000)), bank(-12000)])).rows[0])).toEqual(['7320', '2800', '120,00', '0,00', '0,00', '', '', '', '1']);
    }
  });

  it('needs the VAT ID of the customer for a service in the EU', () => {
    const lines = [line(4005, -100000, { side: 'output', ...tax('AT:vat.out_of_scope.eu_b2b_service', 100000, 0) }), bank(100000)];
    expect(build(entry(lines)).skipped).toEqual([{ number: 105, reason: 'vat_id_missing' }]);
    const { rows } = build(entry(lines, { partnerVatId: 'DE123456788' }));
    expect(core(rows[0])).toEqual(['4005', '2800', '0,00', '1000,00', '0,00', '3', '2', '0', '1']);
    expect(rows[0]?.[25]).toBe('DE123456788');
  });

  it('writes a payment to the tax office on the assigned account of the tax', () => {
    const paid = line(3520, 50000, { role: 'vat' });
    expect(core(build(entry([bank(-50000), paid])).rows[0])).toEqual(['3520', '2800', '500,00', '0,00', '0,00', '', '', '', '1']);
    expect(build(entry([bank(-50000), vat(50000)])).unassigned).toEqual([{ number: 105, line: 1 }]);
  });

  it('leaves out what it cannot write safely, and says why', () => {
    const reasons = build(
      entry([bank(100), line(9000, -100)], { number: 1, opening: true }),
      entry([vat(-2000, { codeKey: 'AT:vat.reverse_charge.foreign_service', base: 10000, amount: 2000 }), vat(2000)], { number: 2 }),
      entry([line(7000, 12000, tax('AT:vat.reverse_charge.foreign_service_non_deductible', 10000, 2000)), vat(-2000), bank(-10000)], { number: 3 }),
      entry([line(7000, 10000, tax('AT:vat.standard', 10000, 2000)), vat(1999), bank(-11999)], { number: 4 }),
      // A small business with owed tax: the tax account has the tax, and nothing is deducted.
      entry([line(7000, 12000, tax('AT:vat.reverse_charge.foreign_service', 10000, 2000)), vat(-2000), bank(-10000)], { number: 5 }),
      entry([bank(-100), line(2800, 100, { role: 'money' })], { number: 6 }),
    );
    expect(reasons.skipped).toEqual([
      { number: 1, reason: 'opening_entry' },
      { number: 2, reason: 'owed_tax_before_payment' },
      { number: 3, reason: 'tax_code_not_supported' },
      { number: 4, reason: 'tax_does_not_add_up' },
      { number: 5, reason: 'tax_does_not_add_up' },
      { number: 6, reason: 'same_account' },
    ]);
    expect(reasons.content.length).toBe(0);
  });

  it('names the lines without an account number and writes nothing of their entry', () => {
    const result = build(entry([line(null, 5000), bank(-5000)]));
    expect(result.unassigned).toEqual([{ number: 105, line: 0 }]);
    expect(result.lineCount).toBe(0);
  });

  it('keeps separators out of texts and names the document relative to the file', () => {
    const { rows } = build(entry([line(7600, 100), bank(-100)], { text: 'Papier; "Größe" A4\nund noch viel mehr Text als eine Zeile fasst', reference: 'RE;2025/0001-EINE-LANGE-NUMMER', documentName: '105_Rechnung.pdf' }));
    expect(rows[0]).toHaveLength(37);
    expect(rows[0]?.slice(23, 25)).toEqual(["Papier, 'Größe' A4 und noch viel mehr", 'Text als eine Zeile fasst']);
    expect(rows[0]?.[31]).toBe('RE,2025/0001-EINE-L');
    expect(rows[0]?.[36]).toBe('Belege\\105_Rechnung.pdf');
  });

  it('lets no character that becomes a separator or starts a formula into a field', () => {
    // Fullwidth "；", "＂" and "＝" turn into the plain ones in Windows-1252; the second line of the text is a field of its own.
    const { rows } = build(entry([line(7600, 100), bank(-100)], { text: '＝Büro；Markt＂ und dazu noch viel Text =HYPERLINK("x")', reference: '＝1；2', documentName: '105_a；b\n.pdf' }));
    expect(rows[0]).toHaveLength(37);
    expect(rows[0]?.slice(23, 25)).toEqual(["Büro,Markt' und dazu noch viel Text", "HYPERLINK('x')"]);
    expect(rows[0]?.[31]).toBe('1,2');
    expect(rows[0]?.[36]).toBe('Belege\\105_a,b .pdf');
    expect(textLines(`${'a'.repeat(30)} ${'b'.repeat(9)} ＝SUM(A1)`)[1]).toBe('SUM(A1)');
  });

  it('knows every tax code of the module except owed tax without deduction', () => {
    const missing = austria.tax.codes('2026-12-01').flatMap((code) =>
      // An owed code is for purchases only, whatever its direction says.
      (['input', 'output'] as const).filter((side) => (code.direction === 'both' ? side === 'input' || code.category === 'taxable' : code.direction === side) && !rzlKnowsTaxCode(code.key, side)).map(() => code.key),
    );
    expect(missing.filter((key) => !key.endsWith('_non_deductible'))).toEqual([]);
  });
});

describe('text for RZL', () => {
  it('breaks a long text between words and cuts after two lines', () => {
    expect(textLines('kurz')).toEqual(['kurz', '']);
    expect(textLines('x'.repeat(100))).toEqual(['x'.repeat(40), 'x'.repeat(40)]);
  });

  it('encodes Windows-1252', () => {
    expect([...windows1252('Ä€–ł č')]).toEqual([0xc4, 0x80, 0x96, 0x3f, 0x20, 0x63]);
  });
});
