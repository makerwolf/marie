import { describe, expect, it } from 'vitest';
import { isStrongForReceipt, rankMovementsForReceipt, type MovementForRanking } from './receipt-suggest-rank.js';
import type { SuggestCandidate } from './suggest.js';

const receipt = (extra: Partial<SuggestCandidate> = {}): SuggestCandidate => ({
  kind: 'receipt',
  id: 'r1',
  number: 'ER-2026-77',
  name: 'Muster Handels GmbH',
  openAmount: 120_00,
  date: '2026-05-20',
  numbers: ['ER-2026-77'],
  ibans: [],
  ...extra,
});
const movement = (id: string, extra: Partial<MovementForRanking> = {}): MovementForRanking => ({
  id,
  bookingDate: '2026-05-22',
  remaining: 120_00,
  counterpartyName: null,
  counterpartyIban: null,
  remittances: [],
  currency: 'EUR',
  ...extra,
});
const order = (candidate: SuggestCandidate, movements: MovementForRanking[], currency = 'EUR') =>
  rankMovementsForReceipt(candidate, currency, movements).map((entry) => [entry.movement.id, entry.step]);

describe('rankMovementsForReceipt: date in the text before a number with another amount', () => {
  it('puts step 5 with the date in the text before step 2', () => {
    const c = receipt({ numbers: ['ER-2026-77'], name: null });
    const ranked = rankMovementsForReceipt(c, 'EUR', [
      movement('number', { bookingDate: '2026-05-20', remaining: 99_00, remittances: ['x ER-2026-77 y'] }),
      movement('card', { bookingDate: '2026-05-23', remittances: ['POS 120,00 AT 20.05. 13:46 PARKEN'] }),
    ]);
    expect(ranked.map((entry) => [entry.movement.id, entry.step])).toEqual([['card', 5], ['number', 2]]);
    expect(isStrongForReceipt(ranked, true)).toBe(true);
  });
});

describe('rankMovementsForReceipt', () => {
  it('puts the movement whose text names the date of the receipt before one booked nearer', () => {
    const c = receipt({ numbers: [], name: null });
    const ranked = rankMovementsForReceipt(c, 'EUR', [
      movement('next-day', { bookingDate: '2026-05-21' }),
      movement('card', { bookingDate: '2026-05-23', remittances: ['POS 120,00 AT 20.05. 13:46 PARKEN'] }),
    ]);
    expect(ranked.map((entry) => [entry.movement.id, entry.distance])).toEqual([['card', 0], ['next-day', 1]]);
    expect(ranked[0]?.reasons).toContainEqual({ code: 'date_in_remittance', date: '2026-05-20' });
  });

  it('orders by step: number and amount, number only, IBAN, name, amount', () => {
    const c = receipt({ ibans: ['AT611904300234573201'] });
    expect(
      order(c, [
        movement('amount'),
        movement('name', { counterpartyName: 'Muster Handels' }),
        movement('iban', { counterpartyIban: 'AT611904300234573201' }),
        movement('number-differs', { remaining: 99_00, remittances: ['ER-2026-77'] }),
        movement('number', { remittances: ['Zahlung ER 2026 77'] }),
        movement('other-amount', { remaining: 5_00 }),
      ]),
    ).toEqual([
      ['number', 1],
      ['number-differs', 2],
      ['iban', 3],
      ['name', 4],
      ['amount', 5],
    ]);
  });

  it('puts the nearest date first within a step, then the newer booking', () => {
    const subscription = [
      movement('jan', { bookingDate: '2026-01-20' }),
      movement('may', { bookingDate: '2026-05-21' }),
      movement('mar', { bookingDate: '2026-03-20' }),
      movement('may-after', { bookingDate: '2026-05-19' }),
    ];
    // the receipt is dated 2026-05-20: 21 May and 19 May are one day away, the newer one comes first
    expect(order(receipt(), subscription).map(([id]) => id)).toEqual(['may', 'may-after', 'mar', 'jan']);
  });

  it('finds a receipt in a foreign currency by its number when the text names no amount', () => {
    const usd = receipt({ openAmount: 120_00 });
    const found = rankMovementsForReceipt(usd, 'USD', [movement('same-amount'), movement('by-number', { remaining: 110_00, remittances: ['ER-2026-77'] })]);
    expect(found.map((entry) => [entry.movement.id, entry.step])).toEqual([['by-number', 2]]);
  });

  it('leaves out a movement it does not fit', () => {
    expect(order(receipt(), [movement('x', { remaining: 1_00 })])).toEqual([]);
  });
});

