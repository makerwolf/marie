import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type UnitOfWork } from '@marie/core';
import { describe, expect, it } from 'vitest';
import { registerLedgerCommands } from './commands.js';
import { InMemoryLedgerRepository } from './memory.js';
import { privateAccountIds, privateRowOf } from './private.js';
import { LEDGER_STORE, type JournalLine } from './repository.js';

const ORG = 'org-1';
const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read']) };

async function setup() {
  const repository = new InMemoryLedgerRepository();
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) => work({ audit, pending, tx: new StoreRegistryHandle([[LEDGER_STORE, repository]]), newId: () => crypto.randomUUID(), actAs: () => undefined }),
  };
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const bank = await repository.createAccount({ key: 'bank', name: 'Bank', kind: 'asset', systemRole: 'bank' });
  const root = await repository.createAccount({ key: 'private', name: 'Privat', kind: 'equity', systemRole: 'private' });
  const child = await repository.createAccount({ key: 'old.9120', name: 'Privatentnahmen', kind: 'equity', parentId: root.id });
  const other = await repository.createAccount({ key: 'old.4000', name: 'Erlöse', kind: 'income' });
  const post = async (entryDate: string, description: string, lines: JournalLine[], source: { sourceType?: 'manual' | 'receipt' | 'document'; sourceId?: string } = {}) => {
    const draft = await repository.createDraft({ entryDate, description, sourceType: source.sourceType ?? 'manual', ...(source.sourceId !== undefined && { sourceId: source.sourceId }), lines });
    await repository.postEntry(draft.id);
    return draft.id;
  };
  const raw = async (input: Record<string, unknown>) => executor.execute('private.list', input, { actor: user, channel: 'api', organizationId: ORG, now: new Date('2026-12-07T10:00:00Z') });
  const list = async (year: number | Record<string, unknown>) => {
    const result = await executor.execute('private.list', typeof year === 'number' ? { year } : year, { actor: user, channel: 'api', organizationId: ORG, now: new Date('2026-12-07T10:00:00Z') });
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    return result.output as { rows: Array<Record<string, any>>; byKind: Array<Record<string, any>>; byMonth: Array<Record<string, any>> };
  };
  return { bank, root, child, other, post, list, raw };
}

