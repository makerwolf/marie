/**
 * The private share of a receipt line (ADR-0051 slice 3, migration 0082) on PostgreSQL with the Austrian module: the columns and constraints, a
 * telecom receipt with a share of 20 % booked and posted, what the annual report, the VAT return and the page "Privat" make of it, and the
 * reversal of the entry.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderTablePdf } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { profitOfRange, registerAnnualReportCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgLedgerRepository } from './ledger-repository.js';
import { PgTaxProfileRepository } from './tax-profile-repository.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork, bindTransaction } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('the private share of a receipt line on PostgreSQL (ADR-0051, migration 0082)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const now = new Date('2026-12-12T09:00:00Z');

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  async function bookedReceipt(salt: string, share: number, paymentAccount: 'bank' | 'private', note: string | null = null) {
    const receiptId = ((await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) }))['receipt'] as Record<string, any>)['id'] as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'A1 Telekom',
      documentNumber: `T-${salt}`,
      issueDate: '2026-07-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Mobilfunk', accountId: await accountId('AT:ea.telecom'), taxCodeKey: STD, net: 100_00, tax: 20_00, privateShareBp: share, privateShareNote: note }],
    });
    await run('receipt.mark_ready', { id: receiptId });
    const booked = await run('receipt.book', { id: receiptId, paymentDate: '2026-07-15', paymentAccount });
    await run('journal.post', { id: booked['entry'].id });
    return { receiptId, entryId: booked['entry'].id as string, booked };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'Muster e.U.', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'share@example.test', ownerName: 'share' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry, countries);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerAnnualReportCommands(registry, countries, { pdf: { render: (document) => renderTablePdf({ ...document, producer: 'MARIE' }) } });
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('keeps the share in range and the note with a share, and knows the purpose private_share', async () => {
    const receiptId = ((await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('constraints')) }))['receipt'] as Record<string, any>)['id'] as string;
    const insert = (share: number, note: string | null) =>
      t.admin.query(
        `INSERT INTO receipt_line (organization_id, receipt_id, position, description, net, private_share_bp, private_share_note) VALUES ($1, $2, 1, 'x', 100, $3, $4)`,
        [org.id, receiptId, share, note],
      );
    await expect(insert(10_001, null)).rejects.toThrow(/receipt_line_private_share_range/);
    await expect(insert(-1, null)).rejects.toThrow(/receipt_line_private_share_range/);
    await expect(insert(0, 'geschätzt')).rejects.toThrow(/receipt_line_private_share_note_needs_share/);
    await expect(insert(100, '')).rejects.toThrow(/receipt_line_private_share_note_length/);
    await insert(100, 'geschätzt');
    expect(await rows(`SELECT private_share_bp, private_share_note FROM receipt_line WHERE receipt_id = $1`, [receiptId])).toEqual([{ private_share_bp: 100, private_share_note: 'geschätzt' }]);
    await expect(t.admin.query(`UPDATE journal_line SET purpose = 'nonsense' WHERE false`)).resolves.toBeDefined();
    const check = await rows(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'journal_line_purpose_known'`);
    expect(check[0]?.def).toContain('private_share');
  });

  it('books a telecom receipt with a share of 20 %: the lines, the purpose and the tax fields on PostgreSQL', async () => {
    const { receiptId, entryId, booked } = await bookedReceipt('r1', 2000, 'bank', 'geschätzt');
    expect(((await run('receipt.get', { id: receiptId }))['lines'] as Array<Record<string, any>>)[0]).toMatchObject({ privateShareBp: 2000, privateShareNote: 'geschätzt', rateBpSnapshot: 2000 });
    const lines = await rows(
      `SELECT a.template_key, a.system_role, l.amount::int AS amount, l.purpose, l.tax_code, l.tax_base_amount::int AS base, l.tax_amount::int AS tax
         FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`,
      [entryId],
    );
    expect(lines.map((line) => [line.template_key ?? line.system_role, line.amount, line.purpose, line.base, line.tax])).toEqual([
      ['AT:ea.telecom', 80_00, null, 80_00, 16_00],
      ['AT:sys.vat_input', 16_00, null, null, null],
      ['AT:sys.private', 24_00, 'private_share', null, null],
      ['AT:sys.bank', -120_00, null, null, null],
    ]);
    // The preview of the dialog is this draft entry: the private line says what it is.
    expect(booked['entry'].lines.map((line: Record<string, any>) => line['purpose'] ?? null)).toEqual([null, null, 'private_share', null]);
  });

  it('the annual report shows the business net in line 9230 and its result is the profit', async () => {
    const report = await run('annual_report.get', { year: 2026 });
    const line = (report['lines'] as Array<Record<string, any>>).find((entry) => entry['lineKey'] === '9230') as Record<string, any>;
    expect(line['amount']).toBe(80_00);
    const profit = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org.id, user(org.user));
      return profitOfRange(new PgLedgerRepository(trx, org.id), new PgTaxProfileRepository(trx, org.id), { from: '2026-01-01', to: '2026-12-31' }, 'EUR');
    });
    expect(report['totals'].result.amount).toBe(profit.result);
    expect(profit.result).toBe(-80_00);
  });

  it('the VAT return deducts the input tax of the business part only', async () => {
    const result = await run('vat_return.compute', { period: { kind: 'month', year: 2026, month: 7 } });
    const amounts = Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((line) => [line.lineKey, line.amount]));
    expect(amounts['060']).toBe(16_00);
  });

  it('the page "Privat" lists the private part with its receipt; a receipt paid privately gives both lines', async () => {
    const { receiptId } = await bookedReceipt('r2', 5000, 'private');
    const list = await run('private.list', { year: 2026 });
    const shares = (list['rows'] as Array<Record<string, any>>).filter((row) => row['kind'] === 'private_share');
    expect(shares.map((row) => [row['amount'], row['receiptId'] === null])).toEqual([[24_00, false], [60_00, false]]);
    expect(shares[1]?.['receiptId']).toBe(receiptId);
    // The second receipt was paid from the private account: its payment line is a paid_receipt row of the whole gross, next to the share row.
    const paid = (list['rows'] as Array<Record<string, any>>).filter((row) => row['kind'] === 'paid_receipt');
    expect(paid.map((row) => [row['amount'], row['receiptId']])).toEqual([[-120_00, receiptId]]);
    expect(Object.fromEntries((list['byKind'] as Array<Record<string, any>>).map((total) => [total['kind'], total['amount']]))).toEqual({ private_share: 84_00, paid_receipt: -120_00 });
  });

  it('reversing the entry reverses every part and releases the receipt', async () => {
    const { receiptId, entryId } = await bookedReceipt('r3', 1500, 'bank');
    const reversal = await run('journal.reverse', { id: entryId });
    const total = async (id: string) =>
      rows(`SELECT a.template_key, a.system_role, sum(l.amount)::int AS amount FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id IN ($1, $2) GROUP BY 1, 2 ORDER BY 1, 2`, [entryId, id]);
    expect((await total(reversal['id'])).map((row) => row.amount)).toEqual([0, 0, 0, 0]);
    expect((await rows(`SELECT purpose FROM journal_line WHERE entry_id = $1 AND purpose IS NOT NULL`, [reversal['id']]))).toEqual([{ purpose: 'private_share' }]);
    expect(await run('receipt.get', { id: receiptId })).toMatchObject({ status: 'ready' });
  });
});
