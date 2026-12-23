import { describe, expect, it } from 'vitest';
import { chargesInText, chargesOf } from './charges.js';

const read = (text: string, currency = 'EUR') => chargesInText([text], currency);

describe('chargesInText', () => {
  it('reads the charges of a card payment abroad', () => {
    expect(read('E-COMM 138,00 US K2 20.12. 12:00 EXAMPLE VOICE SPRINGFIELD 00000 840 SPESEN: 2,30')).toBe(230);
  });

  it.each([
    ['Spesen 2,30', 230],
    ['ENTGELT: EUR 2.30', 230],
    ['Fremdwährungsentgelt 1.234,56 EUR', 123456],
    ['AUSLANDSEINSATZENTGELT € 1,50', 150],
    ['Manipulationsentgelt:0,75€', 75],
    ['Bearbeitungsentgelt 3,00', 300],
    ['Gebühr 2,00', 200],
    ['GEBUEHREN: 2,00', 200],
    ['fx fee 0.45', 45],
    ['Charges: 1,234.00', 123400],
    ['SPESEN 2,30 VOM 20.12.', 230],
  ])('reads %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each(['Mahngebühr 5,00', 'Reisespesen 12,00', 'Spesenabrechnung 12,00', 'Coffee 3,00', 'SPESEN: 2', 'SPESEN: 2,301', 'ENTGELT 20.12.2026', 'SPESEN: USD 2,30', 'SPESEN: 2,30 USD', 'SPESEN: 0,00', 'SPESEN 1,00 ENTGELT 2,00', 'Zahlung 138,00'])(
    'reads nothing from %s',
    (text) => {
      expect(read(text)).toBeNull();
    },
  );

  it('lets the first text with a labelled amount decide, and knows the currency of the movement', () => {
    expect(chargesInText(['Zahlung', 'SPESEN 2,00', 'SPESEN 3,00'], 'EUR')).toBe(200);
    expect(chargesInText(['SPESEN: USD 2,00', 'SPESEN 3,00'], 'EUR')).toBeNull();
    expect(read('SPESEN: € 2,00', 'CHF')).toBeNull();
    expect(read('SPESEN: CHF 2,00', 'CHF')).toBe(200);
  });
});

describe('chargesOf', () => {
  const movement = (amount: number) => ({ amount, currency: 'EUR', remittance: null, details: [{ remittance: 'SPESEN 2,30' }] });

  it('holds only while nothing is linked and, for a debit, when something is left beside them', () => {
    expect(chargesOf(movement(-14030), -14030)).toBe(230);
    expect(chargesOf(movement(-14030), -230)).toBeNull();
    expect(chargesOf(movement(-230), -230)).toBeNull();
    expect(chargesOf(movement(100), 100)).toBe(230);
  });
});
