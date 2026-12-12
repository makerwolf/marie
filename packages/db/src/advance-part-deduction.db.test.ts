/**
 * A regular invoice deducts advance invoices in parts on PostgreSQL (migration 0074, ADR-0047 section 6, slice 2a): whole cases with the Austrian module and real
 * postings, the SQL functions of what is left, the holding fast of an advance invoice, the cancelling and reopening of the invoice that deducts, and the guards
 * and the checks at the commit with the commands bypassed. Nothing here was reviewed by a tax advisor.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgHandoverReader } from './handover-repository.js';
import { PgDocumentRepository } from './invoicing-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork, bindTransaction } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'audit:read', 'import:write', 'bank:read', 'bank:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

describe.skipIf(!databaseTestsEnabled)('a regular invoice deducts advance invoices in parts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;
  let other: string;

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
  const get = async (id: string) => (await run('invoice.get', { id }))['document'] as Record<string, any>;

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
  /** What is left of an advance invoice per tax code and rate, by the SQL function. */
  const creditLeft = async (advanceId: string) =>
    (await rows(`SELECT tax_code, rate_bp, net::int AS net, tax::int AS tax FROM document_credit_left_by_rate($1, $2) ORDER BY rate_bp, tax_code`, [org.id, advanceId])) as Array<{ tax_code: string; rate_bp: number; net: number; tax: number }>;

  async function pay(invoiceId: string, amount: number, paymentDate: string) {
    const payment = await run('invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    return payment;
  }
  /** An issued advance invoice of `net` Euro at 20 % to `contactId`, of which `paid` (gross, minor units) was received and posted. */
  async function advance(net: number, paid: number, contactId = customer): Promise<string> {
    const issued = await run('invoice.issue', {
      id: (await run('invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-02', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Anzahlung Fotoshooting', unitPrice: net * 100 }] }))['id'],
    });
    if (paid > 0) await pay(issued['id'], paid, '2026-05-10');
    return issued['id'];
  }
  const regularDraft = (net: number, advanceDeductions: Array<{ advanceInvoiceId: string; amount?: number }>, extra: Record<string, unknown> = {}) =>
    run('invoice.draft.create', { contactId: customer, issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Fotoshooting', unitPrice: net * 100 }], advanceDeductions, ...extra });
  const issueRegular = async (net: number, advanceDeductions: Array<{ advanceInvoiceId: string; amount?: number }>) => run('invoice.issue', { id: (await regularDraft(net, advanceDeductions))['id'] });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'advance part deduction', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'advance-part@example.test', ownerName: 'advance part' });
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
  });
  afterAll(async () => {
    await t.drop();
  });

  it('(i) two invoices take parts of one advance invoice, a third beyond what is left is refused, and income and tax are booked once', async () => {
    const a = await advance(1000, 1200_00);
    const first = await issueRegular(400, [{ advanceInvoiceId: a, amount: 300_00 }]);
    expect(first).toMatchObject({ status: 'issued', deductedAmount: 300_00, openAmount: 180_00, advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] });
    expect(first['links']).toEqual([expect.objectContaining({ relation: 'deducts_from', fromDocumentId: first['id'], toDocumentId: a })]);
    expect(first['deductions']).toEqual([expect.objectContaining({ advanceInvoiceId: a, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 250_00, tax: 50_00 })]);
    // the advance invoice keeps its state and is not settled
    expect(await get(a)).toMatchObject({ status: 'paid', settledBy: null, creditLeft: { net: 750_00, tax: 150_00, gross: 900_00 }, deductedBy: [{ documentId: first['id'], gross: 300_00 }] });
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 750_00, tax: 150_00 }]);

    const second = await issueRegular(500, [{ advanceInvoiceId: a, amount: 500_00 }]);
    // 500 of the 900 left (net 750, tax 150): the tax is the share of the tax left, rounded; the net is the rest
    expect(second['deductions']).toEqual([expect.objectContaining({ net: 416_67, tax: 83_33 })]);
    expect(second).toMatchObject({ openAmount: 100_00 });
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 333_33, tax: 66_67 }]);
    expect(await get(a)).toMatchObject({ creditLeft: { gross: 400_00 } });

    const third = await regularDraft(500, [{ advanceInvoiceId: a, amount: 600_00 }]);
    expect((await run('invoice.get', { id: third['id'] }))['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large' })]);
    expect(await refused('invoice.issue', { id: third['id'] })).toMatchObject({ code: 'deduction_amount_too_large' });
    await run('invoice.draft.update', { id: third['id'], advanceDeductions: [{ advanceInvoiceId: a }] });
    expect(await run('invoice.issue', { id: third['id'] })).toMatchObject({ deductedAmount: 400_00, openAmount: 200_00 });
    expect(await creditLeft(a)).toEqual([]);
    // nothing left now
    const fourth = await regularDraft(100, [{ advanceInvoiceId: a }]);
    expect(await refused('invoice.issue', { id: fourth['id'] })).toMatchObject({ code: 'advance_nothing_left' });

    // the rest of the first invoice is paid: its payment takes what is left of each line
    await pay(first['id'], 180_00, '2026-07-05');
    expect(await statusOf(first['id'])).toBe('paid');
    expect(await booked(first['id'])).toEqual({ income: 150_00, tax: 30_00 });
    expect(await booked(a)).toEqual({ income: 1000_00, tax: 200_00 });
    // the whole case: income and tax of the supply once (the advance invoice made the deduction)
    expect((await booked(a)).income + (await booked(first['id'])).income).toBe(1000_00 + 150_00);
  });

  it('(ii) the advance invoice stays payable and what is paid later is left for a later invoice; a final invoice takes only what is left and settles it', async () => {
    const a = await advance(1000, 600_00);
    expect(await statusOf(a)).toBe('partly_paid');
    const first = await issueRegular(500, [{ advanceInvoiceId: a }]);
    expect(first).toMatchObject({ status: 'paid', deductedAmount: 600_00, openAmount: 0 });
    expect(await statusOf(a)).toBe('partly_paid');
    expect(await creditLeft(a)).toEqual([]);
    await pay(a, 600_00, '2026-06-20');
    expect(await statusOf(a)).toBe('paid');
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 500_00, tax: 100_00 }]);
    const second = await issueRegular(200, [{ advanceInvoiceId: a, amount: 240_00 }]);
    expect(second).toMatchObject({ deductedAmount: 240_00, openAmount: 0, status: 'paid' });
    // the final invoice deducts what is left: 600 - 240 = 360
    const final = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, kind: 'final', advanceInvoiceIds: [a], issueDate: '2026-07-01', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Gesamt', unitPrice: 2000_00 }] }))['id'] });
    expect(final).toMatchObject({ deductedAmount: 360_00, openAmount: 2040_00 });
    expect(await statusOf(a)).toBe('settled');
    expect(await creditLeft(a)).toEqual([]);
    // the live invoices that deducted stay on the advance invoice
    expect(((await get(a))['deductedBy'] as unknown[]).length).toBe(3);
    expect(await rows(`SELECT document_paid_by_own_deductions($1, $2) AS a, document_paid_by_own_deductions($1, $3) AS b, document_paid_by_own_deductions($1, $4) AS c`, [org.id, final['id'], first['id'], a])).toEqual([{ a: true, b: true, c: false }]);
  });

  it('(iii) the advance invoice that invoices deduct from is neither cancelled nor reopened, a refund keeps what was deducted, and a payment is not reversed below it', async () => {
    const a = await advance(1000, 1200_00);
    const first = await issueRegular(400, [{ advanceInvoiceId: a, amount: 300_00 }]);
    expect(await refused('invoice.cancel', { id: a })).toMatchObject({ code: 'advance_deducted' });
    expect(await refused('invoice.reopen', { id: a })).toMatchObject({ code: 'advance_deducted' });
    expect((await run('invoice.get', { id: a }))['reopen']).toMatchObject({ allowed: false, reasonCode: 'deducted' });
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'cancelled' WHERE id = $1`, [a]))).rejects.toThrow(/deduct from this advance invoice/);
    await expect(asApp((c) => c.query(`UPDATE document SET status = 'reopened' WHERE id = $1`, [a]))).rejects.toThrow(/deduct from this advance invoice/);
    // the payment of the advance invoice cannot be reversed: what would stay received is below what was deducted
    const paymentEntry = ((await get(a))['payments'] as Array<{ journalEntryId: string }>)[0]?.journalEntryId as string;
    expect(await refused('journal.reverse', { id: paymentEntry })).toMatchObject({ code: 'advance_credit_held' });
    // the refund is limited to what is left, by the command and by the database
    expect(await refused('invoice.record_refund', { id: a, refundDate: '2026-07-06', amount: 900_01, account: 'bank' })).toMatchObject({ code: 'advance_credit_held' });
    const share = (net: number, tax: number) => JSON.stringify([{ position: 1, net: -net, tax: -tax, gross: -(net + tax) }]);
    expect(await rows(`SELECT document_advance_credit_short($1, $2, $3::jsonb, NULL, true) AS short`, [org.id, a, share(750_01, 150_00)])).toEqual([{ short: true }]);
    expect(await rows(`SELECT document_advance_credit_short($1, $2, $3::jsonb, NULL, true) AS short`, [org.id, a, share(750_00, 150_00)])).toEqual([{ short: false }]);
    expect(await rows(`SELECT document_advance_credit_short($1, $2, '[]'::jsonb, NULL, true) AS short`, [org.id, a])).toEqual([{ short: false }]);
    const refund = await run('invoice.record_refund', { id: a, refundDate: '2026-07-06', amount: 900_00, account: 'bank' });
    await run('journal.post', { id: refund['entry'].id });
    expect(await creditLeft(a)).toEqual([]);
    // paying back what the invoice deducted is possible only after that invoice is cancelled: it frees the amount
    expect(await refused('invoice.record_refund', { id: a, refundDate: '2026-07-07', amount: 1_00, account: 'bank' })).toMatchObject({ code: 'advance_credit_held' });
    await run('invoice.cancel', { id: first['id'] });
    expect(await statusOf(first['id'])).toBe('cancelled');
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 250_00, tax: 50_00 }]);
    expect(await get(a)).toMatchObject({ deductedBy: [], creditLeft: { gross: 300_00 } });
    const again = await run('invoice.record_refund', { id: a, refundDate: '2026-07-08', amount: 300_00, account: 'bank' });
    await run('journal.post', { id: again['entry'].id });
    expect(await statusOf(a)).toBe('issued');
  });

  it('(iv) an invoice that its deductions cover is paid with no payment, and is cancelled and reopened like a final invoice: the deductions go while it is reopened and are taken anew', async () => {
    const a = await advance(1000, 1200_00);
    const full = await issueRegular(1000, [{ advanceInvoiceId: a }]);
    expect(full).toMatchObject({ status: 'paid', deductedAmount: 1200_00, openAmount: 0, payments: [] });
    expect(await rows(`SELECT 1 FROM journal_line WHERE document_id = $1`, [full['id']])).toEqual([]);
    const reopened = await run('invoice.reopen', { id: full['id'] });
    expect(reopened['document']).toMatchObject({ reopened: true });
    expect(await statusOf(full['id'])).toBe('reopened');
    // reopened, it holds nothing: the advance invoice shows the whole again, and can be cancelled? no: its payment is there; but it is free to be deducted
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 1000_00, tax: 200_00 }]);
    expect(await get(a)).toMatchObject({ deductedBy: [], creditLeft: { gross: 1200_00 } });
    // another invoice takes 600 meanwhile; the reopened one can then get 600 only
    const meanwhile = await issueRegular(500, [{ advanceInvoiceId: a, amount: 600_00 }]);
    await run('invoice.draft.update', { id: full['id'], headerText: 'Korrigiert', advanceDeductions: [{ advanceInvoiceId: a }] });
    const again = await run('invoice.issue', { id: full['id'] });
    expect(again).toMatchObject({ number: full['number'], status: 'issued', deductedAmount: 600_00, openAmount: 600_00, advanceDeductions: [{ advanceInvoiceId: a, amount: 600_00 }] });
    expect(await rows(`SELECT count(*)::int AS n FROM document_deduction WHERE final_document_id = $1`, [full['id']])).toEqual([{ n: 1 }]);
    expect(await creditLeft(a)).toEqual([]);
    // reopened and restored: the earlier revision is back, with its deductions, and the draft field says what they were
    await run('invoice.reopen', { id: full['id'] });
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 500_00, tax: 100_00 }]);
    await run('invoice.reopen.cancel', { id: full['id'] });
    expect(await get(full['id'])).toMatchObject({ status: 'issued', deductedAmount: 600_00, advanceDeductions: [{ advanceInvoiceId: a, amount: 600_00 }] });
    expect(await creditLeft(a)).toEqual([]);
    // cancelled, it frees what it took; its rows stay as the history of the cancelled document
    await run('invoice.cancel', { id: full['id'] });
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 500_00, tax: 100_00 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM document_deduction WHERE final_document_id = $1`, [full['id']])).toEqual([{ n: 1 }]);
    expect(await get(meanwhile['id'])).toMatchObject({ status: 'paid', deductedAmount: 600_00 });
  });

  it('(v) a fully covered invoice that is cancelled while it is paid by its deductions', async () => {
    const a = await advance(1000, 1200_00);
    const full = await issueRegular(1000, [{ advanceInvoiceId: a }]);
    expect(await statusOf(full['id'])).toBe('paid');
    await run('invoice.cancel', { id: full['id'] });
    expect(await statusOf(a)).toBe('paid');
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 1000_00, tax: 200_00 }]);
  });

  it('(vi) an advance invoice with two rates: an amount takes the lowest rate first and only the rates the invoice has lines of', async () => {
    const issued = await run('invoice.issue', {
      id: (
        await run('invoice.draft.create', {
          contactId: customer,
          kind: 'advance',
          issueDate: '2026-05-02',
          serviceFrom: '2026-06-01',
          serviceTo: '2026-06-30',
          lines: [{ description: 'Standard', unitPrice: 100_00 }, { description: 'Ermäßigt', unitPrice: 100_00, taxCodeKey: 'AT:vat.reduced_10' }],
        })
      )['id'],
    });
    await pay(issued['id'], 230_00, '2026-05-10');
    const both = await run('invoice.issue', {
      id: (await run('invoice.draft.create', { contactId: customer, issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', advanceDeductions: [{ advanceInvoiceId: issued['id'], amount: 150_00 }], lines: [{ description: 'A', unitPrice: 100_00 }, { description: 'B', unitPrice: 100_00, taxCodeKey: 'AT:vat.reduced_10' }] }))['id'],
    });
    // all of the 10 % row (110) and 40 of the 20 % row
    expect(both['deductions']).toEqual([
      expect.objectContaining({ rateBp: 1000, net: 100_00, tax: 10_00 }),
      expect.objectContaining({ rateBp: 2000, net: 33_33, tax: 6_67 }),
    ]);
    expect(await creditLeft(issued['id'])).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 66_67, tax: 13_33 }]);
    // an invoice with a line at 20 % only cannot take what is left at 10 %: nothing there to take, and 120 is more than the 80 left at 20 %
    const only = await run('invoice.draft.create', { contactId: customer, issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', advanceDeductions: [{ advanceInvoiceId: issued['id'], amount: 120_00 }], lines: [{ description: 'A', unitPrice: 500_00 }] });
    expect((await run('invoice.get', { id: only['id'] }))['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large' })]);
  });

  it('(vii) a draft that names advance invoices of another contact, with a discount, or both lists, is refused', async () => {
    const foreign = await advance(100, 120_00, other);
    expect(await refused('invoice.draft.create', { contactId: customer, advanceDeductions: [{ advanceInvoiceId: foreign }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'advance_invoice_invalid' });
    const own = await advance(100, 120_00);
    expect(await refused('invoice.draft.create', { contactId: customer, advanceDeductions: [{ advanceInvoiceId: own }], discount: { percentBp: 1000 }, lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'document_discount_not_allowed' });
    expect(await refused('invoice.draft.create', { contactId: customer, advanceInvoiceIds: [own], advanceDeductions: [{ advanceInvoiceId: own }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'invalid_input' });
    // the database says the same: a draft with a discount and deductions, or a deduction list on an advance invoice
    const draft = await regularDraft(100, [{ advanceInvoiceId: own }]);
    await expect(asApp((c) => c.query(`UPDATE document SET discount_bp = 1000 WHERE id = $1`, [draft['id']]))).rejects.toThrow(/document_advance_deductions_regular|document_discount_net_stated/);
    await expect(asApp((c) => c.query(`UPDATE document SET kind = 'advance', expected_supply = 'none_agreed' WHERE id = $1`, [draft['id']]))).rejects.toThrow(/document_advance_deductions_regular/);
  });

  it('(viii) the guards: the link, the rows and the deductions are written for an issued invoice that is linked, never changed, removed only while it is reopened', async () => {
    const a = await advance(1000, 1200_00);
    const foreign = await advance(100, 120_00, other);
    const free = await advance(100, 120_00);
    const first = await issueRegular(400, [{ advanceInvoiceId: a, amount: 300_00 }]);
    const draft = await regularDraft(100, [{ advanceInvoiceId: free }]);
    const insertLink = (from: string, to: string) => asApp((c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'deducts_from')`, [org.id, from, to]));
    await expect(insertLink(draft['id'], free)).rejects.toThrow(/issued regular invoice is linked/);
    await expect(insertLink(first['id'], foreign)).rejects.toThrow(/same contact/);
    await expect(insertLink(first['id'], free)).rejects.toThrow(/not on the list/);
    await expect(insertLink(first['id'], first['id'])).rejects.toThrow();
    await expect(insertLink(first['id'], draft['id'])).rejects.toThrow(/deducts advance invoices only/);
    const insertRow = (final: string, advanceId: string) =>
      asApp((c) => c.query(`INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation) VALUES ($1, $2, $3, 'AT:vat.standard', 2000, 1, 0, '[{"position":1,"net":1,"tax":0}]'::jsonb)`, [org.id, final, advanceId]));
    await expect(insertRow(first['id'], free)).rejects.toThrow(/linked to/);
    await expect(insertRow(draft['id'], free)).rejects.toThrow(/written when/);
    await expect(asApp((c) => c.query(`UPDATE document_deduction SET net = net + 1 WHERE final_document_id = $1`, [first['id']]))).rejects.toThrow(/cannot be changed|permission denied/);
    await expect(asApp((c) => c.query(`DELETE FROM document_deduction WHERE final_document_id = $1`, [first['id']]))).rejects.toThrow(/never removed/);
    await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [first['id']]))).rejects.toThrow(/never changed or deleted/);
    // the link does not settle the advance invoice
    expect(await statusOf(a)).toBe('paid');
  });

  it('(ix) the checks at the commit of an issue: what was received, the lines, the spread, what other invoices hold', async () => {
    const a = await advance(1000, 1200_00);
    const inv = await issueRegular(2000, [{ advanceInvoiceId: a, amount: 300_00 }]);
    const iid = inv['id'] as string;
    await run('invoice.reopen', { id: iid });
    let letter = 0;
    /** What the repository does for a new issue of a reopened invoice, with the rows the test chooses; the commit decides. */
    const attempt = (deductions: Array<{ taxCode?: string; rate: number; net: number; tax: number; allocation: unknown }>, options: { link?: boolean; list?: unknown } = {}) =>
      asApp(async (c) => {
        const hex = 'bcdef'[letter++ % 5] as string;
        await c.query(`DELETE FROM document_deduction WHERE final_document_id = $1`, [iid]);
        await c.query(`DELETE FROM document_link WHERE from_document_id = $1 AND relation = 'deducts_from'`, [iid]);
        const file = (
          await c.query(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
             VALUES ($1, repeat($2, 64), 10, 'application/pdf', 'x.pdf', repeat($2, 2) || '/' || repeat($2, 64), 'generated', '2033-12-31') RETURNING id`,
            [org.id, hex],
          )
        ).rows[0].id as string;
        await c.query(`UPDATE document SET status = 'issued', rendered_pdf_file_id = $2, content_hash = repeat($3, 64), advance_deductions = $4::jsonb WHERE id = $1`, [iid, file, hex, JSON.stringify(options.list ?? [{ advanceInvoiceId: a, amount: 1 }])]);
        if (options.link !== false) await c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'deducts_from')`, [org.id, iid, a]);
        for (const row of deductions) {
          await c.query(`INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`, [org.id, iid, a, row.taxCode ?? 'AT:vat.standard', row.rate, row.net, row.tax, JSON.stringify(row.allocation)]);
        }
      });
    const ok = [{ position: 1, net: 250_00, tax: 50_00 }];
    await expect(attempt([{ rate: 1000, net: 250_00, tax: 25_00, allocation: [] }])).rejects.toThrow(/no line of the invoice has/);
    await expect(attempt([{ rate: 2000, net: 3000_00, tax: 600_00, allocation: [] }])).rejects.toThrow(/more than the lines of the invoice/);
    // more than was received at all: 1100 net and 220 tax are within the lines (2000 net) but not within the 1200 received
    await expect(attempt([{ rate: 2000, net: 1100_00, tax: 220_00, allocation: [{ position: 1, net: 1100_00, tax: 220_00 }] }])).rejects.toThrow(/more than what is left/);
    await expect(attempt([{ rate: 2000, net: 250_00, tax: 50_00, allocation: [{ position: 1, net: 200_00, tax: 50_00 }] }])).rejects.toThrow(/does not add up/);
    await expect(attempt([{ rate: 2000, net: 250_00, tax: 50_00, allocation: [{ position: 2, net: 250_00, tax: 50_00 }] }])).rejects.toThrow(/more than a line holds/);
    await expect(attempt([], {})).rejects.toThrow(/has a deduction/);
    await expect(attempt([{ rate: 2000, net: 250_00, tax: 50_00, allocation: ok }], { link: false })).rejects.toThrow(/linked to/);
    await expect(attempt([{ rate: 2000, net: 250_00, tax: 50_00, allocation: ok }], { list: [] })).rejects.toThrow();
    // another live invoice holds 700: what this one may take is 500 at most
    const other700 = await issueRegular(1000, [{ advanceInvoiceId: a, amount: 700_00 }]);
    await expect(attempt([{ rate: 2000, net: 500_00, tax: 100_00, allocation: [{ position: 1, net: 500_00, tax: 100_00 }] }])).rejects.toThrow(/more than what is left/);
    // nothing of this reached the tables: the invoice is still reopened with its earlier deductions
    expect(await statusOf(iid)).toBe('reopened');
    expect(await rows(`SELECT net::int AS net FROM document_deduction WHERE final_document_id = $1`, [iid])).toEqual([{ net: 250_00 }]);
    // and the same rows, within what is left (500), are accepted
    await attempt([{ rate: 2000, net: 416_67, tax: 83_33, allocation: [{ position: 1, net: 416_67, tax: 83_33 }] }]);
    expect(await statusOf(iid)).toBe('issued');
    expect(await creditLeft(a)).toEqual([]);
    expect(await statusOf(other700['id'])).toBe('issued');
  });
  it('(x) the invoice that is issued again by cancelling its reopening holds the advance invoice, so one issued at the same time cannot over-deduct it (0087)', async () => {
    const a = await advance(1000, 1200_00);
    const r1 = await issueRegular(700, [{ advanceInvoiceId: a, amount: 700_00 }]);
    const r2 = await issueRegular(1000, [{ advanceInvoiceId: a, amount: 100_00 }]);
    await run('invoice.reopen', { id: r1['id'] });
    await run('invoice.reopen', { id: r2['id'] });
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    // transaction 2 issues R2 again over 800 (the link insert locks the advance invoice; R1 is reopened, so the commit check passes) and stays open
    const client = await t.app.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_type', 'user', true), set_config('app.actor_id', $2, true)`, [org.id, org.user]);
      const file = (
        await client.query(
          `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
           VALUES ($1, repeat('9', 64), 10, 'application/pdf', 'x.pdf', '99/' || repeat('9', 64), 'generated', '2033-12-31') RETURNING id`,
          [org.id],
        )
      ).rows[0].id as string;
      await client.query(`DELETE FROM document_deduction WHERE final_document_id = $1`, [r2['id']]);
      await client.query(`DELETE FROM document_link WHERE from_document_id = $1 AND relation = 'deducts_from'`, [r2['id']]);
      await client.query(`UPDATE document SET status = 'issued', rendered_pdf_file_id = $2, content_hash = repeat('9', 64), advance_deductions = $3::jsonb WHERE id = $1`, [r2['id'], file, JSON.stringify([{ advanceInvoiceId: a, amount: 800_00 }])]);
      await client.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'deducts_from')`, [org.id, r2['id'], a]);
      await client.query(
        `INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation)
         VALUES ($1, $2, $3, 'AT:vat.standard', 2000, 66667, 13333, '[{"position":1,"net":66667,"tax":13333}]'::jsonb)`,
        [org.id, r2['id'], a],
      );
      await client.query(`SET CONSTRAINTS ALL IMMEDIATE`);
      // transaction 1: the reopening of R1 is cancelled (700 more) and its commit check runs now
      let finished = false;
      const tx1 = t.db
        .transaction()
        .execute(async (trx) => {
          await bindTransaction(trx, org.id, actor());
          await new PgDocumentRepository(trx, org.id).cancelReopen(r1['id']);
          await sql`SET CONSTRAINTS ALL IMMEDIATE`.execute(trx);
        })
        .finally(() => (finished = true));
      const outcome = tx1.then(() => undefined, (error: unknown) => error);
      await sleep(700);
      expect(finished).toBe(false); // it waits for the lock on the advance invoice
      await client.query('COMMIT');
      expect(String(await outcome)).toMatch(/advance_credit_held|deduction_amount|more than/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await statusOf(r1['id'])).toBe('reopened');
    expect(await statusOf(r2['id'])).toBe('issued');
    expect(await creditLeft(a)).toEqual([{ tax_code: 'AT:vat.standard', rate_bp: 2000, net: 333_33, tax: 66_67 }]);
  });

  it('(xi) a deduction row inserted later for an invoice that is already issued is checked at the commit (0087)', async () => {
    const a = await advance(1000, 1200_00);
    const first = await issueRegular(400, [{ advanceInvoiceId: a, amount: 300_00 }]);
    // within what the guard looks at (issued, linked) but at a tax code and rate that no line of the invoice has: only the commit check can refuse it
    await expect(
      asApp((c) =>
        c.query(`INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation) VALUES ($1, $2, $3, 'AT:vat.reduced_10', 1000, 100, 10, '[{"position":1,"net":100,"tax":10}]'::jsonb)`, [org.id, first['id'], a]),
      ),
    ).rejects.toThrow(/no line of the invoice has/);
    expect(await rows(`SELECT count(*)::int AS n FROM document_deduction WHERE final_document_id = $1`, [first['id']])).toEqual([{ n: 1 }]);
  });

  it('(xii) the handover list of open invoices subtracts what advance invoices took off: a covered invoice is not open, a part-covered one shows the rest', async () => {
    const a = await advance(1000, 1200_00);
    const covered = await issueRegular(400, [{ advanceInvoiceId: a, amount: 480_00 }]);
    const partly = await issueRegular(500, [{ advanceInvoiceId: a, amount: 300_00 }]);
    expect(await statusOf(covered['id'])).toBe('paid');
    const open = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org.id, actor());
      return new PgHandoverReader(trx, org.id).openInvoices('2026-12-31');
    });
    expect(open.find((invoice) => invoice.id === covered['id'])).toBeUndefined();
    expect(open.find((invoice) => invoice.id === partly['id'])).toMatchObject({ gross: 600_00, paid: 0, deducted: 300_00 });
  });
});
