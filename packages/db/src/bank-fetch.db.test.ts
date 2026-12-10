/**
 * The fetch of bank transactions on PostgreSQL (migration 0049, ADR-0032): the statement format `fetched`, the entry reference of a
 * transaction, what the connection records of a fetch, and a whole fetch through the real repositories (stored entries, rotation of the
 * connection data, a failing store that still commits the data, the days the files leave to the fetch, the discard rule).
 */
import { registerBankConnectionCommands, registerBankFetchCommands, registerBankFetchKeyCommands, registerBankStatementCommands, type BankConnection, type BankConnectionCommandOptions, type BalanceOutcome, type FetchOutcome, type FetchedEntry, type ParsedEntry } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerBankAccountCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'bank_connections:write', 'files:read', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const IBAN = 'AT611904300234573201';
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Stands in for the secret box: a value with its layout (0x01, key id, nonce, ciphertext, tag), the text readable in the middle. */
const seal = (text: string): Buffer => Buffer.concat([Buffer.of(1), Buffer.alloc(4, 7), Buffer.alloc(12, 9), Buffer.from(text, 'utf8'), Buffer.alloc(16, 5)]);
const open = (sealed: Uint8Array): string => Buffer.from(sealed).subarray(17, sealed.length - 16).toString('utf8');

const entry = (bookingDate: string, amount: number, remittance: string): ParsedEntry => ({
  bookingDate,
  valueDate: bookingDate,
  amount,
  currency: 'EUR',
  counterpartyName: 'Muster GmbH',
  counterpartyIban: 'DE89370400440532013000',
  remittance,
  endToEndId: null,
  bankReference: null,
  details: [],
});
const fe = (reference: string | null, bookingDate: string, amount: number, remittance = 'Rechnung'): FetchedEntry => ({ entry: entry(bookingDate, amount, remittance), entryReference: reference });
const delivered = (entries: FetchedEntry[], connectionData: string, pending = 0): FetchOutcome => ({ kind: 'fetched', entries, pending, raw: enc(JSON.stringify({ n: entries.length, connectionData, at: Math.random() })), connectionData });

