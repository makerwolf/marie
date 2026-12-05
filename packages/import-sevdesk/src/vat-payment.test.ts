import { describe, expect, it } from 'vitest';
import { isVatPaymentAccount, looksLikeTaxOffice } from './vat-payment.js';

describe('isVatPaymentAccount', () => {
  it('knows the account by its number or its name', () => {
    expect(isVatPaymentAccount({ name: 'Bezahlte Umsatzsteuer', number: null })).toBe(true);
    expect(isVatPaymentAccount({ name: 'bezahlte  Umsatzsteuer 20%', number: '1234' })).toBe(true);
    expect(isVatPaymentAccount({ name: 'Irgendein Konto', number: ' 3500 ' })).toBe(true);
    expect(isVatPaymentAccount({ name: 'Umsatzsteuer-Vorauszahlung', number: null })).toBe(true);
  });
  it('does not take other accounts', () => {
    expect(isVatPaymentAccount({ name: 'Büromaterial', number: '6000' })).toBe(false);
    expect(isVatPaymentAccount({ name: 'Vorsteuer', number: '3510' })).toBe(false);
    expect(isVatPaymentAccount({ name: null, number: null })).toBe(false);
  });
});

describe('looksLikeTaxOffice', () => {
  it('reads the name and the IBAN of the tax offices', () => {
    expect(looksLikeTaxOffice({ name: 'Finanzamt Österreich', iban: null })).toBe(true);
    expect(looksLikeTaxOffice({ name: null, iban: 'AT21 0100 0000 0550 4001' })).toBe(true);
    expect(looksLikeTaxOffice({ name: null, iban: 'at210100000005504001' })).toBe(true);
  });
  it('does not take anybody else', () => {
    expect(looksLikeTaxOffice({ name: 'Zzyzx Papier', iban: 'AT611904300234573201' })).toBe(false);
    expect(looksLikeTaxOffice({ name: null, iban: 'AT210100000001234001' })).toBe(false);
    // Another account at the same bank code is not a tax office account; 0551 to 0557 and 0580 are (BMF list of 2026-12-05).
    expect(looksLikeTaxOffice({ name: null, iban: 'AT210100000005574001' })).toBe(true);
    expect(looksLikeTaxOffice({ name: null, iban: null })).toBe(false);
  });
});
