/**
 * The invoice archive on PostgreSQL (migration 0111, ADR-0067): append-only, search, the row hidden once its invoice is a document, the file read and
 * its access log entry, and tenant isolation. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { LEDGER_STORE, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'file_access:read', 'import:write']);
const pdf = (marker: string): string => Buffer.from(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`).toString('base64');

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the invoice archive on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let other: Org;
  let contactId: string;
  let entryIds: string[];
  let paid: string;
  let loose: string;

  const run = async (name: string, input: unknown = {}, as: Org = org): Promise<Record<string, any>> => {
    const actor: Actor = { type: 'user', id: as.user, scopes: SCOPES };
    const result = await executor.execute(name, input, { actor, channel: 'api', organizationId: as.id, now: new Date('2026-07-20T09:00:00Z') });
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const ids = async (input: Record<string, unknown> = {}): Promise<string[]> => ((await run('archived_invoice.list', input))['invoices'] as Array<{ id: string }>).map((row) => row.id);

  const input = (sourceId: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceId,
    number: `RE-${sourceId}`,
    sourceType: 'RE',
    contactId: null,
    customerName: 'Müller & Söhne GmbH',
    buyerAddress: 'Müller & Söhne GmbH\nBeispielgasse 4\n1010 Wien',
    issueDate: '2023-04-02',
    serviceFrom: null,
    serviceTo: null,
    dueDate: null,
    currency: 'EUR',
    netTotal: 100_00,
    taxTotal: 20_00,
    grossTotal: 120_00,
    headerText: null,
    footerText: null,
    lines: [{ description: 'Fotoshooting Frühling', net: 100_00, tax: 20_00, rateBp: 2000 }],
    entryIds: [],
    relatesTo: '2023-04-02',
    ...extra,
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const make = async (name: string): Promise<Org> => {
      const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
      return { id: created.organizationId, user: created.ownerUserId };
    };
    org = await make('archive');
    other = await make('elsewhere');
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    contactId = ((await run('contact.create', { kind: 'company', name: 'Ägidius Bäcker KG', addressLine1: 'Ring 1', postalCode: '5020', city: 'Salzburg', country: 'AT' }))['contact'] as { id: string }).id;
    const accounts = (await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; systemRole: string | null; kind: string }>;
    const bank = accounts.find((account) => account.systemRole === 'bank')!.id;
    const income = accounts.find((account) => account.kind === 'income')!.id;
    entryIds = [];
    for (const day of ['2023-04-10', '2023-05-10']) {
      const draft = await run('journal.draft.create', { entryDate: day, description: 'Payment', lines: [{ accountId: bank, amount: 60_00, currency: 'EUR' }, { accountId: income, amount: -60_00, currency: 'EUR' }] });
      const id = (draft['entry']?.id ?? draft['id']) as string;
      await run('journal.post', { id });
      entryIds.push(id);
    }
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('writes a row once; a second call only adds the missing entry links', async () => {
    const first = await run('archived_invoice.import', input('1', { entryIds: [entryIds[0]], pdfBase64: pdf('one') }));
    expect(first).toMatchObject({ created: true, entriesAdded: 1, fileStored: true, fileShared: false });
    paid = first['id'] as string;
    expect(await run('archived_invoice.import', input('1', { entryIds, pdfBase64: pdf('one') }))).toMatchObject({ id: paid, created: false, entriesAdded: 1, fileStored: false });
    const found = await run('archived_invoice.get', { id: paid });
    expect(found['entries']).toEqual([
      expect.objectContaining({ id: entryIds[0], date: '2023-04-10', amount: 60_00 }),
      expect.objectContaining({ id: entryIds[1], date: '2023-05-10', amount: 60_00 }),
    ]);
    expect(found['invoice']).toMatchObject({ number: 'RE-1', lines: [{ description: 'Fotoshooting Frühling' }] });
    // the same bytes again: no file
    const second = await run('archived_invoice.import', input('2', { number: null, contactId, customerName: null, buyerAddress: null, issueDate: '2024-02-01', currency: 'USD', grossTotal: -50_00, netTotal: null, taxTotal: null, lines: [], pdfBase64: pdf('one') }));
    expect(second).toMatchObject({ fileStored: false, fileShared: true });
    loose = second['id'] as string;
  });

  it('gives the search under "Freigaben" the number, the customer and the total of the invoice an entry pays', async () => {
    const context = { actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api' as const, organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') };
    const id = entryIds[0] as string;
    const found = await new PgUnitOfWork(t.db, []).run(context, (scope) => scope.tx.get(LEDGER_STORE).searchTextOf([id], { receipts: true, invoices: true, bank: true }));
    expect(found.get(id)?.text).toContain('RE-1\nMüller & Söhne GmbH');
    expect(found.get(id)?.amounts).toEqual([120_00]);
  });

  it('finds by number, name, contact, address, line text and amount, newest first, with the number of hits', async () => {
    expect(await ids()).toEqual([loose, paid]);
    expect(await ids({ search: 're-1' })).toEqual([paid]);
    expect(await ids({ search: 'muller sohne' })).toEqual([paid]);
    expect(await ids({ search: 'agidius' })).toEqual([loose]);
    expect(await ids({ search: 'beispielgasse fruhling' })).toEqual([paid]);
    expect(await ids({ search: '120,00' })).toEqual([paid]);
    expect(await ids({ search: '50,00' })).toEqual([loose]);
    expect(await ids({ search: '%' })).toEqual([]);
    expect(await ids({ contactId })).toEqual([loose]);
    expect(await ids({ from: '2024-01-01' })).toEqual([loose]);
    expect(await ids({ to: '2023-12-31' })).toEqual([paid]);
    expect(await ids({ amountFrom: 100_00 })).toEqual([paid]);
    expect(await ids({ amountTo: 60_00 })).toEqual([loose]);
    const page = await run('archived_invoice.list', { limit: 1 });
    expect(page).toMatchObject({ total: 2, nextAfterId: loose });
    expect(await ids({ limit: 1, afterId: loose })).toEqual([paid]);
  });

  it('hands out the file and logs the read with the archived invoice', async () => {
    const file = await run('archived_invoice.get_file', { id: paid });
    expect(file).toMatchObject({ mimeType: 'application/pdf', name: 'RE-1.pdf' });
    const logged = (await t.admin.query('SELECT archived_invoice_id, kind FROM file_access_log WHERE organization_id = $1', [org.id])).rows;
    expect(logged).toEqual([{ archived_invoice_id: paid, kind: 'download' }]);
  });

  it('cannot be changed, deleted or truncated', async () => {
    for (const sql of ['UPDATE archived_invoice SET number = $$x$$', 'DELETE FROM archived_invoice', 'UPDATE archived_invoice_entry SET created_at = now()', 'DELETE FROM archived_invoice_entry']) {
      await expect(inOrganization(t.app, org.id, (client) => client.query(sql), { type: 'user', id: org.user }), sql).rejects.toThrow();
      // the trigger holds against the owner too
      await expect(t.admin.query(sql), sql).rejects.toThrow(/import_kept/);
    }
    await expect(t.admin.query('TRUNCATE archived_invoice_entry')).rejects.toThrow(/import_kept/);
  });

  it('is invisible to another organization', async () => {
    expect(await run('archived_invoice.list', {}, other)).toMatchObject({ invoices: [], total: 0 });
    await expect(run('archived_invoice.get', { id: paid }, other)).rejects.toThrow(/not_found/);
  });

  it('hides a row once its source invoice is a document, and the document gets the PDF', async () => {
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const accounts = (await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; kind: string }>;
    const document = await run('invoice.import_issued', {
      sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: '1', number: 'RE-1', contactId, buyerAddress: null, issueDate: '2026-04-02', serviceFrom: '2026-04-01', serviceTo: '2026-04-01',
      dueDate: null, currency: 'EUR', headerText: null, footerText: null,
      lines: [{ name: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: accounts.find((account) => account.kind === 'income')!.id, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
      totals: { net: 100_00, tax: 20_00, gross: 120_00 }, relatesTo: '2026-04-02', pdfBase64: pdf('one'),
    });
    expect(document).toMatchObject({ fileStored: true });
    expect(await ids()).toEqual([loose]);
    expect((await run('archived_invoice.list', { search: 're-1' }))['total']).toBe(0);
  });
});
