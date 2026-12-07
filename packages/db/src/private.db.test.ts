import { privateAccountIds, privateRowOf } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgLedgerRepository } from './ledger-repository.js';
import { bindTransaction } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, seedOrganization, type TestDatabase } from './testing.js';

const actor = { type: 'user' as const, id: 'u1', scopes: new Set<string>() };

describe.skipIf(!databaseTestsEnabled)('private money in PostgreSQL (ADR-0040)', () => {
  let t: TestDatabase;
  let org: string;
  const run = <T>(work: (repo: PgLedgerRepository) => Promise<T>) =>
    t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org, actor);
      return work(new PgLedgerRepository(trx, org));
    });

  beforeAll(async () => {
    t = await createTestDatabase();
    org = await seedOrganization(t.admin);
  });
  afterAll(async () => {
    await t.drop();
  });

  it('reads the private account and its children by entry date, with the purpose and the source of each line', async () => {
    const receiptId = crypto.randomUUID();
    const { ids, rows } = await run(async (repo) => {
      const bank = await repo.createAccount({ key: 'bank', name: 'Bank', kind: 'asset', systemRole: 'bank' });
      const root = await repo.createAccount({ key: 'private', name: 'Privat', kind: 'equity', systemRole: 'private' });
      const child = await repo.createAccount({ key: 'old.9120', name: 'Privatentnahmen', kind: 'equity', parentId: root.id });
      const costs = await repo.createAccount({ key: 'costs', name: 'Kosten', kind: 'expense' });
      const post = async (entryDate: string, description: string, lines: Array<{ accountId: string; amount: number; purpose?: 'income_tax' | 'income_tax_charges' }>, source?: { sourceType: 'receipt'; sourceId: string }) => {
        const draft = await repo.createDraft({
          entryDate,
          description,
          sourceType: source?.sourceType ?? 'manual',
          ...(source !== undefined && { sourceId: source.sourceId }),
          lines: lines.map((line) => ({ ...line, currency: 'EUR' })),
        });
        await repo.postEntry(draft.id);
      };
      await post('2025-12-31', 'Vorjahr', [{ accountId: root.id, amount: 100 }, { accountId: bank.id, amount: -100 }]);
      await post('2026-01-02', 'Entnahme', [{ accountId: root.id, amount: 50_000 }, { accountId: bank.id, amount: -50_000 }]);
      await post('2026-01-03', 'Alte Einlage', [{ accountId: child.id, amount: -20_000 }, { accountId: bank.id, amount: 20_000 }]);
      await post('2026-02-01', 'Finanzamt', [
        { accountId: root.id, amount: 90_000, purpose: 'income_tax' },
        { accountId: root.id, amount: 1_000, purpose: 'income_tax_charges' },
        { accountId: bank.id, amount: -91_000 },
      ]);
      await post('2026-02-10', 'Erstattung', [{ accountId: root.id, amount: -30_000, purpose: 'income_tax' }, { accountId: bank.id, amount: 30_000 }]);
      await post('2026-03-01', 'Beleg privat', [{ accountId: costs.id, amount: 12_000 }, { accountId: root.id, amount: -12_000 }], { sourceType: 'receipt', sourceId: receiptId });
      await post('2026-03-02', 'Nur Kosten', [{ accountId: costs.id, amount: 100 }, { accountId: bank.id, amount: -100 }]);
      await post('2027-01-01', 'Nächstes Jahr', [{ accountId: root.id, amount: 7 }, { accountId: bank.id, amount: -7 }]);
      const ids = privateAccountIds(await repo.listAccounts({ activeOnly: false }));
      return { ids: { root: root.id, child: child.id, found: ids }, rows: (await repo.accountLines(ids, { from: '2026-01-01', to: '2026-12-31' })).map(privateRowOf) };
    });
    expect(ids.found.sort()).toEqual([ids.root, ids.child].sort());
    expect(rows.map((row) => [row.description, row.kind, row.purpose, row.amount])).toEqual([
      ['Entnahme', 'withdrawal', null, 50_000],
      ['Alte Einlage', 'deposit', null, -20_000],
      ['Finanzamt', 'income_tax', 'income_tax', 90_000],
      ['Finanzamt', 'income_tax', 'income_tax_charges', 1_000],
      ['Erstattung', 'income_tax', 'income_tax', -30_000],
      ['Beleg privat', 'paid_receipt', null, -12_000],
    ]);
    expect(rows.at(-1)?.receiptId).toBe(receiptId);
  });
});
