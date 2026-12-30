/**
 * The contact person and the customer's reference of a document on PostgreSQL (migration 0116, ADR-0071): the stored columns, the frozen
 * buyer, the revision that restores them, and a person that a document names.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerReceiptCommands } from '@marie/receipts';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read']);

describe.skipIf(!databaseTestsEnabled)('contact person and buyer reference of a document on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const lines = [{ name: 'Fotoshooting', unitPrice: 1000_00, taxCodeKey: 'AT:vat.standard' }];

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
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', { legalName: 'Muster e.U.', addressLine1: 'Gasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', iban: 'AT611904300234573201', invoiceContactName: 'Erika Muster' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores, freezes and restores the fields, and keeps a named person', async () => {
    expect((await run('organization_profile.get', {}))['current']).toMatchObject({ invoiceContactName: 'Erika Muster' });
    const contact = (await run('contact.create', { name: 'Beispiel GmbH', addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT', buyerReference: 'KST 1', email: 'post@beispiel.example' }))['contact'];
    const other = (await run('contact.create', { name: 'Andere AG' }))['contact'];
    const anna = (await run('contact_person.create', { contactId: contact.id, name: 'Anna Berger' }))['person'];
    const draft = await run('invoice.draft.create', { contactId: contact.id, contactPersonId: anna.id, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines });
    expect(draft).toMatchObject({ contactPersonId: anna.id, contactPersonName: 'Anna Berger', buyerReference: 'KST 1' });
    // the database holds the person to the contact, whatever a command does
    await expect(t.admin.query('UPDATE document SET contact_id = $1 WHERE id = $2', [other.id, draft['id']])).rejects.toThrow(/document_contact_person_fk/);
    const inUse = async () => {
      const result = await executor.execute('contact_person.delete', { id: anna.id }, ctx());
      return (result as { code?: string }).code;
    };
    expect(await inUse()).toBe('contact_person_in_use');

    const issued = await run('invoice.issue', { id: draft['id'] });
    expect(issued['contactSnapshot']).toMatchObject({ contactPerson: { name: 'Anna Berger' }, electronicAddress: { address: 'post@beispiel.example', scheme: 'EM' } });
    expect(await rows('SELECT contact_person_id, buyer_reference FROM document_revision WHERE document_id = $1', [draft['id']])).toEqual([{ contact_person_id: anna.id, buyer_reference: 'KST 1' }]);
    await expect(t.admin.query(`UPDATE document SET buyer_reference = 'x' WHERE id = $1`, [draft['id']])).rejects.toThrow();

    await run('invoice.reopen', { id: draft['id'], reason: 'Referenz falsch' });
    await run('invoice.draft.update', { id: draft['id'], buyerReference: 'KST 2', contactPersonId: null });
    // only the stored revision names the person now: the database refuses it too (0135)
    await expect(t.admin.query('DELETE FROM contact_person WHERE id = $1', [anna.id])).rejects.toThrow(/contact_person_in_use/);
    expect(await inUse()).toBe('contact_person_in_use');
    await run('invoice.reopen.cancel', { id: draft['id'] });
    expect((await run('invoice.get', { id: draft['id'] }))['document']).toMatchObject({ status: 'issued', contactPersonId: anna.id, contactPersonName: 'Anna Berger', buyerReference: 'KST 1' });

    const estimate = await run('estimate.draft.create', { contactId: contact.id, contactPersonId: anna.id, lines });
    expect(await run('estimate.draft.update', { id: estimate['id'], headerText: 'x' })).toMatchObject({ contactPersonId: anna.id });
  });
});
