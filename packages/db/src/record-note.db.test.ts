/**
 * The notes on records on PostgreSQL (migration 0122, ADR-0075): on a posted entry in a closed year, the journal search with paging, two writers at once, a discarded
 * draft and tenant isolation. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBankAccountCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'bank:read', 'bank:write', 'files:read', 'import:write']);
type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('notes on records on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  let accountIds: [string, string];

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const attempt = (name: string, input: unknown, org: Org = orgs.main) => executor.execute(name, input, ctx(org));
  const run = async (name: string, input: unknown = {}, org: Org = orgs.main) => {
    const result = await attempt(name, input, org);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const entry = async (description: string, extra: Record<string, unknown> = {}, amount = 10_00, date = '2026-07-10') =>
    (
      await run('journal.draft.create', {
        entryDate: date,
        description,
        lines: [
          { accountId: accountIds[0], amount, currency: 'EUR', ...extra },
          { accountId: accountIds[1], amount: -amount, currency: 'EUR' },
        ],
      })
    )['id'] as string;
  const capture = async (name: string) => (await run('receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(name)), readLater: true }))['receipt'].id as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `notes-${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const accounts = await rows(`SELECT id FROM account WHERE organization_id = $1 ORDER BY key LIMIT 2`, [orgs.main.id]);
    accountIds = [accounts[0]!.id, accounts[1]!.id];
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('changes on a posted entry in a closed year without a guard error and without the text in the audit log', async () => {
    const id = await entry('Altjahr', {}, 10_00, '2024-03-01');
    await run('journal.post', { id });
    await run('fiscal_year.close', { year: 2024, imported: true });
    expect(await run('journal.set_note', { id, note: 'geheim 1', expectedVersion: 0 })).toMatchObject({ noteVersion: 1 });
    expect(await run('journal.set_note', { id, note: null, expectedVersion: 1 })).toEqual({ id, note: null, noteVersion: 2 });
    expect(await run('journal.set_note', { id, note: 'neu', expectedVersion: 2 })).toMatchObject({ noteVersion: 3 });
    expect(await run('journal.get', { id })).toMatchObject({ note: { text: 'neu' }, noteVersion: 3 });
    expect(JSON.stringify(await rows(`SELECT * FROM audit_event WHERE organization_id = $1 AND command = 'journal.set_note'`, [orgs.main.id]))).not.toContain('geheim');
  });

  it('lets only one of two writers at once win, for a first note and for a change', async () => {
    const id = await capture('race');
    for (const version of [0, 1]) {
      const results = await Promise.all([1, 2].map((n) => attempt('receipt.set_note', { id, note: `v${version}-${n}`, expectedVersion: version })));
      expect(results.map((result) => result.status).sort()).toEqual(['executed', 'rejected']);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({ code: 'note_changed' });
    }
    expect(await run('receipt.get', { id })).toMatchObject({ noteVersion: 2 });
  });

  it('searches the journal over description, number, note, receipt note and amount, with paging', async () => {
    const receiptId = await capture('journal-search');
    await run('receipt.set_note', { id: receiptId, note: 'Straßenfest Gerüst', expectedVersion: 0 });
    const ids = [await entry('Zelt', { receiptId }, 48_90), await entry('Bier'), await entry('Zelt Aufbau')];
    await run('journal.set_note', { id: ids[1], note: 'für das STRASSENFEST', expectedVersion: 0 });
    const page = async (input: Record<string, unknown>) => (await run('journal.list', input))['entries'] as Array<Record<string, any>>;
    const found = async (text: string) => (await page({ text })).map((row) => row['id']);
    expect(await found('strassenfest')).toEqual([ids[0], ids[1]]);
    expect(await found('gerust 48,90')).toEqual([ids[0]]);
    expect(await found('zelt aufbau')).toEqual([ids[2]]);
    expect(await found('100%')).toEqual([]);
    for (const sort of [undefined, 'description'] as const) {
      const first = await page({ text: 'strassenfest', limit: 1, sort });
      const second = await page({ text: 'strassenfest', limit: 1, sort, afterId: first[0]!['id'] });
      expect([...first, ...second].map((row) => row['id']).sort()).toEqual([ids[0], ids[1]].sort());
    }
    const all = await page({ text: 'strassenfest' });
    expect(all.map((row) => [row['hasReceiptNote'], row['noteVersion']])).toEqual([[true, 0], [false, 1]]);
    expect((await run('receipt.list', { search: 'gerust' }))['receipts']).toHaveLength(1);
  });

  it('goes with a discarded draft and a discarded statement', async () => {
    const id = await entry('Entwurf');
    await run('journal.set_note', { id, note: 'x', expectedVersion: 0 });
    await run('journal.draft.discard', { id });
    expect(await rows(`SELECT 1 FROM record_note WHERE journal_entry_id = $1`, [id])).toEqual([]);

    const bankAccountId = (await run('bank_account.create', { name: 'Girokonto', iban: null, startDate: '2026-01-01' }))['bankAccount'].id;
    const csv = 'Datum;Betrag;Text\n10.07.2026;-12,00;Kabel\n';
    const uploaded = await run('bank_statement.upload', { fileName: 's.csv', contentBase64: encodeBase64(new TextEncoder().encode(csv)), bankAccountId });
    const statementId = uploaded['statement'].id;
    await run('bank_statement.import', { id: statementId, csvMapping: { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, remittance: [2] } } });
    const [transaction] = (await run('bank_transaction.list', {}))['transactions'];
    await run('bank_transaction.set_note', { id: transaction.id, note: 'Verlängerung', expectedVersion: 0 });
    expect((await run('bank_transaction.list', { text: 'verlanger' }))['transactions']).toMatchObject([{ id: transaction.id, noteVersion: 1 }]);
    await run('bank_statement.discard', { id: statementId });
    expect(await rows(`SELECT 1 FROM record_note WHERE bank_transaction_id = $1`, [transaction.id])).toEqual([]);
  });

  it('keeps organizations apart', async () => {
    const id = await entry('Nur hier');
    await run('journal.set_note', { id, note: 'hier', expectedVersion: 0 });
    expect(await attempt('journal.set_note', { id, note: 'fremd', expectedVersion: 1 }, orgs.other)).toMatchObject({ status: 'rejected', code: 'not_found' });
    await inOrganization(t.app, orgs.other.id, async (client) => {
      expect((await client.query(`SELECT 1 FROM record_note`)).rows).toEqual([]);
      expect((await client.query(`UPDATE record_note SET body = 'fremd'`)).rowCount).toBe(0);
    });
    await expect(
      inOrganization(t.app, orgs.other.id, (client) => client.query(`INSERT INTO record_note (organization_id, journal_entry_id, body, version) VALUES ($1, $2, 'x', 1)`, [orgs.other.id, id]), { type: 'user', id: orgs.other.user }),
    ).rejects.toThrow(/record_note_journal_entry/);
    expect(await rows(`SELECT body FROM record_note WHERE journal_entry_id = $1`, [id])).toEqual([{ body: 'hier' }]);
  });
});
