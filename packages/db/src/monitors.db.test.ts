/**
 * The measures behind the threshold monitors on PostgreSQL (ADR-0051, slice 4): the SQL aggregates of issued invoices by the day of the supply (not the payment),
 * a cancelled invoice, an advance invoice with the final invoice that deducts it, income receipts, income booked without a document, and the cash received.
 * The monitors themselves (the Austrian module) are tested in packages/country-at and packages/server.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, defineCommand, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { DOCUMENT_STORE, registerInvoicingCommands } from '@marie/invoicing';
import { LEDGER_STORE, registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'import:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };
const RANGE = { from: '2026-01-01', to: '2027-12-31' };

describe.skipIf(!databaseTestsEnabled)('the measures of the threshold monitors on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;

  const ctx = () => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api' as const, organizationId: org.id, now: new Date('2027-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  async function invoice(net: number, supply: string, extra: Record<string, unknown> = {}) {
    const draft = await run('invoice.draft.create', { contactId: customer, issueDate: supply, serviceFrom: supply, serviceTo: supply, lines: [{ description: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net * 100 }], ...extra });
    return run('invoice.issue', { id: draft['id'] });
  }
  async function pay(id: string, amount: number, paymentDate: string, account: 'bank' | 'cash' = 'bank') {
    const paid = await run('invoice.record_payment', { id, paymentDate, amount, account });
    await run('journal.post', { id: paid['entry'].id });
  }
  /** Every figure the monitors read, for the range, as the stores answer it. */
  const measures = async () => (await run('test.monitor_measures', {}))['measures'] as {
    documents: { rows: Array<Record<string, any>>; foreignCurrencyDocuments: number };
    receipts: { rows: Array<Record<string, any>>; foreignCurrencyDocuments: number };
    direct: Array<Record<string, any>>;
    cash: Array<Record<string, any>>;
  };
  const sum = (found: Array<Record<string, any>>, field: 'net' | 'gross', where: (row: Record<string, any>) => boolean = () => true) => found.filter(where).reduce((total, row) => total + (row[field] as number), 0);

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'monitors', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'monitors@example.test', ownerName: 'monitors' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    // The measures of the stores for a fixed range, handed out as they are.
    registry.register(
      defineCommand({
        name: 'test.monitor_measures',
        description: 'Test only: the monitor measures of the stores.',
        input: z.object({}),
        output: z.object({ measures: z.unknown() }),
        scope: 'ledger:read',
        risk: 'read',
        handler: async (_input, context) => ({
          measures: {
            documents: await context.tx.get(DOCUMENT_STORE).turnoverByMonth(RANGE, 'EUR'),
            receipts: await context.tx.get(RECEIPT_STORE).incomeTurnoverByMonth(RANGE, 'EUR'),
            direct: await context.tx.get(LEDGER_STORE).directIncomeByMonth(RANGE, 'EUR'),
            cash: await context.tx.get(LEDGER_STORE).cashReceiptsByMonth(RANGE, 'EUR'),
          },
        }),
      }),
    );
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    customer = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('counts an invoice in the month of its supply, not of its payment, and a cancelled invoice for nothing', async () => {
    const services = await accountId('AT:ea.revenue_services');
    // Supplied in December 2026, paid in cash in January 2027.
    const old = await invoice(8000, '2026-12-20');
    await pay(old['id'], 9600_00, '2027-01-10', 'cash');
    await invoice(10_000, '2027-02-10');
    const cancelled = await invoice(30_000, '2027-03-10');
    await run('invoice.cancel', { id: cancelled['id'] });
    // a draft counts for nothing
    await run('invoice.draft.create', { contactId: customer, issueDate: '2027-04-01', serviceFrom: '2027-04-01', serviceTo: '2027-04-01', lines: [{ description: 'Entwurf', unitPrice: 99_999_00 }] });
    const found = (await measures()).documents;
    expect(found.rows).toEqual([
      { year: 2026, month: 12, accountId: services, taxCodeKey: 'AT:vat.standard', net: 8000_00, gross: 9600_00 },
      { year: 2027, month: 2, accountId: services, taxCodeKey: 'AT:vat.standard', net: 10_000_00, gross: 12_000_00 },
    ]);
    expect(found.foreignCurrencyDocuments).toBe(0);
  });

  it('counts an advance invoice when it is issued and a final invoice with what it adds', async () => {
    const before = sum((await measures()).documents.rows, 'net');
    const advance = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId: customer, kind: 'advance', issueDate: '2027-05-10', noSupplyTimeAgreed: true, lines: [{ description: 'Anzahlung', unitPrice: 1000_00 }] }))['id'] });
    await pay(advance['id'], 1200_00, '2027-05-12');
    const final = await run('invoice.draft.create', { contactId: customer, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2027-06-30', serviceFrom: '2027-06-01', serviceTo: '2027-06-30', lines: [{ description: 'Gesamtleistung', unitPrice: 3000_00 }] });
    await run('invoice.issue', { id: final['id'] });
    const found = (await measures()).documents.rows;
    expect(sum(found, 'net') - before).toBe(3000_00);
    expect(sum(found, 'gross') - 21_600_00).toBe(3600_00);
    expect(found.filter((row) => row['month'] === 5).map((row) => row['net'])).toEqual([1000_00]);
    expect(found.filter((row) => row['month'] === 6).map((row) => row['net'])).toEqual([2000_00]);
  });

  it('counts the lines of income receipts that are ready, by the day of the supply', async () => {
    const services = await accountId('AT:ea.revenue_services');
    const capture = await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('income')), direction: 'income' });
    const id = capture['receipt'].id as string;
    await run('receipt.update', { id, supplierName: 'Plattform GmbH', documentNumber: 'P-1', issueDate: '2027-04-20', serviceDateTo: '2027-03-28', currency: 'EUR', netTotal: 5000_00, taxTotal: 1000_00, grossTotal: 6000_00, lines: [{ description: 'Auszahlung', accountId: services, taxCodeKey: 'AT:vat.standard', net: 5000_00, tax: 1000_00 }] });
    // a receipt in the inbox, an expense and an expense do not count
    await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('inbox')), direction: 'income' });
    expect((await measures()).receipts).toEqual({ rows: [], foreignCurrencyDocuments: 0 });
    await run('receipt.mark_ready', { id });
    expect((await measures()).receipts).toEqual({ rows: [{ year: 2027, month: 3, accountId: services, taxCodeKey: 'AT:vat.standard', net: 5000_00, gross: 6000_00 }], foreignCurrencyDocuments: 0 });
  });

  it('counts income booked without a document by its entry date, and the cash that came in with income', async () => {
    const services = await accountId('AT:ea.revenue_services');
    const direct = await run('booking.record_income', { paymentDate: '2027-05-05', paymentAccount: 'cash', description: 'Verkauf', lines: [{ accountId: services, taxCodeKey: 'AT:vat.standard', net: 2000_00, tax: 400_00 }] });
    await run('journal.post', { id: direct['entry'].id });
    // a draft is not counted
    await run('booking.record_income', { paymentDate: '2027-05-06', paymentAccount: 'cash', description: 'Entwurf', lines: [{ accountId: services, taxCodeKey: 'AT:vat.standard', net: 700_00, tax: 140_00 }] });
    const found = await measures();
    expect(found.direct).toEqual([{ year: 2027, month: 5, accountId: services, taxCode: 'AT:vat.standard', net: 2000_00, gross: 2400_00 }]);
    // January: the payment of the invoice of December; May: the sale. The payment of the advance invoice went to the bank.
    expect(found.cash).toEqual([
      { year: 2027, month: 1, amount: 9600_00 },
      { year: 2027, month: 5, amount: 2400_00 },
    ]);
  });

  it('counts an entry of a year imported from another system that no receipt or document stands behind, with the code `imported`', async () => {
    const services = await accountId('AT:ea.revenue_services');
    const bank = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'bank'`, [org.id]))[0]?.id as string;
    const vat = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'vat_payable'`, [org.id]))[0]?.id as string;
    await run('import.entry', {
      sourceSystem: 'sevdesk',
      sourceKind: 'voucher',
      sourceId: 'v-1',
      entryDate: '2026-06-01',
      description: 'Import',
      lines: [
        { accountId: bank, amount: 840_00, currency: 'EUR' },
        { accountId: services, amount: -700_00, currency: 'EUR', tax: { rateBp: 2000, baseAmount: 700_00, amount: 140_00 } },
        { accountId: vat, amount: -140_00, currency: 'EUR' },
      ],
    });
    const found = (await measures()).direct;
    expect(found).toContainEqual({ year: 2026, month: 6, accountId: services, taxCode: 'imported', net: 700_00, gross: 840_00 });
  });

  it('counts an income entry and its reversal as 0 net and 0 gross (the tax is signed as on the document)', async () => {
    const services = await accountId('AT:ea.revenue_services');
    const sale = await run('booking.record_income', { paymentDate: '2027-08-05', paymentAccount: 'cash', description: 'Verkauf', lines: [{ accountId: services, taxCodeKey: 'AT:vat.standard', net: 300_00, tax: 60_00 }] });
    await run('journal.post', { id: sale['entry'].id });
    const inAugust = async () => (await measures()).direct.filter((row) => row.year === 2027 && row.month === 8);
    expect(await inAugust()).toEqual([expect.objectContaining({ net: 300_00, gross: 360_00 })]);
    await run('journal.reverse', { id: sale['entry'].id });
    expect(await inAugust()).toEqual([expect.objectContaining({ net: 0, gross: 0 })]);
  });
});
