import { describe, expect, it } from 'vitest';
import { buildEvidence } from './confidence.js';
import { taxNoteOf } from './tax-note.js';

/** The way the evidence makes it: the lines of a text layer, compact. */
const noteOf = (...lines: string[]): ReturnType<typeof taxNoteOf> => {
  const evidence = buildEvidence(['Rechnung Nr. 2026-001 Musterhandel GmbH', ...lines]);
  return evidence === null ? null : taxNoteOf(evidence.compact);
};

describe('taxNoteOf', () => {
  it.each([
    ['German', 'Steuerfrei - Innergemeinschaftliche Lieferung - Artikel 138 Richtlinie 2006/112/EC'],
    ['German declined', 'Es handelt sich um eine steuerfreie innergemeinschaftlichen Lieferung.'],
    ['German shouting', 'STEUERFREIE INNERGEMEINSCHAFTLICHE LIEFERUNG'],
    ['English', 'VAT exempt intra-Community supply (Article 138 Directive 2006/112/EC)'],
    ['English intra-EU', 'Exempt intra-EU supply of goods'],
    ['French', 'Exonération de TVA - livraison intracommunautaire'],
    ['Italian', 'Cessione intracomunitaria non imponibile'],
    ['Spanish', 'Entrega intracomunitaria exenta'],
    ['Dutch', 'Btw vrijgesteld: intracommunautaire levering'],
  ])('finds the supply of goods in %s', (_name, line) => {
    expect(noteOf(line)).toBe('intra_community_supply');
  });

  it('finds the phrase across a hyphen and a line break', () => {
    expect(noteOf('Steuerfrei - innergemein-', 'schaftliche Lie-', 'ferung gem. Art. 6a UStG')).toBe('intra_community_supply');
    expect(noteOf('Steuerfreie innergemeinschaftliche', 'Lieferung')).toBe('intra_community_supply');
  });

  it('says nothing when the phrase is negated', () => {
    expect(noteOf('Dies ist keine innergemeinschaftliche Lieferung.')).toBeNull();
    expect(noteOf('Keine steuerfreie innergemeinschaftliche Lieferung')).toBeNull();
    expect(noteOf('This is not an intra-Community supply')).toBeNull();
    expect(noteOf('Non è una cessione intracomunitaria')).toBeNull();
  });

  it('keeps the phrase after an unrelated "ohne"', () => {
    expect(noteOf('Zahlbar ohne Abzug sofort. Steuerfrei - innergemeinschaftliche Lieferung')).toBe('intra_community_supply');
  });

  it('knows no service and no acquisition', () => {
    expect(noteOf('Steuerfreie innergemeinschaftliche Leistung')).toBeNull();
    expect(noteOf('Innergemeinschaftlicher Erwerb')).toBeNull();
    expect(noteOf('Intra-Community service, reverse charge')).toBeNull();
  });

  it('says nothing next to a reverse-charge or triangular note', () => {
    expect(noteOf('Innergemeinschaftliche Lieferung', 'Übergang der Steuerschuld auf den Leistungsempfänger')).toBeNull();
    expect(noteOf('Innergemeinschaftliche Lieferung', 'Steuerschuldnerschaft des Leistungsempfängers')).toBeNull();
    expect(noteOf('Intra-Community supply', 'Reverse charge')).toBeNull();
    expect(noteOf('Livraison intracommunautaire', 'Autoliquidation')).toBeNull();
    expect(noteOf('Innergemeinschaftliche Lieferung', 'Innergemeinschaftliches Dreiecksgeschäft')).toBeNull();
    expect(noteOf('Intra-Community supply', 'Triangular transaction')).toBeNull();
  });

  it('says nothing for a plain invoice', () => {
    expect(noteOf('Beratung 10 Stunden', 'Umsatzsteuer 20 %')).toBeNull();
  });

  it.each([
    'Keine USt - innergemeinschaftliche Lieferung',
    'Kein USt-Ausweis, innergemeinschaftliche Lieferung',
    'ohne MwSt., innergemeinschaftliche Lieferung',
    'Nicht steuerpflichtig: innergemeinschaftliche Lieferung',
    'No VAT, intra-Community supply',
    'without VAT - intra-Community supply',
  ])('a denied tax is not a denied supply: %s', (text) => {
    expect(taxNoteOf(text)).toBe('intra_community_supply');
  });

  it.each(['keine steuerfreie innergemeinschaftliche Lieferung', 'Es handelt sich nicht um eine innergemeinschaftliche Lieferung', 'This is not an intra-Community supply'])('a denied supply gives none: %s', (text) => {
    expect(taxNoteOf(text)).toBeNull();
  });
});
