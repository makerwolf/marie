/**
 * The token of an OpenAI-compatible provider through the composition of the server on PostgreSQL (ADR-0063): it is sealed with the secret box under
 * the associated data of its organization, `pnpm secrets:reseal` re-seals it after a key change, and a wrong key fails without changing it.
 * Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { CommandExecutor, CommandRegistry, CountryRegistry } from '@marie/core';
import { austria } from '@marie/country-at';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecretBoxExtractionTokenSealer } from './bank-connection.js';
import { resealSecrets } from './web/admin.js';
import { extractionTokenAad } from './web/keys.js';
import { SecretBox } from './web/secret-box.js';

const TOKEN = 'hz-token-that-must-stay-secret';
const OLD = randomBytes(32);
const NEW = randomBytes(32);

describe.skipIf(!databaseTestsEnabled)('the provider token sealed with the secret box', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries, { tokenSealer: new SecretBoxExtractionTokenSealer(new SecretBox(OLD)) });
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    const created = await createOrganization(t.db, { name: 'tok', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'tok@example.test', ownerName: 'tok' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const result = await executor.execute('extraction_token.set', { token: TOKEN }, { actor: { type: 'user', id: org.user, scopes: new Set(['extraction_provider:write']) }, channel: 'api', organizationId: org.id, now: new Date('2026-12-19T09:00:00Z') });
    expect(result.status).toBe('executed');
  });
  afterAll(async () => {
    await t.drop();
  });

  const stored = async (): Promise<Buffer> => (await t.admin.query<{ token_sealed: Buffer }>(`SELECT token_sealed FROM extraction_token WHERE organization_id = $1`, [org.id])).rows[0]?.token_sealed as Buffer;

  it('seals the token under the associated data of its organization', async () => {
    const sealed = await stored();
    expect(new SecretBox(OLD).open(sealed, extractionTokenAad(org.id)).toString('utf8')).toBe(TOKEN);
    expect(() => new SecretBox(OLD).open(sealed, extractionTokenAad(randomBytes(4).toString('hex')))).toThrow();
    expect(sealed.includes(Buffer.from(TOKEN))).toBe(false);
  });

  it('is re-sealed with the current key by the reseal command, and a wrong key fails without changing anything', async () => {
    const before = await stored();
    await expect(resealSecrets(t.ownerPool(), new SecretBox(randomBytes(32)))).rejects.toThrow();
    expect((await stored()).equals(before)).toBe(true);
    const rotated = new SecretBox(NEW, [OLD]);
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ extractionTokensResealed: 1 });
    const after = await stored();
    expect(after.equals(before)).toBe(false);
    expect(rotated.isCurrent(after)).toBe(true);
    expect(new SecretBox(NEW).open(after, extractionTokenAad(org.id)).toString('utf8')).toBe(TOKEN);
    expect((await t.admin.query(`SELECT set_by_actor_id FROM extraction_token WHERE organization_id = $1`, [org.id])).rows[0]).toEqual({ set_by_actor_id: org.user });
    expect(await resealSecrets(t.ownerPool(), rotated)).toMatchObject({ extractionTokensResealed: 0 });
  });
});
