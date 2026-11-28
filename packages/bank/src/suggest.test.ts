import { describe, expect, it } from 'vitest';
import { dayDistance, findNumber, nameCloseness, nameWords, normalizeForNumber, rankCandidates, type SuggestCandidate, type SuggestTransaction } from './suggest.js';
import { deriveState } from './state.js';

const tx = (extra: Partial<SuggestTransaction> = {}): SuggestTransaction => ({
  bookingDate: '2026-05-20',
  remaining: 120_00,
  counterpartyName: 'Muster Handels GmbH',
  counterpartyIban: 'FR1420041010050500013M02606',
  remittances: ['Zahlung RE-2026-0042 danke'],
  ...extra,
});
const invoice = (id: string, extra: Partial<SuggestCandidate> = {}): SuggestCandidate => ({
  kind: 'invoice',
  id,
  number: 'RE-2026-0042',
  name: 'Muster Handels GmbH',
  openAmount: 120_00,
  date: '2026-05-24',
  numbers: ['RE-2026-0042'],
  ibans: [],
  contactId: `contact-${id}`,
  ...extra,
});
const none = { contactsPaidFromIban: new Set<string>() };
const order = (candidates: SuggestCandidate[], t = tx(), known = none) => rankCandidates(t, candidates, known).map((ranked) => [ranked.candidate.id, ranked.step]);

describe('numbers in the remittance', () => {
  it('compares letters and digits only, in upper case', () => {
    expect(normalizeForNumber('re 2026-0042')).toBe('RE20260042');
    expect(findNumber(['RE-2026-0042'], ['bitte re20260042 danke'])).toBe('RE-2026-0042');
    expect(findNumber(['RE-2026-0042'], ['Rechnung 2026 0042'])).toBeUndefined();
  });

  it('does not use numbers shorter than four characters', () => {
    expect(findNumber(['R-1'], ['R-1 bezahlt'])).toBeUndefined();
    expect(findNumber(['12'], ['12'])).toBeUndefined();
    expect(findNumber(['R-123'], ['r123'])).toBe('R-123');
  });

  it('looks in every text on its own, so two neighbouring texts do not make a number', () => {
    expect(findNumber(['AB1234'], ['AB', '1234'])).toBeUndefined();
    expect(findNumber(['AB1234'], ['x', 'zu AB-1234'])).toBe('AB1234');
  });
});

describe('names', () => {
  it('drops punctuation and legal forms', () => {
    expect(nameWords('Muster Handels GmbH & Co. KG')).toEqual(['muster', 'handels']);
    expect(nameWords('Beispiel e.U.')).toEqual(['beispiel']);
    expect(nameWords('Paper Ltd.')).toEqual(['paper']);
  });

  it('is close when equal, contained, or overlapping by at least half', () => {
    expect(nameCloseness('Muster Handels GmbH', 'MUSTER HANDELS')).toBe('equal');
    expect(nameCloseness('Muster Handels Wien', 'Muster Wien Service')).toBe('overlap');
    expect(nameCloseness('Muster', 'Muster Handels')).toBe('contains');
    expect(nameCloseness('Alpha Beta Gamma', 'Alpha Delta Epsilon')).toBeNull();
    expect(nameCloseness('GmbH', 'KG')).toBeNull();
  });
});