describe('private.list', () => {
  it('tells withdrawal, deposit, income tax with its purpose and a refund apart', async () => {
    const s = await setup();
    await s.post('2026-01-10', 'Entnahme', [{ accountId: s.root.id, amount: 50_000, currency: 'EUR' }, { accountId: s.bank.id, amount: -50_000, currency: 'EUR' }]);
    await s.post('2026-02-01', 'Einlage', [{ accountId: s.root.id, amount: -20_000, currency: 'EUR' }, { accountId: s.bank.id, amount: 20_000, currency: 'EUR' }]);
    await s.post('2026-03-15', 'Finanzamt', [
      { accountId: s.root.id, amount: 90_000, currency: 'EUR', purpose: 'income_tax' },
      { accountId: s.root.id, amount: 1_000, currency: 'EUR', purpose: 'income_tax_charges' },
      { accountId: s.bank.id, amount: -91_000, currency: 'EUR' },
    ]);
    await s.post('2026-03-20', 'Erstattung', [{ accountId: s.root.id, amount: -30_000, currency: 'EUR', purpose: 'income_tax' }, { accountId: s.bank.id, amount: 30_000, currency: 'EUR' }]);
    await s.post('2026-03-25', 'Bürobedarf', [{ accountId: s.other.id, amount: 1_000, currency: 'EUR' }, { accountId: s.bank.id, amount: -1_000, currency: 'EUR' }]);

    const out = await s.list(2026);
    expect(out.rows.map((row) => [row.description, row.kind, row.purpose, row.amount])).toEqual([
      ['Entnahme', 'withdrawal', null, 50_000],
      ['Einlage', 'deposit', null, -20_000],
      ['Finanzamt', 'income_tax', 'income_tax', 90_000],
      ['Finanzamt', 'income_tax', 'income_tax_charges', 1_000],
      ['Erstattung', 'income_tax', 'income_tax', -30_000],
    ]);
    const kinds = Object.fromEntries(out.byKind.map((total) => [total.kind, total.amount]));
    expect(kinds).toEqual({ withdrawal: 50_000, deposit: -20_000, income_tax: 61_000 });
    expect(out.byMonth.filter((total) => total.month === 3)).toEqual([{ year: 2026, month: 3, kind: 'income_tax', currency: 'EUR', amount: 61_000 }]);
  });

  it('reads accounts below the private account and marks receipts and invoice payments paid privately', async () => {
    const s = await setup();
    await s.post('2025-05-05', 'Alt', [{ accountId: s.child.id, amount: 70_000, currency: 'EUR' }, { accountId: s.bank.id, amount: -70_000, currency: 'EUR' }]);
    const receipt = crypto.randomUUID();
    const invoice = crypto.randomUUID();
    await s.post('2025-06-01', 'Beleg privat bezahlt', [{ accountId: s.other.id, amount: 12_000, currency: 'EUR', receiptId: receipt }, { accountId: s.root.id, amount: -12_000, currency: 'EUR', receiptId: receipt }], {
      sourceType: 'receipt',
      sourceId: receipt,
    });
    await s.post('2025-06-02', 'Zahlung privat', [{ accountId: s.root.id, amount: 5_000, currency: 'EUR', documentId: invoice }, { accountId: s.other.id, amount: -5_000, currency: 'EUR', documentId: invoice }], {
      sourceType: 'document',
      sourceId: invoice,
    });
    const out = await s.list(2025);
    expect(out.rows.map((row) => [row.description, row.kind, row.receiptId, row.documentId])).toEqual([
      ['Alt', 'withdrawal', null, null],
      ['Beleg privat bezahlt', 'paid_receipt', receipt, null],
      ['Zahlung privat', 'paid_receipt', null, invoice],
    ]);
  });

  it('counts by the entry date: the year boundary', async () => {
    const s = await setup();
    await s.post('2025-12-31', 'Silvester', [{ accountId: s.root.id, amount: 100, currency: 'EUR' }, { accountId: s.bank.id, amount: -100, currency: 'EUR' }]);
    await s.post('2026-01-01', 'Neujahr', [{ accountId: s.root.id, amount: 200, currency: 'EUR' }, { accountId: s.bank.id, amount: -200, currency: 'EUR' }]);
    expect((await s.list(2025)).rows.map((row) => row.description)).toEqual(['Silvester']);
    expect((await s.list(2026)).rows.map((row) => row.description)).toEqual(['Neujahr']);
    expect((await s.list(2027)).rows).toEqual([]);
  });

  it('ignores drafts and organizations without a private account', async () => {
    const s = await setup();
    expect(privateAccountIds([])).toEqual([]);
    expect(privateAccountIds([{ ...s.root, systemRole: null }])).toEqual([]);
    expect(privateRowOf({ entryId: 'e', entryDate: '2026-01-01', description: '', sourceType: 'manual', sourceId: null, sequenceNo: 1, position: 1, accountId: 'a', amount: 5, currency: 'EUR', purpose: null, receiptId: null, documentId: null }).kind).toBe('withdrawal');
  });

  it('narrows by span, direction and amount over two years; the totals are those of the rows returned', async () => {
    const s = await setup();
    const move = (date: string, text: string, amount: number) =>
      s.post(date, text, [{ accountId: s.root.id, amount, currency: 'EUR' }, { accountId: s.bank.id, amount: -amount, currency: 'EUR' }]);
    await move('2025-12-20', 'A', 10_000);
    await move('2026-01-05', 'B', -4_000);
    await move('2026-02-05', 'C', 25_000);
    await move('2026-02-06', 'D', -25_000);

    const all = await s.list({});
    expect(all).toMatchObject({ year: null, from: null, to: null });
    expect(all.rows.map((row) => row.description)).toEqual(['A', 'B', 'C', 'D']);
    expect(all.byMonth.map((total) => [total.year, total.month, total.amount])).toEqual([[2025, 12, 10_000], [2026, 1, -4_000], [2026, 2, 25_000], [2026, 2, -25_000]]);

    const span = await s.list({ from: '2025-12-31', to: '2026-02-05' });
    expect(span).toMatchObject({ year: null, from: '2025-12-31', to: '2026-02-05' });
    expect(span.rows.map((row) => row.description)).toEqual(['B', 'C']);

    const deposits = await s.list({ direction: 'deposit' });
    expect(deposits.rows.map((row) => row.description)).toEqual(['B', 'D']);
    expect(deposits.byKind).toEqual([{ kind: 'deposit', currency: 'EUR', amount: -29_000 }]);
    expect((await s.list({ direction: 'withdrawal' })).rows.map((row) => row.description)).toEqual(['A', 'C']);

    // amounts compare without sign, both bounds inclusive
    expect((await s.list({ amountFrom: 4_000, amountTo: 10_000 })).rows.map((row) => row.description)).toEqual(['A', 'B']);
    const filtered = await s.list({ amountFrom: 25_000, direction: 'withdrawal' });
    expect(filtered.rows.map((row) => row.description)).toEqual(['C']);
    expect(filtered.byMonth).toEqual([{ year: 2026, month: 2, kind: 'withdrawal', currency: 'EUR', amount: 25_000 }]);
    expect(await s.list(2026)).toMatchObject({ year: 2026, from: '2026-01-01', to: '2026-12-31' });
  });

  it('refuses year together with from or to', async () => {
    const s = await setup();
    expect(await s.raw({ year: 2026, from: '2026-02-01' })).toMatchObject({ reason: 'invalid_input' });
    expect(await s.raw({ year: 2026, to: '2026-02-01' })).toMatchObject({ reason: 'invalid_input' });
  });
});
