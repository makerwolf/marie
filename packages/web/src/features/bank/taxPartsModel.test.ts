import { describe, expect, it } from 'vitest';
import { initialPartTexts, readParts } from './taxPartsModel';

const proposal = (parts: Array<{ part: 'vat' | 'vat_charges' | 'income_tax' | 'income_tax_charges' | null; amount: number | null; code: string | null }>) => ({ basis: 'name' as const, parts, reasons: [] }) as never;

describe('tax office parts', () => {
  it('prefills from the proposal, leaving empty what has no amount', () => {
    expect(initialPartTexts(proposal([{ part: 'income_tax', amount: 12_345, code: 'E' }]), 12_345, false, false, 'de-AT')).toEqual({ vat: '', vat_charges: '', income_tax: '123,45', income_tax_charges: '' });
    expect(initialPartTexts(proposal([{ part: 'vat', amount: null, code: 'U' }, { part: null, amount: null, code: 'SZA' }]), 100, false, false, 'de-AT')).toEqual({ vat: '', vat_charges: '', income_tax: '', income_tax_charges: '' });
    expect(initialPartTexts(proposal([{ part: null, amount: 100, code: 'SZA' }]), 100, false, false, 'de-AT').vat_charges).toBe('');
  });

  it('puts the whole amount on VAT without a proposal, except a refund to a small business', () => {
    expect(initialPartTexts(null, 5_000, false, false, 'en').vat).toBe('50.00');
    expect(initialPartTexts(null, 5_000, true, false, 'en').vat).toBe('50.00');
    expect(initialPartTexts(null, 5_000, true, true, 'en').vat).toBe('');
    expect(initialPartTexts(null, 5_000, false, true, 'en').vat).toBe('50.00');
    expect(initialPartTexts(proposal([{ part: 'vat', amount: 5_000, code: 'U' }]), 5_000, true, true, 'en').vat).toBe('');
  });

  it('reads the parts: empty and zero are skipped, the sum must be the open amount', () => {
    const texts = { vat: '10,00', vat_charges: '0', income_tax: '', income_tax_charges: '5,50' };
    expect(readParts(texts, 1_550)).toMatchObject({ parts: [{ part: 'vat', amount: 1_000 }, { part: 'income_tax_charges', amount: 550 }], sum: 1_550, rest: 0, ready: true });
    expect(readParts(texts, 2_000)).toMatchObject({ rest: 450, ready: false });
    expect(readParts(texts, 1_000)).toMatchObject({ rest: -550, ready: false });
    expect(readParts({ vat: '', vat_charges: '', income_tax: '', income_tax_charges: '' }, 1_000)).toMatchObject({ ready: false });
  });

  it('refuses what is not clearly an amount', () => {
    expect(readParts({ vat: '1.234', vat_charges: 'abc', income_tax: '', income_tax_charges: '' }, 1)).toMatchObject({ errors: { vat: 'ambiguous', vat_charges: 'invalid' }, ready: false });
  });
});
