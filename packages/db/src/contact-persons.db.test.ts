/**
 * Contact persons and the e-invoice fields of a contact on PostgreSQL (migration 0114, ADR-0071): the stored rows, the search,
 * the constraints and tenant isolation.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerInvoicingCommands } from '@marie/invoicing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['contacts:read', 'contacts:write']);
type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('contact persons on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const code = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return (result as { code?: string }).code;
  };
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const names = async (org: Org, search: string) => ((await run(org, 'contact.list', { search }))['contacts'] as Array<Record<string, any>>).map((c) => c['name']);

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerInvoicingCommands(registry, countries, { renderer: { render: async () => Promise.reject(new Error('not used')) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the persons and the e-invoice fields, lists, searches without accents, and deletes', async () => {
    const org = orgs.main;
    const contact = (await run(org, 'contact.create', { name: 'Beispiel GmbH', eInvoiceAddress: 'rechnung@beispiel.example', buyerReference: 'KST 4711' }))['contact'];
    expect((await run(org, 'contact.get', { id: contact.id }))['contact']).toMatchObject({ eInvoiceAddress: 'rechnung@beispiel.example', eInvoiceAddressScheme: 'EM', buyerReference: 'KST 4711' });
    const updated = await run(org, 'contact.update', { id: contact.id, name: 'Beispiel GmbH', eInvoiceAddress: '991-1', eInvoiceAddressScheme: '0204' });
    expect(updated['contact']).toMatchObject({ eInvoiceAddress: '991-1', eInvoiceAddressScheme: '0204', buyerReference: null });

    const anna = (await run(org, 'contact_person.create', { contactId: contact.id, name: 'Zoë Müller', function: 'Einkauf', email: 'zoe@anderswo.example', forInvoices: true }))['person'];
    const inbox = (await run(org, 'contact_person.create', { contactId: contact.id, department: 'Lohnbüro' }))['person'];
    for (const search of ['zoe muller', 'lohnburo', 'anderswo', 'Beispiel']) expect(await names(org, search)).toEqual(['Beispiel GmbH']);
    for (const search of ['%', '_', 'Einkauf']) expect(await names(org, search)).toEqual([]);

    const changed = await run(org, 'contact_person.update', { id: anna.id, name: 'Zoë Müller', forEstimates: true });
    expect(changed['person']).toMatchObject({ email: null, forInvoices: false, forEstimates: true });
    expect(changed['changedFields']).toEqual(['function', 'email', 'forInvoices', 'forEstimates']);
    await run(org, 'contact_person.archive', { id: anna.id });
    expect(await names(org, 'muller')).toEqual([]);
    expect((await run(org, 'contact.get', { id: contact.id }))['persons']).toHaveLength(1);
    expect((await run(org, 'contact_person.list', { contactId: contact.id, includeArchived: true }))['persons']).toHaveLength(2);
    await run(org, 'contact_person.restore', { id: anna.id });
    await run(org, 'contact_person.delete', { id: inbox.id });
    expect((await run(org, 'contact_person.list', { contactId: contact.id }))['persons']).toHaveLength(1);
  });

  it('keeps organizations apart and holds the rules in the database', async () => {
    const contact = (await run(orgs.main, 'contact.create', { name: 'Geheim AG' }))['contact'];
    const person = (await run(orgs.main, 'contact_person.create', { contactId: contact.id, name: 'Vera Verborgen' }))['person'];
    const other = orgs.other;
    expect(await code(other, 'contact_person.create', { contactId: contact.id, name: 'X' })).toBe('contact_not_found');
    expect(await code(other, 'contact_person.list', { contactId: contact.id })).toBe('contact_not_found');
    for (const command of ['contact_person.archive', 'contact_person.delete']) expect(await code(other, command, { id: person.id })).toBe('contact_person_not_found');
    expect(await code(other, 'contact_person.update', { id: person.id, name: 'X' })).toBe('contact_person_not_found');
    expect(await names(other, 'Verborgen')).toEqual([]);
    expect((await asApp(other, (c) => c.query('SELECT * FROM contact_person'))).rows).toEqual([]);
    // a person of one organization cannot hang on a contact of another, and a person has a name or a department
    await expect(asApp(other, (c) => c.query(`INSERT INTO contact_person (organization_id, contact_id, name) VALUES ($1, $2, 'X')`, [other.id, contact.id]))).rejects.toThrow(/foreign key/);
    await expect(asApp(orgs.main, (c) => c.query(`INSERT INTO contact_person (organization_id, contact_id) VALUES ($1, $2)`, [orgs.main.id, contact.id]))).rejects.toThrow(/check constraint/);
    await expect(asApp(orgs.main, (c) => c.query(`UPDATE contact SET e_invoice_address = 'a@b.example' WHERE id = $1`, [contact.id]))).rejects.toThrow(/contact_e_invoice_address_pair/);
  });
});
