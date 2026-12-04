/**
 * Refunds on invoices on PostgreSQL (migration 0020, ADR-0021 section 4): a negative payment row, the status that follows
 * the net of the posted rows, the limit on what can be paid back, and the cancellation of an invoice that was paid back
 * in full. The in-memory behaviour is in packages/server/src/invoicing.test.ts.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'audit:read', 'import:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

describe.skipIf(!databaseTestsEnabled)('invoice refunds on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;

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
  const status = async (id: string) => (await t.admin.query(`SELECT status FROM document WHERE id = $1`, [id])).rows[0]?.status as string;

  async function paidInvoice(amount = 1000_00) {
    const draft = await run('invoice.draft.create', { contactId: customer, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: amount }] });
    const invoice = await run('invoice.issue', { id: draft['id'] });
    const payment = await run('invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-03', amount: invoice['totals'].gross, account: 'bank' });
    await run('journal.post', { id: payment['entry'].id });
    return { invoice, payment, gross: invoice['totals'].gross as number };
  }
  const refund = (id: string, amount: number, refundDate = '2026-07-08') => run('invoice.record_refund', { id, refundDate, amount, account: 'bank' });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'refund', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'refund@example.test', ownerName: 'refund' });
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
  });
  afterAll(async () => {
    await t.drop();
  });

  it('a refund is a negative payment row; the status follows the net of the posted rows', async () => {
    const { invoice, gross } = await paidInvoice();
    expect(await status(invoice['id'])).toBe('paid');
    const part = await refund(invoice['id'], 400_00);
    expect(await status(invoice['id'])).toBe('paid');
    await run('journal.post', { id: part['entry'].id });
    expect(await status(invoice['id'])).toBe('partly_paid');
    const rest = await refund(invoice['id'], gross - 400_00, '2026-07-09');
    await run('journal.post', { id: rest['entry'].id });
    expect(await status(invoice['id'])).toBe('issued');
    const rows = (await t.admin.query(`SELECT amount::int AS amount, state FROM document_payment WHERE document_id = $1 ORDER BY payment_date`, [invoice['id']])).rows;
    expect(rows).toEqual([
      { amount: gross, state: 'posted' },
      { amount: -400_00, state: 'posted' },
      { amount: -(gross - 400_00), state: 'posted' },
    ]);
    // reversing the refund brings the payment back
    await run('journal.reverse', { id: rest['entry'].id });
    expect(await status(invoice['id'])).toBe('partly_paid');
  });

  it('refuses more than was paid (posted rows, and the draft refunds that reserve), and reversing a payment that was paid back', async () => {
    const { invoice, payment, gross } = await paidInvoice();
    await expect(refund(invoice['id'], gross + 1)).rejects.toThrow(/overrefund/);
    const draft = await refund(invoice['id'], gross - 100_00);
    await expect(refund(invoice['id'], 100_01)).rejects.toThrow(/overrefund/);
    const small = await refund(invoice['id'], 100_00);
    await run('journal.post', { id: draft['entry'].id });
    await run('journal.post', { id: small['entry'].id });
    expect(await status(invoice['id'])).toBe('issued');
    // the payment is paid back: reversing it is refused until the refunds are reversed
    await expect(run('journal.reverse', { id: payment['entry'].id })).rejects.toThrow(/overrefund/);
    await run('journal.reverse', { id: draft['entry'].id });
    await run('journal.reverse', { id: small['entry'].id });
    expect(await status(invoice['id'])).toBe('paid');
    const reversed = await run('journal.reverse', { id: payment['entry'].id });
    expect(reversed['reversesEntryId']).toBe(payment['entry'].id);
    expect(await status(invoice['id'])).toBe('issued');
    await expect(refund(invoice['id'], 1)).rejects.toThrow(/wrong_status/);
  });

  it('cancels an invoice whose rows net to zero, with no draft among them; a partial or draft refund blocks it', async () => {
    const { invoice, gross } = await paidInvoice();
    const part = await refund(invoice['id'], 300_00);
    expect((await refused('invoice.cancel', { id: invoice['id'] })).code).toBe('has_payments');
    await run('journal.post', { id: part['entry'].id });
    const rest = await refund(invoice['id'], gross - 300_00, '2026-07-09');
    expect((await refused('invoice.cancel', { id: invoice['id'] })).code).toBe('has_payments');
    await run('journal.post', { id: rest['entry'].id });
    expect((await run('invoice.cancel', { id: invoice['id'] }))['original']['status']).toBe('cancelled');
    expect(await status(invoice['id'])).toBe('cancelled');
  });

  it('the database refuses a negative row on an unpaid invoice', async () => {
    const unpaid = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, lines: [{ description: 'x', unitPrice: 100_00 }] }))['id'] });
    const { invoice } = await paidInvoice();
    const payment = await refund(invoice['id'], 100_00);
    expect(payment['payment'].amount).toBe(-100_00);
    await expect(
      inOrganization(
        t.app,
        org.id,
        (c) =>
          c.query(
            `INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation) VALUES ($1, $2, $3, '2026-07-01', -5, 'bank', '[]'::jsonb)`,
            [org.id, unpaid['id'], payment['entry'].id],
          ),
        { type: 'user', id: org.user },
      ),
    ).rejects.toThrow(/refund is recorded on a partly paid or paid invoice/);
    expect(await status(unpaid['id'])).toBe('issued');
  });

  it('serializes concurrent payment reversal and draft refund so net paid never goes negative', async () => {
    const { invoice, payment, gross } = await paidInvoice();
    const results = await Promise.allSettled([
      run('journal.reverse', { id: payment['entry'].id }),
      refund(invoice['id'], gross),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);
    const [sumRow] = (await t.admin.query(
      `SELECT COALESCE(sum(amount), 0)::int AS total FROM document_payment WHERE document_id = $1 AND (state = 'posted' OR (state = 'draft' AND amount < 0))`,
      [invoice['id']],
    )).rows;
    expect(sumRow?.total).toBeGreaterThanOrEqual(0);
  });

  it('supports rateByPaymentDate for imported invoices whose service year is outside module knowledge, and refuses it for MARIE invoices', async () => {
    const { invoice } = await paidInvoice(100_00);
    await expect(run('invoice.record_refund', { id: invoice['id'], refundDate: '2026-07-08', amount: 50_00, account: 'bank', rateByPaymentDate: true })).rejects.toThrow(/invalid_input/);

    const incomeId = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    const imported = await run('invoice.import_issued', {
      sourceSystem: 'sevdesk',
      sourceKind: 'invoice',
      sourceId: 'imp-refund-1',
      contactId: customer,
      buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
      number: 'RE-2024-0001',
      issueDate: '2024-06-15',
      serviceFrom: '2024-06-15',
      serviceTo: '2024-06-15',
      rateDate: '2026-06-01',
      dueDate: null,
      currency: 'EUR',
      headerText: null,
      footerText: null,
      lines: [{ description: 'Altjahr', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
      totals: { net: 100_00, tax: 20_00, gross: 120_00 },
      relatesTo: '2024-06-15',
    });
    const pay = await run('invoice.record_payment', { id: imported['id'], paymentDate: '2026-06-01', amount: 120_00, account: 'bank', rateByPaymentDate: true });
    await run('journal.post', { id: pay['entry'].id });

    await expect(run('invoice.record_refund', { id: imported['id'], refundDate: '2026-07-08', amount: 60_00, account: 'bank' })).rejects.toThrow();
    const refunded = await run('invoice.record_refund', { id: imported['id'], refundDate: '2026-07-08', amount: 60_00, account: 'bank', rateByPaymentDate: true });
    await run('journal.post', { id: refunded['entry'].id });
    expect(await status(imported['id'])).toBe('partly_paid');
  });
});