describe('ranking', () => {
  it('orders by step: number and amount, number only, IBAN, name, amount', () => {
    const t = tx({ remittances: ['Zahlung RE-2026-0042', 'Ref PART-7777'] });
    const candidates = [
      invoice('amount-only', { name: 'Anderer', numbers: ['NOPE-1'], number: 'NOPE-1', contactId: 'c-none' }),
      invoice('name', { numbers: ['NOPE-2'], number: 'NOPE-2', contactId: 'c-none' }),
      invoice('iban', { name: 'Anderer', numbers: ['NOPE-3'], number: 'NOPE-3', contactId: 'known' }),
      invoice('number-differs', { numbers: ['PART-7777'], number: 'PART-7777', openAmount: 500_00 }),
      invoice('number-equal'),
    ];
    expect(order(candidates, t, { contactsPaidFromIban: new Set(['known']) })).toEqual([
      ['number-equal', 1],
      ['number-differs', 2],
      ['iban', 3],
      ['name', 4],
      ['amount-only', 5],
    ]);
  });

  it('leaves out what fits no step: other amount, no number', () => {
    expect(order([invoice('other', { openAmount: 99_00, numbers: ['NOPE-9'], number: 'NOPE-9' })])).toEqual([]);
  });

  it('within a step the date closest to the booking date comes first, and a candidate without a date comes last', () => {
    const t = tx({ remittances: [] });
    const candidates = [
      invoice('far', { name: null, numbers: [], date: '2026-08-01' }),
      invoice('nodate', { name: null, numbers: [], date: null }),
      invoice('near', { name: null, numbers: [], date: '2026-05-19' }),
      invoice('mid', { name: null, numbers: [], date: '2026-06-01' }),
    ];
    expect(order(candidates, t)).toEqual([['near', 5], ['mid', 5], ['far', 5], ['nodate', 5]]);
  });

  it('knows the IBAN from the receipt hint and from an earlier payment, and says which', () => {
    const receipt: SuggestCandidate = { kind: 'receipt', id: 'r1', number: 'X-1', name: 'Fremd', openAmount: 120_00, date: '2026-05-01', numbers: [], ibans: ['FR1420041010050500013M02606'] };
    const [hint] = rankCandidates(tx({ remittances: [] }), [receipt], none);
    expect(hint?.step).toBe(3);
    expect(hint?.reasons).toContainEqual({ code: 'iban_known', iban: 'FR1420041010050500013M02606', source: 'receipt_hint' });
    const [earlier] = rankCandidates(tx({ remittances: [] }), [invoice('i1', { name: 'Fremd', numbers: [] })], { contactsPaidFromIban: new Set(['contact-i1']) });
    expect(earlier?.step).toBe(3);
    expect(earlier?.reasons).toContainEqual({ code: 'iban_known', iban: 'FR1420041010050500013M02606', source: 'earlier_payment' });
  });

  it('gives stable reasons with the values found', () => {
    const [ranked] = rankCandidates(tx(), [invoice('i1')], none);
    expect(ranked?.reasons).toEqual([
      { code: 'number_in_remittance', number: 'RE-2026-0042' },
      { code: 'amount_equal', amount: 120_00 },
      { code: 'name_close', transactionName: 'Muster Handels GmbH', candidateName: 'Muster Handels GmbH', how: 'equal' },
      { code: 'date_distance', days: 4 },
    ]);
    const [part] = rankCandidates(tx({ remaining: 50_00 }), [invoice('i2')], none);
    expect(part?.step).toBe(2);
    expect(part?.reasons).toContainEqual({ code: 'amount_differs', open: 120_00, remaining: 50_00 });
  });

  it('keeps the order of the caller for equal candidates', () => {
    const t = tx({ remittances: [] });
    expect(order([invoice('a', { name: null, numbers: [] }), invoice('b', { name: null, numbers: [] })], t)).toEqual([['a', 5], ['b', 5]]);
  });

  it('measures days between dates', () => {
    expect(dayDistance('2026-05-20', '2026-05-24')).toBe(4);
    expect(dayDistance('2026-05-24', '2026-05-20')).toBe(4);
    expect(dayDistance('2026-05-20', null)).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('derived state', () => {
  const base = { ignoredReason: null, bookingDate: '2026-05-20', bankAccountId: 'b', amount: 100_00 };
  const starts = new Map([['b', '2026-01-01']]);
  const link = (amount: number, entryStatus: 'draft' | 'posted' | 'reversed') => ({ amount, entryStatus });

  it('is open until the counted links add up, then drafted while one entry is a draft, then matched', () => {
    expect(deriveState(base, starts, [])).toEqual({ state: 'open', matchedAmount: 0, openAmount: 100_00 });
    expect(deriveState(base, starts, [link(60_00, 'posted')])).toEqual({ state: 'open', matchedAmount: 60_00, openAmount: 40_00 });
    expect(deriveState(base, starts, [link(60_00, 'posted'), link(40_00, 'draft')]).state).toBe('drafted');
    expect(deriveState(base, starts, [link(60_00, 'posted'), link(40_00, 'posted')]).state).toBe('matched');
  });

  it('a reversed entry does not count, so the transaction is open again', () => {
    expect(deriveState(base, starts, [link(100_00, 'reversed')])).toEqual({ state: 'open', matchedAmount: 0, openAmount: 100_00 });
  });

  it('ignored and before the start date come first, and debits are negative', () => {
    expect(deriveState({ ...base, ignoredReason: 'x' }, starts, [link(100_00, 'posted')]).state).toBe('ignored');
    expect(deriveState({ ...base, bookingDate: '2025-12-31' }, starts, [link(100_00, 'posted')]).state).toBe('before_start');
    expect(deriveState({ ...base, amount: -80_00 }, starts, [link(-80_00, 'draft')])).toEqual({ state: 'drafted', matchedAmount: -80_00, openAmount: 0 });
  });
});
