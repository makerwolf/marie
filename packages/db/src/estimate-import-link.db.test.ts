/**
 * The link from an estimate of another system to the invoice made from it, on PostgreSQL (migration 0058; docs/spikes/0017-import-sevdesk-notes.md, "Estimates"):
 * `estimate.import_link` makes the `converted_to` link between an imported estimate and an imported invoice of any status but draft, whatever the status of the
 * estimate; the guard of MARIE's own conversion (an invoice draft) stays; such a link is never deleted or changed.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read', 'audit:read', 'import:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

const pdf = (marker: string): Uint8Array => new TextEncoder().encode(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe.skipIf(!databaseTestsEnabled)('the link of an estimate of another system to its invoice on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;
  let incomeId: string;

  const actor = (): Actor => ({ type: 'user', id: org.user, scopes: SCOPES });
  const ctx = () => ({ actor: actor(), channel: 'api' as const, organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (c: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  let nextSource = 1;
  const importInput = (number: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceKind: 'estimate',
    sourceId: `order-${nextSource++}`,
    number,
    contactId: customer,
    buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
    issueDate: '2019-04-02',
    currency: 'EUR',
    headerText: 'Gerne bieten wir Ihnen an:',
    footerText: null,
    status: 'issued',
    lines: [{ description: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
    totals: { net: 100_00, tax: 20_00, gross: 120_00 },
    rateDate: '2026-07-01',
    pdfBase64: base64(pdf(number)),
    ...extra,
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'imported estimate links', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'imported-estimate-links@example.test', ownerName: 'imported estimate links' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerImportCommands(registry);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    customer = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    incomeId = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  const importInvoice = async (number: string) =>
    (
      await run('invoice.import_issued', {
        sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: `inv-${nextSource++}`, number, contactId: customer, buyerAddress: null, issueDate: '2026-04-02', serviceFrom: '2026-04-01', serviceTo: '2026-04-01', dueDate: '2026-04-16',
        currency: 'EUR', headerText: null, footerText: null, lines: importInput('x').lines, totals: { net: 100_00, tax: 20_00, gross: 120_00 }, relatesTo: '2026-04-02', pdfBase64: base64(pdf(number)),
      })
    )['id'] as string;
  const linkRows = (estimateId: string) => rows(`SELECT * FROM document_link WHERE from_document_id = $1 AND relation = 'converted_to'`, [estimateId]);

  it('links an imported estimate in any status to imported invoices in any status but draft; the estimate keeps its status', async () => {
    const declined = (await run('estimate.import_issued', importInput('AN-2019-0101', { status: 'declined' })))['id'] as string;
    const issued = (await run('estimate.import_issued', importInput('AN-2019-0102')))['id'] as string;
    const first = await importInvoice('RE-2026-0101');
    const second = await importInvoice('RE-2026-0102');
    expect(await run('estimate.import_link', { estimateId: declined, invoiceId: first })).toEqual({ estimateId: declined, invoiceId: first, created: true });
    expect(await run('estimate.import_link', { estimateId: declined, invoiceId: second })).toMatchObject({ created: true });
    expect(await run('estimate.import_link', { estimateId: issued, invoiceId: first })).toMatchObject({ created: true });
    expect(await run('estimate.import_link', { estimateId: declined, invoiceId: first })).toMatchObject({ created: false });
    expect(await linkRows(declined)).toHaveLength(2);
    expect(((await run('estimate.get', { id: declined }))['document'] as { status: string }).status).toBe('declined');
    expect(((await run('estimate.get', { id: issued }))['document'] as { status: string }).status).toBe('issued');
    // the invoice shows the link, too
    const invoice = (await run('invoice.get', { id: first }))['document'] as { status: string; links: Array<{ relation: string }> };
    expect(invoice.links.filter((link) => link.relation === 'converted_to')).toHaveLength(2);
    expect(invoice.status).toBe('issued');
    // an imported invoice that was cancelled or paid is no draft either: the guard only needs an issued document of origin import
  });

  it('refuses a document of MARIE, a draft and the wrong types, in the command and in the database', async () => {
    const estimateId = (await run('estimate.import_issued', importInput('AN-2019-0103')))['id'] as string;
    const invoiceId = await importInvoice('RE-2026-0103');
    const ownDraft = (await run('estimate.draft.create', { contactId: customer, issueDate: '2026-07-10', lines: [{ description: 'Fotoshooting', unitPrice: 100_00 }] }))['id'] as string;
    const ownIssued = (await run('estimate.issue', { id: ownDraft }))['id'] as string;
    const ownInvoice = (await run('invoice.draft.create', { contactId: customer, issueDate: '2026-07-10', lines: [{ description: 'Fotoshooting', unitPrice: 100_00 }] }))['id'] as string;
    expect((await refused('estimate.import_link', { estimateId: ownIssued, invoiceId })).code).toBe('invalid_input');
    expect((await refused('estimate.import_link', { estimateId, invoiceId: ownInvoice })).code).toBe('invalid_input');
    expect((await refused('estimate.import_link', { estimateId: invoiceId, invoiceId: estimateId })).code).toBe('invalid_input');
    // the database refuses what the command would not make: an imported invoice for an estimate of MARIE, and an imported estimate for a draft of MARIE keeps the old rule
    await expect(t.admin.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'converted_to')`, [org.id, ownIssued, invoiceId])).rejects.toThrow(/invoice draft/);
    await expect(t.admin.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'converted_to')`, [org.id, invoiceId, estimateId])).rejects.toThrow(/invoice draft/);
    expect(await linkRows(estimateId)).toHaveLength(0);
  });

  it('never deletes or changes such a link', async () => {
    const estimateId = (await run('estimate.import_issued', importInput('AN-2019-0104')))['id'] as string;
    const invoiceId = await importInvoice('RE-2026-0104');
    await run('estimate.import_link', { estimateId, invoiceId });
    await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [estimateId]))).rejects.toThrow(/never changed or deleted/);
    await expect(t.admin.query(`UPDATE document_link SET to_document_id = from_document_id WHERE from_document_id = $1`, [estimateId])).rejects.toThrow(/never changed or deleted/);
    expect(await linkRows(estimateId)).toHaveLength(1);
  });

  it('keeps the conversion of MARIE: an issued estimate of MARIE is converted to an invoice draft, and the link goes with the draft', async () => {
    const draft = (await run('estimate.draft.create', { contactId: customer, issueDate: '2026-07-10', lines: [{ description: 'Fotoshooting', unitPrice: 100_00 }] }))['id'] as string;
    const issued = (await run('estimate.issue', { id: draft }))['id'] as string;
    const converted = await run('estimate.convert', { id: issued });
    expect(await linkRows(issued)).toHaveLength(1);
    await run('invoice.draft.discard', { id: (converted['invoice'] as { id: string }).id });
    expect(await linkRows(issued)).toHaveLength(0);
  });
});
