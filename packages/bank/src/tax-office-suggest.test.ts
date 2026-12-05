import { describe, expect, it } from 'vitest';
import { proposeTaxOffice, type FilingPayable, type TaxSegment } from './tax-office-suggest.js';

const seg = (code: string, kind: TaxSegment['kind'], period: TaxSegment['period'] = null): TaxSegment => ({ code, kind, period });
const propose = (segments: TaxSegment[], extra: { remaining?: number; credit?: boolean; filings?: FilingPayable[]; basis?: 'name' | 'iban' } = {}) =>
  proposeTaxOffice({ basis: extra.basis ?? 'name', iban: 'AT880100000005504116', remaining: extra.remaining ?? 1200_00, credit: extra.credit ?? false, bookingDate: '2026-06-15', segments, filings: extra.filings ?? [] });
const codes = (proposal: ReturnType<typeof propose>) => proposal.reasons.map((reason) => reason.code);
const filing = (id: string, from: string, to: string, payable: number): FilingPayable => ({ id, from, to, payable });

describe('proposal for a tax-office movement', () => {
  it('U is the part vat, with the whole amount', () => {
    const proposal = propose([seg('U', 'vat', { kind: 'month', year: 2026, month: 4 })]);
    expect(proposal.parts).toEqual([{ part: 'vat', amount: 1200_00, code: 'U' }]);
    expect(codes(proposal)).toEqual(['tax_office_name', 'remittance_code']);
  });

  it('E is income tax, ZI income tax charges', () => {
    expect(propose([seg('E', 'income_tax')]).parts).toEqual([{ part: 'income_tax', amount: 1200_00, code: 'E' }]);
    expect(propose([seg('ZI', 'income_tax_charges')]).parts).toEqual([{ part: 'income_tax_charges', amount: 1200_00, code: 'ZI' }]);
  });

  it('surcharges and interest name no part, and never vat_charges', () => {
    for (const code of ['ST', 'SZA', 'SZB', 'SZC']) {
      const proposal = propose([seg(code, 'charges')]);
      expect(proposal.parts).toEqual([{ part: null, amount: 1200_00, code }]);
      expect(codes(proposal)).toContain('charges_choose_tax');
      expect(JSON.stringify(proposal)).not.toContain('vat_charges"');
    }
  });

  it('several codes give several parts with no amounts', () => {
    const proposal = propose([seg('U', 'vat'), seg('E', 'income_tax')]);
    expect(proposal.parts).toEqual([
      { part: 'vat', amount: null, code: 'U' },
      { part: 'income_tax', amount: null, code: 'E' },
    ]);
    expect(codes(proposal)).toContain('several_parts');
  });

  it('two VAT periods are one part with the amount', () => {
    expect(propose([seg('U', 'vat', { kind: 'month', year: 2026, month: 3 }), seg('U', 'vat', { kind: 'month', year: 2026, month: 4 })]).parts).toEqual([{ part: 'vat', amount: 1200_00, code: 'U' }]);
  });

  it('a charge next to a tax is several parts', () => {
    expect(propose([seg('U', 'vat'), seg('SZA', 'charges')]).parts).toEqual([
      { part: 'vat', amount: null, code: 'U' },
      { part: null, amount: null, code: 'SZA' },
    ]);
  });

  it('no code, or an unknown one, gives no parts', () => {
    const none = propose([], { basis: 'iban' });
    expect(none.parts).toEqual([]);
    expect(codes(none)).toEqual(['tax_office_iban', 'no_code']);
    const unknown = propose([seg('KST', 'other')]);
    expect(unknown.parts).toEqual([]);
    expect(codes(unknown)).toContain('unknown_code');
  });

  it('says how the iban was recognised', () => {
    expect(proposeTaxOffice({ basis: 'iban_form', iban: 'AT00', remaining: 1, credit: false, bookingDate: '2026-06-15', segments: [], filings: [] }).reasons[0]).toMatchObject({ code: 'tax_office_iban', basis: 'iban_form' });
  });
});

describe('a stored VAT return with the same payable amount', () => {
  const april = filing('f-apr', '2026-04-01', '2026-04-30', 1200_00);

  it('proposes vat when there is no code', () => {
    const proposal = propose([], { filings: [april] });
    expect(proposal.parts).toEqual([{ part: 'vat', amount: 1200_00, code: null }]);
    expect(proposal.reasons).toContainEqual(expect.objectContaining({ code: 'vat_filing_payable_equal', filingId: 'f-apr', amount: 1200_00 }));
  });

  it('follows the parsed period: another period does not count', () => {
    expect(propose([seg('U', 'vat', { kind: 'month', year: 2026, month: 4 })], { filings: [april] }).reasons.map((r) => r.code)).toContain('vat_filing_payable_equal');
    expect(propose([seg('U', 'vat', { kind: 'month', year: 2026, month: 3 })], { filings: [april] }).reasons.map((r) => r.code)).not.toContain('vat_filing_payable_equal');
    expect(propose([seg('U', 'vat', { kind: 'quarter', year: 2026, quarter: 2 })], { filings: [april] }).reasons.map((r) => r.code)).toContain('vat_filing_payable_equal');
  });

  it('takes the latest of several equal returns', () => {
    const proposal = propose([], { filings: [filing('old', '2026-02-01', '2026-02-28', 1200_00), april] });
    expect(proposal.reasons).toContainEqual(expect.objectContaining({ filingId: 'f-apr' }));
  });

  it('ignores a different amount, a period not yet over, and an income-tax code', () => {
    expect(propose([], { filings: [filing('x', '2026-04-01', '2026-04-30', 1100_00)] }).parts).toEqual([]);
    expect(propose([], { filings: [filing('x', '2026-06-01', '2026-06-30', 1200_00)] }).parts).toEqual([]);
    expect(propose([seg('E', 'income_tax')], { filings: [april] }).parts).toEqual([{ part: 'income_tax', amount: 1200_00, code: 'E' }]);
  });

  it('matches a refund against a negative payable amount', () => {
    const proposal = propose([], { credit: true, filings: [filing('r', '2026-04-01', '2026-04-30', -1200_00)] });
    expect(proposal.parts).toEqual([{ part: 'vat', amount: 1200_00, code: null }]);
    expect(propose([], { credit: false, filings: [filing('r', '2026-04-01', '2026-04-30', -1200_00)] }).parts).toEqual([]);
  });
});
