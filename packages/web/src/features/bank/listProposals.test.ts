import { describe, expect, it, vi } from 'vitest';
import { DraftKeptError, bookProposal, bookProposals, buttonKindOf, errorOf, type ProposalCalls, type StrongRow } from './listProposals';

const base = { bankAccountId: 'ba', bookingDate: '2026-03-05', openAmount: 12_000, currency: 'EUR', counterpartyName: 'X' };
const document = (transactionId: string, kind: 'invoice' | 'receipt', id: string): StrongRow =>
  ({ ...base, transactionId, kind: 'document', suggestion: { kind, id, number: id, name: 'X', openAmount: 12_000, currency: 'EUR', date: null, step: 1, reasons: [], strong: true } }) as unknown as StrongRow;
const group = (transactionId: string): StrongRow =>
  ({ ...base, transactionId, kind: 'settlement', settlement: { rule: 'numbers', documents: [{ kind: 'invoice', id: 'i1' }, { kind: 'receipt', id: 'r1' }], sum: 1, difference: 0, ambiguous: false, strong: true, reasons: [] } }) as unknown as StrongRow;
const entry = (transactionId: string, status: 'draft' | 'posted'): StrongRow => ({ ...base, transactionId, kind: 'entry', entry: { entryId: 'e1', status, reasons: [], documents: [] } }) as unknown as StrongRow;

type Calls = { -readonly [K in keyof ProposalCalls]: ProposalCalls[K] } & { log: string[] };
const calls = (status: 'draft' | 'posted' = 'draft'): Calls => {
  const log: string[] = [];
  return {
    log,
    match: vi.fn(async (id, target) => {
      log.push(`match ${id} ${JSON.stringify(target)}`);
      return { entry: { id: `entry-of-${id}`, status } };
    }),
    settle: vi.fn(async (id, parts) => {
      log.push(`settle ${id} ${JSON.stringify(parts)}`);
      return { entry: { id: `entry-of-${id}`, status } };
    }),
    post: vi.fn(async (id) => {
      log.push(`post ${id}`);
    }),
  };
};

describe('bookProposal', () => {
  it('matches an invoice or a receipt, then posts the draft', async () => {
    const c = calls();
    await bookProposal(document('t1', 'invoice', 'i1'), c);
    await bookProposal(document('t2', 'receipt', 'r1'), c);
    expect(c.log).toEqual(['match t1 {"invoiceId":"i1"}', 'post entry-of-t1', 'match t2 {"receiptId":"r1"}', 'post entry-of-t2']);
  });

  it('passes the charges of the bank on with the document', async () => {
    const c = calls();
    const row = document('t1', 'receipt', 'r1') as Extract<StrongRow, { kind: 'document' }>;
    await bookProposal({ ...row, suggestion: { ...row.suggestion, charges: 206 } }, c);
    expect(c.log[0]).toBe('match t1 {"receiptId":"r1","charges":{"amount":206}}');
  });

  it('settles a collective payment with its documents as parts, never with an amount', async () => {
    const c = calls();
    expect(await bookProposal(group('t1'), c)).toEqual({ entryId: 'entry-of-t1', posted: true });
    expect(c.log).toEqual(['settle t1 [{"invoiceId":"i1"},{"receiptId":"r1"}]', 'post entry-of-t1']);
  });

  it('links an entry; an entry that is posted already is not posted again', async () => {
    const posted = calls('posted');
    expect(await bookProposal(entry('t1', 'posted'), posted)).toEqual({ entryId: 'entry-of-t1', posted: false });
    expect(posted.log).toEqual(['match t1 {"entryId":"e1"}']);
    expect(buttonKindOf(entry('t1', 'posted'))).toBe('link');
    expect(buttonKindOf(entry('t1', 'draft'))).toBe('assign');
    expect(buttonKindOf(group('t1'))).toBe('assign');
    const draft = calls('draft');
    await bookProposal(entry('t1', 'draft'), draft);
    expect(draft.log).toEqual(['match t1 {"entryId":"e1"}', 'post entry-of-t1']);
  });

  it('throws the refusal of the match as it is, and posts nothing', async () => {
    const c = calls();
    const refusal = new Error('nope');
    c.match = vi.fn(async () => Promise.reject(refusal));
    await expect(bookProposal(document('t1', 'invoice', 'i1'), c)).rejects.toBe(refusal);
    expect(c.post).not.toHaveBeenCalled();
  });

  it('keeps the draft when the posting is refused, and says so', async () => {
    const c = calls();
    const refusal = new Error('period filed');
    c.post = vi.fn(async () => Promise.reject(refusal));
    const failure = await bookProposal(document('t1', 'invoice', 'i1'), c).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DraftKeptError);
    expect((failure as DraftKeptError).entryId).toBe('entry-of-t1');
    expect(errorOf(failure)).toBe(refusal);
  });
});

describe('bookProposals', () => {
  it('runs one after the other, in order, and a refusal does not stop the rest', async () => {
    const c = calls();
    const refusal = new Error('refused');
    const match = c.match;
    c.match = vi.fn(async (id, target) => (id === 't2' ? Promise.reject(refusal) : match(id, target)));
    const seen: string[] = [];
    const outcomes = await bookProposals([document('t1', 'invoice', 'i1'), document('t2', 'invoice', 'i2'), document('t3', 'receipt', 'r3')], c, (outcome) => seen.push(`${outcome.transactionId}:${outcome.status}`));
    expect(outcomes).toEqual([
      { status: 'booked', transactionId: 't1' },
      { status: 'refused', transactionId: 't2', error: refusal, draftKept: false },
      { status: 'booked', transactionId: 't3' },
    ]);
    expect(seen).toEqual(['t1:booked', 't2:refused', 't3:booked']);
    expect(c.log).toEqual(['match t1 {"invoiceId":"i1"}', 'post entry-of-t1', 'match t3 {"receiptId":"r3"}', 'post entry-of-t3']);
  });

  it('reports a draft that stays', async () => {
    const c = calls();
    const refusal = new Error('closed');
    c.post = vi.fn(async () => Promise.reject(refusal));
    expect(await bookProposals([document('t1', 'invoice', 'i1')], c)).toEqual([{ status: 'refused', transactionId: 't1', error: refusal, draftKept: true }]);
  });
});
