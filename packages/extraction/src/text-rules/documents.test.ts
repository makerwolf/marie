import { describe, expect, it } from 'vitest';
import { layoutFromStrings, type LayoutLine } from '../ollama-vision/layout.js';
import { detectDocuments } from './documents.js';

/** Invented pages only: one list of lines per page. */
const layoutOf = (pages: readonly (readonly string[])[]): LayoutLine[] => pages.flatMap((lines, index) => layoutFromStrings(lines, index + 1));
const detect = (pages: readonly (readonly string[])[]) => detectDocuments(layoutOf(pages), pages.length);

const TWO_SELLERS = [
  ['Muster Handel GmbH', 'Rechnung', 'Rechnungsnummer: AB-1', 'Position A  10,00', 'Seite 1 von 2'],
  ['Rechnungsnummer: AB-1', 'Position B  20,00', 'Gesamtbetrag  30,00', 'Seite 2 von 2'],
  ['Beispiel Versand KG', 'Rechnung', 'Rechnungsnummer: CD-9', 'Gesamtbetrag  5,00', 'Seite 1 von 1'],
];

describe('several documents in one PDF', () => {
  it('splits where the page counter says 1', () => {
    expect(detect(TWO_SELLERS)).toEqual([
      { pageFrom: 1, pageTo: 2 },
      { pageFrom: 3, pageTo: 3 },
    ]);
  });

  it('reads English counters', () => {
    expect(detect([['Invoice', 'Invoice number  ZX-100', 'Page 1 of 1'], ['Invoice', 'Invoice number  ZX-200', 'Page 1 of 2'], ['more', 'Invoice number  ZX-200', 'Page 2 of 2']])).toEqual([
      { pageFrom: 1, pageTo: 1 },
      { pageFrom: 2, pageTo: 3 },
    ]);
  });

  it('reads "Seite 1/2" and "Seite 1 / 2"', () => {
    expect(detect([['Rechnung', 'Seite 1/2'], ['Rest', 'Seite 2 / 2'], ['Rechnung', 'Seite 1/1']])).toEqual([
      { pageFrom: 1, pageTo: 2 },
      { pageFrom: 3, pageTo: 3 },
    ]);
  });

  it('says nothing for a single document of three pages', () => {
    expect(detect([['Rechnung', 'Rechnungsnummer: AB-1', 'Seite 1 von 3'], ['Posten', 'Rechnungsnummer: AB-1', 'Seite 2 von 3'], ['Summe', 'Rechnungsnummer: AB-1', 'Seite 3 von 3']])).toBeUndefined();
  });

  it('falls back to the document number when a page has no counter', () => {
    const pages = [TWO_SELLERS[0] as string[], ['Rechnungsnummer: AB-1', 'Position B  20,00', 'Gesamtbetrag  30,00'], TWO_SELLERS[2] as string[]];
    expect(detect(pages)).toEqual([
      { pageFrom: 1, pageTo: 2 },
      { pageFrom: 3, pageTo: 3 },
    ]);
  });

  it('says nothing when a page has no counter and no number', () => {
    const pages = [TWO_SELLERS[0] as string[], ['Position B  20,00', 'Gesamtbetrag  30,00', 'Danke für Ihren Einkauf'], TWO_SELLERS[2] as string[]];
    expect(detect(pages)).toBeUndefined();
  });

  it('says nothing when the counters contradict each other', () => {
    expect(detect([['Rechnung', 'Seite 1 von 3'], ['Rest', 'Seite 2 von 3'], ['Rechnung', 'Seite 1 von 1']])).toBeUndefined();
  });

  it('says nothing when a page holds two different counters', () => {
    expect(detect([['Rechnung', 'Seite 1 von 2', 'Seite 2 von 2'], ['Rest', 'Seite 2 von 2']])).toBeUndefined();
  });

  it('does not take a bare "2/2" for a counter', () => {
    expect(detect([['Rechnungsnummer: AB-1', 'Anteil 1/2'], ['Rechnungsnummer: AB-1', 'Anteil 2/2']])).toBeUndefined();
  });

  it('uses the number when every page has one and it changes', () => {
    expect(detect([['Rechnung', 'Rechnungsnummer: AB-1'], ['Rechnung', 'Rechnungsnummer: AB-1'], ['Rechnung', 'Rechnungsnummer: CD-9']])).toEqual([
      { pageFrom: 1, pageTo: 2 },
      { pageFrom: 3, pageTo: 3 },
    ]);
  });

  it('says nothing for a single page and for a file longer than what was read', () => {
    expect(detect([['Rechnung', 'Seite 1 von 1']])).toBeUndefined();
    expect(detectDocuments(layoutOf([['Rechnung', 'Seite 1 von 1'], ['Rechnung', 'Seite 1 von 1']]), 30)).toBeUndefined();
  });
});
