/**
 * The discount on the whole document on PostgreSQL (migration 0059, ADR-0037): the columns of the document, its revisions and
 * its lines, the guard that the shares add up to the discount, a reopened invoice restored with its discount, the cancellation
 * mirror, and a revision stored before the migration (no key for the share in its lines).
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, decodeBase64 } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerReceiptCommands } from '@marie/receipts';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'file_access:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const agentOf = (userId: string, grantId = 'g1'): Actor => ({ type: 'agent', id: 'agent-1', onBehalfOfUserId: userId, grantId, scopes: SCOPES });

type Org = { id: string; user: string };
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

describe.skipIf(!databaseTestsEnabled)('a discount on the whole document on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let contactId: string;
  const ctx = (now = '2026-07-20T09:00:00Z'): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (name: string, input: unknown, now?: string) => {
    const result = await executor.execute(name, input, ctx(now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const lines = [
    { description: 'Fotoshooting', unitPrice: 1000_00, taxCodeKey: 'AT:vat.standard' },
    { description: 'Buch', unitPrice: 500_00, taxCodeKey: 'AT:vat.reduced_10' },
  ];
  const draft = (extra: Record<string, unknown> = {}) => run('invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines, ...extra });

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
    await run('organization_profile.set', PROFILE);
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the discount on the document, its lines and the revision, and reads it back', async () => {
    const out = await draft({ discount: { percentBp: 1000 } });
    expect(await rows(`SELECT discount_bp, discount_amount, discount_net FROM document WHERE id = $1`, [out['id']])).toEqual([{ discount_bp: 1000, discount_amount: null, discount_net: 150_00 }]);
    expect(await rows(`SELECT document_discount_net FROM document_line WHERE document_id = $1 ORDER BY position`, [out['id']])).toEqual([{ document_discount_net: 100_00 }, { document_discount_net: 50_00 }]);
    const issued = await run('invoice.issue', { id: out['id'] });
    expect(await rows(`SELECT discount_bp, discount_net FROM document_revision WHERE document_id = $1`, [issued['id']])).toEqual([{ discount_bp: 1000, discount_net: 150_00 }]);
    const read = await run('invoice.get', { id: issued['id'] });
    expect(read['document']).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00, net: 1350_00, gross: 1575_00 } });
  });

  it('keeps an amount discount and changes and removes it on a draft', async () => {
    const out = await draft({ discount: { amount: 100_00 } });
    expect(out).toMatchObject({ discount: { amount: 100_00 }, totals: { discountNet: 100_00 } });
    expect(await run('invoice.draft.update', { id: out['id'], discount: { percentBp: 500 } })).toMatchObject({ discount: { percentBp: 500 }, totals: { discountNet: 75_00 } });
    expect(await run('invoice.draft.update', { id: out['id'], headerText: 'x' })).toMatchObject({ discount: { percentBp: 500 } });
    expect(await run('invoice.draft.update', { id: out['id'], discount: null })).toMatchObject({ discount: null, totals: { discountNet: 0 } });
    expect(await rows(`SELECT discount_bp, discount_amount, discount_net FROM document WHERE id = $1`, [out['id']])).toEqual([{ discount_bp: null, discount_amount: null, discount_net: 0 }]);
  });

  it('refuses to issue a draft whose shares do not add up to the discount, and both kinds of discount at once', async () => {
    const out = await draft({ discount: { percentBp: 1000 } });
    await asApp((c) => c.query(`UPDATE document_line SET document_discount_net = document_discount_net + 1 WHERE document_id = $1 AND position = 1`, [out['id']]));
    const result = await executor.execute('invoice.issue', { id: out['id'] }, ctx());
    expect(result.status).not.toBe('executed');
    await expect(asApp((c) => c.query(`UPDATE document SET discount_amount = 5 WHERE id = $1`, [out['id']]))).rejects.toThrow();
  });

  it('restores a reopened invoice with its discount and mirrors it in the cancellation', async () => {
    const first = await run('invoice.issue', { id: (await draft({ discount: { percentBp: 1000 } }))['id'] });
    await run('invoice.reopen', { id: first['id'], reason: 'Tippfehler' });
    await run('invoice.draft.update', { id: first['id'], discount: { percentBp: 2000 } });
    const restored = await run('invoice.reopen.cancel', { id: first['id'] });
    expect(restored['document']).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00, gross: 1575_00 } });
    expect(await rows(`SELECT document_discount_net FROM document_line WHERE document_id = $1 ORDER BY position`, [first['id']])).toEqual([{ document_discount_net: 100_00 }, { document_discount_net: 50_00 }]);
    await run('invoice.reopen', { id: first['id'] });
    await run('invoice.draft.update', { id: first['id'], discount: { percentBp: 500 } });
    const again = await run('invoice.issue', { id: first['id'] }, '2026-07-21T09:00:00Z');
    expect(again).toMatchObject({ revision: 2, discount: { percentBp: 500 }, totals: { discountNet: 75_00 } });
    const cancelled = await run('invoice.cancel', { id: first['id'] });
    expect(cancelled['cancellation']).toMatchObject({ discount: { percentBp: 500 }, totals: { discountNet: -75_00 } });
    expect(await rows(`SELECT discount_bp, discount_net FROM document WHERE id = $1`, [cancelled['cancellation'].id])).toEqual([{ discount_bp: 500, discount_net: -75_00 }]);
  });

  it('leaves the key of the share out of the lines of a document without a discount, so older revisions compare equal', async () => {
    const first = await run('invoice.issue', { id: (await draft())['id'] });
    expect(await rows(`SELECT document_lines_json(organization_id, id) -> 0 ->> 'document_discount_net' AS share FROM document WHERE id = $1`, [first['id']])).toEqual([{ share: null }]);
  });
});
