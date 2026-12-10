import { describe, expect, it } from 'vitest';
import { planDeductions, type AdvanceInfo } from './advance.js';
import type { DocumentDetail } from './repository.js';

const TAX_OF = (rateBp: number) => (rateBp === 2000 ? 'AT:vat.standard' : rateBp === 1000 ? 'AT:vat.reduced_10' : 'AT:vat.exempt.small_business');
const line = (position: number, rateBp: number, net: number, tax: number, taxCodeKey = TAX_OF(rateBp)) => ({ position, taxCodeKey, rateBp, net, tax });
const advance = (id: string, number: string | null, received: Array<[number, number, number]>, hasDraftPayment = false): AdvanceInfo => ({
  document: { id, number } as DocumentDetail,
  receivedByRate: received.map(([rateBp, net, tax]) => ({ taxCodeKey: TAX_OF(rateBp), rateBp, net, tax })),
  receivedNet: 0,
  receivedTax: 0,
  receivedGross: 0,
  leftByRate: received.map(([rateBp, net, tax]) => ({ taxCodeKey: TAX_OF(rateBp), rateBp, net, tax })),
  leftNet: 0,
  leftTax: 0,
  leftGross: 0,
  hasDraftPayment,
});
const final = (lines: ReturnType<typeof line>[]) => ({ lines: lines as unknown as DocumentDetail['lines'], grossTotal: 1000 });

describe('the problems of a deduction plan', () => {
  it('carry a stable code and the parameters a screen needs, next to the English text', () => {
    const plan = planDeductions(final([line(1, 2000, 100, 20)]), [advance('a', '2026-0001', [[1000, 10, 1]]), advance('b', null, [[2000, 150, 20]], true)]);
    expect(plan.problems).toEqual([
      { code: 'advance_has_draft_payment', message: expect.stringContaining('advance invoice b'), params: { advanceInvoiceId: 'b', advanceNumber: null } },
      { code: 'deduction_rate_not_in_lines', message: expect.stringContaining('Advance invoice 2026-0001'), params: { advanceInvoiceId: 'a', advanceNumber: '2026-0001', taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000 } },
      {
        code: 'deduction_exceeds_lines',
        message: expect.stringContaining('Advance invoice b'),
        params: { advanceInvoiceId: 'b', advanceNumber: null, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 150, tax: 20, netLeft: 100, taxLeft: 20 },
      },
    ]);
  });

  it('names no advance invoice when none is chosen', () => {
    expect(planDeductions(final([line(1, 2000, 100, 20)]), []).problems).toEqual([{ code: 'final_needs_advance_invoice', message: expect.any(String), params: {} }]);
  });
});
