/**
 * The seam of a bank account and the statement format of an old system on PostgreSQL (migration 0023, ADR-0022 section 5):
 * the commands over the real repositories, the rules of the guards when someone goes around the commands, and the
 * migration on a database that already holds statements.
 */
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerBankAccountCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const IBAN = 'AT611904300234573201';

const oldRow = (id: string, date: string, amount: string | number, check = '77') => ({
  id,
  checkAccount: { id: check, objectName: 'CheckAccount' },
  valueDate: `${date}T00:00:00+01:00`,
  entryDate: `${date}T00:00:00+01:00`,
  amount,
  paymtPurpose: `Zahlung ${id}`,
  payeePayerName: 'Partner',
  status: '100',
});
const oldFile = (rows: ReturnType<typeof oldRow>[]): string => JSON.stringify({ total: rows.length, objects: rows });
const csvFile = (lines: string[]): string => `Datum;Betrag;Text\n${lines.join('\n')}\n`;
const MAPPING = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, remittance: [2] } };

describe.skipIf(!databaseTestsEnabled)('the seam on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let account: string;

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (client: pg.PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const uploadOld = (rows: ReturnType<typeof oldRow>[], checkAccountId = '77', bankAccountId = account) =>
    run('bank_statement.upload', { fileName: 'transactions.json', contentBase64: encodeBase64(enc(oldFile(rows))), bankAccountId, format: 'sevdesk', checkAccountId });
  const importOld = async (rows: ReturnType<typeof oldRow>[], checkAccountId = '77', bankAccountId = account) => {
    const uploaded = await uploadOld(rows, checkAccountId, bankAccountId);
    return run('bank_statement.import', { id: uploaded['statement'].id });
  };
  const importText = async (text: string, extra: Record<string, unknown> = {}, bankAccountId = account) => {
    const uploaded = await run('bank_statement.upload', { fileName: 'bank.csv', contentBase64: encodeBase64(enc(text)), bankAccountId });
    return run('bank_statement.import', { id: uploaded['statement'].id, ...extra });
  };
  const newAccount = async (name: string, iban: string | null, seamDate?: string) =>
    (await run('bank_account.create', { name, iban, startDate: '2025-01-01', ...(seamDate !== undefined && { seamDate }) }))['bankAccount'].id as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'seam', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'seam@example.test', ownerName: 'seam' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    account = await newAccount('Girokonto', IBAN, '2025-02-10');
  });
  afterAll(async () => {
    await t.drop();
  });

  it('creates a bank account with a seam and changes it through bank_account.update', async () => {
    expect((await run('bank_account.list', {}))['bankAccounts'][0]).toMatchObject({ id: account, seamDate: '2025-02-10', startDate: '2025-01-01' });
    const other = await newAccount('Ohne', null);
    expect((await run('bank_account.list', {}))['bankAccounts'].find((a: { id: string }) => a.id === other)).toMatchObject({ seamDate: null });
    expect((await run('bank_account.update', { id: other, seamDate: '2025-05-05' }))['bankAccount']).toMatchObject({ seamDate: '2025-05-05' });
    expect((await run('bank_account.update', { id: other, seamDate: null }))['bankAccount']).toMatchObject({ seamDate: null });
  });

  it('imports the old system up to the seam: counts are stored on the statement, keys are sevdesk:<id>, the first import is idempotent', async () => {
    const out = await importOld([oldRow('1', '2025-01-10', '200.00'), oldRow('2', '2025-01-20', '-62.50'), oldRow('3', '2025-02-10', -10), oldRow('4', '2025-02-11', 7), oldRow('5', '2025-02-12', 1, '78'), oldRow('6', '2025-01-12', 0), oldRow('7', '2025-01-13', '1.005')]);
    expect(out['counts']).toEqual({ added: 3, duplicates: 0, skippedPending: 0, skippedZero: 1, beforeStartDate: 0, skippedBeforeSeam: 0, skippedAfterSeam: 1, coveredByFetch: 0, unreadable: { bad_amount: 1 } });
    expect(out['statement']).toMatchObject({ format: 'sevdesk', sourceAccountRef: '77', entryCount: 5, addedCount: 3, skippedBeforeSeam: 0, skippedAfterSeam: 1, periodFrom: '2025-01-10', periodTo: '2025-02-10', status: 'imported' });
    expect(await rows(`SELECT dedupe_key, bank_reference, booking_date::text AS d, amount::int AS a FROM bank_transaction WHERE bank_account_id = $1 ORDER BY dedupe_key`, [account])).toEqual([
      { dedupe_key: 'sevdesk:1', bank_reference: 'sevdesk:1', d: '2025-01-10', a: 20000 },
      { dedupe_key: 'sevdesk:2', bank_reference: 'sevdesk:2', d: '2025-01-20', a: -6250 },
      { dedupe_key: 'sevdesk:3', bank_reference: 'sevdesk:3', d: '2025-02-10', a: -1000 },
    ]);
    // a newer file: only the new row is added
    const newer = await importOld([oldRow('3', '2025-02-10', -10), oldRow('2', '2025-01-20', '-62.50'), oldRow('1', '2025-01-10', '200.00'), oldRow('9', '2025-02-01', '3.00')]);
    expect(newer['counts']).toMatchObject({ added: 1, duplicates: 3, skippedAfterSeam: 0 });
    expect(await rows(`SELECT count(*)::int AS n FROM bank_transaction WHERE bank_account_id = $1`, [account])).toEqual([{ n: 4 }]);
  });

  it('skips bank file rows on or before the seam, counts them, and still checks the balance over the whole file', async () => {
    const out = await importText(csvFile(['10.02.2025;1,00;Am Nahtdatum', '11.02.2025;-5,00;Danach', '12.02.2025;2,50;Auch danach']), { csvMapping: MAPPING });
    expect(out['counts']).toMatchObject({ added: 2, skippedBeforeSeam: 1, skippedAfterSeam: 0 });
    expect(out['statement']).toMatchObject({ format: 'csv', entryCount: 3, addedCount: 2, skippedBeforeSeam: 1, skippedAfterSeam: 0 });
    expect(await rows(`SELECT booking_date::text AS d FROM bank_transaction WHERE statement_id = $1 ORDER BY booking_date`, [out['statement'].id])).toEqual([{ d: '2025-02-11' }, { d: '2025-02-12' }]);
  });

  it('refuses a seam that would put a stored transaction on the wrong side, and removing it while the old system is there', async () => {
    // sevdesk:3 lies on 2025-02-10
    expect(await refused('bank_account.update', { id: account, seamDate: '2025-02-09' })).toMatchObject({ code: 'seam_in_use' });
    // the CSV rows on 2025-02-11 and later
    expect(await refused('bank_account.update', { id: account, seamDate: '2025-02-11' })).toMatchObject({ code: 'seam_in_use' });
    expect(await refused('bank_account.update', { id: account, seamDate: null })).toMatchObject({ code: 'seam_in_use' });
    expect((await run('bank_account.update', { id: account, seamDate: '2025-02-10', name: 'Girokonto (alt)' }))['bankAccount']).toMatchObject({ seamDate: '2025-02-10', name: 'Girokonto (alt)' });
    expect(await rows(`SELECT seam_date::text AS s FROM bank_account WHERE id = $1`, [account])).toEqual([{ s: '2025-02-10' }]);
  });

  it('refuses a statement of the old system on an account without a seam, and a second reading of a file for another check account', async () => {
    const bare = await newAccount('Ohne Naht', null);
    const uploaded = await uploadOld([oldRow('1', '2025-01-10', '1.00')], '77', bare);
    expect(await refused('bank_statement.import', { id: uploaded['statement'].id })).toMatchObject({ code: 'seam_needed' });
    expect(await refused('bank_statement.upload', { fileName: 'x.json', contentBase64: encodeBase64(enc(oldFile([oldRow('1', '2025-01-10', '1.00')]))), bankAccountId: bare, format: 'sevdesk', checkAccountId: '78' })).toMatchObject({ code: 'file_not_supported' });
    // once discarded, the statement no longer needs the seam; the same bytes are read again for another check account
    expect((await run('bank_account.update', { id: bare, seamDate: '2025-01-31' }))['bankAccount']).toMatchObject({ seamDate: '2025-01-31' });
    expect(await refused('bank_account.update', { id: bare, seamDate: null })).toMatchObject({ code: 'seam_in_use' });
    await run('bank_statement.discard', { id: uploaded['statement'].id });
    expect((await run('bank_account.update', { id: bare, seamDate: null }))['bankAccount']).toMatchObject({ seamDate: null });
  });

  it('a JSON file is refused for a bank file; the stored file is not served inline', async () => {
    expect(await refused('bank_statement.upload', { fileName: 'x.json', contentBase64: encodeBase64(enc(oldFile([oldRow('1', '2025-01-10', '1.00')]))), bankAccountId: account })).toMatchObject({ code: 'unsupported_file_type' });
    expect(await rows(`SELECT DISTINCT mime_type FROM file ORDER BY 1`)).toEqual([{ mime_type: 'application/json' }, { mime_type: 'text/csv' }]);
  });

  describe('the guards, when the commands are bypassed', () => {
    const insertStatement = async (client: pg.PoolClient, bankAccountId: string, format: string, ref: string | null) => {
      const file = await client.query(
        `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
         SELECT $1, h, 10, 'text/csv', 'a.csv', substr(h, 1, 2) || '/' || h, 'upload', '2040-01-01' FROM (SELECT md5(random()::text) || md5(random()::text) AS h) x RETURNING id`,
        [org.id],
      );
      const result = await client.query(
        `INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format, source_account_ref) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [org.id, bankAccountId, file.rows[0].id, format, ref],
      );
      return result.rows[0].id as string;
    };
    const markImported = (client: pg.PoolClient, id: string, counters = '0, 0, 0, 0, 0, 0') =>
      client.query(
        `UPDATE bank_statement SET status = 'imported', entry_count = split_part($2, ',', 1)::int, added_count = split_part($2, ',', 2)::int, duplicate_count = split_part($2, ',', 3)::int,
           skipped_pending = split_part($2, ',', 4)::int, skipped_before_seam = split_part($2, ',', 5)::int, skipped_after_seam = split_part($2, ',', 6)::int WHERE id = $1`,
        [id, counters.replace(/ /g, '')],
      );
    const insertTransaction = (client: pg.PoolClient, bankAccountId: string, statementId: string, key: string, date: string) =>
      client.query(
        `INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, $4, $5, 100, 'EUR')`,
        [org.id, bankAccountId, statementId, key, date],
      );

    it('refuses a transaction of the old system after the seam or without one, and of a bank file on or before it', async () => {
      const sealed = await newAccount('Gesperrt', null, '2025-03-01');
      const unsealed = await newAccount('Ungesperrt', null);
      await asApp(async (client) => {
        const old = await insertStatement(client, sealed, 'sevdesk', '77');
        await markImported(client, old);
        const file = await insertStatement(client, sealed, 'csv', null);
        await markImported(client, file);
        await client.query('SAVEPOINT a');
        await expect(insertTransaction(client, sealed, old, 'sevdesk:1', '2025-03-02')).rejects.toThrow(/marie:bank_transaction_seam/);
        await client.query('ROLLBACK TO a');
        await insertTransaction(client, sealed, old, 'sevdesk:1', '2025-03-01');
        await expect(insertTransaction(client, sealed, file, 'f1', '2025-03-01')).rejects.toThrow(/marie:bank_transaction_seam/);
        await client.query('ROLLBACK TO a');
        await insertTransaction(client, sealed, file, 'f1', '2025-03-02');
        // a bank account without a seam takes no transaction of the old system
        const oldBare = await insertStatement(client, unsealed, 'sevdesk', '77');
        await markImported(client, oldBare);
        await client.query('SAVEPOINT b');
        await expect(insertTransaction(client, unsealed, oldBare, 'sevdesk:1', '2020-01-01')).rejects.toThrow(/marie:bank_transaction_seam/);
        await client.query('ROLLBACK TO b');
        const fileBare = await insertStatement(client, unsealed, 'csv', null);
        await markImported(client, fileBare);
        await insertTransaction(client, unsealed, fileBare, 'f1', '2020-01-01');
      });
    });

    it('refuses to move or remove the seam under stored transactions, but not under those of a discarded statement', async () => {
      const id = await newAccount('Beweglich', null, '2025-06-30');
      await asApp(async (client) => {
        const old = await insertStatement(client, id, 'sevdesk', '77');
        await markImported(client, old);
        await insertTransaction(client, id, old, 'sevdesk:1', '2025-06-15');
        const file = await insertStatement(client, id, 'csv', null);
        await markImported(client, file);
        await insertTransaction(client, id, file, 'f1', '2025-07-15');
        const set = async (seam: string | null) => client.query(`UPDATE bank_account SET seam_date = $2 WHERE id = $1`, [id, seam]);
        await client.query('SAVEPOINT s');
        await expect(set('2025-06-14')).rejects.toThrow(/marie:seam_in_use/);
        await client.query('ROLLBACK TO s');
        await expect(set('2025-07-15')).rejects.toThrow(/marie:seam_in_use/);
        await client.query('ROLLBACK TO s');
        await expect(set(null)).rejects.toThrow(/marie:seam_in_use/);
        await client.query('ROLLBACK TO s');
        await set('2025-07-14');
        // the old system's statement goes: its rows go with it, and the seam may move under the bank file only
        await client.query(`UPDATE bank_statement SET status = 'discarded' WHERE id = $1`, [old]);
        await client.query(`DELETE FROM bank_transaction WHERE statement_id = $1`, [old]);
        await set(null);
      });
    });

    it('keeps the format and the check account together, and the counters complete', async () => {
      const id = await newAccount('Regeln', null, '2025-12-31');
      await asApp(async (client) => {
        await client.query('SAVEPOINT r');
        await expect(insertStatement(client, id, 'sevdesk', null)).rejects.toThrow(/bank_statement_source_ref/);
        await client.query('ROLLBACK TO r');
        await expect(insertStatement(client, id, 'csv', '77')).rejects.toThrow(/bank_statement_source_ref/);
        await client.query('ROLLBACK TO r');
        await expect(insertStatement(client, id, 'sevdesk', 'a b')).rejects.toThrow(/source_account_ref/);
        await client.query('ROLLBACK TO r');
        const old = await insertStatement(client, id, 'sevdesk', '77');
        await client.query('SAVEPOINT r2');
        await expect(markImported(client, old, '1, 1, 0, 0, 1, 0')).rejects.toThrow(/bank_statement_seam_side/);
        await client.query('ROLLBACK TO r2');
        await expect(client.query(`UPDATE bank_statement SET status = 'imported', entry_count = 0, added_count = 0, duplicate_count = 0, skipped_pending = 0 WHERE id = $1`, [old])).rejects.toThrow(/bank_statement_counts/);
        await client.query('ROLLBACK TO r2');
        await markImported(client, old, '3, 1, 0, 0, 0, 2');
        await expect(client.query(`UPDATE bank_statement SET source_account_ref = '78' WHERE id = $1`, [old])).rejects.toThrow();
      });
    });
  });
});

describe.skipIf(!databaseTestsEnabled)('migration 0023 on a database with data in place', () => {
  let t: TestDatabase;
  let directory: string;

  beforeAll(async () => {
    t = await createTestDatabase({ migrations: false });
    directory = await mkdtemp(join(tmpdir(), 'marie-migrations-0022-'));
    for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file.endsWith('.sql') && file < '0023')) await copyFile(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
    await t.drop();
  });

  it('keeps what is stored, backfills the new counters of imported statements with 0 and leaves uploaded ones without counts', async () => {
    expect((await migrate({ connectionString: t.ownerUrl, directory })).applied.at(-1)).toBe('0022_import_closed_through.sql');
    const org = await t.admin.query<{ id: string }>(`INSERT INTO organization (name, country, base_currency) VALUES ('M', 'AT', 'EUR') RETURNING id`);
    const orgId = (org.rows[0] as { id: string }).id;
    const admin = await t.admin.connect();
    try {
      await admin.query(`SELECT set_config('app.actor_type', 'user', false), set_config('app.actor_id', 'm', false)`);
      const ledger = (await admin.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'bank', 'Bank', 'asset') RETURNING id`, [orgId])).rows[0].id;
      const bank = (await admin.query(`INSERT INTO bank_account (organization_id, name, currency, ledger_account_id, start_date) VALUES ($1, 'Giro', 'EUR', $2, '2025-01-01') RETURNING id`, [orgId, ledger])).rows[0].id;
      const file = async (n: number) =>
        (
          await admin.query(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
             VALUES ($1, repeat($2, 64), 10, 'text/csv', 'a.csv', substr(repeat($2, 64), 1, 2) || '/' || repeat($2, 64), 'upload', '2040-01-01') RETURNING id`,
            [orgId, String(n)],
          )
        ).rows[0].id as string;
      const statement = async (n: number) => (await admin.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format) VALUES ($1, $2, $3, 'csv') RETURNING id`, [orgId, bank, await file(n)])).rows[0].id as string;
      const imported = await statement(1);
      await admin.query(`UPDATE bank_statement SET status = 'imported', entry_count = 2, added_count = 2, duplicate_count = 0, skipped_pending = 1, warnings = '[]' WHERE id = $1`, [imported]);
      await admin.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, 'k1', '2025-01-05', 500, 'EUR')`, [orgId, bank, imported]);
      const uploaded = await statement(2);
      const discarded = await statement(3);
      await admin.query(`UPDATE bank_statement SET status = 'discarded' WHERE id = $1`, [discarded]);
      const importedThenDiscarded = await statement(4);
      await admin.query(`UPDATE bank_statement SET status = 'imported', entry_count = 1, added_count = 1, duplicate_count = 0, skipped_pending = 0 WHERE id = $1`, [importedThenDiscarded]);
      await admin.query(`UPDATE bank_statement SET status = 'discarded' WHERE id = $1`, [importedThenDiscarded]);

      expect((await migrate({ connectionString: t.ownerUrl })).applied.slice(0, 1)).toEqual(['0023_bank_seam.sql']);

      const after = (await t.admin.query(`SELECT id, status, format, source_account_ref, entry_count, skipped_pending, skipped_before_seam, skipped_after_seam FROM bank_statement ORDER BY created_at, id`)).rows;
      const byId = Object.fromEntries(after.map((row) => [row.id, row]));
      expect(byId[imported]).toMatchObject({ status: 'imported', format: 'csv', source_account_ref: null, entry_count: 2, skipped_pending: 1, skipped_before_seam: 0, skipped_after_seam: 0 });
      expect(byId[uploaded]).toMatchObject({ status: 'uploaded', entry_count: null, skipped_before_seam: null, skipped_after_seam: null });
      expect(byId[discarded]).toMatchObject({ status: 'discarded', entry_count: null, skipped_before_seam: null });
      expect(byId[importedThenDiscarded]).toMatchObject({ status: 'discarded', entry_count: 1, skipped_before_seam: 0, skipped_after_seam: 0 });
      expect((await t.admin.query(`SELECT seam_date, start_date::text AS s FROM bank_account`)).rows).toEqual([{ seam_date: null, s: '2025-01-01' }]);
      expect((await t.admin.query(`SELECT count(*)::int AS n FROM bank_transaction`)).rows).toEqual([{ n: 1 }]);

      // the guards of 0018 still hold after they were replaced: an imported statement does not change, a transaction does not either
      await expect(admin.query(`UPDATE bank_statement SET skipped_before_seam = 5 WHERE id = $1`, [imported])).rejects.toThrow(/bank_statement_immutable/);
      await expect(admin.query(`UPDATE bank_transaction SET amount = 1`)).rejects.toThrow(/bank_transaction_immutable/);
      await expect(admin.query(`DELETE FROM bank_statement WHERE id = $1`, [imported])).rejects.toThrow(/bank_statement_kept/);
      // and the new rules work on the migrated data: a bank file's transaction on or before a seam is refused
      await admin.query(`UPDATE bank_account SET seam_date = '2025-01-04' WHERE id = $1`, [bank]);
      await expect(admin.query(`UPDATE bank_account SET seam_date = '2025-01-05' WHERE id = $1`, [bank])).rejects.toThrow(/marie:seam_in_use/);
    } finally {
      admin.release();
    }
  });
});
