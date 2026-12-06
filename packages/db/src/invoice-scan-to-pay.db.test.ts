/**
 * The payment code "Zahlen mit Code" on PostgreSQL (migration 0062, ADR-0039): the profile switch and its IBAN rule, the draft's own choice
 * (null follows the profile), and the value frozen at the issue.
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

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'file_access:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

const PROFILE = {
  legalName: 'Muster Fotografie e.U.',
  addressLine1: 'Beispielgasse 1',
  postalCode: '5020',
  city: 'Salzburg',
  country: 'AT',
  vatId: 'ATU12345678',
  taxNumber: '91 123/4567',
  email: 'office@muster.example',
  iban: 'AT611904300234573201',
  bic: 'BKAUATWW',
  defaultPaymentDays: 14,
};

describe.skipIf(!databaseTestsEnabled)('the payment code "Zahlen mit Code" on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contactId: string;
  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const draft = (extra: Record<string, unknown> = {}) =>
    run('invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00, taxCodeKey: 'AT:vat.standard' }], ...extra });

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
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is off by default and cannot be switched on without an IBAN', async () => {
    const created = await run('organization_profile.set', { ...PROFILE, iban: null, bic: null });
    expect(created['profile']).toMatchObject({ scanToPay: false });
    const refused = await executor.execute('organization_profile.set', { ...PROFILE, iban: null, bic: null, scanToPay: true }, ctx());
    expect(JSON.stringify(refused)).toContain('scan_to_pay_needs_iban');
    expect(await rows(`SELECT scan_to_pay FROM organization_profile WHERE superseded_at IS NULL`)).toEqual([{ scan_to_pay: false }]);
    // the database says the same, whatever the command does
    await expect(t.admin.query(`UPDATE organization_profile SET scan_to_pay = true WHERE superseded_at IS NULL`)).rejects.toThrow();
  });

  it('follows the profile, takes the draft\'s own choice over it, and freezes what was printed at the issue', async () => {
    await run('organization_profile.set', { ...PROFILE, scanToPay: true });
    const inherited = await draft();
    expect(inherited).toMatchObject({ scanToPay: null, scanToPayPrinted: false });
    const off = await draft({ scanToPay: false });
    expect(off).toMatchObject({ scanToPay: false });
    expect(await run('invoice.draft.update', { id: off['id'], headerText: 'x' })).toMatchObject({ scanToPay: false });
    expect(await run('invoice.draft.update', { id: off['id'], scanToPay: null })).toMatchObject({ scanToPay: null });

    const issuedOn = await run('invoice.issue', { id: inherited['id'] });
    expect(issuedOn).toMatchObject({ scanToPayPrinted: true });
    expect(await rows(`SELECT rendering->'scanToPay' AS frozen FROM document_revision WHERE document_id = $1`, [issuedOn['id']])).toEqual([{ frozen: true }]);

    const choseOff = await draft({ scanToPay: false });
    const issuedOff = await run('invoice.issue', { id: choseOff['id'] });
    expect(issuedOff).toMatchObject({ scanToPay: false, scanToPayPrinted: false });

    // changing the setting later changes no issued invoice
    await run('organization_profile.set', { ...PROFILE, scanToPay: false });
    expect((await run('invoice.get', { id: issuedOn['id'] }))['document']).toMatchObject({ scanToPayPrinted: true });
    const later = await run('invoice.issue', { id: (await draft())['id'] });
    expect(later).toMatchObject({ scanToPayPrinted: false });
    // a draft that asks for the code while the profile has none is printed with it once the profile has an IBAN
    const asked = await run('invoice.issue', { id: (await draft({ scanToPay: true }))['id'] });
    expect(asked).toMatchObject({ scanToPayPrinted: true });
  });

  it('issues without the code when the profile has no IBAN any more, as the draft asked for it', async () => {
    const asked = await draft({ scanToPay: true });
    await run('organization_profile.set', { ...PROFILE, iban: null, bic: null, scanToPay: false });
    const issued = await run('invoice.issue', { id: asked['id'] });
    expect(issued).toMatchObject({ scanToPay: true, scanToPayPrinted: false });
  });
});
