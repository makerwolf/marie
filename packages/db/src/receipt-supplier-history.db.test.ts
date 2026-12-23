/**
 * The supplier history on PostgreSQL (ADR-0057 sections 4 and 5): which earlier receipts count (booked, same direction, not the receipt itself, the newest five),
 * the prefilter in SQL (VAT id without spaces and case, name without accents) with the exact comparison in TypeScript, and `receipt.line_proposals` end to end.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { RECEIPT_STORE, supplierKeyOf, type SupplierKey } from '@marie/receipts';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';
const NO_RECEIPT = '00000000-0000-7000-8000-00000000dead';

describe.skipIf(!databaseTestsEnabled)('the supplier history on PostgreSQL (ADR-0057)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let unitOfWork: PgUnitOfWork;
  let org: { id: string; user: string };
  let travel = '';
  let office = '';
  let counter = 0;

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const key = (supplierName: string | null, supplierVatId: string | null = null): SupplierKey => supplierKeyOf({ supplierName, supplierVatId }) as SupplierKey;
  const history = (receiptId: string, supplier: SupplierKey, direction: 'expense' | 'income' = 'expense') =>
    unitOfWork.run(ctx(), async (work) => (await work.tx.get(RECEIPT_STORE).supplierHistory({ direction, excludeReceiptId: receiptId, supplier })).map((receipt) => receipt.id));

  /** A booked expense receipt of a supplier with one line (net 100, 20 %). */
  async function booked(supplier: { supplierName?: string; supplierVatId?: string }, issueDate: string, accountId: string, extra: Record<string, unknown> = {}) {
    counter += 1;
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`h${counter}`)) }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      documentNumber: `H-${counter}`,
      issueDate,
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'x', accountId, taxCodeKey: STD, net: 100_00, tax: 20_00 }],
      ...supplier,
      ...extra,
    });
    await run('receipt.mark_ready', { id: receiptId });
    const { entry } = await run('receipt.book', { id: receiptId, paymentDate: issueDate, paymentAccount: 'bank' });
    await run('journal.post', { id: entry.id });
    return receiptId;
  }
  /** A receipt in review, with one line without category and code (net 50, 20 %). */
  async function open(supplier: { supplierName?: string; supplierVatId?: string }) {
    counter += 1;
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`o${counter}`)) }))['receipt'].id as string;
    await run('receipt.update', { id: receiptId, issueDate: '2026-07-01', currency: 'EUR', lines: [{ description: 'y', accountId: null, taxCodeKey: null, net: 50_00, tax: 10_00 }], ...supplier });
    return receiptId;
  }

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
    unitOfWork = new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]);
    executor = new CommandExecutor({ registry, unitOfWork });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const expense = await rows(`SELECT id, default_tax_code FROM account WHERE organization_id = $1 AND kind = 'expense' AND active AND system_role IS NULL AND default_tax_code = $2 ORDER BY key LIMIT 2`, [org.id, STD]);
    travel = expense[0].id as string;
    office = expense[1].id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('finds the same supplier by VAT id (spaces and case do not matter) and by name (accents, case and legal form do not matter)', async () => {
    const byVat = await booked({ supplierName: 'Alpha GmbH', supplierVatId: 'ATU 1234 5678' }, '2026-03-01', travel);
    const byName = await booked({ supplierName: 'Café Müller GmbH' }, '2026-03-02', travel);
    const noise = await booked({ supplierName: 'Café Müllerei' }, '2026-03-03', office);
    expect(await history(NO_RECEIPT, key('Other', 'atu12345678'))).toEqual([byVat]);
    expect(await history(NO_RECEIPT, key('CAFE MULLER'))).toEqual([byName]);
    expect(await history(NO_RECEIPT, key('Cafe Müller Ges.m.b.H.', 'ATU99999999'))).toEqual([byName]); // an earlier receipt without a VAT id counts by its name
    expect(await history(NO_RECEIPT, key('Café Müllerei'))).toEqual([noise]);
  });

  it('does not count another VAT id, a receipt in review, a rejected one, the receipt itself or the other direction', async () => {
    const counted = await booked({ supplierName: 'Beta AG', supplierVatId: 'ATU11111111' }, '2026-03-01', travel);
    await booked({ supplierName: 'Beta AG', supplierVatId: 'ATU22222222' }, '2026-03-02', travel);
    const inReview = await open({ supplierName: 'Beta AG', supplierVatId: 'ATU11111111' });
    const rejected = await open({ supplierName: 'Beta AG', supplierVatId: 'ATU11111111' });
    await run('receipt.reject', { id: rejected, reason: 'no' });
    const supplier = key('Beta AG', 'ATU11111111');
    expect(await history(inReview, supplier)).toEqual([counted]);
    expect(await history(counted, supplier)).toEqual([]);
    expect(await history(inReview, supplier, 'income')).toEqual([]);
  });

  it('reads the newest five by document date, newest first', async () => {
    const ids: string[] = [];
    for (const date of ['2026-02-01', '2026-02-05', '2026-02-03', '2026-02-02', '2026-02-04', '2026-02-06']) ids.push(await booked({ supplierName: 'Gamma KG' }, date, travel));
    // the dates 02-06, 02-05, 02-04, 02-03, 02-02
    expect(await history(NO_RECEIPT, key('Gamma'))).toEqual([ids[5], ids[1], ids[4], ids[2], ids[3]]);
  });

  it('carries the description and the amounts of each line of an earlier receipt', async () => {
    await booked({ supplierName: 'Delta Leasing GmbH' }, '2026-04-01', travel);
    const earlier = await unitOfWork.run(ctx(), async (work) => work.tx.get(RECEIPT_STORE).supplierHistory({ direction: 'expense', excludeReceiptId: NO_RECEIPT, supplier: key('Delta Leasing') }));
    expect(earlier[0]?.lines).toEqual([expect.objectContaining({ position: 1, net: 100_00, tax: 20_00, description: 'x' })]);
  });

  it('receipt.line_proposals proposes the category and the code, and stores nothing', async () => {
    await booked({ supplierName: 'Delta e.U.', supplierVatId: 'ATU33333333' }, '2026-03-01', office);
    const receiptId = await open({ supplierName: 'delta', supplierVatId: 'atu33333333' });
    expect(await run('receipt.line_proposals', { receiptId })).toEqual({ source: 'history', supplierReceipts: 1, mixed: false, lines: [{ position: 1, accountId: office, taxCodeKey: STD, taxCodeSource: 'history' }] });
    expect((await run('receipt.get', { id: receiptId }))['lines'][0]).toMatchObject({ accountId: null, taxCodeKey: null });
  });
});
