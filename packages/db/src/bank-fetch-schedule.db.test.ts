/**
 * The schedule of the bank fetch and the renewal of a connection on PostgreSQL (migration 0050, ADR-0032 section 5): the list of active
 * connections across organizations through the narrow function (nothing secret, nothing leaks otherwise), a renewal that replaces the
 * sealed data and the end of the consent in place, and a fetch by the system actor.
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { BANK_CONNECTION_STORE, registerBankConnectionCommands, registerBankFetchCommands, registerBankFetchKeyCommands, type BankConnection, type BankConnectionCommandOptions, type ConnectStep } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerBankAccountCommands, registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { listBankFetchSchedule } from './bank-connection-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const KEY = randomBytes(32);

/** Stands in for the secret box of the server: a value with its layout (0x01, key id, nonce, ciphertext, tag). */
function seal(plaintext: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.of(1), randomBytes(4), nonce, body, cipher.getAuthTag()]);
}

type Org = { id: string; user: string };
const IBANS = { main: 'AT611904300234573201', other: 'DE89370400440532013000' } as const;

describe.skipIf(!databaseTestsEnabled)('the bank fetch schedule and renewal on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let steps: ConnectStep[] = [];
  const presence: boolean[] = [];
  const orgs = {} as Record<'main' | 'other', Org>;
  const accounts = {} as Record<'main' | 'other', string>;

  const connection: BankConnection = {
    searchBanks: async () => [],
    startConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    continueConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    fetchTransactions: async (input) => {
      presence.push(input.userPresent);
      return { kind: 'fetched', entries: [], pending: 0, raw: new Uint8Array(), connectionData: input.connectionData };
    },
    fetchBalance: async () => ({ kind: 'failed', reason: 'provider_error', message: null, connectionData: null }),
  };
  const bankAccounts = (key: 'main' | 'other') => [{ iban: IBANS[key].replace(/(.{4})/gu, '$1 ').trim(), currency: 'EUR', name: null, ownerName: null, bic: null }];
  const redirect: ConnectStep = { kind: 'redirect', flow: 'flow-1', url: 'https://bank.example/login' };

  const ctx = (org: Org, actor?: Actor, now = '2026-12-04T09:00:00Z'): CommandContext => ({ actor: actor ?? { type: 'user', id: org.user, scopes: SCOPES }, channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (org: Org, name: string, input: unknown, actor?: Actor, now?: string) => {
    const result = await executor.execute(name, input, ctx(org, actor, now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const connect = async (key: 'main' | 'other') => {
    steps = [redirect, { kind: 'connected', accounts: bankAccounts(key), connectionData: `data-${key}` }];
    await run(orgs[key], 'bank_connection.start', { bankAccountId: accounts[key], bankId: 'bank-1', fetchedFrom: '2026-12-05' });
    return run(orgs[key], 'bank_connection.continue', { bankAccountId: accounts[key] });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const options: BankConnectionCommandOptions = {
      provider: 'yaxi',
      connectionFor: () => connection,
      keySealer: { seal: (secret) => seal(secret), open: () => 'c2VjcmV0LWtleQ==' },
      environment: 'integration',
      sealer: { seal: (data) => seal(data), open: () => 'data' },
      external: { run: (call) => call() },
      origin: () => 'https://marie.example',
    };
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerBankAccountCommands(registry);
    registerBankConnectionCommands(registry, options);
    registerBankFetchCommands(registry, countries, options);
    registerBankFetchKeyCommands(registry, options);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
      await t.admin.query(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'bank', 'Bank', 'asset', 'bank')`, [created.organizationId]);
      accounts[key] = (await run(orgs[key], 'bank_account.create', { name: 'Girokonto', iban: IBANS[key], startDate: '2026-01-01' }))['bankAccount'].id as string;
      await run(orgs[key], 'bank_fetch_key.set', { keyId: 'key-1', secret: 'c2VjcmV0LWtleQ==' });
      await connect(key);
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('lists the active connections of every organization through the function, and nothing secret', async () => {
    const list = await listBankFetchSchedule(t.db);
    expect(list.map((entry) => [entry.organizationId, entry.bankAccountId]).sort()).toEqual(
      [
        [orgs.main.id, accounts.main],
        [orgs.other.id, accounts.other],
      ].sort(),
    );
    expect(list[0]).toEqual({ organizationId: expect.any(String), bankAccountId: expect.any(String), fetchedFrom: '2026-12-05', lastFetchAt: null, lastFetchResult: null });
    // exactly these columns, as the application role gets them
    const [raw] = (await t.app.query(`SELECT * FROM bank_connection_schedule()`)).rows;
    expect(Object.keys(raw).sort()).toEqual(['bank_account_id', 'fetched_from', 'last_fetch_at', 'last_fetch_result', 'organization_id']);
  });

  it('leaves out the connections of an organization without a key, and takes them back when the key is entered again', async () => {
    await run(orgs.other, 'bank_fetch_key.remove', {});
    expect((await listBankFetchSchedule(t.db)).map((entry) => entry.bankAccountId)).toEqual([accounts.main]);
    await run(orgs.other, 'bank_fetch_key.set', { keyId: 'key-2', secret: 'c2VjcmV0LWtleQ==' });
    expect((await listBankFetchSchedule(t.db)).map((entry) => entry.bankAccountId).sort()).toEqual([accounts.main, accounts.other].sort());
  });

  it('leaks nothing else: without an organization the table is empty for the application role, and the function is the only way', async () => {
    expect((await t.app.query(`SELECT count(*)::int AS n FROM bank_connection`)).rows[0]).toEqual({ n: 0 });
    expect(await asApp(orgs.other, async (client) => (await client.query(`SELECT bank_account_id FROM bank_connection`)).rows)).toEqual([{ bank_account_id: accounts.other }]);
    const acl = await rows(`SELECT proacl::text[] AS acl, prosecdef FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'bank_connection_schedule'`);
    expect(acl).toHaveLength(1);
    expect(acl[0].prosecdef).toBe(true);
    expect((acl[0].acl as string[]).some((entry) => entry.startsWith('marie_app='))).toBe(true);
    expect((acl[0].acl as string[]).some((entry) => entry.startsWith('='))).toBe(false);
  });

  it('leaves out a connection that asks for the person and one that is ended', async () => {
    await asApp(orgs.other, (client) => client.query(`UPDATE bank_connection SET status = 'needs_person', last_fetch_at = now(), last_fetch_result = 'needs_person' WHERE bank_account_id = $1`, [accounts.other]));
    expect((await listBankFetchSchedule(t.db)).map((entry) => entry.bankAccountId)).toEqual([accounts.main]);
    await run(orgs.main, 'bank_connection.end', { bankAccountId: accounts.main, lastDay: '2026-12-31' });
    expect(await listBankFetchSchedule(t.db)).toEqual([]);
  });

  it('renews a connection that asks for the person: new sealed data, active, a new end of the consent, the first day unchanged', async () => {
    const before = (await rows(`SELECT connection_sealed, fetched_from::text AS fetched_from, id FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0];
    steps = [redirect, { kind: 'connected', accounts: bankAccounts('other'), connectionData: 'renewed-data' }];
    expect(await run(orgs.other, 'bank_connection.renew', { bankAccountId: accounts.other }, undefined, '2027-01-10T08:00:00Z')).toMatchObject({ status: 'redirect' });
    const done = await run(orgs.other, 'bank_connection.continue', { bankAccountId: accounts.other }, undefined, '2027-01-10T08:05:00Z');
    expect(done).toMatchObject({ status: 'connected', renewed: true, connection: { status: 'active', consentUntil: '2027-07-09', fetchedFrom: '2026-12-05', lastFetchResult: 'renewed' } });
    const after = (await rows(`SELECT connection_sealed, fetched_from::text AS fetched_from, id, status, last_fetch_result FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0];
    expect(after.id).toBe(before.id);
    expect(after.fetched_from).toBe(before.fetched_from);
    expect((after.connection_sealed as Buffer).equals(before.connection_sealed as Buffer)).toBe(false);
    expect(after).toMatchObject({ status: 'active', last_fetch_result: 'renewed' });
    // it is on the schedule again, due at once
    expect(await listBankFetchSchedule(t.db)).toEqual([{ organizationId: orgs.other.id, bankAccountId: accounts.other, fetchedFrom: '2026-12-05', lastFetchAt: expect.any(String), lastFetchResult: 'renewed' }]);
    // the audit log holds no connection data
    for (const event of await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'bank_connection.renew'`, [orgs.other.id])) {
      expect(event.entry).not.toContain('renewed-data');
      expect(event.entry).not.toContain('bank.example/login');
    }
  });

  it('changes nothing when the bank does not report the account of the connection', async () => {
    const before = (await rows(`SELECT connection_sealed, consent_until::text AS consent_until FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0];
    steps = [redirect, { kind: 'connected', accounts: bankAccounts('main'), connectionData: 'other-data' }];
    await run(orgs.other, 'bank_connection.renew', { bankAccountId: accounts.other });
    expect(await run(orgs.other, 'bank_connection.continue', { bankAccountId: accounts.other })).toMatchObject({ status: 'failed', failure: { reason: 'account_not_found' } });
    const after = (await rows(`SELECT connection_sealed, consent_until::text AS consent_until FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0];
    expect((after.connection_sealed as Buffer).equals(before.connection_sealed as Buffer)).toBe(true);
    expect(after.consent_until).toBe(before.consent_until);
  });

  it('replaces shared connection data only where it is still the expected one', async () => {
    const sealed = async (): Promise<Buffer> => (await rows(`SELECT connection_sealed FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0].connection_sealed;
    const before = await sealed();
    const id = (await rows(`SELECT id FROM bank_connection WHERE bank_account_id = $1`, [accounts.other]))[0].id as string;
    const next = Buffer.from(before);
    next[next.length - 1] = (next[next.length - 1] as number) ^ 1;
    const replace = (expected: Uint8Array, value: Uint8Array) =>
      new PgUnitOfWork(t.db, []).run(ctx(orgs.other), ({ tx }) => tx.get(BANK_CONNECTION_STORE).replaceData(id, expected, value));
    await replace(next, next);
    expect((await sealed()).equals(before)).toBe(true);
    await replace(before, next);
    expect((await sealed()).equals(next)).toBe(true);
    await replace(next, before);
  });

  it('records a fetch by the system actor as such, and tells the provider no person is present', async () => {
    const system: Actor = { type: 'system', id: 'bank-fetch-schedule', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
    const result = await executor.execute('bank_connection.fetch', { bankAccountId: accounts.other }, { ...ctx(orgs.other, system, '2027-01-10T20:00:00Z'), channel: 'job' });
    expect(result).toMatchObject({ status: 'executed', output: { status: 'nothing_new' } });
    expect(presence.at(-1)).toBe(false);
    expect(await rows(`SELECT actor_type, actor_id, entry ->> 'channel' AS channel FROM audit_event WHERE organization_id = $1 AND command = 'bank_connection.fetch'`, [orgs.other.id])).toEqual([{ actor_type: 'system', actor_id: 'bank-fetch-schedule', channel: 'job' }]);
    expect(await rows(`SELECT last_fetch_result, updated_by_actor_type, updated_by_actor_id FROM bank_connection WHERE bank_account_id = $1`, [accounts.other])).toEqual([
      { last_fetch_result: 'nothing_new', updated_by_actor_type: 'system', updated_by_actor_id: 'bank-fetch-schedule' },
    ]);
  });
});
