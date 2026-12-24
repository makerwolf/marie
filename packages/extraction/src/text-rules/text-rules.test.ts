import { describe, expect, it } from 'vitest';
import { buildLines, layoutFromStrings } from '../ollama-vision/layout.js';
import { createContext } from './context.js';
import { createTextRules, readByRules, TEXT_RULES_VERSION, type OwnIdentity } from './index.js';

/** Invented layouts only: strings in, positions by `layoutFromStrings` (two or more spaces separate columns). */
const read = (lines: readonly string[], own: Partial<OwnIdentity> = {}, options: { companyName?: boolean } = {}) =>
  readByRules({ lines: [...lines], layout: layoutFromStrings(lines) }, { vatIds: [], ibans: [], names: [], ...own }, options).fields;

const ONE_RATE = [
  'Musterfirma GmbH',
  'Rechnung',
  'Rechnungsnummer: RE-2026-0042',
  'Rechnungsdatum: 15.03.2026',
  'UID: ATU12345678',
  'Beratung 20 %  100,00  20,00',
  'Nettobetrag  100,00',
  'Umsatzsteuer 20 %  20,00',
  'Gesamtbetrag  120,00 EUR',
];

describe('one tax rate', () => {
  it('reads what the document confirms', () => {
    const f = read(ONE_RATE);
    expect(f.gross).toEqual({ value: 12000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] });
    expect(f.net?.value).toBe(10000);
    expect(f.tax?.value).toBe(2000);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    expect(f.taxBreakdown?.reasons).toContain('arithmetic_ok');
    expect(f.documentNumber).toEqual({ value: 'RE-2026-0042', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(f.issueDate?.value).toBe('2026-03-15');
    expect(f.supplierVatId).toEqual({ value: 'ATU12345678', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(f.currency).toEqual({ value: 'EUR', confidence: 0.9, reasons: ['grounded'] });
    expect(f.documentKind?.value).toBe('invoice');
    expect(f.supplierName).toEqual({ value: 'Musterfirma GmbH', confidence: 0.6, reasons: ['grounded', 'role_unknown'] });
  });

  it('leaves out what it was not asked for: no null, no guess', () => {
    const f = read(ONE_RATE);
    for (const key of ['dueDate', 'serviceDate', 'iban', 'paymentReference', 'taxNote', 'subject', 'lines', 'supplierAddress']) expect(f).not.toHaveProperty(key);
    expect(Object.values(f).every((field) => field?.value !== null)).toBe(true);
  });

  it('finds the breakdown when base and tax stand on lines of their own', () => {
    const f = read(['Rechnung', 'Zwischensumme  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
  });

  it('accepts any printed rate from 1 to 27 %', () => {
    const f = read(['Rechnung', 'Umsatzsteuer 13 %  100,00  13,00', 'Gesamt  113,00']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 1300, base: 10000, tax: 1300 }]);
    const g = read(['Rechnung', 'VAT 7,7 %  100,00  7,70', 'Gesamt  107,70']);
    expect(g.taxBreakdown?.value).toEqual([{ rateBp: 770, base: 10000, tax: 770 }]);
  });
});

describe('two tax rates', () => {
  it('needs one row per rate that together are the total', () => {
    const f = read(['Rechnung', 'Ware  20 %  100,00  20,00', 'Bücher  10 %  50,00  5,00', 'Gesamtbetrag  175,00']);
    expect(f.taxBreakdown?.value).toEqual([
      { rateBp: 1000, base: 5000, tax: 500 },
      { rateBp: 2000, base: 10000, tax: 2000 },
    ]);
    expect(f.net?.value).toBe(15000);
    expect(f.tax?.value).toBe(2500);
    expect(f.gross?.value).toBe(17500);
  });

  it('gives no breakdown when the rows do not add up to the total, only the lone total', () => {
    const f = read(['Rechnung', 'Ware  20 %  100,00  20,00', 'Bücher  10 %  50,00  5,00', 'Gesamtbetrag  180,00']);
    expect(f.taxBreakdown).toBeUndefined();
    expect(f.net).toBeUndefined();
    expect(f.gross).toEqual({ value: 18000, confidence: 0.7, reasons: ['grounded', 'role_confirmed'] });
  });
});

describe('rows of an item table that print base, rate, tax and sum', () => {
  const header = 'Leistungsbeschreibung  Nettobetrag  Umsatzsteuersatz  Umsatzsteuerbetrag  Gesamtbetrag';
  /** A row with each value under the header of its column. */
  const at = (name: string, net: string, tax: string, gross: string): string =>
    [
      [name, 'Leistungsbeschreibung'],
      [net, 'Nettobetrag'],
      ['20,00  %', 'Umsatzsteuersatz'],
      [tax, 'Umsatzsteuerbetrag'],
      [gross, 'Gesamtbetrag'],
    ].reduce((line, [value, column]) => `${line.padEnd(header.indexOf(column as string))}${value}`, '');
  const LEASING = ['RECHNUNG Nr. B12345  Wien, 01.12.2026', header, at('Servicepauschale', '2,45', '0,49', '2,94'), at('Leasingentgelt', '121,17', '24,23', '145,40'), 'TOTAL in EUR  148,34'];

  it('adds two rows of one rate to the total, not the first row alone', () => {
    const f = read(LEASING);
    expect(f.gross).toEqual({ value: 14834, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] });
    expect(f.net?.value).toBe(12362);
    expect(f.tax?.value).toBe(2472);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 12362, tax: 2472 }]);
  });

  it('the same without a header over the sums', () => {
    const f = read(['Rechnung', 'Servicepauschale  2,45  20 %  0,49  2,94', 'Leasingentgelt  121,17  20 %  24,23  145,40', 'Gesamtbetrag  148,34']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 12362, tax: 2472 }]);
  });

  it('keeps one row per rate with rows of two rates', () => {
    const f = read(['Rechnung', 'Ware  100,00  20 %  20,00  120,00', 'Zubehör  10,00  20 %  2,00  12,00', 'Buch  50,00  10 %  5,00  55,00', 'Gesamtbetrag  187,00']);
    expect(f.taxBreakdown?.value).toEqual([
      { rateBp: 1000, base: 5000, tax: 500 },
      { rateBp: 2000, base: 11000, tax: 2200 },
    ]);
    expect(f.gross?.value).toBe(18700);
  });

  it('states no breakdown when the rows do not add up to the total', () => {
    const f = read(['Rechnung', 'Servicepauschale  2,45  20 %  0,49  2,94', 'Leasingentgelt  121,17  20 %  24,23  145,40', 'Gesamtbetrag  150,00']);
    expect(f.taxBreakdown).toBeUndefined();
    expect(f.gross?.value).toBe(15000);
  });

  it('a summary row beside the item rows is the same breakdown', () => {
    const f = read(['Rechnung', 'Ware  100,00  20 %  20,00  120,00', 'Zubehör  10,00  20 %  2,00  12,00', 'Nettobetrag  110,00', 'Umsatzsteuer 20 %  22,00', 'Gesamtbetrag  132,00']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 11000, tax: 2200 }]);
  });
});