describe('isStrongForReceipt', () => {
  const ranked = (movements: MovementForRanking[], candidate = receipt()) => rankMovementsForReceipt(candidate, 'EUR', movements);

  it('needs the forward direction to agree', () => {
    const list = ranked([movement('a', { remittances: ['ER-2026-77'] })]);
    expect(isStrongForReceipt(list, true)).toBe(true);
    expect(isStrongForReceipt(list, false)).toBe(false);
    expect(isStrongForReceipt([], true)).toBe(false);
  });

  it('is not strong when the number is found in two movements', () => {
    const list = ranked([movement('a', { remittances: ['ER-2026-77'] }), movement('b', { remittances: ['ER-2026-77 zweite'], bookingDate: '2026-06-01' })]);
    expect(isStrongForReceipt(list, true)).toBe(false);
  });

  it('is not strong for step 3 or 4 when a rival movement has the same date distance', () => {
    const c = receipt({ ibans: ['AT611904300234573201'] });
    const rival = ranked([movement('a', { counterpartyIban: 'AT611904300234573201', bookingDate: '2026-05-22' }), movement('b', { counterpartyName: 'Muster Handels', bookingDate: '2026-05-18' })], c);
    expect(rival.map((entry) => entry.step)).toEqual([3, 4]);
    expect(isStrongForReceipt(rival, true)).toBe(false);
    const apart = ranked([movement('a', { counterpartyIban: 'AT611904300234573201', bookingDate: '2026-05-22' }), movement('b', { counterpartyName: 'Muster Handels', bookingDate: '2026-05-10' })], c);
    expect(isStrongForReceipt(apart, true)).toBe(true);
  });

  it('is strong for step 5 when the forward direction agrees and no other movement is as near', () => {
    const c = receipt({ numbers: [], name: null });
    const card = movement('card', { bookingDate: '2026-05-22', remittances: ['POS 120,00 AT 20.05. 13:46'] });
    expect(isStrongForReceipt(ranked([card, movement('next-day', { bookingDate: '2026-05-21' })], c), true)).toBe(true);
    expect(isStrongForReceipt(ranked([card], c), false)).toBe(false);
    expect(isStrongForReceipt(ranked([card, movement('twin', { bookingDate: '2026-05-23', remittances: ['POS 120,00 AT 20.05. 18:00'] })], c), true)).toBe(false);
  });

  it('is never strong for step 2, nor for step 5 when the forward direction does not agree', () => {
    expect(isStrongForReceipt(ranked([movement('a', { remaining: 90_00, remittances: ['ER-2026-77'] })]), true)).toBe(false);
    expect(isStrongForReceipt(ranked([movement('a')]), false)).toBe(false);
  });
});

describe('service period', () => {
  it('ranks the debit inside the period first although the receipt is issued 40 days later, and can be strong', () => {
    const c = receipt({ numbers: [], name: null, date: '2026-06-29', servicePeriod: { from: '2026-05-18', to: '2026-05-20' } });
    const ranked = rankMovementsForReceipt(c, 'EUR', [movement('far', { bookingDate: '2026-06-20' }), movement('in', { bookingDate: '2026-05-19' })]);
    expect(ranked.map((entry) => [entry.movement.id, entry.distance])).toEqual([['in', 0], ['far', 9]]);
    expect(ranked[0]?.reasons).toContainEqual({ code: 'date_distance', days: 0, basis: 'service' });
    expect(isStrongForReceipt(ranked, true)).toBe(true);
  });
});

describe('a nearly equal amount (step 6)', () => {
  it('is found for a receipt that takes a difference line, never very likely, and no rival', () => {
    const c = receipt({ kind: 'receipt', receiptDirection: 'expense', differenceAllowed: true, numbers: [], name: 'Muster Handels', contactId: undefined });
    const near = rankMovementsForReceipt(c, 'EUR', [movement('near', { remaining: 120_02, counterpartyName: 'Muster Handels' })]);
    expect(near.map((entry) => entry.step)).toEqual([6]);
    expect(isStrongForReceipt(near, true)).toBe(false);
    const both = rankMovementsForReceipt(c, 'EUR', [movement('near', { remaining: 120_02, counterpartyName: 'Muster Handels' }), movement('equal', { counterpartyName: 'Muster Handels' })]);
    expect(both.map((entry) => [entry.movement.id, entry.step])).toEqual([
      ['equal', 4],
      ['near', 6],
    ]);
    expect(isStrongForReceipt(both, true)).toBe(true);
  });
});

describe('rankMovementsForReceipt: charges of the bank', () => {
  it('finds the movement that is the receipt with its own charges, each movement its own', () => {
    expect(order(receipt(), [movement('with', { remaining: 122_30, charges: 2_30 }), movement('without', { remaining: 122_30 })])).toEqual([['with', 5]]);
  });
});

describe('rankMovementsForReceipt: a foreign amount named in the text', () => {
  const usd = receipt({ openAmount: 50_00, name: null, numbers: [], date: '2026-02-20' });
  const card = movement('card', { bookingDate: '2026-02-22', remaining: 41_39, charges: 1_39, remittances: ['E-COMM 50,00 USD K1 20.02. 14:20 EXAMPLE SHOP SPESEN: 1,39 KURS: 1,25000'] });

  it('counts as an equal amount and is very likely with the date in the text', () => {
    const ranked = rankMovementsForReceipt(usd, 'USD', [movement('country', { remaining: 50_00, remittances: ['E-COMM 50,00 US K2 20.02. 12:00 EXAMPLE'] }), card]);
    expect(ranked.map((entry) => [entry.movement.id, entry.step])).toEqual([['card', 5]]);
    expect(ranked[0]?.reasons[0]).toEqual({ code: 'foreign_amount_in_remittance', amount: 50_00, currency: 'USD', rate: '1.25000', converted: 40_00 });
    expect(isStrongForReceipt(ranked, true)).toBe(true);
  });
});
