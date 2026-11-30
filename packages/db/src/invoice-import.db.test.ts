/**
 * Invoices issued in another system, on PostgreSQL (migration 0028; ADR-0022, section 3): `invoice.import_issued` makes an issued invoice of
 * origin `import` with the number of the other system and the original PDF; the rules of an issued document hold for it (frozen, the status
 * follows the posted payments, numbers are unique); the guarantees for the documents MARIE issues itself are as they were; a payment, a
 * cancellation and sending work, reopening is refused; the migration applies on a database with documents in place.
 */
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, sha256Hex } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'audit:read', 'import:write', 'documents:send']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

/** A PDF that is only a header and a marker: the import takes the bytes as they are, which is what the tests look for. */
const pdf = (marker: string): Uint8Array => new TextEncoder().encode(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe.skipIf(!databaseTestsEnabled)('invoices issued in another system on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let files: InMemoryFileStore;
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
    sourceKind: 'invoice',
    sourceId: `inv-${nextSource++}`,
    number,
    contactId: customer,
    buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
    issueDate: '2026-04-02',
    serviceFrom: '2026-04-01',
    serviceTo: '2026-04-01',
    dueDate: '2026-04-16',
    currency: 'EUR',
    headerText: 'Vielen Dank für Ihren Auftrag.',
    footerText: null,
    lines: [{ description: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
    totals: { net: 100_00, tax: 20_00, gross: 120_00 },
    relatesTo: '2026-04-02',
    pdfBase64: base64(pdf(number)),
    ...extra,
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'imported invoices', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'imported-invoices@example.test', ownerName: 'imported invoices' });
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
    files = new InMemoryFileStore();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    customer = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    incomeId = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('makes an issued invoice with the old number, the original bytes and the origin; no snapshot, no sequence, a revision for the file', async () => {
    const input = importInput('RE-2026-0042');
    const made = await run('invoice.import_issued', input);
    expect(made).toMatchObject({ created: true, number: 'RE-2026-0042', status: 'issued', fileStored: true, fileShared: false, retentionBasis: 'record_date' });
    const row = (await rows(`SELECT * FROM document WHERE id = $1`, [made['id']]))[0];
    expect(row).toMatchObject({
      origin: 'import',
      type: 'invoice',
      status: 'issued',
      number: 'RE-2026-0042',
      number_sequence_id: null,
      sequence_value: null,
      sequence_year: null,
      organization_snapshot: null,
      contact_snapshot: null,
      tax_profile_snapshot: null,
      legal_notes: null,
      rendering: null,
      acknowledged_warnings: null,
      buyer_address: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
      contact_id: customer,
    });
    expect(row.issued_at).not.toBeNull();
    // the file is the original, byte for byte, and its hash is the document's
    const file = (await run('invoice.get_file', { id: made['id'] })) as { sha256: string; contentBase64: string; name: string };
    expect(Buffer.from(file.contentBase64, 'base64').equals(Buffer.from(input.pdfBase64, 'base64'))).toBe(true);
    expect(file.sha256).toBe(sha256Hex(pdf('RE-2026-0042')));
    expect(row.content_hash.trim()).toBe(file.sha256);
    expect((await rows(`SELECT source, mime_type, retain_until::text AS retain_until FROM file WHERE id = $1`, [row.rendered_pdf_file_id]))[0]).toMatchObject({ source: 'import', mime_type: 'application/pdf' });
    // the reference is there, of target type document, and revision 1 has no snapshot
    expect((await rows(`SELECT source_kind, source_id, source_number, target_type FROM external_reference WHERE target_id = $1`, [made['id']]))[0]).toMatchObject({ source_kind: 'invoice', source_number: 'RE-2026-0042', target_type: 'document' });
    expect((await rows(`SELECT revision, origin, organization_snapshot, contact_snapshot, number FROM document_revision WHERE document_id = $1`, [made['id']]))).toEqual([
      { revision: 1, origin: 'import', organization_snapshot: null, contact_snapshot: null, number: 'RE-2026-0042' },
    ]);
    // read back: origin, contact, totals as the source has them, the original lines
    const got = (await run('invoice.get', { id: made['id'] }))['document'];
    expect(got).toMatchObject({ origin: 'import', status: 'issued', number: 'RE-2026-0042', contactId: customer, contactName: 'Beispiel Handels GmbH', buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien', embeddedXml: null, openAmount: 120_00, organizationSnapshot: null });
    expect(got['totals']).toMatchObject({ net: 100_00, tax: 20_00, gross: 120_00, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }] });
    expect(got['lines'][0]).toMatchObject({ description: 'Fotoshooting', net: 100_00, tax: 20_00, gross: 120_00, accountId: incomeId, rateBp: 2000 });
    // the list and its filters keep working
    const listed = (await run('invoice.list', { search: 'RE-2026-0042' }))['documents'] as Array<Record<string, any>>;
    expect(listed.map((document) => document['id'])).toEqual([made['id']]);
    expect(((await run('invoice.list', { status: 'issued' }))['documents'] as Array<Record<string, any>>).map((document) => document['origin'])).toContain('import');
  });

  it('is idempotent: the same source record again changes nothing; the same number from another record is refused', async () => {
    const input = importInput('RE-2026-0043');
    const first = await run('invoice.import_issued', input);
    const before = (await rows(`SELECT count(*)::int AS n FROM document`))[0].n;
    const second = await run('invoice.import_issued', input);
    expect(second).toMatchObject({ id: first['id'], created: false, number: 'RE-2026-0043', fileStored: false });
    expect((await rows(`SELECT count(*)::int AS n FROM document`))[0].n).toBe(before);
    expect((await refused('invoice.import_issued', importInput('RE-2026-0043'))).code).toBe('number_conflict');
    expect((await rows(`SELECT count(*)::int AS n FROM external_reference WHERE target_type = 'document'`))[0].n).toBeGreaterThanOrEqual(2);
  });

  it('is frozen like an issued document: no change, no delete, the origin never changes; the guards of the documents MARIE issues are as before', async () => {
    const made = await run('invoice.import_issued', importInput('RE-2026-0044'));
    const id = made['id'] as string;
    await expect(asApp((c) => c.query(`UPDATE document SET header_text = 'changed' WHERE id = $1`, [id]))).rejects.toThrow(/an issued document cannot be changed/);
    await expect(asApp((c) => c.query(`UPDATE document SET number = 'RE-9' WHERE id = $1`, [id]))).rejects.toThrow(/cannot be changed/);
    await expect(asApp((c) => c.query(`UPDATE document SET origin = 'marie' WHERE id = $1`, [id]))).rejects.toThrow(/origin/);
    await expect(asApp((c) => c.query(`DELETE FROM document WHERE id = $1`, [id]))).rejects.toThrow(/never deleted/);
    await expect(asApp((c) => c.query(`UPDATE document_line SET net = 1 WHERE document_id = $1`, [id]))).rejects.toThrow(/lines of an issued document/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'paid' WHERE id = $1`, [id]))).rejects.toThrow(/follows its posted payments/);
    // a document of MARIE cannot claim to be imported later, or be issued without its sequence and snapshots
    const draft = await run('invoice.draft.create', { contactId: customer, lines: [{ description: 'x', unitPrice: 50_00 }] });
    await expect(asApp((c) => c.query(`UPDATE document SET origin = 'import' WHERE id = $1`, [draft['id']]))).rejects.toThrow(/origin/);
    await expect(
      asApp((c) => c.query(`UPDATE document SET status = 'issued', number = 'X-1', rendered_pdf_file_id = NULL WHERE id = $1`, [draft['id']])),
    ).rejects.toThrow();
    const issued = await run('invoice.issue', { id: draft['id'] });
    expect(issued['origin']).toBe('marie');
    expect(issued['organizationSnapshot']).not.toBeNull();
    expect((await rows(`SELECT number_sequence_id IS NOT NULL AS has_sequence FROM document WHERE id = $1`, [draft['id']]))[0].has_sequence).toBe(true);
  });

  it('refuses at the database what the command layer refuses: an imported row without its reference does not commit; a number is unique among invoices; an invoice without a contact is imported only', async () => {
    const insertImported = (number: string, withReference: boolean) =>
      asApp(async (c) => {
        const inserted = await c.query(
          `INSERT INTO document (organization_id, type, origin, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
           VALUES ($1, 'invoice', 'import', $2, '2026-04-02', '2026-04-02', '2026-04-02', 'EUR', 'de-AT', 'net', 100, 20, 120, '{"net":100,"tax":20,"gross":120,"byRate":[]}'::jsonb) RETURNING id`,
          [org.id, customer],
        );
        const id = inserted.rows[0].id as string;
        await c.query(
          `INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
           VALUES ($1, $2, 1, 'x', 1000, 'piece', 100, $3, 'AT:vat.standard', 2000, 100, 0, 100, 20, 120)`,
          [org.id, id, incomeId],
        );
        await c.query(`UPDATE document SET status = 'issued', number = $2 WHERE id = $1`, [id, number]);
        if (withReference) {
          await c.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'invoice', $2, 'document', $3)`, [org.id, `sql-${number}`, id]);
        }
      });
    await expect(insertImported('RE-2026-0050', false)).rejects.toThrow(/needs its external reference/);
    expect((await rows(`SELECT count(*)::int AS n FROM document WHERE number = 'RE-2026-0050'`))[0].n).toBe(0);
    await insertImported('RE-2026-0050', true);
    await expect(insertImported('RE-2026-0050', true)).rejects.toThrow();
    // the number of an imported invoice is unique among invoices of MARIE, too: its own sequence refuses to give it out
    await run('number_sequence.set', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 51 });
    const draft50 = await run('invoice.draft.create', { contactId: customer, issueDate: '2026-04-20', lines: [{ description: 'x', unitPrice: 10_00 }] });
    await run('number_sequence.set', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 52 });
    expect((await run('invoice.issue', { id: draft50['id'] }))['number']).toBe('RE-2026-0052');
    // a contact-less document of MARIE does not exist
    await expect(asApp((c) => c.query(`UPDATE document SET contact_id = NULL WHERE id = $1`, [draft50['id']]))).rejects.toThrow();
    const colliding = await run('invoice.draft.create', { contactId: customer, issueDate: '2026-04-21', lines: [{ description: 'y', unitPrice: 10_00 }] });
    // force the sequence onto an imported number through the table (the owner role is not the application role): the allocation refuses it
    await t.admin.query(`UPDATE number_sequence SET next_value = 50 WHERE organization_id = $1 AND scope = 'invoice'`, [org.id]);
    expect((await refused('invoice.issue', { id: colliding['id'] })).code).toBe('number_conflict');
    expect((await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id]))[0].n).toBe(50);
    await t.admin.query(`UPDATE number_sequence SET next_value = 60 WHERE organization_id = $1 AND scope = 'invoice'`, [org.id]);
  });

  it('is paid, partly and in full, the ordinary way: the status follows the posted payments; a payment can be reversed', async () => {
    const made = await run('invoice.import_issued', importInput('RE-2026-0070'));
    const id = made['id'] as string;
    const part = await run('invoice.record_payment', { id, paymentDate: '2026-05-05', amount: 50_00, account: 'bank' });
    expect(part['entry'].description).toContain('RE-2026-0070');
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [id]))[0].status).toBe('issued');
    await run('journal.post', { id: part['entry'].id });
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [id]))[0].status).toBe('partly_paid');
    const rest = await run('invoice.record_payment', { id, paymentDate: '2026-05-20', amount: 70_00, account: 'bank' });
    await run('journal.post', { id: rest['entry'].id });
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [id]))[0].status).toBe('paid');
    // the entry counts like any other: source type document, VAT on the tax point of the payment
    expect((await rows(`SELECT source_type, status FROM journal_entry WHERE id = $1`, [rest['entry'].id]))[0]).toMatchObject({ source_type: 'document', status: 'posted' });
    await run('journal.reverse', { id: rest['entry'].id });
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [id]))[0].status).toBe('partly_paid');
    // a refund, and a refusal to pay more than is open
    await expect(run('invoice.record_payment', { id, paymentDate: '2026-06-01', amount: 80_00, account: 'bank' })).rejects.toThrow(/overpayment/);
  });

  it('an invoice whose supply lies before what the country module knows comes in with the codes of its payment date, and is paid by payment date (ADR-0022, section 3)', async () => {
    const old = { issueDate: '2024-12-10', serviceFrom: '2024-12-10', serviceTo: '2024-12-10', dueDate: null, relatesTo: '2026-03-05' };
    // the codes are looked up for the end of the service period, which the Austrian module does not know: refused
    expect(await refused('invoice.import_issued', importInput('RE-2024-0099', old))).toMatchObject({ status: 'rejected', code: 'outside_knowledge' });
    // with the date of the payment: the invoice comes in, with its own dates
    const made = await run('invoice.import_issued', importInput('RE-2024-0099', { ...old, rateDate: '2026-03-05' }));
    expect(made).toMatchObject({ created: true, status: 'issued' });
    expect((await rows(`SELECT issue_date::text AS issue_date, service_date_to::text AS service_to FROM document WHERE id = $1`, [made['id']]))[0]).toEqual({ issue_date: '2024-12-10', service_to: '2024-12-10' });
    // a payment is booked on the end of the service period by default: refused; by payment date it is booked
    expect(await refused('invoice.record_payment', { id: made['id'], paymentDate: '2026-03-05', amount: 120_00, account: 'bank' })).toMatchObject({ status: 'rejected' });
    const paid = await run('invoice.record_payment', { id: made['id'], paymentDate: '2026-03-05', amount: 120_00, account: 'bank', rateByPaymentDate: true });
    expect(paid['entry']).toMatchObject({ status: 'draft', entryDate: '2026-03-05' });
    await run('journal.post', { id: paid['entry'].id });
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [made['id']]))[0].status).toBe('paid');
    const taxLine = (await rows(`SELECT tax_code, tax_rate_bp, tax_point_date::text AS point FROM journal_line WHERE entry_id = $1 AND tax_code IS NOT NULL`, [paid['entry'].id]))[0];
    expect(taxLine).toMatchObject({ tax_code: 'AT:vat.standard', tax_rate_bp: 2000, point: '2026-03-05' });
  });

  it('cannot be reopened: the command says imported_document, the database refuses the episode and the status change as well', async () => {
    const made = await run('invoice.import_issued', importInput('RE-2026-0071'));
    expect((await refused('invoice.reopen', { id: made['id'] })).code).toBe('imported_document');
    const got = await run('invoice.get', { id: made['id'] });
    expect(got['reopen']).toMatchObject({ allowed: false, reasonCode: 'imported' });
    await expect(asApp((c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie) VALUES ($1, $2, 1, NULL, 'until_released', false)`, [org.id, made['id']]))).rejects.toThrow(/cannot be reopened/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'reopened' WHERE id = $1`, [made['id']]))).rejects.toThrow(/cannot be reopened/);
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [made['id']]))[0].status).toBe('issued');
  });

  it('is cancelled by a cancellation document of MARIE with its own number, which names the old number; one with payments is refused until they are gone', async () => {
    const made = await run('invoice.import_issued', importInput('RE-2026-0072'));
    const cancelled = await run('invoice.cancel', { id: made['id'], reason: 'Doppelt erfasst' });
    expect(cancelled['original']).toMatchObject({ status: 'cancelled', number: 'RE-2026-0072', origin: 'import' });
    expect(cancelled['cancellation']).toMatchObject({ type: 'cancellation', origin: 'marie', status: 'issued' });
    expect(cancelled['cancellation']['number']).toMatch(/^ST-/);
    expect((await run('invoice.get', { id: cancelled['cancellation']['id'] }))['document']['links']).toEqual([expect.objectContaining({ relation: 'cancels', toNumber: 'RE-2026-0072' })]);
    expect(cancelled['cancellation']['organizationSnapshot']).toMatchObject({ legalName: PROFILE.legalName });
    expect(cancelled['cancellation']['contactSnapshot']).toMatchObject({ contactId: customer, name: 'Beispiel Handels GmbH' });
    // the cancellation is a document of MARIE: rendered by it, with its own file
    expect((await run('invoice.get_file', { id: cancelled['cancellation']['id'] }))['mimeType']).toBe('application/pdf');
    const paid = await run('invoice.import_issued', importInput('RE-2026-0073'));
    const payment = await run('invoice.record_payment', { id: paid['id'], paymentDate: '2026-05-05', amount: 120_00, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    expect((await refused('invoice.cancel', { id: paid['id'] })).code).toBe('has_payments');
  });

  it('comes in without a PDF (flagged by the caller, never rendered), and without a contact (the address as printed is kept; cancelling needs a contact)', async () => {
    const bare = await run('invoice.import_issued', importInput('RE-2026-0080', { pdfBase64: undefined, contactId: null }));
    expect(bare).toMatchObject({ created: true, status: 'issued', fileStored: false });
    const row = (await rows(`SELECT rendered_pdf_file_id, content_hash, contact_id, buyer_address FROM document WHERE id = $1`, [bare['id']]))[0];
    expect(row).toMatchObject({ rendered_pdf_file_id: null, content_hash: null, contact_id: null, buyer_address: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien' });
    expect((await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [bare['id']]))[0].n).toBe(0);
    const got = (await run('invoice.get', { id: bare['id'] }))['document'];
    expect(got).toMatchObject({ contactId: null, contactName: 'Beispiel Handels GmbH', pdfFileId: null, origin: 'import' });
    expect((await refused('invoice.get_file', { id: bare['id'] })).code).toBe('file_not_found');
    expect((await refused('invoice.cancel', { id: bare['id'] })).code).toBe('imported_without_contact');
    // it can be paid
    const payment = await run('invoice.record_payment', { id: bare['id'], paymentDate: '2026-05-05', amount: 120_00, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [bare['id']]))[0].status).toBe('paid');
    // the same bytes held by another file: the invoice comes in without its file and says so
    const first = await run('invoice.import_issued', importInput('RE-2026-0081'));
    expect(first['fileStored']).toBe(true);
    const twin = await run('invoice.import_issued', importInput('RE-2026-0082', { pdfBase64: base64(pdf('RE-2026-0081')) }));
    expect(twin).toMatchObject({ created: true, fileStored: false, fileShared: true });
  });

  it('refuses what is not an invoice of this organization: a file that is not a PDF, an expense account, an input-only tax code, lines that do not add up, a foreign currency', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const expense = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; kind: string }>).find((account) => account.kind === 'expense')?.id as string;
    expect((await refused('invoice.import_issued', importInput('RE-2026-0090', { pdfBase64: png }))).code).toBe('invalid_input');
    expect((await refused('invoice.import_issued', importInput('RE-2026-0091', { lines: [{ ...importInput('x').lines[0], accountId: expense }] }))).code).toBe('invalid_line');
    expect((await refused('invoice.import_issued', importInput('RE-2026-0092', { lines: [{ ...importInput('x').lines[0], taxCodeKey: 'AT:vat.input.none' }] }))).code).toBe('tax_code_not_allowed');
    expect((await refused('invoice.import_issued', importInput('RE-2026-0093', { totals: { net: 100_00, tax: 20_00, gross: 121_00 } }))).code).toBe('validation_failed');
    expect((await refused('invoice.import_issued', importInput('RE-2026-0094', { currency: 'USD' }))).code).toBe('foreign_currency_unsupported');
    expect((await rows(`SELECT count(*)::int AS n FROM document WHERE number LIKE 'RE-2026-009%'`))[0].n).toBe(0);
    // nothing of a refused import stays: no reference, no file row
    expect((await rows(`SELECT count(*)::int AS n FROM external_reference WHERE source_number LIKE 'RE-2026-009%'`))[0].n).toBe(0);
  });

  it('finds invoices by number with the reference they were imported from', async () => {
    const found = (await run('invoice.find_by_number', { numbers: ['RE-2026-0042', 'RE-2026-0052', 'nope'] }))['found'] as Array<Record<string, any>>;
    expect(found.map((hit) => [hit['number'], hit['origin'], hit['reference'] === null ? null : hit['reference'].sourceKind])).toEqual([
      ['RE-2026-0042', 'import', 'invoice'],
      ['RE-2026-0052', 'marie', null],
    ]);
  });

  // --- cancellations issued in another system (migration 0029) ------------------------------------------------------------

  let nextCancellation = 1;
  const cancellationInput = (invoiceId: string, number: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceKind: 'cancellation',
    sourceId: `st-${nextCancellation++}`,
    invoiceId,
    number,
    issueDate: '2026-04-10',
    pdfBase64: base64(pdf(number)),
    ...extra,
  });
  const documentRow = async (id: string) => (await rows(`SELECT * FROM document WHERE id = $1`, [id]))[0];

  it('brings in the cancellation of an imported invoice: issued, origin import, its own number and original file, the lines negated, linked, the invoice cancelled', async () => {
    const invoice = await run('invoice.import_issued', importInput('RE-2026-0100'));
    const sequenceBefore = await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'cancellation'`, [org.id]);
    const input = cancellationInput(invoice['id'], 'GS-2026-0001', { headerText: 'Storniert auf Wunsch' });
    const made = await run('invoice.import_cancellation', input);
    expect(made['created']).toBe(true);
    expect(made['cancellation']).toMatchObject({ type: 'cancellation', origin: 'import', status: 'issued', number: 'GS-2026-0001', kind: 'regular', contactId: customer, buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien', issueDate: '2026-04-10', organizationSnapshot: null, contactSnapshot: null, embeddedXml: null });
    expect(made['original']).toMatchObject({ id: invoice['id'], status: 'cancelled', number: 'RE-2026-0100', origin: 'import', openAmount: 0 });
    const row = await documentRow(made['cancellation'].id);
    expect(row).toMatchObject({ origin: 'import', type: 'cancellation', number: 'GS-2026-0001', number_sequence_id: null, sequence_value: null, sequence_year: null, organization_snapshot: null, tax_profile_snapshot: null, legal_notes: null, rendering: null, header_text: 'Storniert auf Wunsch' });
    expect(Number(row.net_total)).toBe(-100_00);
    expect(Number(row.tax_total)).toBe(-20_00);
    expect(Number(row.gross_total)).toBe(-120_00);
    // the lines and the totals are the invoice's, negated, the way a cancellation of MARIE carries them
    const got = (await run('invoice.get', { id: made['cancellation'].id }))['document'];
    expect(got['totals']).toMatchObject({ net: -100_00, tax: -20_00, gross: -120_00, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: -100_00, tax: -20_00 }] });
    expect(got['lines'][0]).toMatchObject({ description: 'Fotoshooting', quantityMilli: -1000, net: -100_00, tax: -20_00, gross: -120_00, accountId: incomeId });
    expect(got['links']).toEqual([expect.objectContaining({ relation: 'cancels', fromNumber: 'GS-2026-0001', toNumber: 'RE-2026-0100' })]);
    // the original file, byte for byte, and revision 1 without snapshots
    const file = (await run('invoice.get_file', { id: made['cancellation'].id })) as { sha256: string; contentBase64: string };
    expect(Buffer.from(file.contentBase64, 'base64').equals(Buffer.from(input.pdfBase64, 'base64'))).toBe(true);
    expect((await rows(`SELECT source, mime_type FROM file WHERE id = $1`, [row.rendered_pdf_file_id]))[0]).toMatchObject({ source: 'import', mime_type: 'application/pdf' });
    expect((await rows(`SELECT revision, origin, organization_snapshot, number FROM document_revision WHERE document_id = $1`, [row.id]))).toEqual([{ revision: 1, origin: 'import', organization_snapshot: null, number: 'GS-2026-0001' }]);
    expect((await rows(`SELECT source_kind, source_number, target_type FROM external_reference WHERE target_id = $1`, [row.id]))[0]).toMatchObject({ source_kind: 'cancellation', source_number: 'GS-2026-0001', target_type: 'document' });
    // nothing was taken from the sequence of MARIE
    expect(await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'cancellation'`, [org.id])).toEqual(sequenceBefore);
    // the cancelled invoice is frozen, cannot be paid, and the invoice number is still found as an invoice
    expect((await documentRow(invoice['id'])).status).toBe('cancelled');
    expect((await run('invoice.find_by_number', { numbers: ['GS-2026-0001', 'RE-2026-0100'] }))['found']).toEqual([expect.objectContaining({ number: 'RE-2026-0100', origin: 'import' })]);
    // the other lookup finds the cancellation by its number, with the reference it came from, and not the invoice
    expect((await run('invoice.find_cancellation_by_number', { numbers: ['GS-2026-0001', 'RE-2026-0100'] }))['found']).toEqual([
      expect.objectContaining({ number: 'GS-2026-0001', id: made['cancellation'].id, origin: 'import', reference: { sourceSystem: 'sevdesk', sourceKind: 'cancellation', sourceId: input.sourceId } }),
    ]);
  });

  it('works without a PDF and for an invoice without a contact (MARIE renders nothing); the file of an unpaid invoice that came without one stays absent', async () => {
    const invoice = await run('invoice.import_issued', importInput('RE-2026-0101', { contactId: null, pdfBase64: undefined }));
    expect((await refused('invoice.cancel', { id: invoice['id'] })).code).toBe('imported_without_contact');
    const made = await run('invoice.import_cancellation', cancellationInput(invoice['id'], 'GS-2026-0002', { pdfBase64: undefined, language: 'en' }));
    expect(made['created']).toBe(true);
    expect(made['cancellation']).toMatchObject({ type: 'cancellation', origin: 'import', contactId: null, contactName: 'Beispiel Handels GmbH', buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien', pdfFileId: null, language: 'en' });
    expect(made['original']['status']).toBe('cancelled');
    const row = await documentRow(made['cancellation'].id);
    expect(row).toMatchObject({ rendered_pdf_file_id: null, content_hash: null, contact_id: null });
    expect((await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [row.id]))[0].n).toBe(0);
    expect((await refused('invoice.get_file', { id: row.id })).code).toBe('file_not_found');
  });

  it('is idempotent by the external reference: the same source record again changes nothing and answers created false', async () => {
    const invoice = await run('invoice.import_issued', importInput('RE-2026-0102'));
    const input = cancellationInput(invoice['id'], 'GS-2026-0003');
    const first = await run('invoice.import_cancellation', input);
    const before = [(await rows(`SELECT count(*)::int AS n FROM document`))[0].n, (await rows(`SELECT count(*)::int AS n FROM external_reference`))[0].n, (await rows(`SELECT count(*)::int AS n FROM file`))[0].n];
    const second = await run('invoice.import_cancellation', input);
    expect(second['created']).toBe(false);
    expect(second['cancellation']).toMatchObject({ id: first['cancellation'].id, number: 'GS-2026-0003', status: 'issued' });
    expect(second['original']).toMatchObject({ id: invoice['id'], status: 'cancelled' });
    expect([(await rows(`SELECT count(*)::int AS n FROM document`))[0].n, (await rows(`SELECT count(*)::int AS n FROM external_reference`))[0].n, (await rows(`SELECT count(*)::int AS n FROM file`))[0].n]).toEqual(before);
  });

  it('refuses with a clear code: not imported, payments, cancelled already, not an invoice, dated before the invoice, a number in use, not a PDF; nothing of a refusal stays', async () => {
    const documentsBefore = (await rows(`SELECT count(*)::int AS n FROM document`))[0].n;
    const referencesBefore = (await rows(`SELECT count(*)::int AS n FROM external_reference`))[0].n;
    // an invoice issued by MARIE is cancelled with invoice.cancel
    const own = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, issueDate: '2026-04-05', lines: [{ description: 'z', unitPrice: 10_00 }] }))['id'] });
    expect((await refused('invoice.import_cancellation', cancellationInput(own['id'], 'GS-2026-0110'))).code).toBe('not_imported');
    // payments
    const paid = await run('invoice.import_issued', importInput('RE-2026-0103'));
    const payment = await run('invoice.record_payment', { id: paid['id'], paymentDate: '2026-05-05', amount: 120_00, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    expect((await refused('invoice.import_cancellation', cancellationInput(paid['id'], 'GS-2026-0111'))).code).toBe('has_payments');
    // cancelled already, by this system or by MARIE
    const cancelledHere = await run('invoice.import_issued', importInput('RE-2026-0104'));
    const first = await run('invoice.import_cancellation', cancellationInput(cancelledHere['id'], 'GS-2026-0112'));
    expect((await refused('invoice.import_cancellation', cancellationInput(cancelledHere['id'], 'GS-2026-0113'))).code).toBe('already_cancelled');
    const cancelledByMarie = await run('invoice.import_issued', importInput('RE-2026-0105'));
    await run('invoice.cancel', { id: cancelledByMarie['id'] });
    expect((await refused('invoice.import_cancellation', cancellationInput(cancelledByMarie['id'], 'GS-2026-0114'))).code).toBe('already_cancelled');
    // not an invoice at all
    expect((await refused('invoice.import_cancellation', cancellationInput(first['cancellation'].id, 'GS-2026-0115'))).code).toBe('wrong_status');
    expect((await refused('invoice.import_cancellation', cancellationInput('019f0000-0000-7000-8000-000000000000', 'GS-2026-0116'))).code).toBe('not_found');
    // dated before the invoice, and a number another cancellation has (imported, or of MARIE)
    const open = await run('invoice.import_issued', importInput('RE-2026-0106'));
    expect((await refused('invoice.import_cancellation', cancellationInput(open['id'], 'GS-2026-0117', { issueDate: '2026-04-01' }))).code).toBe('invalid_input');
    expect((await refused('invoice.import_cancellation', cancellationInput(open['id'], 'GS-2026-0112'))).code).toBe('number_conflict');
    const marieNumber = (await run('invoice.get', { id: cancelledByMarie['id'] }))['document']['links'][0]['fromNumber'] as string;
    expect(marieNumber).toMatch(/^ST-/);
    expect((await refused('invoice.import_cancellation', cancellationInput(open['id'], marieNumber))).code).toBe('number_conflict');
    // an original that is not a PDF
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    expect((await refused('invoice.import_cancellation', cancellationInput(open['id'], 'GS-2026-0118', { pdfBase64: png }))).code).toBe('invalid_input');
    // the open invoice is as it was, and only the two cancellations that were accepted (and the one of MARIE) exist
    expect((await documentRow(open['id'])).status).toBe('issued');
    expect((await rows(`SELECT count(*)::int AS n FROM external_reference WHERE source_number LIKE 'GS-2026-011%' AND source_number <> 'GS-2026-0112'`))[0].n).toBe(0);
    // own + paid + cancelledHere + its cancellation + cancelledByMarie + its cancellation + open: 7 documents; references: 4 invoices + 1 cancellation
    expect((await rows(`SELECT count(*)::int AS n FROM document`))[0].n).toBe(documentsBefore + 7);
    expect((await rows(`SELECT count(*)::int AS n FROM external_reference`))[0].n).toBe(referencesBefore + 4 + 1);
  });

  it('frozen, never reopened, linked to imported invoices only, its number unique among cancellations and refused by MARIE\'s own cancellation sequence', async () => {
    const invoice = await run('invoice.import_issued', importInput('RE-2026-0120'));
    const made = await run('invoice.import_cancellation', cancellationInput(invoice['id'], 'ST-2026-0050'));
    const id = made['cancellation'].id as string;
    await expect(asApp((c) => c.query(`UPDATE document SET header_text = 'changed' WHERE id = $1`, [id]))).rejects.toThrow(/an issued document cannot be changed/);
    await expect(asApp((c) => c.query(`UPDATE document SET number = 'ST-1' WHERE id = $1`, [id]))).rejects.toThrow(/cannot be changed/);
    await expect(asApp((c) => c.query(`UPDATE document SET origin = 'marie' WHERE id = $1`, [id]))).rejects.toThrow(/origin/);
    await expect(asApp((c) => c.query(`DELETE FROM document WHERE id = $1`, [id]))).rejects.toThrow(/never deleted/);
    await expect(asApp((c) => c.query(`UPDATE document_line SET net = 1 WHERE document_id = $1`, [id]))).rejects.toThrow(/lines of an issued document/);
    await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [id]))).rejects.toThrow(/never changed or deleted/);
    // no reopening, whichever way
    expect((await refused('invoice.reopen', { id })).code).toBe('wrong_status');
    await expect(asApp((c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie) VALUES ($1, $2, 1, NULL, 'until_released', false)`, [org.id, id]))).rejects.toThrow(/cannot be reopened|only an invoice can be reopened/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'reopened' WHERE id = $1`, [id]))).rejects.toThrow(/cannot be reopened|only an invoice can be reopened/);
    // the database: an imported cancellation without its link does not commit; one that cancels an invoice of MARIE is refused
    const insertImported = (number: string, target: string | null) =>
      asApp(async (c) => {
        const inserted = await c.query(
          `INSERT INTO document (organization_id, type, origin, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
           VALUES ($1, 'cancellation', 'import', $2, '2026-04-02', '2026-04-02', '2026-04-02', 'EUR', 'de-AT', 'net', -100, -20, -120, '{"net":-100,"tax":-20,"gross":-120,"byRate":[]}'::jsonb) RETURNING id`,
          [org.id, customer],
        );
        const cancellationId = inserted.rows[0].id as string;
        await c.query(
          `INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
           VALUES ($1, $2, 1, 'x', -1000, 'piece', 100, $3, 'AT:vat.standard', 2000, 100, 0, -100, -20, -120)`,
          [org.id, cancellationId, incomeId],
        );
        await c.query(`UPDATE document SET status = 'issued', number = $2 WHERE id = $1`, [cancellationId, number]);
        await c.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'cancellation', $2, 'document', $3)`, [org.id, `sql-${number}`, cancellationId]);
        if (target !== null) await c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'cancels')`, [org.id, cancellationId, target]);
      });
    const another = await run('invoice.import_issued', importInput('RE-2026-0121'));
    await expect(insertImported('GS-2026-0900', null)).rejects.toThrow(/must be linked to the invoice it cancels/);
    await expect(insertImported('ST-2026-0050', another['id'])).rejects.toThrow(/document_cancellation_number_unique/);
    const own = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, issueDate: '2026-04-06', lines: [{ description: 'q', unitPrice: 10_00 }] }))['id'] });
    await expect(insertImported('GS-2026-0901', own['id'])).rejects.toThrow(/only cancel an invoice that was issued in another system/);
    await insertImported('GS-2026-0902', another['id']);
    expect((await documentRow(another['id'])).status).toBe('cancelled');
    expect((await rows(`SELECT count(*)::int AS n FROM document WHERE number IN ('GS-2026-0900', 'GS-2026-0901')`))[0].n).toBe(0);
    // MARIE's own cancellation sequence does not give out a number an imported cancellation has
    const toCancel = await run('invoice.import_issued', importInput('RE-2026-0122'));
    await t.admin.query(`UPDATE number_sequence SET next_value = 50 WHERE organization_id = $1 AND scope = 'cancellation'`, [org.id]);
    expect((await refused('invoice.cancel', { id: toCancel['id'] })).code).toBe('number_conflict');
    expect((await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'cancellation'`, [org.id]))[0].n).toBe(50);
    expect((await documentRow(toCancel['id'])).status).toBe('issued');
    await t.admin.query(`UPDATE number_sequence SET next_value = 60 WHERE organization_id = $1 AND scope = 'cancellation'`, [org.id]);
    expect((await run('invoice.cancel', { id: toCancel['id'] }))['cancellation']['number']).toBe('ST-2026-0060');
  });

  it('an imported advance invoice has kind advance (ADR-0023): returned by get and list, never changes, idempotent; everything else is as for any invoice', async () => {
    const input = importInput('RE-2026-0130', { importedAs: 'advance_invoice' });
    const made = await run('invoice.import_issued', input);
    expect(made).toMatchObject({ created: true, status: 'issued' });
    expect((await documentRow(made['id'])).kind).toBe('advance');
    expect((await run('invoice.get', { id: made['id'] }))['document']).toMatchObject({ kind: 'advance', expectedSupply: null, origin: 'import', number: 'RE-2026-0130' });
    const listed = (await run('invoice.list', { search: 'RE-2026-0130' }))['documents'] as Array<Record<string, any>>;
    expect(listed.map((document) => [document['id'], document['kind']])).toEqual([[made['id'], 'advance']]);
    // the second call changes nothing and the mark stays
    const again = await run('invoice.import_issued', input);
    expect(again).toMatchObject({ id: made['id'], created: false });
    expect((await documentRow(made['id'])).kind).toBe('advance');
    // an ordinary import is a regular invoice; so is a document of MARIE
    const ordinary = await run('invoice.import_issued', importInput('RE-2026-0131'));
    expect((await run('invoice.get', { id: ordinary['id'] }))['document']['kind']).toBe('regular');
    const draft = await run('invoice.draft.create', { contactId: customer, issueDate: '2026-04-07', lines: [{ description: 'm', unitPrice: 10_00 }] });
    expect((await run('invoice.get', { id: draft['id'] }))['document']['kind']).toBe('regular');
    // never changes once the document has a number; a value outside the three kinds is refused
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'regular' WHERE id = $1`, [made['id']]))).rejects.toThrow();
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'advance' WHERE id = $1`, [ordinary['id']]))).rejects.toThrow();
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'final_invoice' WHERE id = $1`, [draft['id']]))).rejects.toThrow();
    // paid like any invoice
    const payment = await run('invoice.record_payment', { id: made['id'], paymentDate: '2026-05-05', amount: 120_00, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    expect((await documentRow(made['id'])).status).toBe('paid');
    // an imported cancellation carries no mark
    const advance = await run('invoice.import_issued', importInput('RE-2026-0132', { importedAs: 'advance_invoice' }));
    const cancelled = await run('invoice.import_cancellation', cancellationInput(advance['id'], 'GS-2026-0132'));
    expect(cancelled['cancellation']['kind']).toBe('regular');
    expect(cancelled['original']).toMatchObject({ kind: 'advance', status: 'cancelled' });
  });

  describe('migration 0029', () => {
    it('applies on a database with documents in place: they stay as they were; origin import is allowed for a cancellation from then on; the rules for documents of MARIE are as before', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0029-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0029')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        const before = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(before.applied.at(-1)).toMatch(/^0028_/);
        const organization = await seedOrganization(blank.admin);
        const contact = (await blank.admin.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Thud Handels GmbH', true) RETURNING id`, [organization])).rows[0].id as string;
        const sequences = new Map<string, string>();
        for (const [scope, pattern] of [['invoice', '{YYYY}-{seq:4}'], ['cancellation', 'ST-{YYYY}-{seq:4}']] as const) {
          sequences.set(scope, (await blank.admin.query(`INSERT INTO number_sequence (organization_id, scope, pattern, reset, next_value, last_year) VALUES ($1, $2, $3, 'yearly', 2, 2026) RETURNING id`, [organization, scope, pattern])).rows[0].id as string);
        }
        const file = async (letter: string) =>
          (
            await blank.admin.query(
              `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
               VALUES ($1, repeat($2, 64), 10, 'application/pdf', 'x.pdf', repeat($2, 2) || '/' || repeat($2, 64), 'generated', '2033-12-31', 'user', 'seed') RETURNING id`,
              [organization, letter],
            )
          ).rows[0].id as string;
        const seedDocument = async (type: string, number: string, scope: string, letter: string) =>
          blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, number_sequence_id, sequence_value, sequence_year, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode,
               net_total, tax_total, gross_total, totals, organization_snapshot, contact_snapshot, tax_profile_snapshot, legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id,
               created_by_actor_type, created_by_actor_id)
             VALUES ($1, $2, 'issued', $3, $4, 1, 2026, $5, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $6, repeat($7, 64), now(), 'user', 'seed', 'user', 'seed')`,
            [organization, type, number, sequences.get(scope), contact, await file(letter), letter],
          );
        // an invoice and a cancellation document of MARIE as migrations 0011 to 0028 made them (the guards are switched off for the seed only)
        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        await seedDocument('invoice', '2026-0001', 'invoice', 'a');
        await seedDocument('cancellation', 'ST-2026-0001', 'cancellation', 'b');
        await blank.admin.query(`ALTER TABLE document ENABLE TRIGGER USER`);
        await cp(join(MIGRATIONS_DIRECTORY, '0029_import_cancellation.sql'), join(directory, '0029_import_cancellation.sql'));
        expect((await migrate({ connectionString: blank.ownerUrl, directory })).applied).toEqual(['0029_import_cancellation.sql']);
        expect((await blank.admin.query(`SELECT type, number, origin, imported_as, status FROM document ORDER BY type`)).rows).toEqual([
          { type: 'cancellation', number: 'ST-2026-0001', origin: 'marie', imported_as: null, status: 'issued' },
          { type: 'invoice', number: '2026-0001', origin: 'marie', imported_as: null, status: 'issued' },
        ]);
        // the old rules for a document of MARIE: no sequence and snapshots, no issue; no contact-less cancellation; no mark
        await expect(
          blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'cancellation', 'issued', 'ST-2026-0002', $2, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', -100, -20, -120, '{}'::jsonb, 'user', 'seed')`,
            [organization, contact],
          ),
        ).rejects.toThrow(/document_issue_fields|violates check constraint|a document starts as a draft/);
        await expect(
          blank.admin.query(
            `INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'cancellation', NULL, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', -100, -20, -120, '{}'::jsonb, 'user', 'seed')`,
            [organization],
          ),
        ).rejects.toThrow(/document_contact_present/);
        await expect(blank.admin.query(`UPDATE document SET imported_as = 'advance_invoice' WHERE type = 'invoice'`)).rejects.toThrow(/cannot change/);
        // new: origin import for a cancellation (still not for an estimate), the cancellation numbers are unique across the origin
        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        // the guard says no first; with the guards off, the constraint says it as well
        await expect(blank.admin.query(`UPDATE document SET imported_as = 'advance_invoice' WHERE type = 'invoice'`)).rejects.toThrow(/document_imported_as_import_invoice/);
        const importedRow = (type: string, number: string) =>
          blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, origin,
               issued_at, issued_by_actor_type, issued_by_actor_id, created_by_actor_type, created_by_actor_id)
             VALUES ($1, $2, 'issued', $3, $4, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', -100, -20, -120, '{}'::jsonb, 'import', now(), 'user', 'seed', 'user', 'seed')`,
            [organization, type, number, contact],
          );
        await expect(importedRow('estimate', 'AN-1')).rejects.toThrow(/document_import_is_invoice/);
        await expect(importedRow('cancellation', 'ST-2026-0001')).rejects.toThrow(/document_cancellation_number_unique/);
        await importedRow('cancellation', 'GS-1');
        expect((await blank.admin.query(`SELECT count(*)::int AS n FROM document WHERE origin = 'import' AND type = 'cancellation'`)).rows[0].n).toBe(1);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });

  describe('migration 0028', () => {
    it('applies on a database with documents in place: they stay as they were, with origin marie; the new rules hold from then on', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0028-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0028')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        const before = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(before.applied.at(-1)).toMatch(/^0027_/);
        const organization = await seedOrganization(blank.admin);
        const contact = (await blank.admin.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Thud Handels GmbH', true) RETURNING id`, [organization])).rows[0].id as string;
        const sequence = (await blank.admin.query(`INSERT INTO number_sequence (organization_id, scope, pattern, reset, next_value, last_year) VALUES ($1, 'invoice', '{YYYY}-{seq:4}', 'yearly', 2, 2026) RETURNING id`, [organization])).rows[0].id as string;
        const file = (
          await blank.admin.query(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
             VALUES ($1, repeat('a', 64), 10, 'application/pdf', 'x.pdf', 'aa/' || repeat('a', 64), 'generated', '2033-12-31', 'user', 'seed') RETURNING id`,
            [organization],
          )
        ).rows[0].id as string;
        // an issued invoice as migration 0011 to 0027 made them (the guards are switched off for the seed only)
        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        await blank.admin.query(
          `INSERT INTO document (organization_id, type, status, number, number_sequence_id, sequence_value, sequence_year, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode,
             net_total, tax_total, gross_total, totals, organization_snapshot, contact_snapshot, tax_profile_snapshot, legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id,
             created_by_actor_type, created_by_actor_id)
           VALUES ($1, 'invoice', 'issued', '2026-0001', $2, 1, 2026, $3, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $4, repeat('a', 64), now(), 'user', 'seed', 'user', 'seed')`,
          [organization, sequence, contact, file],
        );
        await blank.admin.query(`ALTER TABLE document ENABLE TRIGGER USER`);
        await cp(join(MIGRATIONS_DIRECTORY, '0028_invoice_import.sql'), join(directory, '0028_invoice_import.sql'));
        expect((await migrate({ connectionString: blank.ownerUrl, directory })).applied).toEqual(['0028_invoice_import.sql']);
        expect((await blank.admin.query(`SELECT number, origin, buyer_address, status FROM document`)).rows).toEqual([{ number: '2026-0001', origin: 'marie', buyer_address: null, status: 'issued' }]);
        // the old rules still hold for a document of MARIE: without its sequence and snapshots it is not issued
        await expect(
          blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'invoice', 'issued', '2026-0002', $2, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, 'user', 'seed')`,
            [organization, contact],
          ),
        ).rejects.toThrow(/document_issue_fields|violates check constraint|a document starts as a draft/);
        // a contact is required of a document of MARIE, and a reference may point at a document
        await expect(
          blank.admin.query(
            `INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'invoice', NULL, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, 'user', 'seed')`,
            [organization],
          ),
        ).rejects.toThrow(/document_contact_present/);
        const documentId = (await blank.admin.query(`SELECT id FROM document`)).rows[0].id as string;
        await blank.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'invoice', '1', 'document', $2)`, [organization, documentId]);
        // and the number of the existing invoice is unique among invoices from now on
        await expect(blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`)).resolves.toBeDefined();
        await expect(
          blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, origin,
               issued_at, issued_by_actor_type, issued_by_actor_id, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'invoice', 'issued', '2026-0001', $2, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, 'import', now(), 'user', 'seed', 'user', 'seed')`,
            [organization, contact],
          ),
        ).rejects.toThrow(/document_invoice_number_unique/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
