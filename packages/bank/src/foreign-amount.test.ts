import { describe, expect, it } from 'vitest';
import { foreignAmountInText } from './foreign-amount.js';

const CARD = 'E-COMM 50,00 USD K1 20.02. 14:20 EXAMPLE SHOP PALO ALTO 94303 840 SPESEN: 1,39 KURS: 1,25000 VOM:19.02.2026';
const usd = { amount: 50_00, currency: 'USD' };
const debit = { remaining: 41_39, charges: 1_39, credit: false, currency: 'EUR' };
const read = (text: string, wanted = usd, movement: Parameters<typeof foreignAmountInText>[2] = debit) => foreignAmountInText([text], wanted, movement);

describe('foreignAmountInText', () => {
  it('finds the amount with its code and explains the movement by the labelled rate', () => {
    expect(read(CARD)).toEqual({ rate: '1.25000', converted: 40_00 });
  });

  it('takes the code before or after the amount, with or without thousands separators', () => {
    for (const text of ['50,00 USD', 'USD 50.00', 'USD50,00', '50.00  USD']) expect(read(text)).toEqual({});
    for (const text of ['1.234,56 USD', 'USD 1,234.56', '1234,56 USD']) expect(read(text, { amount: 1234_56, currency: 'USD' })).toEqual({});
  });

  it('refuses the country code, another currency, another amount and a part of a longer number', () => {
    // "US" is the merchant's country, the amount is Euro
    expect(read('E-COMM 50,00 US K2 20.12. 12:00 EXAMPLE SPRINGFIELD 00000 840 SPESEN: 2,30')).toBeNull();
    for (const text of ['50,00 CAD', '51,00 USD', '150,00 USD', '1.150,00 USD', "1'050,00 USD", '50,000 USD', '50,0 USD', '50 USD', '50,00 usd', '50,00 USDT', 'AUSD 50,00', '50,00 EUR K1 USD', 'USD: 50,00']) {
      expect(read(text), text).toBeNull();
    }
  });

  it('follows the decimals of the currency', () => {
    for (const text of ['1500 JPY', 'JPY 1,500', '1.500 JPY']) expect(read(text, { amount: 1500, currency: 'JPY' })).toEqual({});
    expect(read('15,00 JPY', { amount: 1500, currency: 'JPY' })).toBeNull();
    expect(read('12,500 KWD', { amount: 12_500, currency: 'KWD' })).toEqual({});
    expect(read('12,50 KWD', { amount: 12_500, currency: 'KWD' })).toBeNull();
    expect(read('1500 JPY WECHSELKURS 150,0', { amount: 1500, currency: 'JPY' }, { remaining: 10_00, charges: null, credit: false })).toEqual({ rate: '150.0', converted: 10_00 });
  });

  it('takes a rate that divides or multiplies, within one minor unit, under each label', () => {
    for (const label of ['KURS:', 'Kurs', 'WECHSELKURS', 'Umrechnungskurs:', 'DEVISENKURS', 'RATE', 'exchange rate:', 'FX RATE']) {
      expect(read(`50,00 USD ${label} 1,25 SPESEN: 1,39`), label).toEqual({ rate: '1.25', converted: 40_00 });
    }
    expect(read('50,00 USD KURS 0.8')).toEqual({ rate: '0.8', converted: 40_00 });
    expect(read('50,00 USD KURS 1,25', usd, { ...debit, remaining: 41_40 })).toEqual({ rate: '1.25', converted: 40_01 });
    expect(read('50,00 USD KURS 1,25', usd, { ...debit, remaining: 41_41 })).toEqual({});
  });

  it('adds the charges to a credit and counts none as zero', () => {
    expect(read(CARD, usd, { remaining: 38_61, charges: 1_39, credit: true })).toEqual({ rate: '1.25000', converted: 40_00 });
    expect(read('50,00 USD KURS 1,25', usd, { remaining: 40_00, charges: null, credit: false })).toEqual({ rate: '1.25', converted: 40_00 });
  });

  it('gives no rate for two rates, a rate that explains nothing or a word that is no label', () => {
    for (const text of ['50,00 USD KURS 1,25 KURS 1,30', '50,00 USD KURS 1,40', '50,00 USD Tageskurs 1,25', '50,00 USD Rate 3', '50,00 USD KURS 0,00', '50,00 USD']) {
      expect(read(text), text).toEqual({});
    }
    // the rate of another text of the movement says nothing about this one
    expect(foreignAmountInText(['50,00 USD', 'KURS 1,25'], usd, debit)).toEqual({});
  });
});
