import { describe, expect, it } from 'vitest';
import { mergeReadings } from '../joint/merge.js';
import { layoutFromStrings } from '../ollama-vision/layout.js';
import { readByRules } from './index.js';

/** Invented invoices only. */
const OWN = { vatIds: ['ATU12345678'], ibans: [], names: ['Erika Muster'] };
const read = (lines: readonly string[], source: 'ocr' | 'text_layer' = 'text_layer', own = OWN) =>
  readByRules({ lines: [...lines], layout: layoutFromStrings(lines) }, own, { source });

const INVOICE = [
  'Invoice',
  'Invoice number  ABCD1234-0001',
  'Date of issue  December 20, 2026',
  'Example AI, Inc.                Bill to',
  '1 Sample Street                 Erika Muster',
  'San Francisco, California 94107 5020',
  'United States                   Austria',
  'help@example.test               erika@example.test',
  '                                AT VAT ATU12345678',
  'Description           Qty   Unit price (excl. tax)   Amount (excl. tax)',
  'Pro plan (per seat)   1     €144.00                  €144.00',
  'Dec 20, 2026–Dec 20, 2027',
  'Subtotal                                             €144.00',
  'Partner code (€15.00 off)                            -€15.00',
  'Total                                                €129.00',
  'Amount due                                           €129.00',
].map((line) => line.replace('94107 5020', '94107  5020'));
const without = (text: string): string[] => INVOICE.filter((line) => !line.includes(text));
const replaced = (from: string, to: string): string[] => INVOICE.map((line) => line.replace(from, to));

describe('an invoice of a supplier outside the EU that shows no tax', () => {
  it('says so, and the total is the net amount, not the subtotal before the discount', () => {
    const f = read(INVOICE).fields;
    expect(f.taxNote?.value).toBe('third_country_without_tax');
    expect([f.net?.value, f.tax?.value, f.gross?.value]).toEqual([12900, 0, 12900]);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 0, base: 12900, tax: 0 }]);
    expect(f.taxBreakdown?.reasons).toEqual(expect.arrayContaining(['arithmetic_ok', 'no_tax_shown']));
    expect(f.supplierName?.value).toBe('Example AI, Inc.');
    expect(f.supplierVatId).toBeUndefined();
  });

  it('reads a recognised scan too, less sure', () => {
    const note = read(INVOICE, 'ocr').fields.taxNote;
    expect(note).toMatchObject({ value: 'third_country_without_tax', confidence: 0.8 });
    expect(note?.reasons).toContain('recognised_once');
  });

  it.each(['USA', 'Switzerland', 'Schweiz', 'United Kingdom', 'Singapore 068896', 'Vereinigte Staaten', 'Toronto, ON M5V 2T6, Canada', 'Austin, TX 78701', 'London, UK'])('knows the country in "%s"', (address) => {
    expect(read(replaced('United States'.padEnd(32), address.padEnd(32))).fields.taxNote?.value).toBe('third_country_without_tax');
  });

  it.each(['Tax (0%)   €0.00', 'VAT 0%   €0.00', 'Tax to be paid on reverse charge basis', 'VAT reverse charge', 'EU OSS VAT EU372012345', '99.00 % off coupon'])('stays with a line that charges no tax: %s', (line) => {
    expect(read([...INVOICE, line]).fields.taxNote?.value).toBe('third_country_without_tax');
  });

  it.each([
    'Sales tax   €10.00', 'VAT 20%   €21.50', 'Tax   ¥1,200', 'GST   €9.00', 'Total incl. VAT   €129.00', 'All prices include VAT', '8.875% NY',
    'Shipping   €0.00', 'Country of origin: China', 'Hotel Example, 2 nights', 'Conference ticket', 'VAT ID: IE1234567T', 'VAT: DE123456789', 'Dublin 2, Ireland',
  ])('says nothing when a line says otherwise: %s', (line) => {
    const f = read([...INVOICE, line]).fields;
    expect(f.taxNote).toBeUndefined();
    expect(f.taxBreakdown?.reasons ?? []).not.toContain('no_tax_shown');
  });

  it('says nothing for a supplier in the EU, also when the customer sits outside it, and without any country', () => {
    expect(read(replaced('United States', 'Ireland      ')).fields.taxNote).toBeUndefined();
    expect(read(replaced('United States', 'Monaco       ')).fields.taxNote).toBeUndefined();
    expect(read(INVOICE.map((line) => line.replace('United States', 'Germany      ').replace('Austria', 'United States'))).fields.taxNote).toBeUndefined();
    expect(read(without('United States')).fields.taxNote).toBeUndefined();
  });

  it('needs no label of the recipient when the own name heads the address', () => {
    expect(read(replaced('Bill to', '')).fields.taxNote?.value).toBe('third_country_without_tax');
    // without both, the member state could be the supplier's
    expect(read(replaced('Bill to', ''), 'text_layer', { ...OWN, names: [] }).fields.taxNote).toBeUndefined();
  });

  it('does not take the VAT id of the buyer for the supplier\'s when the own one is not known', () => {
    const f = read(INVOICE, 'text_layer', { vatIds: [], ibans: [], names: [] }).fields;
    expect(f.taxNote?.value).toBe('third_country_without_tax');
    expect(f.supplierVatId).toBeUndefined();
    expect(read([...INVOICE, 'EU OSS VAT EU372012345'], 'text_layer', { vatIds: [], ibans: [], names: [] }).fields.supplierVatId?.value).not.toBe('ATU12345678');
  });

  it('keeps the name before a legal form behind a comma, and cuts what stands before the name', () => {
    expect(read(replaced('Example AI, Inc.', 'From: Example, LLC')).fields.supplierName?.value).toBe('Example, LLC');
  });
});

describe('together with a model', () => {
  const rules = read(INVOICE);
  it('wins over a model that took the subtotal for the net amount', () => {
    const f = mergeReadings(rules, { fields: { net: { value: 14400 }, gross: { value: 12900, confidence: 0.9 }, subject: { value: 'Pro plan' } } }).fields;
    expect([f.net?.value, f.tax?.value, f.gross?.value]).toEqual([12900, 0, 12900]);
    expect(f.taxBreakdown?.value).toEqual([{ rateBp: 0, base: 12900, tax: 0, subject: 'Pro plan' }]);
    expect(f.taxNote?.value).toBe('third_country_without_tax');
  });
  it('gives way to a model that read a tax', () => {
    const f = mergeReadings(rules, { fields: { net: { value: 10750 }, tax: { value: 2150 }, gross: { value: 12900 } } }).fields;
    expect([f.net?.value, f.tax?.value]).toEqual([10750, 2150]);
    expect(f.taxNote).toBeUndefined();
    expect(f.taxBreakdown).toBeUndefined();
  });
});
