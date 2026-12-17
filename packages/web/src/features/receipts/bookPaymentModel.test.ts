import { describe, expect, it } from 'vitest';
import type { BankAccount } from '../bank/bankModel';
import { accountHint, choiceOf, defaultChoice, effectiveChoice, movementFits, resolveChoice, type Movement, type Offer, type SuggestAnswer } from './bookPaymentModel';

const account = (id: string): BankAccount => ({ id, name: id, iban: null, currency: 'EUR', ledgerAccountId: `l-${id}`, startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-01T00:00:00Z' }) as BankAccount;
const movement = (id: string, bankAccountId = 'a2', extra: Partial<Movement> = {}): Movement => ({ id, bankAccountId, bookingDate: '2026-05-12', amount: -120_00, openAmount: -120_00, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, ...extra });
const answer = (extra: Partial<SuggestAnswer> = {}): SuggestAnswer => ({ suggestions: [], collective: [], accounts: [], cut: false, ...extra });
const suggestion = (id: string, strong: boolean, bankAccountId = 'a2') => ({ transaction: movement(id, bankAccountId), step: strong ? 1 : 5, reasons: [], strong });
const offer = (extra: Partial<Offer> = {}): Offer => ({ answer: undefined, accounts: [account('a1'), account('a2')], picked: undefined, ...extra });

describe('defaultChoice', () => {
  it('prefers a strong movement, and a strong collective payment before it', () => {
    const strong = answer({ suggestions: [suggestion('t1', false), suggestion('t2', true)] });
    expect(defaultChoice(offer({ answer: strong }), false)).toBe('mov:t2');
    const group = { transaction: movement('g1'), rule: 'numbers' as const, documents: [], sum: 0, ambiguous: false, strong: true, reasons: [] };
    expect(defaultChoice(offer({ answer: { ...strong, collective: [group] } }), false)).toBe('col:g1');
    expect(defaultChoice(offer({ answer: { ...strong, collective: [{ ...group, strong: false }] } }), false)).toBe('mov:t2');
  });

  it('takes the bank account of the best suggestion, else the first account, else the generic bank', () => {
    expect(defaultChoice(offer({ answer: answer({ suggestions: [suggestion('t1', false, 'a2')] }) }), false)).toBe('acct:a2');
    expect(defaultChoice(offer({ answer: answer() }), false)).toBe('acct:a1');
    expect(defaultChoice(offer({ accounts: [] }), false)).toBe('bank');
  });

  it('keeps the plain bank choice for a till receipt without a strong match', () => {
    expect(defaultChoice(offer({ answer: answer({ suggestions: [suggestion('t1', false, 'a2')] }) }), true)).toBe('acct:a1');
    expect(defaultChoice(offer({ answer: answer({ suggestions: [suggestion('t1', true, 'a2')] }) }), true)).toBe('mov:t1');
  });
});

describe('effectiveChoice', () => {
  it('never overrides a choice that is still on offer, and drops one that is gone', () => {
    const o = offer({ answer: answer({ suggestions: [suggestion('t1', true)] }) });
    expect(effectiveChoice('cash', o, false).value).toBe('cash');
    expect(effectiveChoice('acct:a1', o, false).value).toBe('acct:a1');
    expect(effectiveChoice('mov:gone', o, false).value).toBe('mov:t1');
    expect(effectiveChoice('acct:gone', o, false).value).toBe('mov:t1');
    expect(effectiveChoice(undefined, o, false).selected).toMatchObject({ kind: 'movement', strong: true });
  });

  it('resolves a movement from the search, and the search itself', () => {
    const picked = movement('s1');
    expect(resolveChoice(choiceOf.movement('s1'), offer({ picked }))).toMatchObject({ kind: 'movement', movement: { id: 's1' }, strong: false });
    expect(resolveChoice(choiceOf.movement('s1'), offer())).toBeUndefined();
    expect(resolveChoice(choiceOf.search, offer())).toEqual({ kind: 'search' });
  });
});

describe('movementFits and accountHint', () => {
  it('a base-currency receipt needs the whole amount open; a foreign one takes what is open', () => {
    expect(movementFits({ openAmount: -50_00 }, { grossTotal: 120_00 }, false)).toBe(false);
    expect(movementFits({ openAmount: -120_00 }, { grossTotal: 120_00 }, false)).toBe(true);
    expect(movementFits({ openAmount: 130_00 }, { grossTotal: 120_00 }, false)).toBe(true);
    expect(movementFits({ openAmount: -50_00 }, { grossTotal: 120_00 }, true)).toBe(true);
  });

  it('says whether the statements reach the payment date', () => {
    expect(accountHint('2026-05-12', '2026-05-12')).toBe('imported_through');
    expect(accountHint('2026-05-30', '2026-05-12')).toBe('imported_through');
    expect(accountHint('2026-05-11', '2026-05-12')).toBe('not_imported');
    expect(accountHint(null, '2026-05-12')).toBe('not_imported');
    expect(accountHint('2026-05-12', undefined)).toBeUndefined();
    expect(accountHint(undefined, '2026-05-12')).toBeUndefined();
  });
});
