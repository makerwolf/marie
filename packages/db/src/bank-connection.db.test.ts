/**
 * Bank connections on PostgreSQL (migration 0048, ADR-0032): the table with its sealed connection data, the partial unique index, row-level
 * security, the end that clears the data, and the owner-only functions of the key rotation.
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { registerBankConnectionCommands, registerBankFetchKeyCommands, type BankConnection, type BankConnectionCommandOptions, type ConnectStep } from '@marie/bank';
import { CommandExecutor, CommandRegistry, type Actor, type CommandContext } from '@marie/core';
import { registerBankAccountCommands, registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createDatabase } from './connection.js';
import { listBankConnectionSecrets, resealBankConnection } from './bank-connection-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const IBAN = 'AT611904300234573201';
const SECRET_DATA = 'connection-data-that-must-stay-secret';
const KEY = randomBytes(32);

/** Stands in for the secret box of the server: a value with its layout (0x01, key id, nonce, ciphertext, tag). */
function seal(plaintext: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.of(1), randomBytes(4), nonce, body, cipher.getAuthTag()]);
}

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('bank connections on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let steps: ConnectStep[] = [];
  const orgs = {} as Record<'main' | 'other', Org>;
  const accounts = {} as Record<'main' | 'other', string>;

  const connection: BankConnection = {
    searchBanks: async () => [],
    startConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    continueConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    fetchTransactions: async () => Promise.reject(new Error('not used')),
    fetchBalance: async () => Promise.reject(new Error('not used')),
  };
  const connected = (): ConnectStep => ({ kind: 'connected', accounts: [{ iban: 'AT61 1904 3002 3457 3201', currency: 'EUR', name: null, ownerName: null, bic: null }], connectionData: SECRET_DATA });

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-04T09:00:00Z') });
  const exec = (org: Org, name: string, input: unknown) => executor.execute(name, input, ctx(org));
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await exec(org, name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  const connect = async (org: Org, bankAccountId: string) => {
    steps = [{ kind: 'redirect', flow: 'flow-1', url: 'https://bank.example/login' }, connected()];
    await run(org, 'bank_connection.start', { bankAccountId, bankId: 'bank-1', fetchedFrom: '2026-12-05' });
    return run(org, 'bank_connection.continue', { bankAccountId });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerBankAccountCommands(registry);
    const options: BankConnectionCommandOptions = {
      provider: 'yaxi',
      connectionFor: () => connection,
      keySealer: { seal: (secret) => seal(secret), open: () => 'c2VjcmV0LWtleQ==' },
      environment: 'integration',
      sealer: { seal: (data) => seal(data), open: () => SECRET_DATA },
      external: { run: (call) => call() },
      origin: () => 'https://marie.example',
    };
    registerBankConnectionCommands(registry, options);
    registerBankFetchKeyCommands(registry, options);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
      await t.admin.query(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'bank', 'Bank', 'asset', 'bank')`, [created.organizationId]);
      await run(orgs[key], 'bank_fetch_key.set', { keyId: 'key-1', secret: 'c2VjcmV0LWtleQ==' });
      accounts[key] = (await run(orgs[key], 'bank_account.create', { name: 'Girokonto', iban: key === 'main' ? IBAN : 'DE89370400440532013000', startDate: '2026-01-01' }))['bankAccount'].id as string;
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores a connection with the data sealed only: nothing in clear in the table, the output or the audit log', async () => {
    const done = await connect(orgs.main, accounts.main);
    expect(done['connection']).toMatchObject({ status: 'active', fetchedFrom: '2026-12-05', consentUntil: '2027-06-02', lastDay: null, bankName: 'bank-1', provider: 'yaxi' });
    const [row] = await rows(`SELECT iban, currency, status, connection_sealed, created_by_actor_id FROM bank_connection WHERE bank_account_id = $1`, [accounts.main]);
    expect(row).toMatchObject({ iban: 'AT61 1904 3002 3457 3201', currency: 'EUR', status: 'active', created_by_actor_id: orgs.main.user });
    expect((row.connection_sealed as Buffer).includes(Buffer.from(SECRET_DATA))).toBe(false);
    expect((row.connection_sealed as Buffer)[0]).toBe(1);
    expect(JSON.stringify(done)).not.toContain(SECRET_DATA);
    for (const event of await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command LIKE 'bank_connection.%'`, [orgs.main.id])) {
      expect(event.entry).not.toContain(SECRET_DATA);
      expect(event.entry).not.toContain('bank.example/login');
    }
    expect((await run(orgs.main, 'bank_connection.list', {}))['accounts']).toEqual([{ bankAccountId: accounts.main, connection: expect.objectContaining({ status: 'active' }) }]);
  });

  it('refuses a second connection that is not ended: the command and the partial unique index', async () => {
    expect(await exec(orgs.main, 'bank_connection.start', { bankAccountId: accounts.main, bankId: 'bank-1', fetchedFrom: '2026-12-05' })).toMatchObject({ status: 'rejected', code: 'bank_connection_exists' });
    await expect(
      asApp(orgs.main, (client) =>
        client.query(
          `INSERT INTO bank_connection (organization_id, bank_account_id, provider, provider_bank_id, bank_name, iban, currency, connection_sealed, status, fetched_from, consent_until)
           VALUES ($1, $2, 'yaxi', 'b', 'B', $3, 'EUR', $4, 'active', '2026-12-05', '2027-06-02')`,
          [orgs.main.id, accounts.main, IBAN, seal('x')],
        ),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'bank_connection_one_open' });
  });

  it('rejects data that is not in the layout of a sealed value, and an end state that does not add up', async () => {
    const insert = (sealed: Buffer, status: string) =>
      asApp(orgs.other, (client) =>
        client.query(
          `INSERT INTO bank_connection (organization_id, bank_account_id, provider, provider_bank_id, bank_name, iban, currency, connection_sealed, status, fetched_from, consent_until)
           VALUES ($1, $2, 'yaxi', 'b', 'B', 'DE89370400440532013000', 'EUR', $3, $4, '2026-12-05', '2027-06-02')`,
          [orgs.other.id, accounts.other, sealed, status],
        ),
      );
    await expect(insert(Buffer.from('plain text secret that is long enough to pass a length check'), 'active')).rejects.toMatchObject({ constraint: expect.stringContaining('connection_sealed') });
    await expect(insert(seal('x'), 'ended')).rejects.toThrow(/a connection starts active/);
  });

  it('shows an organization its own connections only', async () => {
    expect(await asApp(orgs.other, async (client) => (await client.query('SELECT count(*)::int AS n FROM bank_connection')).rows[0])).toEqual({ n: 0 });
    expect(await asApp(orgs.main, async (client) => (await client.query('SELECT count(*)::int AS n FROM bank_connection')).rows[0])).toEqual({ n: 1 });
    expect((await run(orgs.other, 'bank_connection.list', {}))['accounts']).toEqual([{ bankAccountId: accounts.other, connection: null }]);
    // and cannot write a row for another one
    await expect(
      asApp(orgs.other, (client) =>
        client.query(
          `INSERT INTO bank_connection (organization_id, bank_account_id, provider, provider_bank_id, bank_name, iban, currency, connection_sealed, status, fetched_from, consent_until)
           VALUES ($1, $2, 'yaxi', 'b', 'B', $3, 'EUR', $4, 'active', '2026-12-05', '2027-06-02')`,
          [orgs.main.id, accounts.other, 'DE89370400440532013000', seal('x')],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps nothing when the bank reports no matching account', async () => {
    steps = [{ kind: 'redirect', flow: 'f', url: 'https://bank.example/login' }, { kind: 'connected', accounts: [{ iban: 'XX0000', currency: 'EUR', name: null, ownerName: null, bic: null }], connectionData: SECRET_DATA }];
    await run(orgs.other, 'bank_connection.start', { bankAccountId: accounts.other, bankId: 'bank-1', fetchedFrom: '2026-12-05' });
    expect(await run(orgs.other, 'bank_connection.continue', { bankAccountId: accounts.other })).toMatchObject({ status: 'failed', failure: { reason: 'account_not_found' } });
    expect(await rows(`SELECT 1 FROM bank_connection WHERE organization_id = $1`, [orgs.other.id])).toEqual([]);
  });

  describe('the key rotation functions', () => {
    it('refuses the application role and lets the owner read and compare-and-set the sealed data', async () => {
      const calls = [`SELECT * FROM bank_connection_secrets()`, `SELECT bank_connection_reseal('${orgs.main.id}'::uuid, '${accounts.main}'::uuid, '\\x00'::bytea, '\\x01'::bytea)`];
      for (const statement of calls) {
        await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied for function/);
        await t.ownerPool().query(statement);
      }
      const acl = await rows(`SELECT proname, proacl::text[] AS acl FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('bank_connection_secrets', 'bank_connection_reseal')`);
      expect(acl).toHaveLength(2);
      for (const row of acl) expect((row.acl as string[]).every((entry) => entry.startsWith('marie_owner=')), row.proname).toBe(true);

      const owner = createDatabase(t.ownerPool());
      const [secret, ...rest] = await listBankConnectionSecrets(owner);
      expect(rest).toEqual([]);
      expect(secret).toMatchObject({ organizationId: orgs.main.id, bankAccountId: accounts.main });
      const fresh = seal('rotated');
      // a stale compare value changes nothing
      await resealBankConnection(owner, orgs.main.id, accounts.main, seal('other'), fresh);
      expect((await listBankConnectionSecrets(owner))[0]?.connectionSealed.equals(secret?.connectionSealed ?? Buffer.alloc(0))).toBe(true);
      await resealBankConnection(owner, orgs.main.id, accounts.main, secret?.connectionSealed ?? Buffer.alloc(0), fresh);
      expect((await listBankConnectionSecrets(owner))[0]?.connectionSealed.equals(fresh)).toBe(true);
      expect(await rows(`SELECT updated_by_actor_type, updated_by_actor_id FROM bank_connection WHERE bank_account_id = $1`, [accounts.main])).toEqual([{ updated_by_actor_type: 'system', updated_by_actor_id: 'key-rotation' }]);
    });
  });

  it('ends a connection: last day set, data cleared, who and when stamped, final and never deleted', async () => {
    const ended = await run(orgs.main, 'bank_connection.end', { bankAccountId: accounts.main, lastDay: '2026-12-31' });
    expect(ended['connection']).toMatchObject({ status: 'ended', lastDay: '2026-12-31' });
    const [row] = await rows(`SELECT connection_sealed, ended_by_actor_id, ended_at IS NOT NULL AS has_end FROM bank_connection WHERE bank_account_id = $1`, [accounts.main]);
    expect(row).toEqual({ connection_sealed: null, ended_by_actor_id: orgs.main.user, has_end: true });
    expect(await listBankConnectionSecrets(createDatabase(t.ownerPool()))).toEqual([]);
    expect(await exec(orgs.main, 'bank_connection.end', { bankAccountId: accounts.main, lastDay: '2026-12-31' })).toMatchObject({ status: 'rejected', code: 'unknown_bank_connection' });
    await expect(asApp(orgs.main, (client) => client.query(`UPDATE bank_connection SET bank_name = 'x' WHERE bank_account_id = $1`, [accounts.main]))).rejects.toThrow(/an ended connection cannot change/);
    await expect(asApp(orgs.main, (client) => client.query(`DELETE FROM bank_connection WHERE bank_account_id = $1`, [accounts.main]))).rejects.toThrow(/permission denied/);
    // the history stays, and a new connection is a new row
    const again = await connect(orgs.main, accounts.main);
    expect(again['connection']).toMatchObject({ status: 'active', lastDay: null });
    expect(await rows(`SELECT status FROM bank_connection WHERE bank_account_id = $1 ORDER BY id`, [accounts.main])).toEqual([{ status: 'ended' }, { status: 'active' }]);
    expect((await run(orgs.main, 'bank_connection.list', {}))['accounts'][0]['connection']).toMatchObject({ status: 'active' });
  });
});
