import { describe, expect, it } from 'vitest';
import { proposeSettlements, type SettleCandidate, type SettleTransaction } from './settle-proposals.js';

const tx = (extra: Partial<SettleTransaction> = {}): SettleTransaction => ({ remaining: 300_00, counterpartyName: 'Muster Handels GmbH', counterpartyIban: null, remittances: ['Zahlung'], ...extra });
const inv = (id: string, openAmount: number, dueDate: string, extra: Partial<SettleCandidate> = {}): SettleCandidate => ({
  id,
  number: `RE-2026-${id.padStart(4, '0')}`,
  contactName: 'Muster Handels GmbH',
  contactId: 'c1',
  openAmount,
  dueDate,
  numbers: [`RE-2026-${id.padStart(4, '0')}`],
  ...extra,
});
const none = new Set<string>();
const ids = (result: ReturnType<typeof proposeSettlements>) => result.proposals.map((proposal) => proposal.invoices.map((invoice) => invoice.id));

describe('customer rule', () => {
  it('finds the combination that adds up exactly', () => {
    const result = proposeSettlements(tx(), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01'), inv('3', 55_00, '2026-03-01')], none);
    expect(ids(result)).toEqual([['1', '2']]);
    expect(result.proposals[0]).toMatchObject({ rule: 'customer', sum: 300_00, difference: 0, ambiguous: false });
    expect(result.proposals[0]?.reasons).toEqual([expect.objectContaining({ code: 'name_close', how: 'equal' })]);
    expect(result.searchCut).toBe(false);
  });

  it('knows the customer by an earlier payment from the IBAN', () => {
    const result = proposeSettlements(tx({ counterpartyName: 'Anderer Name', counterpartyIban: 'AT611904300234573201' }), [inv('1', 100_00, '2026-01-01', { contactName: 'X' }), inv('2', 200_00, '2026-02-01', { contactName: 'X' })], new Set(['c1']));
    expect(ids(result)).toEqual([['1', '2']]);
    expect(result.proposals[0]?.reasons).toEqual([{ code: 'iban_known', iban: 'AT611904300234573201', source: 'earlier_payment' }]);
  });

  it('marks several fitting combinations as ambiguous, fewer invoices first, then older', () => {
    const result = proposeSettlements(
      tx(),
      [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01'), inv('3', 150_00, '2026-03-01'), inv('4', 150_00, '2026-04-01'), inv('5', 50_00, '2026-01-15'), inv('6', 100_00, '2026-05-01')],
      none,
    );
    expect(ids(result)[0]).toEqual(['1', '2']);
    expect(ids(result)[1]).toEqual(['2', '6']);
    expect(ids(result)[2]).toEqual(['3', '4']);
    expect(result.proposals.every((proposal) => proposal.ambiguous)).toBe(true);
    expect(result.proposals).toHaveLength(3);
  });

  it('does not mix the invoices of two customers', () => {
    const result = proposeSettlements(tx({ counterpartyName: null }), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01', { contactId: 'c2' })], new Set(['c1', 'c2']));
    expect(result.proposals).toEqual([]);
  });

  it('says when the search was cut', () => {
    const many = Array.from({ length: 20 }, (_, index) => inv(String(index + 1), 1_00 + index, `2026-01-${String(index + 1).padStart(2, '0')}`));
    const result = proposeSettlements(tx({ remaining: 7_77 }), many, none, 50);
    expect(result.searchCut).toBe(true);
  });

  it('is not cut for a small set', () => {
    expect(proposeSettlements(tx(), [inv('1', 100_00, '2026-01-01'), inv('2', 500_00, '2026-01-01')], none).searchCut).toBe(false);
  });
});

describe('search pruning and grouping', () => {
  it('does not walk a pool that cannot reach the amount, so the search is not cut', () => {
    const pool = Array.from({ length: 20 }, (_, index) => inv(String(index + 1), 1_00, `2026-01-${String(index + 1).padStart(2, '0')}`));
    const result = proposeSettlements(tx({ remaining: 500_00 }), pool, none, 1_000);
    expect(result).toEqual({ proposals: [], searchCut: false });
  });

  it('still finds a combination at the end of a large pool and counts all of them for "ambiguous"', () => {
    const pool = Array.from({ length: 20 }, (_, index) => inv(String(index + 1), 10_00 + index, `2026-02-${String(index + 1).padStart(2, '0')}`));
    // 10_00 + 10_19 = 20_19 can be made in exactly one way; 10_00 + 10_01 + 10_02 = 30_03 too
    const result = proposeSettlements(tx({ remaining: 20_19 }), pool, none);
    expect(ids(result)).toEqual([['1', '20'], ['2', '19'], ['3', '18'], ['4', '17'], ['5', '16'], ['6', '15'], ['7', '14'], ['8', '13'], ['9', '12'], ['10', '11']].slice(0, 3));
    expect(result.proposals.every((proposal) => proposal.ambiguous)).toBe(true);
  });

  it('groups invoices without a contact id by the name, ignoring case and spaces at the ends', () => {
    const result = proposeSettlements(
      tx({ remaining: 300_00 }),
      [inv('1', 100_00, '2026-01-01', { contactId: undefined, contactName: 'Muster Handels GmbH' }), inv('2', 200_00, '2026-02-01', { contactId: undefined, contactName: ' muster handels gmbh ' })],
      none,
    );
    expect(ids(result)).toEqual([['1', '2']]);
  });
});

describe('numbers rule', () => {
  const remittances = ['Rechnungen RE-2026-0001 und RE 2026-0002'];
  it('takes all invoices named, whatever the sum, with the difference', () => {
    const result = proposeSettlements(tx({ remaining: 298_00, remittances, counterpartyName: null }), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01'), inv('3', 5_00, '2026-03-01')], none);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({ rule: 'numbers', sum: 300_00, difference: -2_00, ambiguous: false });
    expect(ids(result)).toEqual([['1', '2']]);
    expect(result.proposals[0]?.reasons.map((reason) => reason.code)).toEqual(['number_in_remittance', 'number_in_remittance']);
  });

  it('gives a positive difference when more arrived', () => {
    const result = proposeSettlements(tx({ remaining: 310_00, remittances, counterpartyName: null }), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01')], none);
    expect(result.proposals[0]?.difference).toBe(10_00);
  });

  it('is not repeated by the customer rule', () => {
    const result = proposeSettlements(tx({ remittances }), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01')], none);
    expect(result.proposals.map((proposal) => proposal.rule)).toEqual(['numbers']);
  });

  it('needs two invoices', () => {
    expect(proposeSettlements(tx({ remaining: 50_00, remittances: ['RE-2026-0001'], counterpartyName: null }), [inv('1', 100_00, '2026-01-01')], none).proposals).toEqual([]);
  });
});

describe('no proposal', () => {
  it('for a debit or nothing open', () => {
    expect(proposeSettlements(tx({ remaining: -300_00 }), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01')], none).proposals).toEqual([]);
    expect(proposeSettlements(tx({ remaining: 0 }), [inv('1', 100_00, '2026-01-01')], none).proposals).toEqual([]);
  });

  it('when one single invoice of the customer equals the amount', () => {
    const result = proposeSettlements(tx(), [inv('1', 100_00, '2026-01-01'), inv('2', 200_00, '2026-02-01'), inv('3', 300_00, '2026-03-01')], none);
    expect(result.proposals).toEqual([]);
  });

  it('when one single invoice found by number equals the amount', () => {
    const result = proposeSettlements(tx({ remittances: ['RE-2026-0001 RE-2026-0002'], counterpartyName: null }), [inv('1', 300_00, '2026-01-01', { contactName: 'Other' }), inv('2', 5_00, '2026-02-01')], none);
    expect(result.proposals).toEqual([]);
  });
});
