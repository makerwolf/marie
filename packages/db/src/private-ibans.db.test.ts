/**
 * The owner's private IBANs on the organization profile on PostgreSQL (migration 0063, ADR-0040): stored normalised, read back,
 * at most ten, and never in clear text in the audit log.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', iban: 'AT611904300234573201' };
const PRIVATE = 'AT483200000012345864';

describe.skipIf(!databaseTestsEnabled)('private IBANs of the organization profile on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the list normalised, reads it back, keeps it per version, and has none by default', async () => {
    expect((await run('organization_profile.set', PROFILE))['profile']).toMatchObject({ privateIbans: [] });
    const set = await run('organization_profile.set', { ...PROFILE, privateIbans: ['at48 3200 0000 1234 5864'] });
    expect(set['profile']).toMatchObject({ privateIbans: [PRIVATE] });
    expect((await run('organization_profile.get', {}))['current']).toMatchObject({ privateIbans: [PRIVATE] });
    expect((await t.admin.query(`SELECT private_ibans FROM organization_profile WHERE superseded_at IS NULL`)).rows).toEqual([{ private_ibans: [PRIVATE] }]);
    await expect(t.admin.query(`UPDATE organization_profile SET private_ibans = ARRAY(SELECT 'x' FROM generate_series(1, 11)) WHERE superseded_at IS NULL`)).rejects.toThrow();
  });

  it('keeps the IBANs out of the audit log', async () => {
    const events = (await t.admin.query(`SELECT * FROM audit_event WHERE command = 'organization_profile.set'`)).rows;
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(PRIVATE);
    expect(JSON.stringify(events)).toContain('not logged');
  });
});
