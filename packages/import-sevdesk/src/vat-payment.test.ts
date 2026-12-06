import { describe, expect, it } from 'vitest';
import { isVatPaymentAccount, isVehicleCostAccount, looksLikeTaxOffice, vehicleAccountKind } from './vat-payment.js';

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

describe('isVehicleCostAccount', () => {
  it('knows accounts of fuel and vehicle costs by name, in any case', () => {
    for (const name of ['Benzin', '7320 Benzin', 'KFZ-Kosten', 'Treibstoffe', 'Kraftstoff', 'Diesel', 'Tanken', 'PKW Betriebskosten', 'Fahrzeugkosten', 'Kfz-Reparatur', 'Inspektion', 'Service Auto', 'Wartung Fahrzeug']) expect(isVehicleCostAccount({ name, number: null }), name).toBe(true);
  });
  it('does not take other accounts, and ignores the number', () => {
    expect(isVehicleCostAccount({ name: 'Büromaterial', number: '7320' })).toBe(false);
    for (const name of ['Kfz-Versicherung', 'KFZ Steuer', 'Fahrzeugversicherung']) expect(isVehicleCostAccount({ name, number: null }), name).toBe(false);
    expect(isVehicleCostAccount({ name: null, number: '7320' })).toBe(false);
  });
});

describe('vehicleAccountKind', () => {
  const kind = (name: string | null) => vehicleAccountKind({ name, number: null });
  it('tells costs (fuel, repair, service) from a vehicle insurance', () => {
    for (const name of ['Benzin', 'Inspektion/Reparatur', 'KFZ-Inspektion', 'Service Auto', 'Autoreparatur', 'Fahrzeugwartung']) expect(kind(name), name).toBe('costs');
    for (const name of ['Reparatur', 'IT-Service', 'Wartung Software', 'Automat']) expect(kind(name), name).toBeNull();
    for (const name of ['Kfz-Versicherung', 'PKW Versicherung', 'Fahrzeugversicherung', 'Autoversicherung', 'Versicherung Auto']) expect(kind(name), name).toBe('insurance');
  });
  it('gives nothing for a plain insurance, a tax, or another account; insurance is not a cost account', () => {
    for (const name of ['Versicherung', 'Haftpflichtversicherung', 'Kfz-Steuer', 'Motorbezogene Versicherungssteuer', 'Büromaterial', null]) expect(kind(name), String(name)).toBeNull();
    expect(isVehicleCostAccount({ name: 'Kfz-Versicherung', number: null })).toBe(false);
  });
});
