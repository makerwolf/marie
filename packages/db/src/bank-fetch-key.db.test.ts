/**
 * The YAXI key of an organization on PostgreSQL (migration 0051, ADR-0032 section 1): the table with its sealed secret, row-level security,
 * the commands that store and remove it, and the owner-only functions of the key rotation. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { registerBankFetchKeyCommands, type BankConnection, type BankConnectionCommandOptions } from '@marie/bank';
import { CommandExecutor, CommandRegistry, type Actor, type CommandContext } from '@marie/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createDatabase } from './connection.js';
import { listBankFetchKeySecrets, resealBankFetchKey } from './bank-fetch-key-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['bank_fetch_key:read', 'bank_fetch_key:write']);
const SECRET = Buffer.from('yaxi-secret-that-must-stay-secret').toString('base64');
const KEY = randomBytes(32);

/** Stands in for the secret box of the server: a value with its layout (0x01, key id, nonce, ciphertext, tag). */
function seal(plaintext: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.of(1), randomBytes(4), nonce, body, cipher.getAuthTag()]);
}

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the YAXI key of an organization on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let providerKeys: string[] = [];
  const orgs = {} as Record<'main' | 'other', Org>;

  const connection: BankConnection = {
    searchBanks: async () => [],
    startConnection: async () => Promise.reject(new Error('not used')),
    continueConnection: async () => Promise.reject(new Error('not used')),
    fetchTransactions: async () => Promise.reject(new Error('not used')),
    fetchBalance: async () => Promise.reject(new Error('not used')),
  };

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-05T09:00:00Z') });
  const exec = (org: Org, name: string, input: unknown) => executor.execute(name, input, ctx(org));
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await exec(org, name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  beforeAll(async () => {
    t = await createTestDatabase();
    const options: BankConnectionCommandOptions = {
      provider: 'yaxi',
      connectionFor: (key) => {
        providerKeys.push(key.keyId);
        if (key.keyId === 'refused') throw new Error('the provider does not know this key');
        return connection;
      },
      keySealer: { seal: (secret) => seal(secret), open: () => SECRET },
      environment: 'integration',
      sealer: { seal: (data) => seal(data), open: () => 'data' },
      external: { run: (call) => call() },
      origin: () => 'https://marie.example',
    };
    const registry = new CommandRegistry();
    registerBankFetchKeyCommands(registry, options);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the key with the secret sealed only, stamps who set it, and never writes the secret to the audit log', async () => {
    expect(await run(orgs.main, 'bank_fetch_key.get', {})).toMatchObject({ configured: false });
    const saved = await run(orgs.main, 'bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    expect(saved).toMatchObject({ configured: true, provider: 'yaxi', keyId: 'key-1', environment: 'integration' });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    const [row] = await rows(`SELECT provider, key_id, secret_sealed, set_by_actor_type, set_by_actor_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id]);
    expect(row).toMatchObject({ provider: 'yaxi', key_id: 'key-1', set_by_actor_type: 'user', set_by_actor_id: orgs.main.user });
    expect((row.secret_sealed as Buffer).includes(Buffer.from(SECRET))).toBe(false);
    expect((row.secret_sealed as Buffer)[0]).toBe(1);
    for (const event of await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command LIKE 'bank_fetch_key.%'`, [orgs.main.id])) {
      expect(event.entry).not.toContain(SECRET);
    }
    expect(await rows(`SELECT command FROM audit_event WHERE organization_id = $1 AND command LIKE 'bank_fetch_key.%'`, [orgs.main.id])).toEqual([{ command: 'bank_fetch_key.set' }]);
  });

  it('replaces the key in place and stores nothing when the provider refuses the new one', async () => {
    await run(orgs.main, 'bank_fetch_key.set', { keyId: 'key-2', secret: SECRET });
    expect(await rows(`SELECT key_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ key_id: 'key-2' }]);
    expect(await exec(orgs.main, 'bank_fetch_key.set', { keyId: 'refused', secret: SECRET })).toMatchObject({ status: 'rejected', code: 'bank_fetch_key_refused' });
    expect(await rows(`SELECT key_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ key_id: 'key-2' }]);
  });

  it('is isolated by row-level security: another organization sees and removes nothing of it', async () => {
    expect(await run(orgs.other, 'bank_fetch_key.get', {})).toMatchObject({ configured: false });
    expect(await asApp(orgs.other, async (client) => (await client.query(`SELECT organization_id FROM bank_fetch_key`)).rows)).toEqual([]);
    expect((await t.app.query(`SELECT count(*)::int AS n FROM bank_fetch_key`)).rows[0]).toEqual({ n: 0 });
    await asApp(orgs.other, (client) => client.query(`DELETE FROM bank_fetch_key`));
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO bank_fetch_key (organization_id, provider, key_id, secret_sealed) VALUES ($1, 'yaxi', 'x', $2)`, [orgs.main.id, seal('x')]))).rejects.toThrow(/row-level security/);
    expect(await rows(`SELECT key_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ key_id: 'key-2' }]);
  });

  it('refuses a secret that has not the layout of a sealed value, and a key id that is empty', async () => {
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO bank_fetch_key (organization_id, provider, key_id, secret_sealed) VALUES ($1, 'yaxi', 'x', $2)`, [orgs.other.id, Buffer.from(SECRET)]))).rejects.toThrow(/check constraint/);
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO bank_fetch_key (organization_id, provider, key_id, secret_sealed) VALUES ($1, 'yaxi', ' ', $2)`, [orgs.other.id, seal('x')]))).rejects.toThrow(/check constraint/);
  });

  describe('the key rotation functions', () => {
    it('refuses the application role and lets the owner read and compare-and-set the sealed secret, keeping who set the key', async () => {
      const calls = [`SELECT * FROM bank_fetch_key_secrets()`, `SELECT bank_fetch_key_reseal('${orgs.main.id}'::uuid, '\\x00'::bytea, '\\x01'::bytea)`];
      for (const statement of calls) {
        await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied for function/);
        await t.ownerPool().query(statement);
      }
      const acl = await rows(`SELECT proname, proacl::text[] AS acl FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('bank_fetch_key_secrets', 'bank_fetch_key_reseal')`);
      expect(acl).toHaveLength(2);
      for (const row of acl) expect((row.acl as string[]).every((entry) => entry.startsWith('marie_owner=')), row.proname).toBe(true);

      const owner = createDatabase(t.ownerPool());
      const [secret, ...rest] = await listBankFetchKeySecrets(owner);
      expect(rest).toEqual([]);
      expect(secret?.organizationId).toBe(orgs.main.id);
      const before = (await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id]))[0];
      const fresh = seal('rotated');
      // a stale compare value changes nothing
      await resealBankFetchKey(owner, orgs.main.id, seal('other'), fresh);
      expect((await listBankFetchKeySecrets(owner))[0]?.secretSealed.equals(secret?.secretSealed ?? Buffer.alloc(0))).toBe(true);
      await resealBankFetchKey(owner, orgs.main.id, secret?.secretSealed ?? Buffer.alloc(0), fresh);
      expect((await listBankFetchKeySecrets(owner))[0]?.secretSealed.equals(fresh)).toBe(true);
      expect((await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id]))[0]).toEqual(before);
    });
  });

  it('removes the key by command, deletes the row and keeps the audit entry', async () => {
    providerKeys = [];
    expect(await run(orgs.main, 'bank_fetch_key.remove', {})).toMatchObject({ configured: false });
    expect(await rows(`SELECT 1 FROM bank_fetch_key WHERE organization_id = $1`, [orgs.main.id])).toEqual([]);
    expect(await listBankFetchKeySecrets(createDatabase(t.ownerPool()))).toEqual([]);
    expect(await rows(`SELECT command FROM audit_event WHERE organization_id = $1 AND command LIKE 'bank_fetch_key.%' ORDER BY seq`, [orgs.main.id])).toEqual([
      { command: 'bank_fetch_key.set' },
      { command: 'bank_fetch_key.set' },
      { command: 'bank_fetch_key.remove' },
    ]);
    expect(providerKeys).toEqual([]);
  });
});
