/**
 * Erste Connect through the composition of the server on PostgreSQL (ADR-0077): the credentials are sealed with the secret box under the associated
 * data of their organization, and `pnpm secrets:reseal` re-seals them after a key change. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { registerErsteConnectCommands, type BankConnection } from '@marie/bank';
import { CommandExecutor, CommandRegistry } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankConnectionOptions } from './bank-connection.js';
import { resealSecrets } from './web/admin.js';
import { ersteConnectAad } from './web/keys.js';
import { SecretBox } from './web/secret-box.js';

const CREDENTIALS = {
  environment: 'sandbox',
  clientId: 'client-1',
  clientSecret: 'client-secret-that-must-stay-secret',
  apiKey: 'api-key-that-must-stay-secret',
  certificate: '-----BEGIN CERTIFICATE-----\ncertificate-body\n-----END CERTIFICATE-----',
  privateKey: '-----BEGIN PRIVATE KEY-----\nprivate-key-body\n-----END PRIVATE KEY-----',
};
const OLD = randomBytes(32);
const NEW = randomBytes(32);

describe.skipIf(!databaseTestsEnabled)('Erste Connect credentials sealed with the secret box', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };

  beforeAll(async () => {
    t = await createTestDatabase();
    const registry = new CommandRegistry();
    const options = bankConnectionOptions(
      {
        connectionFor: () => ({}) as BankConnection,
        environment: 'integration',
        ersteConnect: { check: async () => ({ kind: 'ok', wallet: { walletId: 'wallet-1', walletSecret: 'wallet-secret-value' }, certificateUntil: '2027-12-01' }), connectionFor: () => ({}) as BankConnection },
      },
      new SecretBox(OLD),
      () => 'https://marie.example',
    );
    registerErsteConnectCommands(registry, options);
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    const created = await createOrganization(t.db, { name: 'erste', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'erste@example.test', ownerName: 'erste' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const result = await executor.execute('bank_erste_connect.set', CREDENTIALS, { actor: { type: 'user', id: org.user, scopes: new Set(['bank_fetch_key:write']) }, channel: 'api', organizationId: org.id, now: new Date('2026-12-04T09:00:00Z') });
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    expect(result.output).toMatchObject({ certificateUntil: '2027-12-01' });
  });
  afterAll(async () => {
    await t.drop();
  });

  const stored = async (): Promise<Buffer> => (await t.admin.query<{ secret_sealed: Buffer }>(`SELECT secret_sealed FROM bank_erste_connect WHERE organization_id = $1`, [org.id])).rows[0]?.secret_sealed as Buffer;

  it('seals one value under the associated data of the organization, and the audit log holds no secret', async () => {
    const value = await stored();
    expect(JSON.parse(new SecretBox(OLD).open(value, ersteConnectAad(org.id)).toString('utf8'))).toEqual({ ...CREDENTIALS, walletId: 'wallet-1', walletSecret: 'wallet-secret-value' });
    expect(() => new SecretBox(OLD).open(value, ersteConnectAad('another'))).toThrow();
    const entries = (await t.admin.query<{ entry: string }>(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1`, [org.id])).rows.map((row) => row.entry).join('\n');
    expect(entries).toContain('bank_erste_connect.set');
    for (const secret of ['must-stay-secret', 'certificate-body', 'private-key-body', 'wallet-secret-value', 'wallet-1']) expect(entries).not.toContain(secret);
  });

  it('is re-sealed with the current key by the reseal command', async () => {
    const before = await stored();
    const rotated = new SecretBox(NEW, [OLD]);
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ ersteConnectResealed: 1 });
    const after = await stored();
    expect(after.equals(before)).toBe(false);
    expect(rotated.isCurrent(after)).toBe(true);
    expect(JSON.parse(new SecretBox(NEW).open(after, ersteConnectAad(org.id)).toString('utf8'))).toMatchObject({ walletId: 'wallet-1' });
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ ersteConnectResealed: 0 });
  });
});