describe('zero tax', () => {
  const MARKETPLACE = [
    'Rechnung',
    'Verkäufer: Fantasy Trading Ltd',
    'UID: IE9876543A',
    'Rechnungsnummer  INV-998877',
    'Rechnungsdatum /Lieferdatum',
    '15.03.2026',
    'Kunde',
    'Käufer Beispiel GmbH',
    'Ihre UID: ATU99999999',
    'Ware  1  83,33',
    'Versand  16,67',
    'USt 0 %  0,00',
    'Steuerfreie innergemeinschaftliche Lieferung',
    'Gesamtbetrag  100,00 EUR',
  ];

  it('reads a marketplace invoice of a seller outside the country: 0 %, the note, the dates, the supplier id', () => {
    const f = read(MARKETPLACE, { vatIds: ['ATU99999999'] });
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 0, base: 10000, tax: 0 }]);
    expect(f.taxBreakdown?.reasons).toContain('arithmetic_ok');
    expect(f.net?.value).toBe(10000);
    expect(f.tax?.value).toBe(0);
    expect(f.taxNote).toEqual({ value: 'intra_community_supply', confidence: 1, reasons: ['grounded'] });
    expect(f.issueDate?.value).toBe('2026-03-15');
    expect(f.serviceDate?.value).toEqual({ from: '2026-03-15', to: '2026-03-15' });
    expect(f.supplierVatId?.value).toBe('IE9876543A');
    expect(f.documentNumber?.value).toBe('INV-998877');
  });

  it('never takes a VAT id that stands under a label of the recipient, also when the own id is not known', () => {
    const f = read(MARKETPLACE);
    expect(f.supplierVatId?.value).toBe('IE9876543A');
  });

  it('reads 0 % with reverse charge, which is no note of a supply', () => {
    const f = read(['Rechnung', 'Leistung  500,00', 'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)', 'Gesamtbetrag  500,00']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 0, base: 50000, tax: 0 }]);
    expect(f).not.toHaveProperty('taxNote');
  });

  it('does not read 0 % when another rate is printed', () => {
    const f = read(['Rechnung', 'Innergemeinschaftliche Lieferung', 'Hinweis: Skonto 2 % bei Zahlung in 8 Tagen', 'Gesamtbetrag  500,00']);
    expect(f.taxBreakdown).toBeUndefined();
    expect(f.gross?.value).toBe(50000);
    expect(f.gross?.confidence).toBe(0.7);
  });

  it('a small business without any rate or note gets the lone total, no breakdown', () => {
    const f = read(['Rechnung', 'Gemäß § 6 Abs 1 Z 27 UStG keine Umsatzsteuer', 'Beratung  100,00', 'Gesamtbetrag  100,00']);
    expect(f.gross).toEqual({ value: 10000, confidence: 0.7, reasons: ['grounded', 'role_confirmed'] });
    for (const key of ['net', 'tax', 'taxBreakdown', 'taxNote']) expect(f).not.toHaveProperty(key);
  });

  it('does not turn "0 % Rabatt", "0 % Skonto" or an unlabelled "(0 %)" into a fake 0 % breakdown on a 20 % invoice (H-1)', () => {
    const rabatt = read([
      'Rechnung',
      'Artikel A (0 % Rabatt)  120,00',
      'Zwischensumme  100,00',
      'Umsatzsteuer 20 %  20,00',
      'Gesamtbetrag  120,00',
    ]);
    expect(rabatt.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    expect(rabatt.net?.value).toBe(10000);
    expect(rabatt.tax?.value).toBe(2000);
    expect(rabatt.gross?.value).toBe(12000);

    const skonto = read([
      'Rechnung',
      'Nettobetrag  100,00',
      'Umsatzsteuer 20 %  20,00',
      'Gesamtbetrag (0 % Skonto)  120,00',
    ]);
    expect(skonto.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    expect(skonto.tax?.value).toBe(2000);

    const unlabelled = read([
      'Rechnung',
      'Versandkosten (0 %)  120,00',
      'Nettobetrag  100,00',
      'Umsatzsteuer 20 %  20,00',
      'Gesamtbetrag  120,00',
    ]);
    expect(unlabelled.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);

    // Even with a genuine USt 0 % line carrying the gross amount, a 0 %-only solution is rejected while 20 % is printed.
    const explicitZeroOnTwenty = read([
      'Rechnung',
      'USt 0 %  120,00  0,00',
      'Nettobetrag  100,00',
      'Umsatzsteuer 20 %  20,00',
      'Gesamtbetrag  120,00',
    ]);
    expect(explicitZeroOnTwenty.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);

    // A genuine mixed-rate invoice (0 % + 20 %) still adds up.
    const mixed = read([
      'Rechnung',
      'USt 0 %  50,00  0,00',
      'USt 20 %  100,00  20,00',
      'Gesamtbetrag  170,00',
    ]);
    expect(mixed.taxBreakdown?.value).toEqual([
      { rateBp: 0, base: 5000, tax: 0 },
      { rateBp: 2000, base: 10000, tax: 2000 },
    ]);

    // "0 % Skonto" on a rate-free invoice does not claim zero_rate either.
    const discountOnly = read(['Rechnung', 'Beratung  100,00', 'Zahlbar sofort mit 0 % Skonto', 'Gesamtbetrag  100,00']);
    expect(discountOnly.gross).toEqual({ value: 10000, confidence: 0.7, reasons: ['grounded', 'role_confirmed'] });
    expect(discountOnly).not.toHaveProperty('taxBreakdown');
  });
});

describe('credit notes', () => {
  const LINES = ['Gutschrift GS-2026-3', 'Nettobetrag  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00'];

  it('negates what is printed without a sign, by the convention, and says so', () => {
    const f = read(LINES);
    expect(f.documentKind?.value).toBe('credit_note');
    expect(f.gross?.value).toBe(-12000);
    expect(f.net?.value).toBe(-10000);
    expect(f.tax?.value).toBe(-2000);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: -10000, tax: -2000 }]);
    expect(f.gross?.confidence).toBe(0.5);
    expect(f.gross?.reasons).toContain('sign_inferred');
  });

  it('keeps the printed sign and the full confidence', () => {
    const f = read(['Gutschrift', 'Nettobetrag  -100,00', 'Umsatzsteuer 20 %  -20,00', 'Gesamtbetrag  -120,00']);
    expect(f.gross).toEqual({ value: -12000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] });
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: -10000, tax: -2000 }]);
  });

  it('states a kind only where a keyword is', () => {
    expect(read(['Muster', 'Gesamtbetrag  120,00']).documentKind).toBeUndefined();
    expect(read(['Kassabon Nimmerhandel', 'Summe  4,00']).documentKind?.value).toBe('till_receipt');
    expect(read(['Rechnung', 'Zahlungsbedingungen: Stornobedingungen siehe AGB', 'Gesamtbetrag  4,00']).documentKind?.value).toBe('invoice');
  });
});

describe('totals the sums have to confirm', () => {
  it('a subtotal is no total: the total that adds up wins', () => {
    const f = read(['Rechnung', 'Zwischensumme  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00']);
    expect(f.gross?.value).toBe(12000);
  });

  it('takes the total after a discount when only its breakdown is printed', () => {
    const f = read(['Rechnung', 'Summe  120,00', 'Rabatt  -12,00', 'Ware  20 %  90,00  18,00', 'Gesamtbetrag  108,00']);
    expect(f.gross?.value).toBe(10800);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 9000, tax: 1800 }]);
  });

  it('gives no amount when two breakdowns add up to two labelled totals (before and after a discount)', () => {
    const f = read(['Rechnung', 'Vor Rabatt  20 %  100,00  20,00', 'Summe  120,00', 'Rabatt  -12,00', 'Nach Rabatt  20 %  90,00  18,00', 'Gesamtbetrag  108,00']);
    for (const key of ['gross', 'net', 'tax', 'taxBreakdown']) expect(f).not.toHaveProperty(key);
  });

  it('takes the invoice total, not the rest after a deposit', () => {
    const f = read(['Rechnung', 'Ware  20 %  100,00  20,00', 'Gesamtbetrag  120,00', 'Anzahlung  -50,00', 'Noch zu zahlen  70,00']);
    expect(f.gross?.value).toBe(12000);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
  });

  it('states nothing when two different breakdowns add up to the same total', () => {
    const f = read(['Rechnung', 'Ware A  20 %  100,00  20,00', 'Ware B  10 %  109,09  10,91', 'Gesamtbetrag  120,00']);
    for (const key of ['gross', 'net', 'tax', 'taxBreakdown']) expect(f).not.toHaveProperty(key);
  });

  it('gives no gross when two different amounts stand beside a total label and nothing decides', () => {
    const f = read(['Rechnung', 'Gesamtbetrag  120,00', 'Gesamtbetrag  130,00']);
    expect(f).not.toHaveProperty('gross');
  });
});

