import { describe, expect, it } from 'vitest';
import { csvField, csvText, depreciationOf, groupedAmount, plainAmount, registerCsv, registerFileName, registerPdfDocument, valueAtStart, type RegisterData, type RegisterRow } from './asset-register-export.js';

const row = (patch: Partial<RegisterRow> = {}): RegisterRow => ({
  designation: 'Laptop',
  assetClass: 'AT:asset.computer',
  supplierName: 'Shop GmbH',
  supplierAddress: 'Hauptstraße 1, 1010 Wien',
  acquisitionDate: '2026-03-01',
  inServiceDate: '2026-03-05',
  cost: 120000,
  usefulLifeYears: 3,
  depreciation: 20000,
  posted: null,
  remainingValue: 100000,
  state: 'active',
  disposal: null,
  carriedOver: null,
  ...patch,
});

const data = (assets: RegisterRow[]): RegisterData => ({
  year: 2026,
  assets,
  totals: {
    cost: assets.reduce((sum, a) => sum + a.cost, 0),
    depreciation: assets.reduce((sum, a) => sum + a.depreciation, 0),
    posted: assets.reduce((sum, a) => sum + (a.posted?.amount ?? 0), 0),
    remainingValue: assets.reduce((sum, a) => sum + a.remainingValue, 0),
  },
});

const className = (key: string): string => (key === 'AT:asset.computer' ? 'Computer' : key);

describe('amounts', () => {
  it('uses the decimal comma in German and the dot in English', () => {
    expect(plainAmount(123456, 'de')).toBe('1234,56');
    expect(plainAmount(123456, 'en')).toBe('1234.56');
    expect(plainAmount(-5, 'de')).toBe('-0,05');
    expect(groupedAmount(123456789, 'de')).toBe('1.234.567,89');
    expect(groupedAmount(123456789, 'en')).toBe('1,234,567.89');
  });
});

describe('csvField', () => {
  it('quotes a field with the separator, a quote or a line break', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a;b')).toBe('"a;b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
  });
});

describe('csvText', () => {
  it('puts an apostrophe before a text a spreadsheet would run as a formula', () => {
    expect(csvText('=HYPERLINK("http://x")')).toBe(`'=HYPERLINK("http://x")`);
    expect(csvText('+43 1 234')).toBe(`'+43 1 234`);
    expect(csvText('-Rabatt')).toBe(`'-Rabatt`);
    expect(csvText('@home')).toBe(`'@home`);
    expect(csvText('Laptop = gut')).toBe('Laptop = gut');
    // A spreadsheet skips leading blanks and line breaks before it reads the formula.
    expect(csvText(' =1+1')).toBe(`' =1+1`);
    expect(csvText('\t\t@x')).toBe(`'\t\t@x`);
    expect(csvText('\n=1+1')).toBe(`'\n=1+1`);
    expect(csvText('\tplain')).toBe(`'\tplain`);
    expect(csvText(' plain')).toBe(' plain');
  });

  it('is applied to the texts of a row, not to its amounts', () => {
    const csv = registerCsv(data([row({ designation: '=1+1', supplierName: '@Shop' })]), { locale: 'de', className });
    expect(csv.slice(1).split('\r\n')[1]?.startsWith(`'=1+1;Computer;'@Shop;`)).toBe(true);
  });
});

describe('registerCsv', () => {
  it('starts with a byte order mark, uses semicolons, ISO dates and the German header', () => {
    const csv = registerCsv(data([row()]), { locale: 'de', className });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'Bezeichnung;Klasse;Lieferant (Name);Lieferant (Anschrift);Anschaffung;Inbetriebnahme;Anschaffungskosten;Nutzungsdauer (Jahre);Übernommen am;Übernommener Restwert;Wert Jahresbeginn;AfA des Jahres;AfA Status;Abgang am;Abgangsart;Buchwert bei Abgang;Restwert Jahresende',
    );
    expect(lines[1]).toBe('Laptop;Computer;Shop GmbH;Hauptstraße 1, 1010 Wien;2026-03-01;2026-03-05;1200,00;3;;;0,00;200,00;geplant;;;;1000,00');
  });

  it('writes the English header and decimal dots', () => {
    const csv = registerCsv(data([row({ posted: { amount: 20000 } })]), { locale: 'en', className });
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]?.startsWith('Designation;Class;Supplier (name)')).toBe(true);
    expect(lines[1]).toContain(';1200.00;3;');
    expect(lines[1]).toContain(';posted;');
  });

  it('escapes designations that hold a semicolon or quotes and ends with a totals row', () => {
    const csv = registerCsv(data([row({ designation: 'Rack; 19" "Pro"' }), row({ designation: 'Desk', cost: 50000, depreciation: 5000, remainingValue: 45000 })]), { locale: 'de', className });
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[1]?.startsWith('"Rack; 19"" ""Pro"""";Computer')).toBe(false);
    expect(lines[1]?.startsWith('"Rack; 19"" ""Pro"""')).toBe(true);
    expect(lines).toHaveLength(4);
    const totals = lines[3]?.split(';') ?? [];
    expect(totals[0]).toBe('Summe');
    expect(totals[6]).toBe('1700,00');
    expect(totals[10]).toBe('0,00');
    expect(totals[11]).toBe('250,00');
    expect(totals[16]).toBe('1450,00');
  });

  it('shows a taken-over asset and a disposal, and leaves out a void asset', () => {
    const sold = row({
      designation: 'Camera',
      depreciation: 10000,
      remainingValue: 0,
      disposal: { date: '2026-09-01', kind: 'sold', bookValue: 30000 },
      carriedOver: { on: '2026-01-01', value: 40000 },
    });
    const csv = registerCsv(data([sold, row({ state: 'void', designation: 'Gone' })]), { locale: 'de', className });
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(';2026-01-01;400,00;400,00;100,00;geplant;2026-09-01;verkauft;300,00;0,00');
  });
});