const ntry = (ref: string, date: string, amount: string): string =>
  `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Kunde</Nm></Dbtr><DbtrAcct><Id><IBAN>XX11FAKE11111111</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>Datei</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
const camt = (closing: string, entries: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-12-01T00:00:00</CreDtTm></GrpHdr>` +
  `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-10-01T00:00:00</FrDtTm><ToDtTm>2026-11-30T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
  `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-10-01</Dt></Dt></Bal>` +
  `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${closing}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-11-30</Dt></Dt></Bal>${entries.join('')}</Stmt></BkToCstmrStmt></Document>`;

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the bank fetch on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let bankAccountId: string;
  let connectionId: string;
  const fetches: FetchOutcome[] = [];
  const balances: BalanceOutcome[] = [];
  const asked: Array<{ from: string; connectionData: string }> = [];

  const provider: BankConnection = {
    searchBanks: async () => [],
    startConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
    continueConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
    fetchTransactions: async (input) => {
      asked.push({ from: input.from, connectionData: input.connectionData });
      const next = fetches.shift();
      if (next === undefined) throw new Error('no answer queued');
      return next;
    },
    fetchBalance: async () => balances.shift() ?? { kind: 'failed', reason: 'provider_error', message: null, connectionData: null },
  };
  const options: BankConnectionCommandOptions = {
    provider: 'yaxi',
    connectionFor: () => provider,
    keySealer: { seal: (secret) => seal(secret), open: () => 'c2VjcmV0LWtleQ==' },
    environment: 'integration',
    sealer: { seal: (data) => seal(data), open: (sealed) => open(sealed) },
    external: { run: (call) => call() },
    origin: () => 'https://marie.example',
  };

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-05T09:00:00Z') });
  const exec = (name: string, input: unknown) => executor.execute(name, input, ctx());
  const run = async (name: string, input: unknown) => {
    const result = await exec(name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const fetchNow = () => run('bank_connection.fetch', { bankAccountId });
  const storedData = async (): Promise<string> => open((await rows(`SELECT connection_sealed FROM bank_connection WHERE id = $1`, [connectionId]))[0].connection_sealed as Buffer);
  const transactions = async () => (await run('bank_transaction.list', { order: 'oldest', limit: 200 }))['transactions'] as Array<Record<string, any>>;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    registerBankConnectionCommands(registry, options);
    registerBankFetchCommands(registry, countries, options);
    registerBankFetchKeyCommands(registry, options);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    bankAccountId = (await run('bank_account.create', { name: 'Girokonto', iban: IBAN, startDate: '2026-01-01' }))['bankAccount'].id;
    await run('bank_fetch_key.set', { keyId: 'key-1', secret: 'c2VjcmV0LWtleQ==' });
    connectionId = (
      await asApp((client) =>
        client.query(
          `INSERT INTO bank_connection (organization_id, bank_account_id, provider, provider_bank_id, bank_name, iban, currency, connection_sealed, status, fetched_from, consent_until)
           VALUES ($1, $2, 'yaxi', 'bank-1', 'Bank', $3, 'EUR', $4, 'active', '2026-11-01', '2027-06-02') RETURNING id`,
          [org.id, bankAccountId, IBAN, seal('data-0')],
        ),
      )
    ).rows[0].id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the schema', () => {
    it('takes the statement format fetched, without balances', async () => {
      const fileId = (
        await asApp((client) =>
          client.query(`INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until) VALUES ($1, $2, 1, 'application/json', 'x.json', $3, 'upload', '2036-12-31') RETURNING id`, [org.id, 'b'.repeat(64), `bb/${'b'.repeat(64)}`]),
        )
      ).rows[0].id as string;
      await expect(
        asApp((client) => client.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format, opening_balance) VALUES ($1, $2, $3, 'fetched', 5)`, [org.id, bankAccountId, fileId])),
      ).rejects.toThrow(/bank_statement_fetched_no_balances/);
      await asApp((client) => client.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format) VALUES ($1, $2, $3, 'fetched')`, [org.id, bankAccountId, fileId]));
      await expect(
        asApp((client) => client.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format) VALUES ($1, $2, $3, 'unknown')`, [org.id, bankAccountId, fileId])),
      ).rejects.toThrow(/bank_statement_format_check/);
      await asApp((client) => client.query(`UPDATE bank_statement SET status = 'discarded' WHERE file_id = $1`, [fileId]));
    });

    it('holds the last fetch on the connection as a pair and a code', async () => {
      await expect(asApp((client) => client.query(`UPDATE bank_connection SET last_fetch_at = now() WHERE id = $1`, [connectionId]))).rejects.toThrow(/bank_connection_fetch_state/);
      await expect(asApp((client) => client.query(`UPDATE bank_connection SET last_fetch_at = now(), last_fetch_result = 'Not A Code' WHERE id = $1`, [connectionId]))).rejects.toThrow(/last_fetch_result_check/);
    });
  });

  describe('a fetch through the real repositories', () => {
    it('stores the entries as transactions of a fetched statement with their reference, and records the fetch on the connection', async () => {
      fetches.push(delivered([fe('ref-1', '2026-11-03', -1000, 'Miete'), fe('ref-2', '2026-11-20', 25000, 'Zahlung RE-1'), fe(null, '2026-11-21', -300, 'Kaffee, Büro')], 'data-1', 1));
      balances.push({ kind: 'balance', booked: 23700, currency: 'EUR', connectionData: 'data-2' });
      const out = await fetchNow();
      expect(out).toMatchObject({ status: 'fetched', counts: { new: 3, known: 0, pending: 1, beforeFirstDay: 0 }, balance: { status: 'not_compared', note: 'no_earlier_statement' } });
      expect(asked[0]).toEqual({ from: '2026-11-01', connectionData: 'data-0' });
      expect(await storedData()).toBe('data-2');
      const [statement] = await rows(`SELECT format, status, period_from::text AS period_from, period_to::text AS period_to, opening_balance, closing_balance, entry_count, added_count FROM bank_statement WHERE format = 'fetched' AND status = 'imported'`);
      expect(statement).toMatchObject({ format: 'fetched', status: 'imported', period_from: '2026-11-03', period_to: '2026-11-21', opening_balance: null, closing_balance: null, entry_count: 3, added_count: 3 });
      const stored = await rows(`SELECT booking_date::text AS booking_date, entry_reference, length(dedupe_key) AS key_length FROM bank_transaction ORDER BY booking_date`);
      expect(stored).toEqual([
        { booking_date: '2026-11-03', entry_reference: 'ref-1', key_length: 64 },
        { booking_date: '2026-11-20', entry_reference: 'ref-2', key_length: 64 },
        { booking_date: '2026-11-21', entry_reference: null, key_length: 64 },
      ]);
      expect((await transactions()).map((x) => [x['remittance'], x['state']])).toEqual([['Miete', 'open'], ['Zahlung RE-1', 'open'], ['Kaffee, Büro', 'open']]);
      const file = (await rows(`SELECT f.mime_type, f.original_name FROM file f JOIN bank_statement s ON s.file_id = f.id WHERE s.format = 'fetched' AND s.status = 'imported'`))[0];
      expect(file.mime_type).toBe('application/json');
      expect(file.original_name).toMatch(/^fetch-.*\.json$/u);
      const connection = (await rows(`SELECT last_fetch_result, last_fetch_at IS NOT NULL AS has_time, last_booking_date::text AS last_booking_date, status FROM bank_connection WHERE id = $1`, [connectionId]))[0];
      expect(connection).toEqual({ last_fetch_result: 'fetched', has_time: true, last_booking_date: '2026-11-21', status: 'active' });
      expect((await run('bank_connection.list', {}))['accounts'][0]['connection']).toMatchObject({ lastFetchResult: 'fetched', lastBookingDate: '2026-11-21' });
    });

    it('keeps an entry reference unchangeable', async () => {
      await expect(asApp((client) => client.query(`UPDATE bank_transaction SET entry_reference = 'x' WHERE entry_reference = 'ref-1'`))).rejects.toThrow(/bank_transaction_immutable/);
    });

    it('asks again with the data the last answer returned and counts the overlap as known', async () => {
      fetches.push(delivered([fe('ref-2', '2026-11-20', 25000, 'Zahlung RE-1'), fe(null, '2026-11-21', -300, 'kaffee büro'), fe('ref-3', '2026-11-25', -50, 'Porto')], 'data-3'));
      balances.push({ kind: 'balance', booked: null, currency: 'EUR', connectionData: 'data-3' });
      const out = await fetchNow();
      expect(asked[1]).toEqual({ from: '2026-11-16', connectionData: 'data-2' });
      expect(out).toMatchObject({ status: 'fetched', counts: { new: 1, known: 2 } });
      expect(await storedData()).toBe('data-3');
    });

    it('commits the new connection data when storing fails, and does not advance the newest booking date', async () => {
      // a reference longer than the column allows: the insert fails inside the savepoint
      fetches.push(delivered([fe('x'.repeat(600), '2026-11-28', -10, 'Zu lang')], 'data-4'));
      balances.push({ kind: 'balance', booked: null, currency: 'EUR', connectionData: 'data-5' });
      const out = await fetchNow();
      expect(out).toMatchObject({ status: 'failed', failure: { reason: 'store_failed' } });
      expect(await storedData()).toBe('data-5');
      const connection = (await rows(`SELECT last_fetch_result, last_booking_date::text AS last_booking_date FROM bank_connection WHERE id = $1`, [connectionId]))[0];
      expect(connection).toEqual({ last_fetch_result: 'store_failed', last_booking_date: '2026-11-25' });
      expect(await rows(`SELECT 1 FROM bank_statement WHERE format = 'fetched' AND status <> 'discarded' AND period_from = '2026-11-28'`)).toHaveLength(0);
    });

    it('refuses to discard a fetched statement once a later fetch stored one, and takes the newest booking date back', async () => {
      const [older, newer] = (await rows(`SELECT id FROM bank_statement WHERE format = 'fetched' AND status = 'imported' ORDER BY id`)).map((row) => row.id as string);
      expect(await exec('bank_statement.discard', { id: older })).toMatchObject({ status: 'rejected', code: 'bank_statement_fetch_followed' });
      await run('bank_statement.discard', { id: newer });
      expect((await rows(`SELECT last_booking_date::text AS d FROM bank_connection WHERE id = $1`, [connectionId]))[0].d).toBe('2026-11-24');
    });
    it('commits the failure and the data of a failed fetch, and sets needs_person', async () => {
      fetches.push({ kind: 'failed', reason: 'needs_person', message: null, connectionData: 'data-6' });
      expect(await fetchNow()).toMatchObject({ status: 'failed', failure: { reason: 'needs_person' } });
      expect(await storedData()).toBe('data-6');
      expect((await rows(`SELECT status, last_fetch_result FROM bank_connection WHERE id = $1`, [connectionId]))[0]).toEqual({ status: 'needs_person', last_fetch_result: 'needs_person' });
      expect(await exec('bank_connection.fetch', { bankAccountId })).toMatchObject({ status: 'rejected', code: 'bank_connection_needs_person' });
    });

  });

  describe('a statement file next to the fetch', () => {
    it('stores only the days before the first day of the connection, counts the others as covered and keeps the guard of the seam intact', async () => {
      const text = camt('3.00', [ntry('F-1', '2026-10-10', '1.00'), ntry('F-2', '2026-10-31', '1.00'), ntry('F-3', '2026-11-15', '1.00')]);
      const uploaded = await run('bank_statement.upload', { fileName: 'oktober.xml', contentBase64: encodeBase64(enc(text)), bankAccountId });
      expect(uploaded['preview']['statements'][0]['coveredByFetch']).toBe(1);
      const out = await run('bank_statement.import', { id: uploaded['statement'].id });
      expect(out['counts']).toMatchObject({ added: 2, coveredByFetch: 1 });
      expect(out['statement']['warnings']).toEqual([expect.objectContaining({ code: 'covered_by_fetch' })]);
      expect((await rows(`SELECT booking_date::text AS d FROM bank_transaction WHERE bank_reference LIKE 'F-%' ORDER BY d`)).map((row) => row.d)).toEqual(['2026-10-10', '2026-10-31']);
    });
  });
});
