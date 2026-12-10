/**
 * The bank connection through the composition of the server on PostgreSQL (ADR-0032, slice 2a): the connection data is sealed with the
 * secret box under the associated data of its bank account, and `pnpm secrets:reseal` re-seals it after a key change. Needs
 * MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { registerBankConnectionCommands, registerBankFetchKeyCommands, type BankConnection, type ConnectStep } from '@marie/bank';
import { CommandExecutor, CommandRegistry } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { registerBankAccountCommands, registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankConnectionOptions } from './bank-connection.js';
import { resealSecrets } from './web/admin.js';
import { bankConnectionAad, bankFetchKeyAad } from './web/keys.js';
import { SecretBox } from './web/secret-box.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const SECRET_DATA = 'connection-data-that-must-stay-secret';
const KEY_SECRET = Buffer.from('yaxi-secret-that-must-stay-secret').toString('base64');
const OLD = randomBytes(32);
const NEW = randomBytes(32);

describe.skipIf(!databaseTestsEnabled)('bank connection data sealed with the secret box', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };
  let bankAccountId: string;
  let steps: ConnectStep[] = [];

  const connection: BankConnection = {
    searchBanks: async () => [],
    startConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    continueConnection: async () => steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null },
    fetchTransactions: async () => Promise.reject(new Error('not used')),
    fetchBalance: async () => Promise.reject(new Error('not used')),
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerBankAccountCommands(registry);
    const options = bankConnectionOptions({ connectionFor: () => connection, environment: 'integration' }, new SecretBox(OLD), () => 'https://marie.example');
    registerBankConnectionCommands(registry, options);
    registerBankFetchKeyCommands(registry, options);
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    const created = await createOrganization(t.db, { name: 'bank', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'bank@example.test', ownerName: 'bank' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await t.admin.query(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'bank', 'Bank', 'asset', 'bank')`, [org.id]);
    const run = async (name: string, input: unknown) => {
      const result = await executor.execute(name, input, { actor: { type: 'user', id: org.user, scopes: SCOPES }, channel: 'api', organizationId: org.id, now: new Date('2026-12-04T09:00:00Z') });
      if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
      return result.output as Record<string, any>;
    };
    await run('bank_fetch_key.set', { keyId: 'key-id-1', secret: KEY_SECRET });
    bankAccountId = (await run('bank_account.create', { name: 'Girokonto', iban: 'AT611904300234573201', startDate: '2026-01-01' }))['bankAccount'].id as string;
    steps = [
      { kind: 'redirect', flow: 'f', url: 'https://bank.example/login' },
      { kind: 'connected', accounts: [{ iban: 'AT611904300234573201', currency: 'EUR', name: null, ownerName: null, bic: null }], connectionData: SECRET_DATA },
    ];
    await run('bank_connection.start', { bankAccountId, bankId: 'bank-1', fetchedFrom: '2026-12-05' });
    await run('bank_connection.continue', { bankAccountId });
  });
  afterAll(async () => {
    await t.drop();
  });

  const stored = async (): Promise<Buffer> => (await t.admin.query<{ connection_sealed: Buffer }>(`SELECT connection_sealed FROM bank_connection WHERE bank_account_id = $1`, [bankAccountId])).rows[0]?.connection_sealed as Buffer;

  it('seals the data under the key and the associated data of its bank account', async () => {
    const sealed = await stored();
    expect(new SecretBox(OLD).open(sealed, bankConnectionAad(org.id, bankAccountId)).toString('utf8')).toBe(SECRET_DATA);
    expect(() => new SecretBox(OLD).open(sealed, bankConnectionAad(org.id, randomBytes(4).toString('hex')))).toThrow();
  });

  const storedKey = async (): Promise<Buffer> => (await t.admin.query<{ secret_sealed: Buffer }>(`SELECT secret_sealed FROM bank_fetch_key WHERE organization_id = $1`, [org.id])).rows[0]?.secret_sealed as Buffer;

  it('seals the secret of the YAXI key under the associated data of its organization, and the audit log never holds it', async () => {
    const sealed = await storedKey();
    expect(new SecretBox(OLD).open(sealed, bankFetchKeyAad(org.id)).toString('utf8')).toBe(KEY_SECRET);
    expect(() => new SecretBox(OLD).open(sealed, bankFetchKeyAad(randomBytes(4).toString('hex')))).toThrow();
    expect(sealed.includes(Buffer.from(KEY_SECRET))).toBe(false);
    for (const event of (await t.admin.query<{ entry: string }>(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1`, [org.id])).rows) {
      expect(event.entry).not.toContain(KEY_SECRET);
    }
  });

  it('is re-sealed with the current key by the reseal command, and a wrong key fails without changing anything', async () => {
    const before = await stored();
    await expect(resealSecrets(t.ownerPool(), new SecretBox(randomBytes(32)))).rejects.toThrow();
    expect((await stored()).equals(before)).toBe(true);

    const rotated = new SecretBox(NEW, [OLD]);
    const keyBefore = await storedKey();
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ bankConnectionsResealed: 1, bankFetchKeysResealed: 1 });
    const keyAfter = await storedKey();
    expect(keyAfter.equals(keyBefore)).toBe(false);
    expect(rotated.isCurrent(keyAfter)).toBe(true);
    expect(new SecretBox(NEW).open(keyAfter, bankFetchKeyAad(org.id)).toString('utf8')).toBe(KEY_SECRET);
    // re-sealing keeps who set the key and when
    expect((await t.admin.query(`SELECT set_by_actor_id FROM bank_fetch_key WHERE organization_id = $1`, [org.id])).rows[0]).toEqual({ set_by_actor_id: org.user });
    const after = await stored();
    expect(after.equals(before)).toBe(false);
    expect(rotated.isCurrent(after)).toBe(true);
    expect(new SecretBox(NEW).open(after, bankConnectionAad(org.id, bankAccountId)).toString('utf8')).toBe(SECRET_DATA);
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ bankConnectionsResealed: 0, bankFetchKeysResealed: 0 });
  });
});
