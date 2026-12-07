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
  const list = async (year: number) => {
    const result = await executor.execute('private.list', { year }, { actor: user, channel: 'api', organizationId: ORG, now: new Date('2026-12-07T10:00:00Z') });
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    return result.output as { rows: Array<Record<string, any>>; byKind: Array<Record<string, any>>; byMonth: Array<Record<string, any>> };
  };
  return { bank, root, child, other, post, list };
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
    expect(out.byMonth.filter((total) => total.month === 3)).toEqual([{ month: 3, kind: 'income_tax', currency: 'EUR', amount: 61_000 }]);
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
});
