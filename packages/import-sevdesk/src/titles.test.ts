import { describe, expect, it } from 'vitest';
import { titleOf } from './titles.js';

describe('titleOf', () => {
  it.each([
    ['Rechnung Nr. RE-1001', 'RE-1001', null],
    ['Rechnung RE-1001', 'RE-1001', null],
    ['Rechnung Nr.RE-1001', 'RE-1001', null],
    ['Rechnung Nr. RE-1001 - Website Relaunch', 'RE-1001', 'Website Relaunch'],
    ['Angebot Nr. AN-7: Beratung  im Mai', 'AN-7', 'Beratung im Mai'],
    ['Invoice No. 42 | Retainer', '42', 'Retainer'],
    ['Stornorechnung zur Rechnung Nr. RE-9 – Fotos', 'RE-9', 'Fotos'],
    ['Proforma-Rechnung 5, Muster', '5', 'Muster'],
    ['Rechnung Nr. 1001 - Rechnung', '1001', null],
    ['Rechnung', 'RE-1', null],
    ['Angebot Nr.', 'AN-1', null],
    ['RE-1001', 'RE-1001', null],
    // another shape: the whole heading
    ['Website Relaunch', 'RE-1001', 'Website Relaunch'],
    ['Rechnung für die Website', 'RE-1001', 'Rechnung für die Website'],
    ['Rechnungswesen Nr. 10', '10', 'Rechnungswesen Nr. 10'],
    // the number as a whole only
    ['Rechnung Nr. 1000 Garten', '10', 'Rechnung Nr. 1000 Garten'],
    ['Rechnung Nr. 2026-0001', '2026', 'Rechnung Nr. 2026-0001'],
    ['Rechnung Nr. 10/2026', '10', 'Rechnung Nr. 10/2026'],
    ['Rechnung Nr. 7', null, 'Rechnung Nr. 7'],
  ])('%s (%s)', (header, number, expected) => {
    expect(titleOf(header, number)).toBe(expected);
  });

  it('cuts to 200 characters and gives nothing for no heading', () => {
    expect(titleOf(`Rechnung Nr. 1 ${'x'.repeat(300)}`, '1')).toBe('x'.repeat(200));
    expect(titleOf(`Zeile eins\nZeile zwei`, '1')).toBe('Zeile eins Zeile zwei');
    expect(titleOf(undefined, '1')).toBeNull();
    expect(titleOf('   ', '1')).toBeNull();
  });
});
