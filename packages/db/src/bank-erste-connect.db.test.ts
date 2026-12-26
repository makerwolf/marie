/**
 * The Erste Connect credentials of an organization on PostgreSQL (migration 0125, ADR-0077): the table with its sealed value, row-level security, the
 * guard, the owner-only functions of the key rotation and which connections the schedule lists. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listErsteConnectSecrets, resealErsteConnect } from './bank-erste-connect-repository.js';
import { listBankFetchSchedule } from './bank-connection-repository.js';
import { createOrganization } from './bootstrap.js';
import { createDatabase } from './connection.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';

/** A value with the layout of a sealed one (0x01, key id, nonce, ciphertext, tag). */
const sealed = (): Buffer => Buffer.concat([Buffer.of(1), randomBytes(48)]);

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the Erste Connect credentials of an organization on PostgreSQL', () => {
  let t: TestDatabase;
  const orgs = {} as Record<'main' | 'other', Org>;
  const first = sealed();

  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const insert = (org: Org, over: Partial<{ organization: string; environment: string; clientId: string; value: Buffer }> = {}) =>
    asApp(org, (client) =>
      client.query(`INSERT INTO bank_erste_connect (organization_id, environment, client_id, certificate_until, secret_sealed) VALUES ($1, $2, $3, '2027-12-01', $4)`, [over.organization ?? org.id, over.environment ?? 'sandbox', over.clientId ?? 'client-1', over.value ?? sealed()]),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    await insert(orgs.main, { value: first });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stamps who set it and keeps the date as written', async () => {
    const [row] = await rows(`SELECT environment, client_id, certificate_until, set_by_actor_type, set_by_actor_id FROM bank_erste_connect WHERE organization_id = $1`, [orgs.main.id]);
    expect(row).toMatchObject({ environment: 'sandbox', client_id: 'client-1', set_by_actor_type: 'user', set_by_actor_id: orgs.main.user });
  });

  it('refuses another environment, a value that is not sealed, and a change of the organization', async () => {
    await expect(insert(orgs.other, { environment: 'test' })).rejects.toThrow(/check constraint/);
    await expect(insert(orgs.other, { value: Buffer.from('plain secret text that is long enough to be checked') })).rejects.toThrow(/check constraint/);
    await expect(t.admin.query(`UPDATE bank_erste_connect SET organization_id = $1 WHERE organization_id = $2`, [orgs.other.id, orgs.main.id])).rejects.toThrow(/settings_kept/);
  });

  it('is isolated by row-level security', async () => {
    expect(await asApp(orgs.other, async (client) => (await client.query(`SELECT organization_id FROM bank_erste_connect`)).rows)).toEqual([]);
    await asApp(orgs.other, (client) => client.query(`DELETE FROM bank_erste_connect`));
    await expect(insert(orgs.other, { organization: orgs.main.id })).rejects.toThrow(/row-level security/);
    expect(await rows(`SELECT client_id FROM bank_erste_connect`)).toEqual([{ client_id: 'client-1' }]);
  });

  it('leaves the rotation functions to the owner, compares before it replaces and keeps who set the value', async () => {
    for (const statement of [`SELECT * FROM bank_erste_connect_secrets()`, `SELECT bank_erste_connect_reseal('${orgs.main.id}'::uuid, '\\x00'::bytea, '\\x01'::bytea)`]) {
      await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied for function/);
      await t.ownerPool().query(statement);
    }
    const owner = createDatabase(t.ownerPool());
    const before = (await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM bank_erste_connect`))[0];
    const fresh = sealed();
    await resealErsteConnect(owner, orgs.main.id, sealed(), fresh);
    expect((await listErsteConnectSecrets(owner))[0]?.secretSealed.equals(first)).toBe(true);
    await resealErsteConnect(owner, orgs.main.id, first, fresh);
    expect((await listErsteConnectSecrets(owner))[0]?.secretSealed.equals(fresh)).toBe(true);
    expect((await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM bank_erste_connect`))[0]).toEqual(before);
  });

  it('lists a connection for the schedule only where its own provider is set up', async () => {
    const connect = async (org: Org, provider: string, name: string) => {
      const [account] = await rows(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, $2, $2, 'asset', NULL) RETURNING id`, [org.id, name]);
      return asApp(org, async (client) => {
        const bank = (await client.query(`INSERT INTO bank_account (organization_id, name, iban, currency, ledger_account_id, start_date) VALUES ($1, $2, NULL, 'EUR', $3, '2026-01-01') RETURNING id`, [org.id, name, account.id])).rows[0];
        await client.query(
          `INSERT INTO bank_connection (organization_id, bank_account_id, provider, provider_bank_id, bank_name, iban, currency, connection_sealed, status, fetched_from, consent_until) VALUES ($1, $2, $3, 'b', 'Bank', 'AT611904300234573201', 'EUR', $4, 'active', '2026-01-01', '2027-01-01')`,
          [org.id, bank.id, provider, sealed()],
        );
        return bank.id as string;
      });
    };
    const erste = await connect(orgs.main, 'erste_connect', 'erste');
    await connect(orgs.main, 'yaxi', 'yaxi');
    await connect(orgs.other, 'erste_connect', 'erste');
    expect((await listBankFetchSchedule(createDatabase(t.app))).map((entry) => entry.bankAccountId)).toEqual([erste]);
  });
});
