/** The hint of the person for the model reading (migration 0093) on PostgreSQL: stored by capture and update, and the checks of the column. */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

describe.skipIf(!databaseTestsEnabled)('the extraction hint of a receipt on PostgreSQL (migration 0093)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const stored = async (id: string) => (await t.admin.query(`SELECT extraction_hint FROM receipt WHERE id = $1`, [id])).rows[0]?.extraction_hint as string | null;

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is stored by capture, changed and cleared by update without a change of status, and read back', async () => {
    const receipt = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('hint-db')), extractionHint: '  Tankrechnung Firmenauto ' }))['receipt'];
    expect(receipt).toMatchObject({ extractionHint: 'Tankrechnung Firmenauto', status: 'inbox' });
    expect(await stored(receipt.id)).toBe('Tankrechnung Firmenauto');
    expect(await run('receipt.update', { id: receipt.id, extractionHint: 'Hosting' })).toMatchObject({ extractionHint: 'Hosting', status: 'inbox' });
    expect((await run('receipt.get', { id: receipt.id }))['extractionHint']).toBe('Hosting');
    await run('receipt.update', { id: receipt.id, extractionHint: '' });
    expect(await stored(receipt.id)).toBeNull();
  });

  it('is limited to 1 to 200 characters by the column too', async () => {
    const receipt = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('hint-db-2')) }))['receipt'];
    await expect(t.admin.query(`UPDATE receipt SET extraction_hint = '' WHERE id = $1`, [receipt.id])).rejects.toThrow(/extraction_hint/);
    await expect(t.admin.query(`UPDATE receipt SET extraction_hint = $2 WHERE id = $1`, [receipt.id, 'x'.repeat(201)])).rejects.toThrow(/extraction_hint/);
    await t.admin.query(`UPDATE receipt SET extraction_hint = $2 WHERE id = $1`, [receipt.id, 'x'.repeat(200)]);
  });

  it('lists the hints of the organization only, grouped by text, most used first, at most the limit', async () => {
    const other = await createOrganization(t.db, { name: 'other', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'other@example.test', ownerName: 'other' });
    const otherCtx = { actor: user(other.ownerUserId), channel: 'api', organizationId: other.organizationId, now: new Date('2026-07-25T09:00:00Z') } as CommandContext;
    await executor.execute('receipt.capture', { fileName: 'o.pdf', contentBase64: encodeBase64(samplePdf('hints-other')), extractionHint: 'Fremder Hinweis' }, otherCtx);
    for (const [index, hint] of ['Parkbeleg', 'Tankstelle', 'Parkbeleg'].entries()) {
      await run('receipt.capture', { fileName: 'p.pdf', contentBase64: encodeBase64(samplePdf(`hints-list-${index}`)), extractionHint: hint });
    }
    const hints = (await run('receipt.extraction_hints', {}))['hints'] as Array<{ text: string; count: number }>;
    expect(hints.filter((hint) => ['Parkbeleg', 'Tankstelle'].includes(hint.text))).toEqual([
      { text: 'Parkbeleg', count: 2 },
      { text: 'Tankstelle', count: 1 },
    ]);
    expect(JSON.stringify(hints)).not.toContain('Fremder');
    expect((await run('receipt.extraction_hints', { limit: 1 }))['hints']).toEqual([{ text: 'Parkbeleg', count: 2 }]);
  });
});