describe('dates', () => {
  it('reads the issue date, the due date and the service period beside their labels', () => {
    const f = read(['Rechnungsdatum: 15.03.2026', 'Fällig am: 14.04.2026', 'Leistungszeitraum: 01.02.2026 - 28.02.2026']);
    expect(f.issueDate?.value).toBe('2026-03-15');
    expect(f.dueDate?.value).toBe('2026-04-14');
    expect(f.serviceDate?.value).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(f.issueDate?.confidence).toBe(0.95);
  });

  it('takes the single date of the document without a label, marked as unconfirmed', () => {
    const f = read(['Rechnung', 'Wien, 15.03.2026', 'Gesamtbetrag  120,00']);
    expect(f.issueDate).toEqual({ value: '2026-03-15', confidence: 0.6, reasons: ['grounded', 'role_unknown'] });
  });

  it('gives nothing when unlabelled dates conflict', () => {
    expect(read(['Rechnung', 'Wien, 15.03.2026', 'Lieferung 20.03.2026', 'Gesamtbetrag  120,00'])).not.toHaveProperty('issueDate');
  });

  it('does not take a single date that stands under another label as the issue date', () => {
    expect(read(['Rechnung', 'Fällig am: 14.04.2026', 'Gesamtbetrag  120,00'])).not.toHaveProperty('issueDate');
  });

  it('gives nothing when two places with a label that names the document differ', () => {
    expect(read(['Rechnungsdatum: 15.03.2026', 'Belegdatum: 16.03.2026'])).not.toHaveProperty('issueDate');
  });

  it('a label that names the document wins over a bare "Datum"; a bare label alone is less sure', () => {
    const both = read(['Rechnungsdatum: 15.03.2026', 'Datum: 16.03.2026']);
    expect(both.issueDate).toEqual({ value: '2026-03-15', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    const bare = read(['Rechnung', 'Datum: 16.03.2026', 'Gesamtbetrag  120,00']);
    expect(bare.issueDate).toEqual({ value: '2026-03-16', confidence: 0.8, reasons: ['grounded', 'role_confirmed', 'label_generic'] });
    expect(read(['Date: 2026-03-16', 'Datum: 17.03.2026'])).not.toHaveProperty('issueDate');
  });

  it('a label such as "Rechnungsdatum /Lieferdatum" over one date gives both', () => {
    const f = read(['Rechnungsdatum /Lieferdatum', '15.03.2026']);
    expect(f.issueDate?.value).toBe('2026-03-15');
    expect(f.serviceDate?.value).toEqual({ from: '2026-03-15', to: '2026-03-15' });
  });

  it('reads an English date', () => {
    expect(read(['Invoice date: March 15, 2026']).issueDate?.value).toBe('2026-03-15');
  });

  it('flags date_order_broken and lowers confidence when dueDate precedes issueDate (H-3)', () => {
    const f = read(['Rechnungsdatum: 15.03.2026', 'Fällig am: 10.03.2026']);
    expect(f.issueDate).toMatchObject({ value: '2026-03-15', confidence: 0.3 });
    expect(f.issueDate?.reasons).toContain('date_order_broken');
    expect(f.dueDate).toMatchObject({ value: '2026-03-10', confidence: 0.3 });
    expect(f.dueDate?.reasons).toContain('date_order_broken');
  });
});

describe('numbers and references', () => {
  it('reads a number that stands below its label', () => {
    const f = read(['Rechnungsnummer  Datum', 'RE-77123         15.03.2026']);
    expect(f.documentNumber?.value).toBe('RE-77123');
    expect(f.issueDate?.value).toBe('2026-03-15');
  });

  it('is not led astray by an order number or a customer number next to it', () => {
    const f = read(['Bestellnummer  778899  Kundennummer  4711  Rechnungsnummer  RE-5']);
    expect(f.documentNumber?.value).toBe('RE-5');
    expect(read(['Bestellnummer  778899', 'Kundennummer  4711'])).not.toHaveProperty('documentNumber');
  });

  it('a number under a label that names the document wins over "Belegnummer" or "Nummer"', () => {
    expect(read(['Belegnummer: B-100', 'Rechnungsnummer: RE-9']).documentNumber?.value).toBe('RE-9');
    expect(read(['Belegnummer: B-100', 'Invoice number: RE-9', 'Invoice no: RE-8'])).not.toHaveProperty('documentNumber');
    expect(read(['Nummer: B-100', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('B-100');
  });

  it('never takes the number of something else: card, terminal, customer, transaction ...', () => {
    for (const label of ['Karten-Nummer', 'Karten-Nr.', 'Kartennummer', 'Karten Nr', 'Card No.', 'Card number', 'Kunden-Nummer', 'Terminal-Nr', 'Terminal Nr.', 'Trans.-Nr.', 'Transaktions-Nr.', 'Automat Nr', 'Auth. No']) {
      expect(read([`${label}: 4711908`, 'Gesamtbetrag  1,00']), label).not.toHaveProperty('documentNumber');
    }
    expect(read(['Karten-Nr.: 7788991', 'Beleg-Nr.: B-100', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('B-100');
  });

  it('keeps a long number after a label that names the document', () => {
    expect(read(['Rechnungsnummer: 4111111111111111', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4111111111111111');
  });

  it('still reads a bare label at the start of a line or after other text', () => {
    expect(read(['Nummer 4711', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
    expect(read(['Datum 15.03.2026  Nummer: 4711', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
    expect(read(['Kassabon Nr. 4711', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
    expect(read(['Receipt No: 4711', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
  });

  it('a masked or full card number is no document number', () => {
    for (const v of ['XXXX XXXX XXXX 1234', '1234 5678 9012 3456', '****1234', '**** **** **** 1234', '4111111111111111']) {
      expect(read([`Nummer: ${v}`, 'Gesamtbetrag  1,00']), v).not.toHaveProperty('documentNumber');
    }
  });

  it('gives nothing when two different numbers stand beside the label', () => {
    expect(read(['Rechnungsnummer: RE-1', 'Rechnungsnummer: RE-2'])).not.toHaveProperty('documentNumber');
  });

  it('reads a payment reference only beside its own label', () => {
    expect(read(['Verwendungszweck: RE-2026-0042']).paymentReference?.value).toBe('RE-2026-0042');
    expect(read(['Ihre Referenz: ABC-123'])).not.toHaveProperty('paymentReference');
    expect(read(['Rechnung RE-2026-0042'])).not.toHaveProperty('paymentReference');
  });
});

describe('identifiers', () => {
  it('knows its own VAT id and takes the other one', () => {
    const f = read(['UID: ATU11111111', 'VAT ID: DE123456789'], { vatIds: ['ATU11111111'] });
    expect(f.supplierVatId?.value).toBe('DE123456789');
  });

  it('gives nothing when only the own id is there', () => {
    expect(read(['Rechnung', 'UID: ATU11111111', 'Gesamt  1,00'], { vatIds: ['ATU 1111 1111'] })).not.toHaveProperty('supplierVatId');
  });

  it('gives nothing when two foreign ids are there', () => {
    expect(read(['Rechnung', 'UID: ATU11111111', 'VAT ID: DE123456789'])).not.toHaveProperty('supplierVatId');
  });

  it('reads an id of any member state, with spaces, and gives less without a label', () => {
    const f = read(['Rechnung', 'NL 8123.45.678.B01 Amsterdam']);
    expect(f.supplierVatId).toEqual({ value: 'NL812345678B01', confidence: 0.8, reasons: ['grounded', 'role_unknown'] });
  });

  it('refuses an id with a wrong form', () => {
    expect(read(['UID: ATU1234567'])).not.toHaveProperty('supplierVatId');
  });

  it('reads an IBAN by its check digits and drops the own one', () => {
    const f = read(['Bankverbindung: AT61 1904 3002 3457 3201']);
    expect(f.iban).toEqual({ value: 'AT611904300234573201', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(read(['IBAN AT61 1904 3002 3457 3202'])).not.toHaveProperty('iban');
    expect(read(['IBAN AT61 1904 3002 3457 3201'], { ibans: ['AT611904300234573201'] })).not.toHaveProperty('iban');
  });

  it('gives no currency when two are printed', () => {
    expect(read(['Total 10.00 USD', 'Rate 1,08 EUR'])).not.toHaveProperty('currency');
    expect(read(['Total amount in dollars', 'Total $ 10.00']).currency?.value).toBe('USD');
  });
});

describe('the supplier name', () => {
  it('is the one company name that is not the organization', () => {
    const f = read(['Muster Handels GmbH', 'Rechnung an', 'Beispiel e.U.'], { names: ['Beispiel e.U.'] });
    expect(f.supplierName?.value).toBe('Muster Handels GmbH');
  });

  it('is none when two different ones are there, and when the option is off', () => {
    expect(read(['Muster Handels GmbH', 'Kunde: Andere KG'])).toHaveProperty('supplierName');
    expect(read(['Muster Handels GmbH', 'Andere KG', 'Rechnung'])).not.toHaveProperty('supplierName');
    expect(read(['Muster Handels GmbH', 'Rechnung'], {}, { companyName: false })).not.toHaveProperty('supplierName');
  });

  it('takes a form after a number for a unit, not a company', () => {
    expect(read(['Gewicht 5 KG', 'Rechnung'])).not.toHaveProperty('supplierName');
  });

  it('keeps the full supplier name when multiple separators precede the legal form (H-2)', () => {
    expect(read(['Tel: 123 | Muster GmbH', 'Rechnung']).supplierName?.value).toBe('Muster GmbH');
    expect(read(['Sitz: Wien | Muster Handels GmbH', 'Rechnung']).supplierName?.value).toBe('Muster Handels GmbH');
    expect(read(['Verkäufer: Muster, Handel GmbH', 'Rechnung']).supplierName?.value).toBe('Handel GmbH');
  });
});

describe('English invoice', () => {
  it('reads labels in English', () => {
    const f = read(['Invoice', 'Invoice number: INV-2026-77', 'Invoice date: 15/03/2026', 'Due date: 14/04/2026', 'Subtotal  100.00', 'VAT 20 %  20.00', 'Total  120.00', 'EUR']);
    expect(f.documentNumber?.value).toBe('INV-2026-77');
    expect(f.dueDate?.value).toBe('2026-04-14');
    expect(f.gross?.value).toBe(12000);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    expect(f.documentKind?.value).toBe('invoice');
  });
});

describe('what is not read', () => {
  it('gives no fields for no text', () => {
    expect(readByRules({ lines: [], layout: [] }).fields).toEqual({});
    expect(read(['x'])).toEqual({});
  });

  it('is bounded: thousands of numbers and rates give no amounts, within a second', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => `Posten ${i}  20 %  ${i + 100},${String(i % 100).padStart(2, '0')}  ${i + 1},${String((i * 7) % 100).padStart(2, '0')}`);
    const started = performance.now();
    const f = read(['Rechnung', 'Rechnungsnummer: RE-1', ...rows, 'Gesamtbetrag  120,00']);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(f).not.toHaveProperty('gross');
    expect(f.documentNumber?.value).toBe('RE-1');
  });

  it('is bounded: many different rates, many amounts on one line, a very long line', () => {
    const rates = Array.from({ length: 27 }, (_, i) => `Posten ${i + 1} %  ${i + 100},00  ${i + 1},00`);
    const many = Array.from({ length: 30 }, (_, row) => Array.from({ length: 20 }, (_, i) => `${row * 20 + i + 1},23`).join('  '));
    const started = performance.now();
    expect(read(['Rechnung', ...rates, 'Gesamtbetrag  120,00'])).not.toHaveProperty('gross');
    expect(read(['Rechnung', ...many, 'Gesamtbetrag  120,00'])).not.toHaveProperty('gross');
    expect(read(['Rechnung', `x ${'1,23 '.repeat(5000)}`, 'Gesamtbetrag  120,00']).gross?.value).toBe(12000);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('the extractor', () => {
  it('has an id, a version, and says nothing about other file types', async () => {
    const extractor = createTextRules();
    expect(extractor).toMatchObject({ id: 'text-rules', version: TEXT_RULES_VERSION, location: 'local' });
    expect(await extractor.extract({ bytes: new Uint8Array(3), mimeType: 'image/png' })).toEqual({ fields: {} });
    expect(await extractor.extract({ bytes: new Uint8Array(3), mimeType: 'application/pdf' })).toEqual({ fields: {} });
  });

  it('reads the text through the PDF port', async () => {
    const lines = ONE_RATE;
    const extractor = createTextRules({ pdf: { render: () => Promise.reject(new Error('not used')), text: () => Promise.resolve({ lines: [...lines], layout: layoutFromStrings(lines) }) }, companyName: false });
    const prediction = await extractor.extract({ bytes: new Uint8Array(1), mimeType: 'application/pdf' });
    expect(prediction.fields.gross?.value).toBe(12000);
    expect(prediction.fields).not.toHaveProperty('supplierName');
  });
});

/** Items at exact positions: a value between two label lines, level with neither. */
const item = (str: string, x: number, y: number) => ({ str, x, y, width: 5 * str.length, height: 10 });
const readItems = (items: ReturnType<typeof item>[], own: Partial<OwnIdentity> = {}) => {
  const layout = buildLines(items);
  return readByRules({ lines: layout.map((l) => l.text), layout }, { vatIds: [], ibans: [], names: [], ...own }).fields;
};

describe('labels stacked over two lines', () => {
  it('a label starting with a slash joins the label above it', () => {
    const f = read(['Rechnungsdatum', '/Lieferdatum        15 Dezember 2026']);
    expect(f.issueDate?.value).toBe('2026-12-15');
    expect(f.serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
  });

  it('a label above that ends with a joiner joins the label below it', () => {
    const f = read(['Rechnungsdatum /', 'Lieferdatum        15.12.2026']);
    expect(f.issueDate?.value).toBe('2026-12-15');
    expect(f.serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
    expect(read(['Rechnungsdatum und', 'Lieferdatum        15.12.2026']).issueDate?.value).toBe('2026-12-15');
  });

  it('the value level with the first line of the stack', () => {
    const f = read(['Rechnungsdatum        15.12.2026', '/Lieferdatum']);
    expect(f.issueDate?.value).toBe('2026-12-15');
    expect(f.serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
    expect(read(['Rechnungsdatum /      15.12.2026', 'Lieferdatum']).serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
  });

  it('the value halfway between the two lines', () => {
    for (const [top, bottom] of [['Rechnungsdatum', '/Lieferdatum'], ['Rechnungsdatum /', 'Lieferdatum']] as const) {
      const f = readItems([item(top, 50, 700), item(bottom, 50, 686), item('15.12.2026', 300, 693)]);
      expect(f.issueDate?.value).toBe('2026-12-15');
      expect(f.serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
    }
  });

  it('two labels without a joiner are not joined', () => {
    const f = read(['Rechnungsdatum', 'Lieferdatum        15.12.2026']);
    expect(f.serviceDate?.value).toEqual({ from: '2026-12-15', to: '2026-12-15' });
    expect(f).not.toHaveProperty('issueDate');
  });
});

describe('credit notes and invoices by their title', () => {
  const AMOUNTS = ['Nettobetrag  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00'];

  it('a credit word that begins a run of the title makes a credit note', () => {
    for (const title of ['Gutschrift Nr. 5', 'Stornorechnung', 'Credit note', 'Rechnungskorrektur  RK-5']) {
      const f = read([title, ...AMOUNTS]);
      expect(f.documentKind?.value, title).toBe('credit_note');
      expect(f.gross?.value, title).toBe(-12000);
    }
  });

  it('an invoice title with a credit word further down and a positive total is an invoice', () => {
    const f = read(['Rechnung', 'Bei Retoure erhalten Sie eine Gutschrift', ...AMOUNTS]);
    expect(f.documentKind?.value).toBe('invoice');
    expect(f.gross?.value).toBe(12000);
  });

  it('a credit word somewhere and a negative total make a credit note, also without a title word', () => {
    const f = read(['Muster Handel', 'Wir senden Ihnen eine Gutschrift', 'Nettobetrag  -100,00', 'Umsatzsteuer 20 %  -20,00', 'Gesamtbetrag  -120,00']);
    expect(f.documentKind?.value).toBe('credit_note');
    expect(f.gross?.value).toBe(-12000);
  });

  it('a credit word only in the text of a document without an invoice title is no credit note', () => {
    const f = read(['Muster Handel', 'Wir senden Ihnen eine Gutschrift', ...AMOUNTS]);
    expect(f.documentKind).toBeUndefined();
    expect(f.gross?.value).toBe(12000);
  });

  it('states neither kind nor amounts when both words begin runs of the title, but still the dates', () => {
    const f = read(['Rechnung  Gutschrift', 'Rechnungsdatum: 15.03.2026', ...AMOUNTS]);
    for (const key of ['documentKind', 'gross', 'net', 'tax', 'taxBreakdown']) expect(f).not.toHaveProperty(key);
    expect(f.issueDate?.value).toBe('2026-03-15');
  });

  it('"Rechnung an" and "Rechnungsnummer" are no invoice title', () => {
    expect(read(['Gutschrift  Rechnung an', 'Rechnungsnummer: GS-1', ...AMOUNTS]).documentKind?.value).toBe('credit_note');
  });
});

describe('the lone total', () => {
  it('stands only beside a label that names the total itself', () => {
    for (const label of ['Gesamtbetrag', 'Gesamtpreis', 'Rechnungsbetrag', 'Endsumme', 'Zu bezahlen', 'Zu zahlen', 'Invoice total', 'Order total', 'Grand total', 'Amount due']) {
      expect(read(['Rechnung', 'Beratung  100,00', `${label}  100,00`]).gross?.value, label).toBe(10000);
    }
    for (const label of ['Betrag', 'Amount', 'Bar', 'Summe', 'Gesamt', 'Total', 'Amount paid', 'Total paid']) {
      expect(read(['Rechnung', 'Beratung  100,00', `${label}  100,00`]), label).not.toHaveProperty('gross');
    }
  });

  it('a weak label still confirms a breakdown that adds up', () => {
    expect(read(['Rechnung', 'Ware  20 %  100,00  20,00', 'Summe  120,00']).taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    expect(read(['Rechnung', 'Ware  20 %  100,00  20,00', 'Mastercard  120,00']).gross?.value).toBe(12000);
  });

  it('a card payment line never stands alone', () => {
    expect(read(['Rechnung', 'Beratung  100,00', 'Visa  100,00'])).not.toHaveProperty('gross');
  });
});

describe('VAT ids: the form', () => {
  const vat = (line: string) => read(['Rechnung', line, 'Gesamtbetrag  1,00']).supplierVatId?.value;

  it('Irish ids with one letter, with two, and with a word behind them', () => {
    expect(vat('IE1234567T')).toBe('IE1234567T');
    expect(vat('IE1234567FA')).toBe('IE1234567FA');
    expect(vat('IE1234567T A Company Ltd')).toBe('IE1234567T');
    expect(vat('VAT IE 1234567 T')).toBe('IE1234567T');
  });

  it('an id that is whole at the first boundary does not swallow what follows', () => {
    expect(vat('CZ12345678 12 Stück')).toBe('CZ12345678');
    expect(vat('DE123456789 Berlin')).toBe('DE123456789');
  });

  it('separators between groups', () => {
    expect(vat('ATU 1234 5678')).toBe('ATU12345678');
    expect(vat('DE 123 456 789')).toBe('DE123456789');
    expect(vat('NL 123456789 B01')).toBe('NL123456789B01');
    expect(vat('GB 123456789')).toBe('GB123456789');
    expect(vat('GB123456789012')).toBe('GB123456789012');
  });
});

describe('VAT ids: several on one page', () => {
  it('the id under a seller label wins', () => {
    const f = read(['Rechnung', 'Verkauft von', 'Fantasy Trading Ltd', 'VAT: IE1234567T', 'Zahlungsdienst', 'Payments Ltd', 'VAT: LU12345678', 'Gesamtbetrag  1,00']);
    expect(f.supplierVatId?.value).toBe('IE1234567T');
    expect(f.supplierName?.value).toBe('Fantasy Trading Ltd');
  });

  it('the seller label wins also when the seller comes second', () => {
    const f = read(['Rechnung', 'Zahlungsdienst Payments Ltd', 'UID: LU12345678', 'Seller: Fantasy Trading Ltd', 'UID: IE1234567T', 'Gesamtbetrag  1,00']);
    expect(f.supplierVatId?.value).toBe('IE1234567T');
    expect(f.supplierName?.value).toBe('Fantasy Trading Ltd');
  });

  it('an id with the label of a VAT id wins over a bare one', () => {
    expect(read(['Rechnung', 'UID: ATU12345678', 'Handelsregister DE123456789 Berlin', 'Gesamtbetrag  1,00']).supplierVatId?.value).toBe('ATU12345678');
  });

  it('else the id in the column block of the company name; else none', () => {
    const block = read(['Rechnung', 'Fantasy Trading Ltd', 'Hauptstraße 1', 'UID: IE1234567T', 'Gesamtbetrag  1,00', ...Array.from({ length: 10 }, () => 'Ware laut Liste'), 'UID: LU12345678']);
    expect(block.supplierVatId?.value).toBe('IE1234567T');
    expect(read(['Rechnung', 'UID: IE1234567T', 'UID: LU12345678', 'Gesamtbetrag  1,00'])).not.toHaveProperty('supplierVatId');
  });

  it('an own id is recognised when its prefix or spacing differs', () => {
    for (const own of ['ATU 1234 5678', 'atu12345678', 'U12345678', 'AT-U12345678']) {
      expect(read(['Rechnung', 'UID: ATU12345678', 'Gesamtbetrag  1,00'], { vatIds: [own] }), own).not.toHaveProperty('supplierVatId');
    }
  });
});

describe('recognised text of a scan or photo (ADR-0060 slice 4)', () => {
  const scan = (lines: readonly string[], own: Partial<OwnIdentity> = {}) =>
    readByRules({ lines: [...lines], layout: layoutFromStrings(lines) }, { vatIds: [], ibans: [], names: [], ...own }, { source: 'ocr' }).fields;
  const WITH_BANK = [...ONE_RATE, 'IBAN: AT61 1904 3002 3457 3201', 'Fällig am: 14.04.2026'];

  it('leaves the text layer exactly as it was', () => {
    const f = read(WITH_BANK);
    expect(f.documentNumber?.value).toBe('RE-2026-0042');
    expect(f.issueDate).toEqual({ value: '2026-03-15', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(f.dueDate?.reasons).not.toContain('recognised_once');
  });

  it('states no document number', () => {
    expect(scan(WITH_BANK)).not.toHaveProperty('documentNumber');
  });

  it('keeps what a check protects: amounts that add up, a valid IBAN, currency, kind', () => {
    const f = scan(WITH_BANK);
    expect(f.gross).toEqual({ value: 12000, confidence: 0.95, reasons: ['ocr_grounded', 'arithmetic_ok', 'role_confirmed'] });
    expect(f.taxBreakdown?.confidence).toBe(0.95);
    expect(f.iban).toEqual({ value: 'AT611904300234573201', confidence: 0.95, reasons: ['ocr_grounded', 'role_confirmed'] });
    expect(f.currency).toEqual({ value: 'EUR', confidence: 0.9, reasons: ['ocr_grounded'] });
    expect(f.documentKind?.value).toBe('invoice');
  });

  it('caps what no check protects at 0.8 and says it was recognised once', () => {
    const f = scan(WITH_BANK);
    expect(f.issueDate).toEqual({ value: '2026-03-15', confidence: 0.8, reasons: ['ocr_grounded', 'role_confirmed', 'recognised_once'] });
    expect(f.dueDate).toMatchObject({ value: '2026-04-14', confidence: 0.8 });
    expect(f.dueDate?.reasons).toContain('recognised_once');
    expect(f.supplierVatId).toEqual({ value: 'ATU12345678', confidence: 0.8, reasons: ['ocr_grounded', 'role_confirmed', 'recognised_once'] });
  });

  it('a lone total beside a label that names it stays at 0.7 and is marked', () => {
    const f = scan(['Rechnung', 'Ware 20 %  100,00  20,00', 'Bücher 10 %  50,00  5,00', 'Gesamtbetrag  180,00']);
    expect(f.gross).toEqual({ value: 18000, confidence: 0.7, reasons: ['ocr_grounded', 'role_confirmed', 'recognised_once'] });
  });

  it('a stated zero rate loses its 0.9 (nothing adds up to protect it)', () => {
    const f = scan(['Rechnung', 'Innergemeinschaftliche Lieferung', 'Gesamtbetrag  100,00']);
    expect(f.gross).toMatchObject({ value: 10000, confidence: 0.8 });
    expect(f.gross?.reasons).toEqual(expect.arrayContaining(['ocr_grounded', 'recognised_once']));
  });

  it('the only amount of money on the document is the gross', () => {
    const f = scan(['Bäckerei Mustermann', 'Kassenbon', 'Semmeln  4,50', 'Danke und bis bald', 'Semmeln  4,50']);
    expect(f.gross).toEqual({ value: 450, confidence: 0.7, reasons: ['ocr_grounded', 'only_on_document', 'recognised_once'] });
    expect(f).not.toHaveProperty('net');
    expect(f).not.toHaveProperty('taxBreakdown');
    // only for recognised text
    expect(read(['Bäckerei Mustermann', 'Kassenbon', 'Semmeln  4,50', 'Danke und bis bald'])).not.toHaveProperty('gross');
  });

  it('two different amounts are no only amount, and a number without decimals is no money', () => {
    expect(scan(['Bäckerei Mustermann', 'Kassenbon', 'Semmeln  4,50', 'Brot  3,20'])).not.toHaveProperty('gross');
    expect(scan(['Bäckerei Mustermann', 'Kassenbon', 'Semmeln  4,50', 'Filiale 12  Kasse 3'])).toHaveProperty('gross');
  });

  it('a minus before the only amount is a debit on a payment slip, not a credit', () => {
    const f = scan(['Tankstelle Mustermann', 'Kartenzahlung', 'Betrag  -4,50']);
    expect(f.gross).toEqual({ value: 450, confidence: 0.7, reasons: ['ocr_grounded', 'only_on_document', 'recognised_once'] });
    expect(f.documentKind?.value).not.toBe('credit_note');
  });

  it('a credit note makes the only amount negative by convention, and says so', () => {
    const f = scan(['Gutschrift', 'Lieferant Mustermann', 'Betrag  4,50']);
    expect(f.documentKind?.value).toBe('credit_note');
    expect(f.gross).toMatchObject({ value: -450, confidence: 0.5 });
    expect(f.gross?.reasons).toContain('sign_inferred');
  });

  it('a title that is a credit note and an invoice states no amount at all', () => {
    expect(scan(['Gutschrift', 'Rechnung', 'Betrag  4,50'])).not.toHaveProperty('gross');
  });

  it('states the tax note from recognised text, asking for a look', () => {
    const f = scan(['Rechnung', 'Innergemeinschaftliche Lieferung', 'Gesamtbetrag  100,00']);
    expect(f.taxNote).toEqual({ value: 'intra_community_supply', confidence: 0.8, reasons: ['ocr_grounded', 'recognised_once'] });
  });

  it('says when the text names a credit note, surer of a title than of a mention; a cancellation is none', () => {
    const title = { value: true, confidence: 0.8, reasons: ['kind_keyword'] };
    const mention = { value: true, confidence: 0.6, reasons: ['kind_word_in_text'] };
    for (const line of ['Gutschrift Nr. 5', 'Honorargutschrift', 'Provisionsgutschrift 3/2026', 'Credit note', 'Self-billing invoice']) {
      expect(read(['Muster Plattform', 'Abrechnung', line, 'Gesamtbetrag  100,00']).creditWord, line).toEqual(title);
    }
    expect(read(['Rechnung', 'Bei Retoure erhalten Sie eine Gutschrift', 'Gesamtbetrag  100,00'])).toMatchObject({ documentKind: { value: 'invoice' }, creditWord: mention });
    expect(read(['Muster Verlag', 'Abrechnung', 'Gesamtbetrag  100,00', 'Den Betrag erhalten Sie als Gutschrift auf Ihr Konto']).creditWord).toEqual(mention);
    expect(read(['Gutschrift', 'Rechnung', 'Gesamtbetrag  100,00']).creditWord).toEqual(title);
    for (const line of ['Rechnung', 'Stornorechnung', 'Rechnungskorrektur']) expect(read([line, 'Gesamtbetrag  100,00']), line).not.toHaveProperty('creditWord');
  });

  it('reads a letter-spaced title, with one or two spaces between the letters', () => {
    const title = { value: true, confidence: 0.8, reasons: ['kind_keyword'] };
    for (const line of ['H O N O R A R G U T S C H R I F T gem. § 11 (7) UStG 1994', 'H O N O R A R G U T S C H R I F T', 'G  U  T  S  C  H  R  I  F  T', 'I H R E  G U T S C H R I F T']) {
      const f = read(['Muster Zeitung', line, 'Gesamtbetrag  100,00']);
      expect(f.creditWord, line).toEqual(line.startsWith('I') ? { value: true, confidence: 0.6, reasons: ['kind_word_in_text'] } : title);
    }
    expect(read(['Muster Handel', 'R E C H N U N G', 'Gesamtbetrag  100,00'])).toMatchObject({ documentKind: { value: 'invoice' } });
    expect(read(['Muster Handel', 'G U T S C H R I F T', 'Gesamtbetrag  100,00'])).toMatchObject({ documentKind: { value: 'credit_note' }, gross: { value: -10000 } });
    // single letters that are no word
    expect(read(['Rechnung', 'Größe  A B C D E', 'Gesamtbetrag  100,00'])).not.toHaveProperty('creditWord');
  });

  it('takes the provision of a credit note in place of an invoice as its name, unless the sentence denies it', () => {
    const word = (line: string) => read(['Muster Zeitung', 'Honorarabrechnung', 'Gesamtbetrag  100,00', line]).creditWord?.confidence;
    for (const line of ['gem. § 11 (7) UStG 1994', 'gemäß § 11 Abs. 7 und 8 UStG', 'nach §11 Abs 8 UStG 1994', 'laut § 11 Absatz 7 UStG']) expect(word(line), line).toBe(0.8);
    expect(word('Dies ist keine Abrechnung im Sinne des § 11 Abs 7 UStG')).toBe(0.6);
    for (const line of ['§ 11 Abs 1 Z 3 UStG', '§ 117 UStG', '§ 11 Abs 12 UStG', '§ 11 (7) EStG']) expect(word(line), line).toBeUndefined();
  });

  it('has its own version', () => {
    expect(TEXT_RULES_VERSION).toBe('text-rules-12');
  });
});

describe('review of 2026-12-17: mixed rates with a 0 % row (regression of the H-1 fix)', () => {
  const ROWS = [
    { rateBp: 0, base: 5000, tax: 0 },
    { rateBp: 2000, base: 10000, tax: 2000 },
  ];

  it('keeps the breakdown of a 0 % line without a tax label beside a 20 % line', () => {
    const table = read(['Rechnung', 'Pos  Text  MwSt  Betrag', 'Porto  0 %  50,00', 'Beratung  20 %  100,00', 'USt 20 %  100,00  20,00', 'Gesamtbetrag  170,00']);
    expect(table.taxBreakdown?.value).toEqual(ROWS);
    expect(table.gross?.value).toBe(17000);
    const rates = read(['Rechnung', 'Steuersatz  Netto  Betrag', '0 %  50,00', '20 %  100,00  20,00', 'Gesamtbetrag  170,00']);
    expect(rates.taxBreakdown?.value).toEqual(ROWS);
  });

  it('still refuses a 0 %-only solution while another rate is printed, and a 0 % without a tax label alone', () => {
    const f = read(['Rechnung', 'Porto  0 %  120,00', 'Nettobetrag  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00']);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }]);
    // a 0 %-only solution is as before: it needs no other rate printed (here the invoice says 0 % itself)
    const alone = read(['Rechnung', 'Porto  0 %  100,00', 'Gesamtbetrag  100,00']);
    expect(alone.taxBreakdown?.value).toEqual([{ rateBp: 0, base: 10000, tax: 0 }]);
  });
});

describe('review of 2026-12-17: amounts', () => {
  it('M-2: "Gesamtpreis" as the header of an item column is no total of the invoice', () => {
    const header = 'Pos  Menge  Einzelpreis  Gesamtpreis';
    const row = `${'1  2  50,00'.padEnd(header.indexOf('Gesamtpreis'))}100,00`;
    expect(read(['Rechnung', header, row, 'Nettobetrag  100,00', 'Umsatzsteuer 20 %  20,00'])).not.toHaveProperty('gross');
    expect(read(['Rechnung', header, row])).not.toHaveProperty('gross');
    // on the line of the amount it is a total, as before
    expect(read(['Rechnung', 'Beratung  100,00', 'Gesamtpreis  100,00']).gross?.value).toBe(10000);
  });

  it('M-5: a minus sign before or behind the amount, with a space or a currency sign', () => {
    // no credit word in the title: the kind turns only when the total is printed with a minus sign
    for (const total of ['-120,00', '- 120,00', '-€ 120,00', '−120,00', '120,00-', '120,00−', '(€ 120,00)', '(120,00)', '120,00 €-']) {
      const f = read(['Rechnung', 'Erstattung laut Gutschrift', 'Beratung  100,00', `Gesamtbetrag  ${total}`]);
      expect(f.documentKind?.value, total).toBe('credit_note');
    }
    // a dash between words is no sign
    for (const total of ['120,00', '120,00 - Skonto']) {
      expect(read(['Rechnung', 'Erstattung laut Gutschrift', 'Beratung  100,00', `Gesamtbetrag  ${total}`]).documentKind?.value, total).toBe('invoice');
    }
  });

  it('M-10: a search that is cut off confirms nothing, not even a one-rate breakdown elsewhere', () => {
    // six rates with twelve rows each: 13 ** 6 combinations are more than the search tries
    const cents = (value: number) => `${Math.floor(value / 100)},${String(value % 100).padStart(2, '0')}`;
    const rows = (rate: number) => Array.from({ length: 12 }, (_, i) => `Posten ${rate} %  ${cents((100 + i) * 100)}  ${cents((100 + i) * rate)}`);
    const many = [5, 6, 7, 10, 13, 19].flatMap(rows);
    const f = read(['Rechnung', ...many, 'Nettobetrag  100,00', 'Umsatzsteuer 20 %  20,00', 'Gesamtbetrag  120,00']);
    expect(f).not.toHaveProperty('taxBreakdown');
    expect(f).not.toHaveProperty('gross');
  });
});

describe('review of 2026-12-17: numbers', () => {
  it('M-1: an invoice number of the form RE-YYYY-MM-NN is no date', () => {
    expect(read(['Rechnungsnummer: RE-2026-03-15']).documentNumber?.value).toBe('RE-2026-03-15');
    expect(read(['Rechnungsnummer: 15.03.2026'])).not.toHaveProperty('documentNumber');
  });

  it('M-1: the front of an amount is no number', () => {
    expect(read(['Rechnungsnummer  120,00'])).not.toHaveProperty('documentNumber');
    expect(read(['Rechnungsnummer  120,00', 'Gesamtbetrag  120,00'])).not.toHaveProperty('documentNumber');
  });

  it('M-1: a value in another column, far from its label, is not taken', () => {
    expect(read([`Rechnungsnummer${' '.repeat(80)}4711`, 'Gesamtbetrag  1,00'])).not.toHaveProperty('documentNumber');
    expect(read([`Rechnungsnummer${' '.repeat(10)}4711`, 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
  });

  it('M-1: a value many lines below the label is not taken', () => {
    expect(read(['Rechnungsnummer', '', '', '', '4711', 'Gesamtbetrag  1,00'])).not.toHaveProperty('documentNumber');
    expect(read(['Rechnungsnummer', '4711', 'Gesamtbetrag  1,00']).documentNumber?.value).toBe('4711');
  });
});

describe('review of 2026-12-17: currency', () => {
  const cur = (...lines: string[]) => read(['Rechnung', ...lines, 'Gesamtbetrag  100,00']).currency?.value;

  it('M-3: dollars with a country are no US dollars', () => {
    expect(cur('Preis CA$ 100,00')).toBe('CAD');
    expect(cur('Preis AU$ 100,00')).toBe('AUD');
    expect(cur('Preis NZ$ 100,00')).toBe('NZD');
    expect(cur('Preis US$ 100,00')).toBe('USD');
    expect(cur('Preis $ 100,00')).toBe('USD');
  });

  it('M-3: another currency with a Euro footnote is the one at the total', () => {
    expect(cur('Cena 100,00 CZK', 'Kurs: 1 EUR = 25 CZK')).toBe('CZK');
    expect(cur('Cena 100,00 PLN')).toBe('PLN');
    expect(cur('Pris 100,00 SEK')).toBe('SEK');
    expect(cur('Preis SFr. 100,00')).toBe('CHF');
  });
});

describe('review of 2026-12-17: VAT ids', () => {
  const vat = (line: string) => read(['Rechnung', line, 'Gesamtbetrag  1,00']).supplierVatId?.value;

  it('M-4: "RO 12" and "RO-2026" are no Romanian VAT ids; a labelled short one and a long one are', () => {
    expect(vat('Bezug RO 12')).toBeUndefined();
    expect(vat('Aktion RO-2026')).toBeUndefined();
    expect(vat('UID: RO 12345')).toBe('RO12345');
    expect(vat('RO 12345678')).toBe('RO12345678');
  });

  it('an Irish id of the old form with "+" or "*" is not shortened', () => {
    expect(vat('UID: IE 1+23456 T')).toBeUndefined();
    expect(vat('UID: IE 1*23456 T')).toBeUndefined();
  });
});

describe('review of 2026-12-17: kind', () => {
  it('M-7: "Rechnungskorrektur" outside the title lines is a credit word, no invoice word', () => {
    const body = [...Array.from({ length: 14 }, (_, i) => `Zeile ${i}`), 'Rechnungskorrektur zu RE-1', 'Beratung  100,00', 'Gesamtbetrag  -100,00'];
    expect(read(body).documentKind?.value).toBe('credit_note');
    const positive = read([...Array.from({ length: 14 }, (_, i) => `Zeile ${i}`), 'Rechnungskorrektur zu RE-1', 'Beratung  100,00', 'Gesamtbetrag  100,00']);
    expect(positive).not.toHaveProperty('documentKind');
  });

  it('M-7: "Invoice to" is the label of the recipient, no invoice title next to a credit note', () => {
    expect(read(['Credit note  Invoice to', 'Beratung  100,00', 'Gesamtbetrag  100,00']).documentKind?.value).toBe('credit_note');
  });
});

describe('review of 2026-12-17: the seller and the company name', () => {
  it('M-8: a seller label in another column of the line is no seller label for the value', () => {
    const f = read([
      'Rechnung',
      `Verkäufer: Alpha Handel GmbH${' '.repeat(6)}Tel 01 234${' '.repeat(6)}UID: IE1234567T`,
      ...Array.from({ length: 10 }, () => 'Ware laut Liste'),
      'UID: ATU11111111',
      'Gesamtbetrag  1,00',
    ]);
    expect(f.supplierVatId?.value).not.toBe('IE1234567T');
  });

  it('M-8: a company in another column does not end the block above a value', () => {
    const f = read(['Rechnung', 'Seller', 'Alpha Handel GmbH', `Hauptstraße 1${' '.repeat(40)}Beta Trading Ltd`, 'UID: ATU11111111', 'Gesamtbetrag  1,00', 'Zahlungsdienst Pay Ltd', 'UID: IE1234567T']);
    expect(f.supplierVatId?.value).toBe('ATU11111111');
  });

  it('M-8: "2. OG" is no company of its own in the block of the seller', () => {
    const f = read(['Rechnung', 'Seller', 'Alpha Handel GmbH', 'Hauptstraße 5, 2. OG', 'UID: ATU11111111', 'Gesamtbetrag  1,00', 'Zahlungsdienst Pay Ltd', 'UID: IE1234567T']);
    expect(f.supplierVatId?.value).toBe('ATU11111111');
  });
});

describe('review of 2026-12-17: which label governs a value (M-11)', () => {
  it('a value between two lines does not take the label of a line whose own value stands in between', () => {
    // "Gesamtbetrag  120,00" and, a little lower and further right, a stray 99,00 level with neither line
    const ctx = createContext(buildLines([item('Gesamtbetrag', 50, 100), item('120,00', 300, 100), item('99,00', 400, 92), item('Hinweis zur Lieferung bitte beachten', 50, 80)]));
    expect(ctx).not.toBeNull();
    const index = (ctx?.lines ?? []).findIndex((line) => line.text.includes('99,00'));
    const start = (ctx?.lines[index]?.text ?? '').indexOf('99,00');
    expect(ctx?.governing(index, { start, end: start + 5 })).toEqual([]);
  });

  it('a value with a label right to its left on the line above still takes it', () => {
    const ctx = createContext(buildLines([item('Gesamtbetrag', 50, 100), item('120,00', 150, 92), item('Hinweis zur Lieferung bitte beachten', 50, 80)]));
    const index = (ctx?.lines ?? []).findIndex((line) => line.text.includes('120,00'));
    const start = (ctx?.lines[index]?.text ?? '').indexOf('120,00');
    expect(ctx?.governing(index, { start, end: start + 6 })).toEqual(['gross']);
  });

  it('is remembered per place: two spans with the same start but another end are two places', () => {
    const ctx = createContext(buildLines([item('Rechnungsdatum', 50, 100), item('15.03.2026 und weiterer Text für die Länge', 300, 100)]));
    const wide = ctx?.governingDetail(0, { start: 16, end: 40 });
    const narrow = ctx?.governingDetail(0, { start: 16, end: 26 });
    expect(wide).toBeDefined();
    expect(narrow).toBeDefined();
  });
});

describe('several currencies', () => {
  it('takes the one that stands at the total, and none when the total does not say', () => {
    const currency = (lines: string[]) => read(['Rechnung', ...lines]).currency?.value;
    expect(currency(['Umsatzsteuer 20 %  100,00 €  20,00 €', 'Gesamtbetrag  120,00 €', 'Versand Polen  45,00 PLN'])).toBe('EUR');
    expect(currency(['Gesamtbetrag  3.000,00 CZK', 'entspricht  120,00 EUR'])).toBe('CZK');
    expect(currency(['Gesamtbetrag  120,00', 'Versand Polen  45,00 PLN', 'Versand  10,00 EUR'])).toBeUndefined();
    expect(currency(['Gesamtbetrag  120,00 EUR', 'Gesamtbetrag  120,00 CZK'])).toBeUndefined();
    expect(currency(['Total due CAD $ 100.00'])).toBeUndefined();
    expect(currency(['Gesamtbetrag  120,00  PLN 45,00', 'Versand  10,00 EUR'])).toBeUndefined();
  });
});

describe('a number word glued to or after a label', () => {
  const ref = (line: string) => read([line]).paymentReference?.value;
  const doc = (line: string) => read([line]).documentNumber?.value;
  it('reads the payment reference after a compound or a label with a number word', () => {
    expect(ref('Zahlungsreferenznummer 7KXMRD42H9TV03I8')).toBe('7KXMRD42H9TV03I8');
    expect(ref('Zahlungsreferenznummer: 7KXMRD42H9TV03I8')).toBe('7KXMRD42H9TV03I8');
    expect(ref('Zahlungsreferenz-Nr.: 7KXMRD42H9TV03I8')).toBe('7KXMRD42H9TV03I8');
    expect(ref('Zahlungsreferenz Nr 7KXMRD42H9TV03I8')).toBe('7KXMRD42H9TV03I8');
    expect(ref('Referenz-Nr.: ZR-2026-0042')).toBe('ZR-2026-0042');
    expect(ref('Payment reference number: PAY-2026-0042')).toBe('PAY-2026-0042');
    expect(ref('Reference no. PAY-2026-0042')).toBe('PAY-2026-0042');
  });
  it('keeps the document number and the other roles as they were', () => {
    expect(doc('Rechnungsnummer: RE-2026-0042')).toBe('RE-2026-0042');
    expect(doc('Belegnummer: B-2026-0042')).toBe('B-2026-0042');
    expect(doc('Belegnummer Nr: B-2026-0042')).toBe('B-2026-0042');
    expect(doc('Invoice number INV-2026-0042')).toBe('INV-2026-0042');
    expect(read(['Ihre Referenznummer: ABC-123'])).not.toHaveProperty('paymentReference');
    expect(read(['Ihre Referenz: ABC-123'])).not.toHaveProperty('paymentReference');
    expect(read(['Ref 12345678'])).not.toHaveProperty('paymentReference');
    expect(read(['Karten-Nr. 4711-0815'])).not.toHaveProperty('documentNumber');
    expect(read(['Card No 4711-0815'])).not.toHaveProperty('documentNumber');
  });
});

