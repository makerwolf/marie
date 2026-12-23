import { describe, expect, it } from 'vitest';
import type { BankAccount } from '../bank/bankModel';
import { accountHint, chargesToSend, choiceOf, clearBest, defaultChoice, effectiveChoice, movementFits, movementTakes, resolveChoice, type Movement, type Offer, type SuggestAnswer } from './bookPaymentModel';

const account = (id: string): BankAccount => ({ id, name: id, iban: null, currency: 'EUR', ledgerAccountId: `l-${id}`, startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-01T00:00:00Z' }) as BankAccount;
const movement = (id: string, bankAccountId = 'a2', extra: Partial<Movement> = {}): Movement => ({ id, bankAccountId, bookingDate: '2026-05-12', amount: -120_00, openAmount: -120_00, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, charges: null, ...extra });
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

  it('chooses the clearly best movement beforehand: equal amount, no tie, no payment of several documents', () => {
    const equal = { code: 'amount_equal' as const, amount: 120_00 };
    const at = (id: string, days: number | 'text' | null, step: 1 | 5 = 5) => ({
      ...suggestion(id, false),
      step,
      reasons: [equal, ...(days === null ? [] : days === 'text' ? [{ code: 'date_in_remittance' as const, date: '2026-05-10' }] : [{ code: 'date_distance' as const, days }])],
    });
    const pick = (suggestions: SuggestAnswer['suggestions'], extra: Partial<SuggestAnswer> = {}) => defaultChoice(offer({ answer: answer({ suggestions, ...extra }) }), false);
    expect(pick([at('t1', 'text')])).toBe('mov:t1');
    expect(pick([at('t1', 'text'), at('t2', 1)])).toBe('mov:t1');
    // The days to the booking date follow the date in the text and do not count against it.
    expect(pick([{ ...at('t1', 'text'), reasons: [equal, { code: 'date_in_remittance' as const, date: '2026-05-10' }, { code: 'date_distance' as const, days: 2 }] }, at('t2', 1)])).toBe('mov:t1');
    expect(pick([at('t1', 2), at('t2', 9)])).toBe('mov:t1');
    // A tie, a far date without the number, no date, or a differing amount: the bank account only.
    expect(pick([at('t1', 2), at('t2', 2)])).toBe('acct:a2');
    expect(pick([at('t1', 'text'), at('t2', 'text')])).toBe('acct:a2');
    expect(pick([at('t1', 61)])).toBe('acct:a2');
    expect(pick([at('t1', null)])).toBe('acct:a2');
    expect(pick([{ ...at('t1', 1), reasons: [{ code: 'amount_differs' as const, open: 120_00, remaining: 500_00 }] }])).toBe('acct:a2');
    // The number in the text needs no near date; a later step is no rival.
    expect(pick([at('t1', 200, 1), at('t2', 1)])).toBe('mov:t1');
    const group = { transaction: movement('g1'), rule: 'numbers' as const, documents: [], sum: 0, ambiguous: false, strong: false, reasons: [] };
    expect(pick([at('t1', 'text')], { collective: [group] })).toBe('acct:a2');
    // A till receipt (it may have been paid in cash): only a movement within a week, the date in the text counting as the day itself.
    const till = (suggestions: SuggestAnswer['suggestions']) => defaultChoice(offer({ answer: answer({ suggestions }) }), true);
    expect(till([at('t1', 'text'), at('t2', 5)])).toBe('mov:t1');
    expect(till([at('t1', 7)])).toBe('mov:t1');
    expect(till([at('t1', 8)])).toBe('acct:a1');
    expect(till([at('t1', 30, 1)])).toBe('acct:a1');
    expect(till([at('t1', 'text'), at('t2', 'text')])).toBe('acct:a1');
    expect(clearBest(undefined)).toBeUndefined();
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

describe('charges of the bank', () => {
  const debit = { openAmount: -140_30, charges: 2_30 };
  const receipt = { grossTotal: 138_00 };

  it('makes a movement with charges the clearly best one', () => {
    const first = { ...suggestion('t1', false), reasons: [{ code: 'amount_equal_with_charges' as const, amount: 138_00, charges: 2_30, remaining: -140_30 }, { code: 'date_distance' as const, days: 2 }] };
    expect(clearBest(answer({ suggestions: [first] }))?.transaction.id).toBe('t1');
  });

  it('makes a movement that names the foreign amount the clearly best one', () => {
    const first = { ...suggestion('t1', false), reasons: [{ code: 'foreign_amount_in_remittance' as const, amount: 50_00, currency: 'USD', rate: '1.25000', converted: 40_00 }, { code: 'date_distance' as const, days: 2 }] };
    expect(clearBest(answer({ suggestions: [first] }))?.transaction.id).toBe('t1');
    expect(chargesToSend({ openAmount: -41_39, charges: 1_39 }, { grossTotal: 50_00 }, true, true)).toBe(1_39);
  });

  it('are booked when they fit beside the receipt, and never without the right', () => {
    expect(chargesToSend(debit, receipt, false, true)).toBe(2_30);
    expect(chargesToSend(debit, receipt, false, true, false)).toBeUndefined();
    expect(chargesToSend(debit, receipt, false, false)).toBeUndefined();
    // the receipt takes the whole movement: the charges do not fit beside it
    expect(chargesToSend(debit, { grossTotal: 140_30 }, false, true, true)).toBeUndefined();
    expect(movementTakes(debit, { grossTotal: 140_30 }, false, true)).toBe(true);
    // money in: the receipt less the charges arrived; an amount that is equal as it is takes none by itself
    expect(chargesToSend({ openAmount: 135_70, charges: 2_30 }, receipt, false, true)).toBe(2_30);
    expect(movementTakes({ openAmount: 135_70, charges: 2_30 }, receipt, false, false)).toBe(false);
    expect(movementTakes({ openAmount: 135_70, charges: 2_30 }, receipt, false, true)).toBe(true);
    expect(chargesToSend({ openAmount: 138_00, charges: 2_30 }, receipt, false, true)).toBeUndefined();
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
