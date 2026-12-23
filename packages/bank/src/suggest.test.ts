import { describe, expect, it } from 'vitest';
import { candidateDayDistance, dateInRemittance, dayDistance, findNumber, nameCloseness, nameWords, normalizeForNumber, rankCandidates, STRONG_MATCH_MAX_DAYS, strongMatchIndex, type SuggestCandidate, type SuggestTransaction } from './suggest.js';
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

describe('numbers at boundaries of the original text', () => {
  it('finds a number after a word, glued to letters, or inside separators', () => {
    expect(findNumber(['1234'], ['Rechnung 1234'])).toBe('1234');
    expect(findNumber(['1234'], ['RE1234'])).toBe('1234');
    expect(findNumber(['1234'], ['INV-1234/x'])).toBe('1234');
    expect(findNumber(['RE 2026-0001'], ['RE2026-0001'])).toBe('RE 2026-0001');
    expect(findNumber(['RE-2026-0001'], ['zu re 20260001'])).toBe('RE-2026-0001');
  });

  it('does not find a number inside a longer number', () => {
    expect(findNumber(['1234'], ['551234'])).toBeUndefined();
    expect(findNumber(['1234'], ['12345'])).toBeUndefined();
    expect(findNumber(['1234'], ['4111123499'])).toBeUndefined();
  });

  it('checks every occurrence, not only the first', () => {
    expect(findNumber(['1234'], ['Karte 51234 Beleg 1234'])).toBe('1234');
    expect(findNumber(['1234'], ['Karte 51234 und 12345'])).toBeUndefined();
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

  it('finds the date of the candidate in the text of a card payment', () => {
    const pos = ['POS 4,00 AT K1 21.01. 10:15 MUSTER PARKEN 001 MUSTERSTADT 1010 040'];
    expect(dateInRemittance('2025-01-22', '2025-01-21', pos)).toBe(true);
    expect(dateInRemittance('2025-01-22', '2025-01-20', pos)).toBe(false);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['Kartenzahlung 21.01 10:15'])).toBe(true);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['vom 21.01.25'])).toBe(true);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['vom 21.01.2025'])).toBe(true);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['2025-01-21T10:15'])).toBe(true);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['vom 21.01.2024'])).toBe(false);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['vom 21.01.24'])).toBe(false);
    expect(dateInRemittance('2025-01-22', null, pos)).toBe(false);
  });

  it('takes no amount, part of a longer number or far date for the date', () => {
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['USD 21.01 Kurs 1,04'])).toBe(false);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['Betrag 121.01. Rest'])).toBe(false);
    expect(dateInRemittance('2025-01-22', '2025-01-21', ['Version 1.21.01.7'])).toBe(false);
    // The year is not written: only a date shortly before the booking is meant by it.
    expect(dateInRemittance('2026-01-22', '2025-01-21', ['POS 21.01. 10:15'])).toBe(false);
    expect(dateInRemittance('2025-01-20', '2025-01-21', ['POS 21.01. 10:15'])).toBe(false);
  });

  it('puts a candidate whose date stands in the text first within its step and says so', () => {
    const t = tx({ bookingDate: '2026-05-22', remittances: ['POS 120,00 AT 20.05. 09:12 MUSTER'], counterpartyName: null, counterpartyIban: null });
    const near = invoice('near', { name: null, numbers: [], date: '2026-05-21' });
    const written = invoice('written', { name: null, numbers: [], date: '2026-05-20' });
    const ranked = rankCandidates(t, [near, written], none);
    expect(ranked.map((entry) => entry.candidate.id)).toEqual(['written', 'near']);
    expect(ranked[0]?.reasons).toEqual([
      { code: 'amount_equal', amount: 120_00 },
      { code: 'date_in_remittance', date: '2026-05-20' },
      { code: 'date_distance', days: 2 },
    ]);
    expect(ranked[1]?.reasons).toContainEqual({ code: 'date_distance', days: 1 });
    // The step stays 5, but the date in the text makes it a strong match.
    expect(ranked[0]?.step).toBe(5);
    expect(strongMatchIndex(ranked, { hasOtherProposal: false })).toBe(0);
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

describe('equal amount with the date in the text before a number with another amount', () => {
  it('ranks step 5 with the date in the text before step 2 at the receipt date', () => {
    const t = tx({ bookingDate: '2026-06-19', remaining: 45_60, counterpartyName: null, counterpartyIban: null, remittances: ['POS 45,60 18.06. 10:15 MUSTERSHOP'] });
    const dated = invoice('dated', { number: 'ER-9', numbers: ['ER-9'], openAmount: 45_60, date: '2026-06-18', name: null });
    const numbered = invoice('numbered', { numbers: ['RE-2026-0042'], openAmount: 55_00, date: '2026-06-19', name: null });
    const t2 = { ...t, remittances: [...t.remittances, 'RE-2026-0042'] };
    const ranked = rankCandidates(t2, [numbered, dated], none);
    expect(ranked.map((r) => [r.candidate.id, r.step])).toEqual([['dated', 5], ['numbered', 2]]);
    expect(strongMatchIndex(ranked, { hasOtherProposal: false })).toBe(0);
  });

  it('keeps step 1 first', () => {
    const t = tx({ remittances: ['RE-2026-0042 am 18.06.'], bookingDate: '2026-06-19' });
    const ranked = rankCandidates(t, [invoice('dated', { numbers: [], date: '2026-06-18' }), invoice('one')], none);
    expect(ranked.map((r) => r.candidate.id)).toEqual(['one', 'dated']);
  });

  it('a step 3 or 4 candidate is a rival of a step 5 candidate that names the date', () => {
    const t = tx({ bookingDate: '2026-06-19', remittances: ['POS 18.06. 10:15'], counterpartyName: 'Muster Handels GmbH' });
    const ranked = rankCandidates(t, [invoice('five', { numbers: [], name: null, date: '2026-06-18' }), invoice('four', { numbers: [], date: '2026-06-01' })], none);
    expect(ranked[0]?.step).toBe(5);
    expect(strongMatchIndex(ranked, { hasOtherProposal: false })).toBeNull();
  });
});

describe('strong match', () => {
  const strong = (candidates: SuggestCandidate[], t = tx(), known = none, hasOtherProposal = false) => strongMatchIndex(rankCandidates(t, candidates, known), { hasOtherProposal });
  // the amount is equal, no number in the remittance: steps 3 to 5 by the IBAN and the name
  const noNumber = tx({ remittances: ['Zahlung danke'] });
  const known = { contactsPaidFromIban: new Set(['contact-a']) };

  it('is nothing for an empty ranking', () => {
    expect(strongMatchIndex([], { hasOtherProposal: false })).toBeNull();
  });

  it('step 1: strong when it stands alone, not when the second is step 1 too', () => {
    expect(strong([invoice('a')])).toBe(0);
    expect(strong([invoice('a'), invoice('b', { number: 'RE-2026-0043', numbers: ['RE-2026-0043'], openAmount: 55_00 })])).toBe(0);
    expect(strong([invoice('a'), invoice('b', { openAmount: 120_00, date: '2026-05-30' })])).toBeNull();
    // the second is step 3 or 5: still strong
    expect(strong([invoice('a'), invoice('b', { numbers: ['XX-0000'] })])).toBe(0);
  });

  it('step 1 does not look at the date or at other proposals', () => {
    expect(strong([invoice('a', { date: '2024-01-01' })], tx(), none, true)).toBe(0);
    expect(strong([invoice('a', { date: null })])).toBe(0);
  });

  it('step 2 (a part payment) and a foreign document are never strong', () => {
    expect(strong([invoice('a', { openAmount: 500_00 })])).toBeNull();
    expect(strong([invoice('a', { foreign: true, currency: 'USD', openAmount: 50_00 })])).toBeNull();
  });

  it('step 3: strong by a known IBAN within the days, at the limit, not beyond it', () => {
    const a = invoice('a', { numbers: [], ibans: ['FR1420041010050500013M02606'], date: '2026-05-24' });
    expect(strong([a], noNumber)).toBe(0);
    const at = invoice('a', { numbers: [], ibans: ['FR1420041010050500013M02606'], date: '2026-03-21' });
    expect(dayDistance('2026-05-20', '2026-03-21')).toBe(STRONG_MATCH_MAX_DAYS);
    expect(strong([at], noNumber)).toBe(0);
    expect(strong([invoice('a', { numbers: [], ibans: ['FR1420041010050500013M02606'], date: '2026-03-20' })], noNumber)).toBeNull();
    // an IBAN known from an earlier payment counts the same
    expect(strong([invoice('a', { numbers: [], name: null })], noNumber, known)).toBe(0);
  });

  it('step 3: not strong without a date', () => {
    expect(strong([invoice('a', { numbers: [], ibans: ['FR1420041010050500013M02606'], date: null })], noNumber)).toBeNull();
  });

  it('step 4: strong for an equal or contained name, not for an overlap', () => {
    const base = { numbers: [], ibans: [] as string[] };
    expect(strong([invoice('a', base)], noNumber)).toBe(0);
    expect(strong([invoice('a', { ...base, name: 'Muster Handels GmbH & Co. KG' })], noNumber)).toBe(0);
    expect(strong([invoice('a', { ...base, name: 'Handels Muster Wien' })], noNumber)).toBeNull();
    expect(rankCandidates(noNumber, [invoice('a', { ...base, name: 'Handels Muster Wien' })], none)[0]?.step).toBe(4);
  });

  it('step 5 is not strong by the amount alone, also on the booking date', () => {
    expect(strong([invoice('a', { numbers: [], name: 'Ganz Anders' })], noNumber)).toBeNull();
    expect(strong([invoice('a', { numbers: [], name: 'Ganz Anders', date: '2026-05-20' })], noNumber)).toBeNull();
  });

  it('step 5, or an overlapping name: strong when its date stands in the text, not with a rival or another proposal', () => {
    const card = tx({ remittances: ['POS 120,00 AT 18.05. 10:15'] });
    const a = invoice('a', { numbers: [], name: 'Ganz Anders', date: '2026-05-18' });
    expect(strong([a], card)).toBe(0);
    expect(strong([invoice('a', { numbers: [], name: 'Handels Muster Wien', date: '2026-05-18' })], card)).toBe(0);
    expect(strong([a, invoice('b', { numbers: [], name: 'Noch Anders', date: '2026-05-19' })], card)).toBe(0);
    // two receipts of that day, or one dated on the booking date itself
    expect(strong([a, invoice('b', { numbers: [], name: 'Noch Anders', date: '2026-05-18' })], card)).toBeNull();
    expect(strong([a, invoice('b', { numbers: [], name: 'Noch Anders', date: '2026-05-20' })], card)).toBeNull();
    expect(strong([a], card, none, true)).toBeNull();
    // a candidate with a known name comes first and decides alone
    expect(strong([a, invoice('b', { numbers: [], date: '2026-01-01' })], card)).toBeNull();
  });

  it('step 3 and 4: not strong when another candidate of step 3 or 4 has the same date distance', () => {
    const a = invoice('a', { numbers: [], date: '2026-05-24' });
    expect(strong([a, invoice('b', { numbers: [], date: '2026-05-16' })], noNumber)).toBeNull();
    expect(strong([a, invoice('b', { numbers: [], date: '2026-05-30' })], noNumber)).toBe(0);
    // a step 5 candidate with the same distance does not count
    expect(strong([a, invoice('b', { numbers: [], name: 'Ganz Anders', date: '2026-05-16' })], noNumber)).toBe(0);
  });

  it('step 3 and 4: not strong with a tax-office or private proposal, step 1 stays strong', () => {
    const a = invoice('a', { numbers: [] });
    expect(strong([a], noNumber, none, true)).toBeNull();
    expect(strong([invoice('a')], tx(), none, true)).toBe(0);
  });

  it('only the first candidate can be strong', () => {
    // the first is step 2, the second would qualify on its own
    const first = invoice('a', { openAmount: 500_00 });
    const second = invoice('b', { numbers: ['RE-2026-0042'] });
    expect(rankCandidates(tx(), [first, second], none)[0]?.candidate.id).toBe('b');
    expect(strong([first, second])).toBe(0);
    expect(strong([first])).toBeNull();
  });
});

describe('service period', () => {
  const period = { from: '2026-05-10', to: '2026-05-18' };
  it('is 0 inside the period, from the nearer end outside, and the issue date wins when nearer', () => {
    expect(candidateDayDistance('2026-05-12', { date: '2026-07-01', servicePeriod: period })).toEqual({ days: 0, basis: 'service' });
    expect(candidateDayDistance('2026-05-20', { date: '2026-07-01', servicePeriod: period })).toEqual({ days: 2, basis: 'service' });
    expect(candidateDayDistance('2026-05-25', { date: '2026-05-24', servicePeriod: period })).toEqual({ days: 1, basis: 'document' });
    expect(candidateDayDistance('2026-05-20', { date: '2026-05-22', servicePeriod: period })).toEqual({ days: 2, basis: 'document' });
    expect(candidateDayDistance('2026-05-20', { date: null, servicePeriod: undefined }).days).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('names the basis in the reason only when the period gave the distance', () => {
    const receipt = (extra: Partial<SuggestCandidate>): SuggestCandidate => ({ kind: 'receipt', id: 'r', number: null, name: null, openAmount: 120_00, date: '2026-07-01', numbers: [], ibans: [], ...extra });
    const t = tx({ remittances: [], counterpartyName: null, counterpartyIban: null });
    const [a] = rankCandidates(t, [receipt({ servicePeriod: period })], none);
    expect(a?.reasons).toContainEqual({ code: 'date_distance', days: 2, basis: 'service' });
    const [b] = rankCandidates(t, [receipt({ date: '2026-05-21' })], none);
    expect(b?.reasons).toContainEqual({ code: 'date_distance', days: 1 });
  });
});

describe('step 6: an expense receipt whose amount is nearly equal', () => {
  const movement = (extra: Partial<SuggestTransaction> = {}) => tx({ remaining: 120_02, remittances: [], counterpartyName: null, counterpartyIban: null, bookingDate: '2026-05-20', ...extra });
  const receipt = (id: string, extra: Partial<SuggestCandidate> = {}): SuggestCandidate => ({
    kind: 'receipt',
    receiptDirection: 'expense',
    differenceAllowed: true,
    id,
    number: 'ER-9911',
    name: 'Papier Müller',
    openAmount: 120_00,
    date: '2026-04-01',
    numbers: ['ER-9911'],
    ibans: [],
    ...extra,
  });
  const ranked = (candidates: SuggestCandidate[], t = movement()) => rankCandidates(t, candidates, none);
  const strong = (candidates: SuggestCandidate[], t = movement()) => strongMatchIndex(ranked(candidates, t), { hasOtherProposal: false });

  it('is not proposed by the amount alone', () => {
    expect(ranked([receipt('r')])).toEqual([]);
  });

  it('is proposed with one more sign: IBAN, name, date in the text, or at most 3 days', () => {
    const iban = 'AT611904300234573201';
    for (const [candidate, t] of [
      [receipt('r', { ibans: [iban] }), movement({ counterpartyIban: iban })],
      [receipt('r'), movement({ counterpartyName: 'Papier Müller GmbH' })],
      [receipt('r', { date: '2026-05-01' }), movement({ remittances: ['POS 01.05. 10:15'] })],
      [receipt('r', { date: '2026-05-17' }), movement()],
    ] as const) {
      const [first] = ranked([candidate], t);
      expect(first).toMatchObject({ step: 6 });
      expect(first?.reasons[0]).toEqual({ code: 'amount_near', open: 120_00, remaining: 120_02, difference: 2 });
      expect(first?.reasons.some((reason) => reason.code === 'amount_differs')).toBe(false);
      expect(strongMatchIndex(ranked([candidate], t), { hasOtherProposal: false })).toBeNull();
    }
    expect(ranked([receipt('r', { date: '2026-05-16' })])).toEqual([]);
  });

  it('takes 1 to 10 minor units in both directions, not 11', () => {
    const named = movement({ counterpartyName: 'Papier Müller' });
    expect(ranked([receipt('r', { openAmount: 120_12 })], named)[0]?.reasons[0]).toMatchObject({ code: 'amount_near', difference: -10 });
    expect(ranked([receipt('r', { openAmount: 119_92 })], named)[0]?.step).toBe(6);
    expect(ranked([receipt('r', { openAmount: 119_91 })], named)).toEqual([]);
    expect(ranked([receipt('r', { openAmount: 120_13 })], named)).toEqual([]);
  });

  it('is for expense receipts that take a difference line only, and not with a number hit (that stays step 2)', () => {
    const named = movement({ counterpartyName: 'Papier Müller' });
    expect(ranked([receipt('r', { differenceAllowed: false })], named)).toEqual([]);
    expect(ranked([receipt('r', { differenceAllowed: undefined })], named)).toEqual([]);
    expect(ranked([invoice('i', { openAmount: 120_00, name: 'Papier Müller', numbers: ['RE-1'] })], named)).toEqual([]);
    expect(ranked([receipt('r', { foreign: true })], named)).toEqual([]);
    expect(ranked([receipt('r')], movement({ remittances: ['ER-9911'] }))[0]?.step).toBe(2);
  });

  it('comes after every other step and is no rival of them', () => {
    const near = receipt('near', { date: '2026-05-20' });
    const t = movement({ remittances: ['ER-5555 POS 20.05. 09:00'], counterpartyName: 'Papier Müller' });
    const exact = receipt('exact', { openAmount: 120_02, number: null, numbers: [], name: 'Other', date: '2026-05-20' });
    const byNumber = receipt('number', { openAmount: 500_00, number: 'ER-5555', numbers: ['ER-5555'], date: '2026-01-01' });
    expect(ranked([near, byNumber, exact], t).map((entry) => [entry.candidate.id, entry.step])).toEqual([
      ['exact', 5],
      ['number', 2],
      ['near', 6],
    ]);
    // step 5 by the date in the text stays very likely next to a step 6 of the same day
    expect(strong([near, exact], t)).toBe(0);
    // and so do step 1 and step 4
    expect(strong([near, receipt('one', { openAmount: 120_02, number: 'ER-5555', numbers: ['ER-5555'] })], t)).toBe(0);
    expect(strong([near, receipt('four', { openAmount: 120_02, number: null, numbers: [], date: '2026-05-10' })], movement({ counterpartyName: 'Papier Müller' }))).toBe(0);
  });
});

describe('an amount that fits with the charges of the bank', () => {
  const movement = tx({ remaining: 140_30, charges: 2_30, bookingDate: '2026-12-21' });
  const voiceTool = invoice('w', { openAmount: 138_00, date: '2026-12-20', numbers: [], name: null });

  it('counts as equal, with its own reason, and can be strong', () => {
    const ranked = rankCandidates(movement, [voiceTool], none);
    expect(ranked.map((entry) => entry.step)).toEqual([5]);
    expect(ranked[0]?.reasons[0]).toEqual({ code: 'amount_equal_with_charges', amount: 138_00, charges: 2_30, remaining: 140_30 });
    const written = rankCandidates(tx({ ...movement, remittances: ['E-COMM 138,00 US 20.12. 12:00 EXAMPLE VOICE SPESEN: 2,30'] }), [voiceTool], none);
    expect(strongMatchIndex(written, { hasOtherProposal: false })).toBe(0);
  });

  it('takes the charges off on money received', () => {
    expect(rankCandidates(tx({ remaining: 135_70, charges: 2_30, credit: true }), [voiceTool], none)[0]?.reasons[0]).toMatchObject({ code: 'amount_equal_with_charges' });
    expect(rankCandidates(tx({ remaining: 140_30, charges: 2_30, credit: true }), [voiceTool], none)).toEqual([]);
  });

  it('leaves an equal amount and a foreign-currency candidate as they are', () => {
    expect(rankCandidates(movement, [invoice('e', { openAmount: 140_30, numbers: [] })], none)[0]?.reasons[0]).toEqual({ code: 'amount_equal', amount: 140_30 });
    expect(rankCandidates(movement, [{ ...voiceTool, foreign: true }], none)).toEqual([]);
  });
});

describe('a foreign amount named in the text', () => {
  const text = 'E-COMM 50,00 USD K1 20.02. 14:20 EXAMPLE SHOP PALO ALTO 94303 840 SPESEN: 1,39 KURS: 1,25000 VOM:19.02.2026';
  const movement = (remittance = text) => tx({ bookingDate: '2026-02-23', remaining: 41_39, charges: 1_39, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittances: [remittance] });
  const usd = (extra: Partial<SuggestCandidate> = {}) => invoice('u', { kind: 'receipt', openAmount: 50_00, foreign: true, currency: 'USD', number: 'ER-1', numbers: ['ER-1234'], name: null, date: '2026-02-20', ...extra });
  const reason = { code: 'foreign_amount_in_remittance', amount: 50_00, currency: 'USD', rate: '1.25000', converted: 40_00 };

  it('counts as equal: step 5, with the date in the text very likely', () => {
    const ranked = rankCandidates(movement(), [usd()], none);
    expect(ranked.map((entry) => entry.step)).toEqual([5]);
    expect(ranked[0]?.reasons[0]).toEqual(reason);
    expect(ranked[0]?.reasons.some((item) => item.code === 'amount_equal' || item.code === 'amount_differs')).toBe(false);
    expect(strongMatchIndex(ranked, { hasOtherProposal: false })).toBe(0);
  });

  it('is not very likely at step 5 without the date', () => {
    const ranked = rankCandidates(movement(), [usd({ date: '2026-02-12' })], none);
    expect(ranked.map((entry) => entry.step)).toEqual([5]);
    expect(strongMatchIndex(ranked, { hasOtherProposal: false })).toBeNull();
  });

  it('takes the steps of an equal amount with a number, an IBAN or a name', () => {
    expect(rankCandidates(movement(`${text} ER-1234`), [usd()], none)[0]?.step).toBe(1);
    expect(rankCandidates(tx({ ...movement(), counterpartyName: 'Example Shop' }), [usd({ name: 'Example Shop' })], none)[0]?.step).toBe(4);
    expect(rankCandidates(tx({ ...movement(), counterpartyIban: 'AT611904300234573201' }), [usd({ ibans: ['AT611904300234573201'] })], none)[0]?.step).toBe(3);
  });

  it('does not take the country code of a merchant or another currency', () => {
    expect(rankCandidates(movement('E-COMM 50,00 US K2 20.02. 12:00 EXAMPLE 840 SPESEN: 1,39'), [usd()], none)).toEqual([]);
    expect(rankCandidates(movement(), [usd({ currency: 'CAD' })], none)).toEqual([]);
  });
});
