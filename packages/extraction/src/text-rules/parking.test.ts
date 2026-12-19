import { describe, expect, it } from 'vitest';
import { mergeReadings } from '../joint/merge.js';
import { layoutFromStrings } from '../ollama-vision/layout.js';
import { readByRules } from './index.js';
import { parkingWithoutTax } from './parking.js';

/** Invented tickets only. */
const read = (lines: readonly string[], source: 'ocr' | 'text_layer' = 'ocr') =>
  readByRules({ lines: [...lines], layout: layoutFromStrings(lines) }, undefined, { source });

const TICKET = ['Stadt Musterstadt', 'PARKSCHEIN', 'Kurzparkzone', 'Tarif 1,50 EUR/Std', 'Datum: 12.03.2026 13:46', 'Parkgebühr  3,00 EUR', 'Ende der Parkzeit 15:46'];

describe('a parking ticket that shows no tax', () => {
  it.each(['ocr', 'text_layer'] as const)('has its fee as the gross and says that no tax is shown (%s)', (source) => {
    const f = read(TICKET, source).fields;
    expect(f.taxNote?.value).toBe('parking_without_tax');
    expect(f.gross?.value).toBe(300);
    expect(f.subject?.value).toBe('PARKSCHEIN');
    // no tax is invented: net, tax and breakdown stay unstated
    for (const key of ['net', 'tax', 'taxBreakdown']) expect(f).not.toHaveProperty(key);
  });

  it('takes a total beside a weak label, and the only amount', () => {
    expect(read(['Parkschein', 'Betrag: 2,20 EUR'], 'text_layer').fields.gross?.value).toBe(220);
    expect(read(['Stadt Musterstadt', 'Parkschein', 'Datum: 12.03.2026', 'EUR 2,20'], 'text_layer').fields.gross?.value).toBe(220);
  });

  it('states no amount when two could be the fee', () => {
    const f = read(['Parkschein', 'Parkgebühr  3,00', 'Betrag  4,00']).fields;
    expect(f.gross).toBeUndefined();
  });

  it.each(['inkl. 20 % USt', 'inkl. MwSt', 'M.w.St. 0,50', 'UID: ATU12345678', 'ATU 12345678', 'Umsatzsteuer 0,50', 'U.St. 0,50', 'Netto 2,50', 'VAT 0,50', '20% 0,50'])('says nothing when a sign of a tax stands there: %s', (line) => {
    expect(parkingWithoutTax([...TICKET, line])).toBeNull();
  });

  it('is not misled by words that only contain a short sign', () => {
    expect(parkingWithoutTax([...TICKET, 'August', 'Internet', 'Taxistand', 'Privat'])).toBe('PARKSCHEIN');
  });

  it('knows a ticket that only says how to lay it out and "Handyparken", with its date', () => {
    const f = read(['STADT : MUSTERSTADT', 'Ticket von auBen gut', 'lesbar hinter die', 'Windschutzscheibe legen', 'Musterstr. 1 gegenüber', 'bezahlt:  2,00 EUR', '31.01.2026  11:26', '1234567890', '31.01.2026', 'EUR  2,00', 'Handyparken', 'CODE : 001234']).fields;
    expect(f).toMatchObject({ taxNote: { value: 'parking_without_tax' }, gross: { value: 200 }, subject: { value: 'Parkschein' }, issueDate: { value: '2026-01-31' } });
    expect(parkingWithoutTax(['Ticket gut lesbar hinter die', 'Windschutzscheibe legen'])).toBe('Parkschein');
    expect(parkingWithoutTax(['Handyparken'])).toBe('Parkschein');
    // a repair of the windscreen is none
    expect(parkingWithoutTax(['Windschutzscheibe getauscht', 'Betrag 300,00'])).toBeNull();
  });

  it('needs a word of parking', () => {
    expect(parkingWithoutTax(['Parkhotel', 'Parkhaus Mitte', 'Betrag 3,00'])).toBeNull();
    expect(read(['Invoice', 'Hosting', 'Total 20,00'], 'text_layer').fields.taxNote).toBeUndefined();
  });

  it('keeps the note and the word beside a model, whose own words win', () => {
    const rules = read(TICKET);
    expect(mergeReadings(rules, { fields: { gross: { value: 300 } } }).fields).toMatchObject({ taxNote: { value: 'parking_without_tax' }, subject: { value: 'PARKSCHEIN' } });
    expect(mergeReadings(rules, { fields: { subject: { value: 'Parken' } } }).fields.subject?.value).toBe('Parken');
  });
});
