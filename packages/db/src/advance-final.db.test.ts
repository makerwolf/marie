/**
 * Advance and final invoices on PostgreSQL (migration 0030, ADR-0023): whole cases with the Austrian module and real postings, checked in the journal and in
 * the VAT return month by month; the refusals of the commands and the guards of the database; the migration on a database with documents in place.
 * Nothing here was reviewed by a tax advisor.
 */
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'audit:read', 'import:write', 'bank:read', 'bank:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };


/** The XML embedded in a stored PDF: the pdfkit streams are deflated, so every stream is tried. */
function embeddedXmlOf(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf);
  let from = 0;
  for (;;) {
    const start = raw.indexOf('stream\n', from, 'latin1');
    if (start < 0) throw new Error('No embedded XML in the PDF.');
    const end = raw.indexOf('\nendstream', start, 'latin1');
    from = end < 0 ? raw.length : end + 1;
    try {
      const text = inflateSync(raw.subarray(start + 7, end)).toString('utf8');
      if (text.includes('<rsm:CrossIndustryInvoice')) return text;
    } catch {
      // not a deflated stream
    }
    if (end < 0) throw new Error('No embedded XML in the PDF.');
  }
}

describe.skipIf(!databaseTestsEnabled)('advance and final invoices on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;
  let other: string;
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
    return result as unknown as { code: string; details: string };
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (c: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const statusOf = async (id: string) => (await rows(`SELECT status FROM document WHERE id = $1`, [id]))[0]?.status as string;
  const month = (m: number) => ({ kind: 'month', year: 2026, month: m });

  /** What the VAT return of a month holds: the net of the supplies (line 000) and the output tax. */
  async function vat(m: number): Promise<{ net: number; tax: number }> {
    const result = await run('vat_return.compute', { period: month(m) });
    const lines = Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((line) => [line.lineKey, line.amount]));
    const summary = Object.fromEntries((result['summary'] as Array<{ key: string; amount: number }>).map((entry) => [entry.key, entry.amount]));
    return { net: lines['000'] ?? 0, tax: summary['output_tax'] ?? 0 };
  }
  /** What is booked on the income accounts and the output tax accounts for the entries that belong to a document, signed as income. */
  async function booked(documentId: string): Promise<{ income: number; tax: number }> {
    const found = await rows(
      `SELECT coalesce(-sum(l.amount) FILTER (WHERE a.kind = 'income'), 0)::int AS income,
              coalesce(-sum(l.amount) FILTER (WHERE a.kind = 'liability'), 0)::int AS tax
       FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id AND e.status = 'posted' JOIN account a ON a.id = l.account_id
       WHERE l.document_id = $1`,
      [documentId],
    );
    return found[0] as { income: number; tax: number };
  }

  const advanceDraft = (contactId: string, unitPrice: number, extra: Record<string, unknown> = {}) =>
    run('invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-02', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Anzahlung Fotoshooting', unitPrice, ...((extra['line'] as object | undefined) ?? {}) }], ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'line')) });
  const issueAdvance = async (contactId: string, unitPrice: number, extra: Record<string, unknown> = {}) => run('invoice.issue', { id: (await advanceDraft(contactId, unitPrice, extra))['id'] });
  async function pay(invoiceId: string, amount: number, paymentDate: string) {
    const payment = await run('invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    return payment;
  }
  const finalDraft = (contactId: string, advanceInvoiceIds: string[], lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    run('invoice.draft.create', { contactId, kind: 'final', advanceInvoiceIds, issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines, ...extra });
  const issueFinal = async (contactId: string, advanceInvoiceIds: string[], lines: Array<Record<string, unknown>>, acknowledgedWarnings: string[] = []) =>
    run('invoice.issue', { id: (await finalDraft(contactId, advanceInvoiceIds, lines))['id'], acknowledgedWarnings });
  const supply = (unitPrice: number, extra: Record<string, unknown> = {}) => ({ description: 'Fotoshooting', unitPrice, ...extra });
  const lineSums = async (documentId: string) => {
    const found = await rows(
      `SELECT l.position, l.net::int AS net, l.tax::int AS tax,
              coalesce((SELECT sum((a ->> 'net')::int) FROM document_deduction d, jsonb_array_elements(d.allocation) a WHERE d.final_document_id = l.document_id AND (a ->> 'position')::int = l.position), 0)::int AS ded_net,
              coalesce((SELECT sum((a ->> 'tax')::int) FROM document_deduction d, jsonb_array_elements(d.allocation) a WHERE d.final_document_id = l.document_id AND (a ->> 'position')::int = l.position), 0)::int AS ded_tax,
              coalesce((SELECT sum((a ->> 'net')::int) FROM document_payment p, jsonb_array_elements(p.allocation) a WHERE p.document_id = l.document_id AND p.state = 'posted' AND (a ->> 'position')::int = l.position), 0)::int AS paid_net,
              coalesce((SELECT sum((a ->> 'tax')::int) FROM document_payment p, jsonb_array_elements(p.allocation) a WHERE p.document_id = l.document_id AND p.state = 'posted' AND (a ->> 'position')::int = l.position), 0)::int AS paid_tax
       FROM document_line l WHERE l.document_id = $1 ORDER BY l.position`,
      [documentId],
    );
    return found as Array<{ position: number; net: number; tax: number; ded_net: number; ded_tax: number; paid_net: number; paid_tax: number }>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'advance final', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'advance-final@example.test', ownerName: 'advance final' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    customer = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    other = (await run('contact.create', { name: 'Andere GmbH', addressLine1: 'Nebengasse 3', postalCode: '1020', city: 'Wien', country: 'AT', vatId: 'ATU11111111' }))['contact'].id;
    incomeId = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('(i) an advance paid in full in May, the final invoice in June, the rest paid in July: income and tax are booked once, in the month each payment arrived', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    expect(advance).toMatchObject({ kind: 'advance', status: 'issued', expectedSupply: 'dated', type: 'invoice' });
    expect(advance['totals']).toMatchObject({ net: 1000_00, tax: 200_00, gross: 1200_00 });
    await pay(advance['id'], 1200_00, '2026-05-10');

    const final = await issueFinal(customer, [advance['id']], [supply(3000_00)]);
    expect(final).toMatchObject({ kind: 'final', status: 'issued', amountDue: 2400_00, deductedAmount: 1200_00, openAmount: 2400_00, paidAmount: 0 });
    expect(final['deductions']).toEqual([{ advanceInvoiceId: advance['id'], advanceNumber: advance['number'], advanceIssueDate: '2026-05-02', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 1000_00, tax: 200_00, gross: 1200_00 }]);
    expect(final['links']).toEqual([expect.objectContaining({ relation: 'final_for', fromDocumentId: final['id'], toDocumentId: advance['id'] })]);
    expect(await statusOf(advance['id'])).toBe('settled');
    expect(await rows(`SELECT status FROM document WHERE id = $1`, [advance['id']])).toEqual([{ status: 'settled' }]);
    expect((await run('invoice.get', { id: advance['id'] }))['document']).toMatchObject({ status: 'settled', settledBy: { id: final['id'], number: final['number'] }, openAmount: 0 });

    // the printed page carries the deduction block; the structured data is in the render input, and the XML names the advance invoice and the prepaid amount
    expect(final['embeddedXml']).toBe(true);
    expect((await rows(`SELECT rendering FROM document WHERE id = $1`, [final['id']]))[0]?.rendering.advanceFinal).toMatchObject({ kind: 'final', deductedGross: 1200_00, amountDue: 2400_00, deductions: [{ number: advance['number'], gross: 1200_00 }] });

    // June: the final invoice is issued, nothing arrived; the advance made May
    expect(await vat(5)).toEqual({ net: 1000_00, tax: 200_00 });
    expect(await vat(6)).toEqual({ net: 0, tax: 0 });
    await pay(final['id'], 2400_00, '2026-07-02');
    expect(await vat(7)).toEqual({ net: 2000_00, tax: 400_00 });
    expect((await run('invoice.get', { id: final['id'] }))['document']).toMatchObject({ status: 'paid', openAmount: 0, paidAmount: 2400_00 });
    expect(await booked(advance['id'])).toEqual({ income: 1000_00, tax: 200_00 });
    expect(await booked(final['id'])).toEqual({ income: 2000_00, tax: 400_00 });
    // once in total
    expect((await booked(advance['id'])).income + (await booked(final['id'])).income).toBe(3000_00);
  });

  it('(ii) an advance paid in part: the final invoice takes off what was received; the rest of the advance invoice is not booked', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 600_00, '2026-08-03');
    expect(await statusOf(advance['id'])).toBe('partly_paid');
    const final = await issueFinal(customer, [advance['id']], [supply(3000_00)]);
    // 600 gross received: net 500, tax 100
    expect(final['deductions']).toEqual([expect.objectContaining({ rateBp: 2000, net: 500_00, tax: 100_00 })]);
    expect(final).toMatchObject({ amountDue: 3000_00, openAmount: 3000_00 });
    expect(await statusOf(advance['id'])).toBe('settled');
    await pay(final['id'], 3000_00, '2026-09-04');
    expect(await booked(advance['id'])).toEqual({ income: 500_00, tax: 100_00 });
    expect(await booked(final['id'])).toEqual({ income: 2500_00, tax: 500_00 });
    expect(await statusOf(final['id'])).toBe('paid');
  });

  it('(iii) an advance that was not paid: a warning to acknowledge, the advance invoice is settled, nothing is booked for it', async () => {
    const advance = await issueAdvance(customer, 500_00);
    const draft = await finalDraft(customer, [advance['id']], [supply(1000_00)]);
    const problem = await refused('invoice.issue', { id: draft['id'] });
    expect(problem).toMatchObject({ code: 'warnings_not_acknowledged' });
    expect(problem.details).toContain(`AT:invoice.advance_not_paid@advance:${advance['number']}`);
    const final = await run('invoice.issue', { id: draft['id'], acknowledgedWarnings: [`AT:invoice.advance_not_paid@advance:${advance['number']}`] });
    expect(final).toMatchObject({ deductions: [], deductedAmount: 0, amountDue: 1200_00, status: 'issued' });
    expect(await statusOf(advance['id'])).toBe('settled');
    expect(await booked(advance['id'])).toEqual({ income: 0, tax: 0 });
    expect(await rows(`SELECT 1 FROM document_payment WHERE document_id = $1`, [advance['id']])).toEqual([]);
    expect(await refused('invoice.record_payment', { id: advance['id'], paymentDate: '2026-09-10', amount: 100_00, account: 'bank' })).toMatchObject({ code: 'settled_by_final_invoice' });
  });

  it('(iv) two advance invoices at two rates: each rate is deducted from the lines of that rate', async () => {
    const a = await issueAdvance(customer, 1000_00);
    const b = await issueAdvance(customer, 500_00, { line: { taxCodeKey: 'AT:vat.reduced_10' } });
    expect(b['totals']).toMatchObject({ net: 500_00, tax: 50_00 });
    await pay(a['id'], 1200_00, '2026-05-10');
    await pay(b['id'], 550_00, '2026-05-20');
    const final = await issueFinal(customer, [a['id'], b['id']], [supply(3000_00), supply(1000_00, { taxCodeKey: 'AT:vat.reduced_10' })]);
    expect(final['totals']).toMatchObject({ gross: 3600_00 + 1100_00 });
    expect(final['deductions'].map((row: Record<string, number>) => [row['rateBp'], row['net'], row['tax']])).toEqual([[2000, 1000_00, 200_00], [1000, 500_00, 50_00]]);
    expect(final).toMatchObject({ deductedAmount: 1750_00, amountDue: 2950_00 });
    await pay(final['id'], 2950_00, '2026-06-20');
    expect(await booked(final['id'])).toEqual({ income: 2500_00, tax: 450_00 });
    expect((await booked(a['id'])).income + (await booked(b['id'])).income + (await booked(final['id'])).income).toBe(4000_00);
    expect((await booked(a['id'])).tax + (await booked(b['id'])).tax + (await booked(final['id'])).tax).toBe(700_00);
  });

  it('(v) deductions that cover everything: the final invoice is paid at the issue, with no entry of its own; it takes no payment', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 1200_00, '2026-05-10');
    const final = await issueFinal(customer, [advance['id']], [supply(1000_00)]);
    expect(final).toMatchObject({ status: 'paid', amountDue: 0, openAmount: 0, paidAmount: 0, deductedAmount: 1200_00 });
    expect(await rows(`SELECT 1 FROM document_payment WHERE document_id = $1`, [final['id']])).toEqual([]);
    expect(await booked(final['id'])).toEqual({ income: 0, tax: 0 });
    expect(await refused('invoice.record_payment', { id: final['id'], paymentDate: '2026-06-20', amount: 1_00, account: 'bank' })).toMatchObject({ code: 'overpayment' });
    // it can still be cancelled: the advance invoice is released and returns to paid
    const cancelled = await run('invoice.cancel', { id: final['id'] });
    expect(cancelled['original']).toMatchObject({ status: 'cancelled' });
    expect(await statusOf(advance['id'])).toBe('paid');

    // Reopening and cancelling the reopen of a 100%-covered final invoice restores status 'paid'.
    const secondFinal = await issueFinal(customer, [advance['id']], [supply(1000_00)]);
    expect(secondFinal['status']).toBe('paid');
    await run('invoice.reopen', { id: secondFinal['id'] });
    const restored = await run('invoice.reopen.cancel', { id: secondFinal['id'] });
    expect(restored['document']).toMatchObject({ status: 'paid', openAmount: 0, deductedAmount: 1200_00 });
  });

  it('(xiii) the stored PDF of an advance invoice embeds type 386; of a final invoice type 380 with the advance invoices, the prepaid amount and the amount due', async () => {
    const xmlOf = async (id: string): Promise<string> => embeddedXmlOf(Buffer.from(((await run('invoice.get_file', { id }))['contentBase64']) as string, 'base64'));

    const dated = await issueAdvance(customer, 1000_00);
    const datedXml = await xmlOf(dated['id']);
    expect(datedXml).toContain('<ram:TypeCode>386</ram:TypeCode>');
    expect(datedXml).toContain('<ram:BillingSpecifiedPeriod>');
    expect(datedXml).not.toContain('TotalPrepaidAmount');
    const none = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, kind: 'advance', noSupplyTimeAgreed: true, issueDate: '2026-05-02', lines: [supply(100_00)] }))['id'] });
    const noneXml = await xmlOf(none['id']);
    expect(noneXml).toContain('<ram:TypeCode>386</ram:TypeCode>');
    expect(noneXml).not.toContain('ActualDeliverySupplyChainEvent');
    expect(noneXml).not.toContain('BillingSpecifiedPeriod');

    const a = await issueAdvance(customer, 1000_00);
    const b = await issueAdvance(customer, 500_00, { line: { taxCodeKey: 'AT:vat.reduced_10' } });
    await pay(a['id'], 1200_00, '2026-05-10');
    await pay(b['id'], 550_00, '2026-05-20');
    const final = await issueFinal(customer, [a['id'], b['id']], [supply(3000_00), supply(1000_00, { taxCodeKey: 'AT:vat.reduced_10' })]);
    const finalXml = await xmlOf(final['id']);
    expect(finalXml).toContain('<ram:TypeCode>380</ram:TypeCode>');
    expect(finalXml.match(/<ram:InvoiceReferencedDocument>/g)).toHaveLength(2);
    for (const advance of [a, b]) {
      expect(finalXml).toContain(`<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${advance['number']}</ram:IssuerAssignedID><ram:FormattedIssueDateTime><qdt:DateTimeString format="102">20260502</qdt:DateTimeString>`);
    }
    expect(finalXml).toContain('<ram:GrandTotalAmount>4700.00</ram:GrandTotalAmount><ram:TotalPrepaidAmount>1750.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>2950.00</ram:DuePayableAmount>');

    const c = await issueAdvance(customer, 1000_00);
    await pay(c['id'], 1200_00, '2026-05-10');
    const covered = await issueFinal(customer, [c['id']], [supply(1000_00)]);
    expect(await xmlOf(covered['id'])).toContain('<ram:TotalPrepaidAmount>1200.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>0.00</ram:DuePayableAmount>');
  });

  it('(vi) refuses what cannot be deducted, and advance invoices that cannot be named', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 1200_00, '2026-05-10');
    // the rate of the advance invoice is not a rate of the final invoice
    const wrongRate = await finalDraft(customer, [advance['id']], [supply(1000_00, { taxCodeKey: 'AT:vat.reduced_10' })]);
    expect(await refused('invoice.issue', { id: wrongRate['id'] })).toMatchObject({ code: 'deduction_rate_not_in_lines' });
    expect((await run('invoice.validate', { id: wrongRate['id'] }))['canIssue']).toBe(false);
    // more than the lines of that rate hold
    const tooMuch = await finalDraft(customer, [advance['id']], [supply(500_00)]);
    expect(await refused('invoice.issue', { id: tooMuch['id'] })).toMatchObject({ code: 'deduction_exceeds_lines' });
    expect((await run('invoice.get', { id: tooMuch['id'] }))['advancePlan']).toMatchObject({ problems: [expect.objectContaining({ code: 'deduction_exceeds_lines' })] });
    // a payment of the advance invoice that is still a draft
    const draftAdvance = await issueAdvance(customer, 200_00);
    await run('invoice.record_payment', { id: draftAdvance['id'], paymentDate: '2026-05-11', amount: 100_00, account: 'bank' });
    const withDraft = await finalDraft(customer, [draftAdvance['id']], [supply(1000_00)]);
    expect(await refused('invoice.issue', { id: withDraft['id'] })).toMatchObject({ code: 'advance_has_draft_payment' });
    // not an advance invoice, another contact, cancelled, already settled by another final invoice, none at all
    const regular = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, lines: [supply(100_00)] }))['id'] });
    expect(await refused('invoice.draft.update', { id: withDraft['id'], advanceInvoiceIds: [regular['id']] })).toMatchObject({ code: 'advance_invoice_invalid' });
    expect(await refused('invoice.draft.update', { id: withDraft['id'], contactId: other })).toMatchObject({ code: 'advance_invoice_invalid' });
    const unpaid = await issueAdvance(customer, 100_00);
    await run('invoice.cancel', { id: unpaid['id'] });
    expect(await refused('invoice.draft.update', { id: withDraft['id'], advanceInvoiceIds: [unpaid['id']] })).toMatchObject({ code: 'advance_invoice_invalid' });
    const settledBy = await issueFinal(customer, [advance['id']], [supply(1500_00)]);
    expect(await refused('invoice.draft.update', { id: withDraft['id'], advanceInvoiceIds: [advance['id']] })).toMatchObject({ code: 'advance_invoice_invalid' });
    expect(settledBy['status']).toBe('issued');
    await run('invoice.draft.update', { id: withDraft['id'], advanceInvoiceIds: [] });
    expect(await refused('invoice.issue', { id: withDraft['id'] })).toMatchObject({ code: 'final_needs_advance_invoice' });
    expect(await refused('invoice.draft.create', { contactId: customer, advanceInvoiceIds: [advance['id']], lines: [supply(1_00)] })).toMatchObject({ code: 'invalid_input' });
    // an advance invoice says what it is expected to supply, or that nothing is agreed
    const bare = await run('invoice.draft.create', { contactId: customer, kind: 'advance', lines: [supply(100_00)] });
    expect(bare['expectedSupply']).toBeNull();
    expect(await refused('invoice.issue', { id: bare['id'] })).toMatchObject({ code: 'validation_failed' });
    expect(await refused('invoice.draft.create', { contactId: customer, kind: 'advance', noSupplyTimeAgreed: true, serviceFrom: '2026-06-01', lines: [supply(100_00)] })).toMatchObject({ code: 'invalid_input' });
    const none = await run('invoice.issue', { id: (await run('invoice.draft.update', { id: bare['id'], noSupplyTimeAgreed: true }))['id'] });
    expect(none).toMatchObject({ kind: 'advance', expectedSupply: 'none_agreed', embeddedXml: true });
    // the database says the same where it guards: the kind of a document with a number never changes
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'regular' WHERE id = $1`, [none['id']]))).rejects.toThrow();
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'advance' WHERE id = $1`, [regular['id']]))).rejects.toThrow();
  });

  it('(vii) cancelling the final invoice releases its advance invoices; they return to the status their payments give; a new final invoice names them', async () => {
    const a = await issueAdvance(customer, 1000_00);
    const b = await issueAdvance(customer, 400_00);
    await pay(a['id'], 1200_00, '2026-05-10');
    await pay(b['id'], 240_00, '2026-05-12');
    const final = await issueFinal(customer, [a['id'], b['id']], [supply(3000_00)]);
    expect(await statusOf(a['id'])).toBe('settled');
    expect(await statusOf(b['id'])).toBe('settled');
    expect(await refused('invoice.cancel', { id: a['id'] })).toMatchObject({ code: 'settled_by_final_invoice' });
    // another final invoice cannot name them while this one counts
    expect(await refused('invoice.draft.create', { contactId: customer, kind: 'final', advanceInvoiceIds: [a['id']], lines: [supply(1000_00)] })).toMatchObject({ code: 'advance_invoice_invalid' });
    await run('invoice.cancel', { id: final['id'] });
    expect(await statusOf(a['id'])).toBe('paid');
    expect(await statusOf(b['id'])).toBe('partly_paid');
    // the deductions stay as the history of the cancelled document
    expect(await rows(`SELECT count(*)::int AS n FROM document_deduction WHERE final_document_id = $1`, [final['id']])).toEqual([{ n: 2 }]);
    expect((await run('invoice.get', { id: a['id'] }))['document']).toMatchObject({ status: 'paid', settledBy: null });
    // nothing was booked by issuing or cancelling the final invoice
    expect(await booked(final['id'])).toEqual({ income: 0, tax: 0 });
    const candidates = (await run('invoice.advance_candidates', { contactId: customer }))['candidates'] as Array<Record<string, any>>;
    expect(candidates.filter((candidate) => [a['id'], b['id']].includes(candidate['id'])).map((candidate) => [candidate['receivedGross'], candidate['hasDraftPayment']])).toEqual([[240_00, false], [1200_00, false]]);
    // a new final invoice names them again; the released advance invoice can take a payment first
    await pay(b['id'], 240_00, '2026-05-30');
    const again = await issueFinal(customer, [a['id'], b['id']], [supply(3000_00)]);
    expect(again['deductions'].map((row: Record<string, number>) => [row['net'], row['tax']])).toEqual([[1000_00, 200_00], [400_00, 80_00]]);
    expect(await statusOf(a['id'])).toBe('settled');
    expect(await statusOf(b['id'])).toBe('settled');
  });

  it('(viii) a final invoice reopened and issued again with another list: the advance invoices stay settled while it is reopened; the ones left out are released; the deductions are taken anew', async () => {
    const a = await issueAdvance(customer, 1000_00);
    const b = await issueAdvance(customer, 400_00);
    await pay(a['id'], 1200_00, '2026-05-10');
    await pay(b['id'], 480_00, '2026-05-12');
    const final = await issueFinal(customer, [a['id'], b['id']], [supply(3000_00)]);
    expect(final).toMatchObject({ deductedAmount: 1680_00, amountDue: 1920_00 });
    const reopened = await run('invoice.reopen', { id: final['id'] });
    expect(reopened['document']).toMatchObject({ reopened: true, advanceInvoiceIds: [a['id'], b['id']] });
    expect(await statusOf(a['id'])).toBe('settled');
    expect(await statusOf(b['id'])).toBe('settled');
    const got = await run('invoice.get', { id: final['id'] });
    expect(got['advancePlan']).toMatchObject({ deductedAmount: 1680_00, amountDue: 1920_00, problems: [] });
    // nothing changed: the invoice cannot be issued again as it is
    expect(await refused('invoice.issue', { id: final['id'] })).toMatchObject({ code: 'nothing_changed' });
    await run('invoice.draft.update', { id: final['id'], advanceInvoiceIds: [a['id']] });
    const issued = await run('invoice.issue', { id: final['id'] });
    expect(issued).toMatchObject({ revision: 2, number: final['number'], deductedAmount: 1200_00, amountDue: 2400_00, status: 'issued' });
    expect(issued['deductions']).toEqual([expect.objectContaining({ advanceInvoiceId: a['id'], net: 1000_00 })]);
    expect(await statusOf(a['id'])).toBe('settled');
    expect(await statusOf(b['id'])).toBe('paid');
    expect(issued['links'].map((link: Record<string, string>) => link['toDocumentId'])).toEqual([a['id']]);
    // restoring a reopened final invoice puts the list back as issued
    await run('invoice.reopen', { id: final['id'] });
    await run('invoice.draft.update', { id: final['id'], advanceInvoiceIds: [a['id'], b['id']] });
    const restored = await run('invoice.reopen.cancel', { id: final['id'] });
    expect(restored['document']).toMatchObject({ advanceInvoiceIds: [a['id']], status: 'issued', deductedAmount: 1200_00 });
    expect(await statusOf(b['id'])).toBe('paid');
  });

  it('(ix) a refund of what the final invoice received itself: the advance invoice stays settled and cannot be refunded', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    const advancePayment = await pay(advance['id'], 1200_00, '2026-05-10');
    const final = await issueFinal(customer, [advance['id']], [supply(2000_00)]);
    expect(final['amountDue']).toBe(1200_00);
    await pay(final['id'], 1000_00, '2026-06-25');
    expect(await statusOf(final['id'])).toBe('partly_paid');
    const refund = await run('invoice.record_refund', { id: final['id'], refundDate: '2026-07-05', amount: 300_00, account: 'bank' });
    await run('journal.post', { id: refund['entry'].id });
    expect((await run('invoice.get', { id: final['id'] }))['document']).toMatchObject({ status: 'partly_paid', paidAmount: 700_00, openAmount: 500_00 });
    // more than the final invoice's own payments is refused, whatever the advance payments were
    expect(await refused('invoice.record_refund', { id: final['id'], refundDate: '2026-07-06', amount: 800_00, account: 'bank' })).toMatchObject({ code: 'overrefund' });
    expect(await refused('invoice.record_refund', { id: advance['id'], refundDate: '2026-07-06', amount: 100_00, account: 'bank' })).toMatchObject({ code: 'settled_by_final_invoice' });
    expect(await statusOf(advance['id'])).toBe('settled');
    // the payment of the advance invoice cannot be reversed while it is settled (the database says so)
    await expect(run('journal.reverse', { id: advancePayment['entry'].id })).rejects.toThrow(/settled_by_final_invoice|settles this advance invoice/);
    // the whole case: income and tax once
    // 1000 gross of the 1200 open were paid, 300 paid back: net 833.33 - 250.00, tax 166.67 - 50.00
    expect(await booked(final['id'])).toEqual({ income: 583_33, tax: 116_67 });
    expect(await booked(advance['id'])).toEqual({ income: 1000_00, tax: 200_00 });
  });

  it('(x) a settled advance invoice takes no payment, no refund, no cancellation and no reopening: at the command and at the database', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 1200_00, '2026-05-10');
    const final = await issueFinal(customer, [advance['id']], [supply(1500_00)]);
    const id = advance['id'];
    expect(await refused('invoice.record_payment', { id, paymentDate: '2026-06-01', amount: 100, account: 'bank' })).toMatchObject({ code: 'settled_by_final_invoice' });
    expect(await refused('invoice.record_refund', { id, refundDate: '2026-06-01', amount: 100, account: 'bank' })).toMatchObject({ code: 'settled_by_final_invoice' });
    expect(await refused('invoice.cancel', { id })).toMatchObject({ code: 'settled_by_final_invoice' });
    expect(await refused('invoice.reopen', { id })).toMatchObject({ code: 'settled_by_final_invoice' });
    expect((await run('invoice.get', { id }))['reopen']).toMatchObject({ allowed: false, reasonCode: 'settled' });
    // the database: a payment row, a status by hand, the link, the deductions
    const paymentEntry = (await run('invoice.record_payment', { id: final['id'], paymentDate: '2026-06-26', amount: 100_00, account: 'bank' }))['entry'].id as string;
    await expect(asApp((c) => c.query(`INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation) VALUES ($1, $2, $3, '2026-07-01', 5, 'bank', '[]'::jsonb)`, [org.id, id, paymentEntry]))).rejects.toThrow(/settles this advance invoice/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'paid' WHERE id = $1`, [id]))).rejects.toThrow(/settles this advance invoice/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'cancelled' WHERE id = $1`, [id]))).rejects.toThrow(/cannot be cancelled/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'reopened' WHERE id = $1`, [id]))).rejects.toThrow(/cannot be reopened/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'settled' WHERE id = $1`, [final['id']]))).rejects.toThrow();
    await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE to_document_id = $1`, [id]))).rejects.toThrow(/never changed or deleted/);
    await expect(asApp((c) => c.query(`DELETE FROM document_deduction WHERE final_document_id = $1`, [final['id']]))).rejects.toThrow(/never removed/);
    await expect(asApp((c) => c.query(`UPDATE document_deduction SET net = net + 1 WHERE final_document_id = $1`, [final['id']]))).rejects.toThrow(/cannot be changed|permission denied/);
    // an advance invoice that is not settled cannot be marked settled by hand
    const free = await issueAdvance(customer, 100_00);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'settled' WHERE id = $1`, [free['id']]))).rejects.toThrow(/only through the link/);
    // a link needs an issued final invoice and an advance invoice of the same contact that nobody else settles
    const foreign = await issueAdvance(other, 100_00);
    const draft = await finalDraft(customer, [], [supply(100_00)]);
    await expect(asApp((c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'final_for')`, [org.id, final['id'], foreign['id']]))).rejects.toThrow(/same contact/);
    await expect(asApp((c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'final_for')`, [org.id, draft['id'], free['id']]))).rejects.toThrow(/issued final invoice/);
    await expect(asApp((c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'final_for')`, [org.id, final['id'], free['id']]))).rejects.toThrow(/not on the list/);
  });

  it('(xi) an advance invoice imported from another system is deducted by a final invoice of MARIE', async () => {
    const imported = await run('invoice.import_issued', {
      sourceSystem: 'sevdesk',
      sourceKind: 'invoice',
      sourceId: 'adv-1',
      number: 'AR-2026-0007',
      contactId: customer,
      buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
      issueDate: '2026-04-02',
      serviceFrom: '2026-04-01',
      serviceTo: '2026-04-01',
      dueDate: '2026-04-16',
      currency: 'EUR',
      headerText: null,
      footerText: null,
      lines: [{ description: 'Anzahlung', quantityMilli: 1000, unit: 'piece', unitPrice: 500_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 500_00, tax: 100_00 }],
      totals: { net: 500_00, tax: 100_00, gross: 600_00 },
      relatesTo: '2026-04-02',
      importedAs: 'advance_invoice',
    });
    expect((await run('invoice.get', { id: imported['id'] }))['document']).toMatchObject({ kind: 'advance', origin: 'import', expectedSupply: null });
    await pay(imported['id'], 600_00, '2026-04-20');
    const candidates = (await run('invoice.advance_candidates', { contactId: customer }))['candidates'] as Array<Record<string, any>>;
    expect(candidates.find((candidate) => candidate['id'] === imported['id'])).toMatchObject({ origin: 'import', receivedGross: 600_00, receivedByRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 500_00, tax: 100_00 }] });
    const final = await issueFinal(customer, [imported['id']], [supply(2000_00)]);
    expect(final).toMatchObject({ deductedAmount: 600_00, amountDue: 2400_00 - 600_00 });
    expect(await statusOf(imported['id'])).toBe('settled');
    expect(await refused('invoice.cancel', { id: imported['id'] })).toMatchObject({ code: 'settled_by_final_invoice' });
    await run('invoice.cancel', { id: final['id'] });
    expect(await statusOf(imported['id'])).toBe('paid');
  });

  it('(xii) rounding: three lines of one rate and a deduction that does not divide evenly; payments and deductions add up to every line to the cent', async () => {
    const advance = await issueAdvance(customer, 8_35);
    await pay(advance['id'], 10_02, '2026-05-10');
    expect(advance['totals']).toMatchObject({ net: 8_35, tax: 1_67, gross: 10_02 });
    const final = await issueFinal(customer, [advance['id']], [supply(10_01, { description: 'a' }), supply(10_01, { description: 'b' }), supply(10_01, { description: 'c' })]);
    expect(final['totals']).toMatchObject({ net: 30_03, tax: 6_01, gross: 36_04 });
    expect(final['deductions']).toEqual([expect.objectContaining({ net: 8_35, tax: 1_67 })]);
    const [row] = await rows(`SELECT allocation FROM document_deduction WHERE final_document_id = $1`, [final['id']]);
    expect(row?.allocation).toEqual([
      { position: 1, net: 2_79, tax: 56 },
      { position: 2, net: 2_78, tax: 56 },
      { position: 3, net: 2_78, tax: 55 },
    ]);
    // pay the rest in three parts: what is left of every line is taken, so the lines are covered exactly
    await pay(final['id'], 10_00, '2026-06-20');
    await pay(final['id'], 7_77, '2026-06-21');
    const rest = 36_04 - 10_02 - 10_00 - 7_77;
    await pay(final['id'], rest, '2026-06-22');
    expect(await statusOf(final['id'])).toBe('paid');
    for (const line of await lineSums(final['id'])) {
      expect(line.ded_net + line.paid_net).toBe(line.net);
      expect(line.ded_tax + line.paid_tax).toBe(line.tax);
    }
    expect(await booked(final['id'])).toEqual({ income: 30_03 - 8_35, tax: 6_01 - 1_67 });
  });

  it('a draft is edited freely; the kind and the list of an issued invoice are frozen; the list is shown with what was received', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 300_00, '2026-05-10');
    const draft = await finalDraft(customer, [advance['id']], [supply(2000_00)]);
    const list = (await run('invoice.list', { kind: 'advance', contactId: customer, search: advance['number'] }))['documents'] as Array<Record<string, any>>;
    expect(list.map((document) => [document['id'], document['kind'], document['status']])).toEqual([[advance['id'], 'advance', 'partly_paid']]);
    const got = await run('invoice.get', { id: draft['id'] });
    expect(got['advancePlan']).toMatchObject({ advances: [{ id: advance['id'], receivedGross: 300_00, hasDraftPayment: false }], deductedAmount: 300_00, amountDue: 2400_00 - 300_00, problems: [] });
    // the kind can be changed in a draft (and the list goes with it)
    const regular = await run('invoice.draft.update', { id: draft['id'], kind: 'regular' });
    expect(regular).toMatchObject({ kind: 'regular', advanceInvoiceIds: [] });
    const final = await run('invoice.draft.update', { id: draft['id'], kind: 'final', advanceInvoiceIds: [advance['id']] });
    expect(final['advanceInvoiceIds']).toEqual([advance['id']]);
    const issued = await run('invoice.issue', { id: draft['id'] });
    expect(await refused('invoice.draft.update', { id: issued['id'], kind: 'regular' })).toMatchObject({ code: 'frozen' });
    await expect(asApp((c) => c.query(`UPDATE document SET advance_invoice_ids = '{}' WHERE id = $1`, [issued['id']]))).rejects.toThrow();
    const sold = (await run('invoice.list', { status: 'settled' }))['documents'] as Array<Record<string, any>>;
    expect(sold.find((document) => document['id'] === advance['id'])).toMatchObject({ settledBy: { id: issued['id'], number: issued['number'] } });
    const finals = (await run('invoice.list', { kind: 'final' }))['documents'] as Array<Record<string, any>>;
    expect(finals.find((document) => document['id'] === issued['id'])).toMatchObject({ deductedAmount: 300_00, amountDue: 2400_00 - 300_00 });
    // `ids` keeps only the named documents (the filter "with an open inquiry"); an empty list keeps none
    const byIds = (await run('invoice.list', { ids: [advance['id']], limit: 200 }))['documents'] as Array<Record<string, any>>;
    expect(byIds.map((document) => document['id'])).toEqual([advance['id']]);
    expect(((await run('invoice.list', { ids: [], limit: 200 }))['documents'] as unknown[]).length).toBe(0);
  });

  it('the database checks the deductions of an issued final invoice as a whole at the commit: the list, the rates, the lines, what was received', async () => {
    const advance = await issueAdvance(customer, 1000_00);
    await pay(advance['id'], 1200_00, '2026-05-10');
    const final = await issueFinal(customer, [advance['id']], [supply(1500_00)]);
    const fid = final['id'] as string;
    await run('invoice.reopen', { id: fid });
    let letter = 0;
    /** What the repository does for a new issue of a reopened final invoice, with the rows the test chooses; the commit decides. */
    const attempt = (links: string[], deductions: Array<{ taxCode?: string; rate: number; net: number; tax: number; allocation: unknown }>, list: string[] = links) =>
      asApp(async (c) => {
        const hex = 'bcdef'[letter++ % 5] as string;
        await c.query(`DELETE FROM document_deduction WHERE final_document_id = $1`, [fid]);
        await c.query(`DELETE FROM document_link WHERE from_document_id = $1 AND relation = 'final_for'`, [fid]);
        const file = (
          await c.query(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
             VALUES ($1, repeat($2, 64), 10, 'application/pdf', 'x.pdf', repeat($2, 2) || '/' || repeat($2, 64), 'generated', '2033-12-31') RETURNING id`,
            [org.id, hex],
          )
        ).rows[0].id as string;
        await c.query(`UPDATE document SET advance_invoice_ids = $2::uuid[] WHERE id = $1`, [fid, list]);
        await c.query(`UPDATE document SET status = 'issued', rendered_pdf_file_id = $2, content_hash = repeat($3, 64) WHERE id = $1`, [fid, file, hex]);
        for (const target of links) await c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'final_for')`, [org.id, fid, target]);
        for (const row of deductions) {
          await c.query(`INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`, [org.id, fid, advance['id'], row.taxCode ?? 'AT:vat.standard', row.rate, row.net, row.tax, JSON.stringify(row.allocation)]);
        }
      });
    const ok = [{ position: 1, net: 1000_00, tax: 200_00 }];
    await expect(attempt([], [])).rejects.toThrow(/at least one advance invoice/);
    await expect(attempt([advance['id']], [{ rate: 1000, net: 1000_00, tax: 100_00, allocation: [] }])).rejects.toThrow(/no line of the final invoice has/);
    await expect(attempt([advance['id']], [{ taxCode: 'AT:vat.exempt.small_business', rate: 2000, net: 1000_00, tax: 200_00, allocation: [{ position: 1, net: 1000_00, tax: 200_00 }] }])).rejects.toThrow(/no line of the final invoice has/);
    await expect(attempt([advance['id']], [{ rate: 2000, net: 2000_00, tax: 400_00, allocation: [] }])).rejects.toThrow(/more than the lines of the final invoice/);
    await expect(attempt([advance['id']], [{ rate: 2000, net: 900_00, tax: 180_00, allocation: [{ position: 1, net: 900_00, tax: 180_00 }] }])).rejects.toThrow(/is not what was received/);
    await expect(attempt([advance['id']], [{ rate: 2000, net: 1000_00, tax: 200_00, allocation: [{ position: 2, net: 1000_00, tax: 200_00 }] }])).rejects.toThrow(/more than a line holds/);
    await expect(attempt([advance['id']], [{ rate: 2000, net: 1000_00, tax: 200_00, allocation: [{ position: 1, net: 900_00, tax: 200_00 }] }])).rejects.toThrow(/does not add up/);
    await expect(attempt([advance['id']], [{ rate: 2000, net: 1000_00, tax: 200_00, allocation: ok }], [])).rejects.toThrow(/not on the list/);
    // nothing of this reached the tables: the final invoice is still reopened with its earlier deductions
    expect(await statusOf(fid)).toBe('reopened');
    expect(await rows(`SELECT net::int AS net FROM document_deduction WHERE final_document_id = $1`, [fid])).toEqual([{ net: 1000_00 }]);
    expect(await statusOf(advance['id'])).toBe('settled');
    // and the same rows, consistent, are accepted
    await attempt([advance['id']], [{ rate: 2000, net: 1000_00, tax: 200_00, allocation: ok }]);
    expect(await statusOf(fid)).toBe('issued');
    expect(await statusOf(advance['id'])).toBe('settled');
  });

  it('keeps distinct 0% tax codes apart between advance and final invoices', async () => {
    const usCustomer = (await run('contact.create', { name: 'US Client', addressLine1: '1 Main St', postalCode: '10001', city: 'New York', country: 'US', vatId: null, isBusiness: true }))['contact'].id as string;
    const advDraft = await advanceDraft(usCustomer, 500_00, { line: { taxCodeKey: 'AT:vat.out_of_scope.third_country_service' } });
    const advance = await run('invoice.issue', { id: advDraft['id'], acknowledgedWarnings: ['tax_code_without_verified_rule@taxCode:AT:vat.out_of_scope.third_country_service'] });
    await pay(advance['id'], 500_00, '2026-05-10');
    const draft = await finalDraft(usCustomer, [advance['id']], [supply(1000_00, { taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service' })]);
    const got = await run('invoice.get', { id: draft['id'] });
    expect(got['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'deduction_rate_not_in_lines' })]);
    expect((await refused('invoice.issue', { id: draft['id'] })).code).toBe('deduction_rate_not_in_lines');

    // Switch final invoice line to the matching 0% tax code -> issuing succeeds and stores tax_code
    await run('invoice.draft.update', { id: draft['id'], lines: [supply(1000_00, { taxCodeKey: 'AT:vat.out_of_scope.third_country_service' })] });
    const issued = await run('invoice.issue', { id: draft['id'], acknowledgedWarnings: ['tax_code_without_verified_rule@taxCode:AT:vat.out_of_scope.third_country_service'] });
    expect(issued['deductions']).toEqual([expect.objectContaining({ taxCodeKey: 'AT:vat.out_of_scope.third_country_service', rateBp: 0, net: 500_00, tax: 0 })]);
    const [stored] = await rows(`SELECT tax_code FROM document_deduction WHERE final_document_id = $1`, [issued['id']]);
    expect(stored).toEqual({ tax_code: 'AT:vat.out_of_scope.third_country_service' });
  });

  describe('migration 0030', () => {
    it('applies on a database with documents in place: they keep working unchanged; an imported advance invoice becomes kind advance and the column goes', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0030-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0030')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        const before = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(before.applied.at(-1)).toMatch(/^0029_/);
        const organization = await seedOrganization(blank.admin);
        const contact = (await blank.admin.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Thud Handels GmbH', true) RETURNING id`, [organization])).rows[0].id as string;
        const sequence = (await blank.admin.query(`INSERT INTO number_sequence (organization_id, scope, pattern, reset, next_value, last_year) VALUES ($1, 'invoice', '{YYYY}-{seq:4}', 'yearly', 2, 2026) RETURNING id`, [organization])).rows[0].id as string;
        const file = async (letter: string) =>
          (
            await blank.admin.query(
              `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
               VALUES ($1, repeat($2, 64), 10, 'application/pdf', 'x.pdf', repeat($2, 2) || '/' || repeat($2, 64), 'generated', '2033-12-31', 'user', 'seed') RETURNING id`,
              [organization, letter],
            )
          ).rows[0].id as string;
        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        // an invoice of MARIE, and an imported invoice that was an advance invoice in the other system, and one that was not
        await blank.admin.query(
          `INSERT INTO document (organization_id, type, status, number, number_sequence_id, sequence_value, sequence_year, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode,
             net_total, tax_total, gross_total, totals, organization_snapshot, contact_snapshot, tax_profile_snapshot, legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id,
             created_by_actor_type, created_by_actor_id)
           VALUES ($1, 'invoice', 'paid', '2026-0001', $2, 1, 2026, $3, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $4, repeat('a', 64), now(), 'user', 'seed', 'user', 'seed')`,
          [organization, sequence, contact, await file('a')],
        );
        for (const [number, mark] of [['AR-1', 'advance_invoice'], ['RE-1', null]] as const) {
          await blank.admin.query(
            `INSERT INTO document (organization_id, type, status, number, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals, origin, imported_as,
               issued_at, issued_by_actor_type, issued_by_actor_id, created_by_actor_type, created_by_actor_id)
             VALUES ($1, 'invoice', 'cancelled', $2, $3, '2026-03-01', '2026-03-01', '2026-03-01', 'EUR', 'de-AT', 'net', 100, 20, 120, '{}'::jsonb, 'import', $4, now(), 'user', 'seed', 'user', 'seed')`,
            [organization, number, contact, mark],
          );
        }
        await blank.admin.query(`ALTER TABLE document ENABLE TRIGGER USER`);
        await cp(join(MIGRATIONS_DIRECTORY, '0030_advance_final_invoices.sql'), join(directory, '0030_advance_final_invoices.sql'));
        expect((await migrate({ connectionString: blank.ownerUrl, directory })).applied).toEqual(['0030_advance_final_invoices.sql']);
        expect((await blank.admin.query(`SELECT number, origin, kind, expected_supply, advance_invoice_ids, status FROM document ORDER BY number`)).rows).toEqual([
          { number: '2026-0001', origin: 'marie', kind: 'regular', expected_supply: null, advance_invoice_ids: [], status: 'paid' },
          { number: 'AR-1', origin: 'import', kind: 'advance', expected_supply: null, advance_invoice_ids: [], status: 'cancelled' },
          { number: 'RE-1', origin: 'import', kind: 'regular', expected_supply: null, advance_invoice_ids: [], status: 'cancelled' },
        ]);
        expect((await blank.admin.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'document' AND column_name = 'imported_as'`)).rows[0].n).toBe(0);
        // the documents are frozen as before: the kind and the status do not move by hand; an issued advance invoice of MARIE needs its statement
        await expect(blank.admin.query(`UPDATE document SET kind = 'final' WHERE number = '2026-0001'`)).rejects.toThrow(/cannot change|document_final_is_marie|cannot be changed/);
        await expect(blank.admin.query(`UPDATE document SET status = 'partly_paid' WHERE number = '2026-0001'`)).rejects.toThrow(/follows its posted payments/);
        await expect(blank.admin.query(`DELETE FROM document WHERE number = '2026-0001'`)).rejects.toThrow(/never deleted/);
        // new rules: only an invoice has a kind; only a final invoice names advance invoices; a settled status is for advance invoices
        await expect(blank.admin.query(`UPDATE document SET kind = 'advance' WHERE number = '2026-0001'`)).rejects.toThrow();
        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        await expect(blank.admin.query(`UPDATE document SET advance_invoice_ids = ARRAY[gen_random_uuid()] WHERE number = '2026-0001'`)).rejects.toThrow(/document_advance_ids_final/);
        await expect(blank.admin.query(`UPDATE document SET status = 'settled' WHERE number = '2026-0001'`)).rejects.toThrow(/document_settled_advance/);
        await expect(blank.admin.query(`UPDATE document SET expected_supply = 'dated' WHERE number = '2026-0001'`)).rejects.toThrow(/document_expected_supply_advance/);
        await expect(blank.admin.query(`UPDATE document SET kind = 'final' WHERE number = 'AR-1'`)).rejects.toThrow(/document_final_is_marie/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });

  describe('migration 0045', () => {
    it('backfills tax_code on existing document_deduction rows while keeping document_deduction_guard and FORCE RLS active', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0045-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => /^\d{4}_/.test(file) && file < '0045_').sort()) {
          await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        }
        const before = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(before.applied.at(-1)).toBe('0044_trigger_and_lock_hardening.sql');

        const organization = await seedOrganization(blank.admin, 'Pre-0045');
        const contact = (
          await blank.admin.query<{ id: string }>(
            `INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Kunde GmbH', true) RETURNING id`,
            [organization],
          )
        ).rows[0]!.id;
        const accountId = (
          await blank.admin.query<{ id: string }>(
            `INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'revenue', 'Erlöse', 'income') RETURNING id`,
            [organization],
          )
        ).rows[0]!.id;
        const sequence = (
          await blank.admin.query<{ id: string }>(
            `INSERT INTO number_sequence (organization_id, scope, pattern, reset, next_value, last_year) VALUES ($1, 'invoice', '{YYYY}-{seq:4}', 'yearly', 3, 2026) RETURNING id`,
            [organization],
          )
        ).rows[0]!.id;
        const file = async (letter: string) =>
          (
            await blank.admin.query<{ id: string }>(
              `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
               VALUES ($1, repeat($2, 64), 10, 'application/pdf', 'x.pdf', repeat($2, 2) || '/' || repeat($2, 64), 'generated', '2033-12-31', 'user', 'seed') RETURNING id`,
              [organization, letter],
            )
          ).rows[0]!.id;

        await blank.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
        await blank.admin.query(`ALTER TABLE document_line DISABLE TRIGGER USER`);
        await blank.admin.query(`ALTER TABLE document_link DISABLE TRIGGER USER`);
        await blank.admin.query(`ALTER TABLE document_deduction DISABLE TRIGGER USER`);
        try {
          const advanceId = (
            await blank.admin.query<{ id: string }>(
              `INSERT INTO document (organization_id, type, kind, expected_supply, status, number, number_sequence_id, sequence_value, sequence_year, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode,
                 net_total, tax_total, gross_total, totals, organization_snapshot, contact_snapshot, tax_profile_snapshot, legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id,
                 created_by_actor_type, created_by_actor_id)
               VALUES ($1, 'invoice', 'advance', 'dated', 'settled', '2026-0001', $2, 1, 2026, $3, '2026-05-02', '2026-06-01', '2026-06-30', 'EUR', 'de-AT', 'net',
                 50000, 10000, 60000, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $4, repeat('a', 64), now(), 'user', 'seed', 'user', 'seed')
               RETURNING id`,
              [organization, sequence, contact, await file('a')],
            )
          ).rows[0]!.id;

          const finalId = (
            await blank.admin.query<{ id: string }>(
              `INSERT INTO document (organization_id, type, kind, advance_invoice_ids, status, number, number_sequence_id, sequence_value, sequence_year, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode,
                 net_total, tax_total, gross_total, totals, organization_snapshot, contact_snapshot, tax_profile_snapshot, legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id,
                 created_by_actor_type, created_by_actor_id)
               VALUES ($1, 'invoice', 'final', ARRAY[$5::uuid], 'issued', '2026-0002', $2, 2, 2026, $3, '2026-06-15', '2026-06-01', '2026-06-30', 'EUR', 'de-AT', 'net',
                 100000, 20000, 120000, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $4, repeat('b', 64), now(), 'user', 'seed', 'user', 'seed')
               RETURNING id`,
              [organization, sequence, contact, await file('b'), advanceId],
            )
          ).rows[0]!.id;

          await blank.admin.query(
            `INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
             VALUES ($1, $2, 1, 'Anzahlung', 1000, 'flat', 50000, $4, 'AT:vat.standard', 2000, 50000, 0, 50000, 10000, 60000),
                    ($1, $3, 1, 'Leistung', 1000, 'flat', 100000, $4, 'AT:vat.standard', 2000, 100000, 0, 100000, 20000, 120000)`,
            [organization, advanceId, finalId, accountId],
          );

          await blank.admin.query(
            `INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'final_for')`,
            [organization, finalId, advanceId],
          );

          await blank.admin.query(
            `INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, rate_bp, net, tax, allocation)
             VALUES ($1, $2, $3, 2000, 50000, 10000, '[{"position":1,"net":50000,"tax":10000}]'::jsonb)`,
            [organization, finalId, advanceId],
          );
        } finally {
          await blank.admin.query(`ALTER TABLE document_deduction ENABLE TRIGGER USER`);
          await blank.admin.query(`ALTER TABLE document_link ENABLE TRIGGER USER`);
          await blank.admin.query(`ALTER TABLE document_line ENABLE TRIGGER USER`);
          await blank.admin.query(`ALTER TABLE document ENABLE TRIGGER USER`);
        }

        // Before 0045: document_deduction_guard blocks direct updates.
        await expect(blank.admin.query(`UPDATE document_deduction SET net = net`)).rejects.toThrow(/marie:document_frozen/);

        await cp(join(MIGRATIONS_DIRECTORY, '0045_deduction_tax_code.sql'), join(directory, '0045_deduction_tax_code.sql'));
        expect((await migrate({ connectionString: blank.ownerUrl, directory })).applied).toEqual(['0045_deduction_tax_code.sql']);

        const rowsAfter = (
          await blank.admin.query<{ tax_code: string; rate_bp: number }>(
            `SELECT tax_code, rate_bp FROM document_deduction WHERE organization_id = $1`,
            [organization],
          )
        ).rows;
        expect(rowsAfter).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000 }]);

        // After 0045: document_deduction_guard and FORCE RLS are re-enabled.
        await expect(blank.admin.query(`UPDATE document_deduction SET tax_code = 'AT:vat.reduced_10'`)).rejects.toThrow(/marie:document_frozen/);
        const rls = (
          await blank.admin.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
            `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('document_deduction', 'document_line') ORDER BY relname`,
          )
        ).rows;
        expect(rls).toEqual([
          { relname: 'document_deduction', relrowsecurity: true, relforcerowsecurity: true },
          { relname: 'document_line', relrowsecurity: true, relforcerowsecurity: true },
        ]);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
