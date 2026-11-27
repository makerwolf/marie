import { describe, expect, it } from 'vitest';
import { LEFT_MARIE_WARNING, assertReopenAllowed, decideReopen, type ReopenDecisionInput } from './reopen.js';
import { INVOICE_POLICIES, type DocumentStatus, type DocumentType } from './repository.js';

const base: ReopenDecisionInput = { policy: 'until_released', type: 'invoice', status: 'issued', hasOpenPayments: false, leftMarie: false };

describe('the reopen decision table', () => {
  it('every policy against left or not, for an unpaid issued invoice', () => {
    const table = INVOICE_POLICIES.flatMap((policy) => [false, true].map((leftMarie) => [policy, leftMarie, decideReopen({ ...base, policy, leftMarie })] as const));
    expect(table.map(([policy, left, d]) => [policy, left, d.allowed, d.reasonCode, d.requiresReason, d.warning !== null])).toEqual([
      ['strict', false, false, 'policy_strict', false, false],
      ['strict', true, false, 'policy_strict', false, false],
      ['until_released', false, true, 'ok', false, false],
      ['until_released', true, false, 'left_marie', false, false],
      ['with_warning', false, true, 'ok', false, false],
      ['with_warning', true, true, 'ok', true, true],
    ]);
  });

  it('the limits hold under every policy and whether the invoice left or not', () => {
    for (const policy of INVOICE_POLICIES) {
      for (const leftMarie of [false, true]) {
        const at = (extra: Partial<ReopenDecisionInput>) => decideReopen({ ...base, policy, leftMarie, ...extra });
        expect(at({ hasOpenPayments: true }).reasonCode).toBe('has_payments');
        expect(at({ status: 'partly_paid' }).reasonCode).toBe('has_payments');
        expect(at({ status: 'paid' }).reasonCode).toBe('has_payments');
        expect(at({ status: 'cancelled' }).reasonCode).toBe('cancelled');
        expect(at({ type: 'cancellation' }).reasonCode).toBe('is_cancellation');
        expect(at({ status: 'draft' }).reasonCode).toBe('not_issued');
        expect(at({ status: 'reopened' }).reasonCode).toBe('already_reopened');
        for (const status of ['partly_paid', 'paid', 'cancelled', 'draft', 'reopened'] as DocumentStatus[]) expect(at({ status }).allowed).toBe(false);
      }
    }
  });

  it('other document types cannot be reopened', () => {
    for (const type of ['estimate', 'deposit_invoice', 'final_invoice', 'credit_note'] as DocumentType[]) expect(decideReopen({ ...base, type }).reasonCode).toBe('not_invoice');
  });

  it('the first limit that applies is the one reported: a cancellation document before everything', () => {
    expect(decideReopen({ ...base, type: 'cancellation', status: 'cancelled', hasOpenPayments: true, policy: 'strict' }).reasonCode).toBe('is_cancellation');
    expect(decideReopen({ ...base, status: 'cancelled', hasOpenPayments: true, policy: 'strict' }).reasonCode).toBe('cancelled');
    expect(decideReopen({ ...base, hasOpenPayments: true, policy: 'strict' }).reasonCode).toBe('has_payments');
  });

  it('turns a refusal into a typed error with words, and lets an allowed decision through', () => {
    const codeOf = (input: Partial<ReopenDecisionInput>): string | undefined => {
      try {
        assertReopenAllowed(decideReopen({ ...base, ...input }));
        return undefined;
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(codeOf({})).toBeUndefined();
    expect(codeOf({ policy: 'strict' })).toBe('policy_strict');
    expect(codeOf({ leftMarie: true })).toBe('left_marie');
    expect(codeOf({ hasOpenPayments: true })).toBe('has_payments');
    expect(codeOf({ status: 'cancelled' })).toBe('already_cancelled');
    expect(codeOf({ status: 'reopened' })).toBe('already_reopened');
    expect(codeOf({ type: 'cancellation' })).toBe('wrong_status');
  });

  it('warns in both languages, and only when the revision left', () => {
    expect(Object.keys(LEFT_MARIE_WARNING).sort()).toEqual(['de-AT', 'en']);
    expect(decideReopen({ ...base, policy: 'with_warning', leftMarie: true }).warning?.['en']).toContain('already left MARIE');
    expect(decideReopen({ ...base, policy: 'with_warning', leftMarie: false }).warning).toBeNull();
  });
});