describe('valueAtStart', () => {
  it('adds the depreciation and, in the year of disposal, the book value that went out', () => {
    expect(valueAtStart(row(), 2027)).toBe(120000);
    expect(valueAtStart(row({ depreciation: 10000, remainingValue: 0, disposal: { date: '2027-09-01', kind: 'sold', bookValue: 30000 } }), 2027)).toBe(40000);
  });

  it('is 0 in the year the asset was bought, and the remaining value taken over in the year of the carry-over', () => {
    expect(valueAtStart(row(), 2026)).toBe(0);
    expect(valueAtStart(row({ acquisitionDate: '2025-12-20', inServiceDate: '2026-01-10', depreciation: 40000, remainingValue: 80000 }), 2026)).toBe(120000);
    const takenOver = row({ acquisitionDate: '2024-03-01', inServiceDate: '2024-03-05', depreciation: 20000, remainingValue: 20000, carriedOver: { on: '2026-01-01', value: 40000 } });
    expect(valueAtStart(takenOver, 2026)).toBe(40000);
  });
});

describe('depreciationOf', () => {
  it('is the posted amount where an entry stands, in the row, the value at the start and the totals', () => {
    // posted in full (400,00), then sold in the first half: the plan shows the half amount (200,00)
    const sold = row({ acquisitionDate: '2024-03-01', inServiceDate: '2024-03-05', depreciation: 20000, posted: { amount: 40000 }, remainingValue: 0, disposal: { date: '2026-03-01', kind: 'sold', bookValue: 10000 } });
    expect(depreciationOf(sold)).toBe(40000);
    expect(depreciationOf(row())).toBe(20000);
    expect(valueAtStart(sold, 2026)).toBe(50000);
    const lines = registerCsv(data([sold]), { locale: 'de', className }).slice(1).trimEnd().split('\r\n');
    expect(lines[1]).toContain(';500,00;400,00;gebucht;2026-03-01;verkauft;100,00;0,00');
    expect(lines[2]?.split(';')[11]).toBe('400,00');
    expect(registerPdfDocument(data([sold]), { locale: 'de', className, organizationName: '', createdAt: new Date('2026-12-02T10:00:00Z') }).rows[0]?.[9]).toBe('400,00\ngebucht');
  });
});

describe('registerPdfDocument', () => {
  const input = { locale: 'de' as const, className, organizationName: 'Muster e.U.', createdAt: new Date('2026-12-02T10:00:00Z') };

  it('has the title, the organization with the creation date, the totals and the planned note', () => {
    const document = registerPdfDocument(data([row(), row({ designation: 'Posted', posted: { amount: 20000 } })]), input);
    expect(document.title).toBe('Anlageverzeichnis 2026');
    expect(document.subtitle).toBe('Muster e.U. · Erstellt am 02.12.2026');
    expect(document.rows).toHaveLength(2);
    expect(document.rows[0]?.[9]).toBe('200,00\ngeplant');
    expect(document.rows[1]?.[9]).toBe('200,00\ngebucht');
    expect(document.totals[0]).toBe('Summe');
    expect(document.totals[5]).toBe('2.400,00');
    expect(document.footnotes[0]).toBe('Geplante AfA ist noch nicht gebucht.');
  });

  it('leaves the planned note out when everything is posted, and speaks English', () => {
    const document = registerPdfDocument(data([row({ posted: { amount: 20000 } })]), { ...input, locale: 'en' });
    expect(document.title).toBe('Asset register 2026');
    expect(document.footnotes.some((note) => note.includes('not posted yet'))).toBe(false);
    expect(document.rows[0]?.[3]).toBe('2026-03-01');
  });

  it('words the basis note for taken-over assets only when the register has one', () => {
    const plain = registerPdfDocument(data([row()]), input);
    expect(plain.footnotes.at(-1)).toBe('Lineare Abschreibung; Restwerte aus dem Plan der Anschaffungskosten.');
    const mixed = registerPdfDocument(data([row(), row({ designation: 'Old', carriedOver: { on: '2026-01-01', value: 40000 } })]), input);
    expect(mixed.footnotes.at(-1)).toContain('übernommenen Restwert');
    const english = registerPdfDocument(data([row({ carriedOver: { on: '2026-01-01', value: 40000 } })]), { ...input, locale: 'en' });
    expect(english.footnotes.at(-1)).toContain('remaining value and remaining life taken over');
    const voided = registerPdfDocument(data([row(), row({ state: 'void', carriedOver: { on: '2026-01-01', value: 1 } })]), input);
    expect(voided.footnotes.at(-1)).toBe(plain.footnotes.at(-1));
  });
});

describe('registerFileName', () => {
  it('names the file by language', () => {
    expect(registerFileName(2026, 'csv', 'de')).toBe('anlageverzeichnis-2026.csv');
    expect(registerFileName(2026, 'pdf', 'en')).toBe('asset-register-2026.pdf');
  });
});
