/**
 * The direction of a receipt (ADR-0045, slice 1, migration 0072) on PostgreSQL with the Austrian module: the migration on top of 0071 with
 * receipts in it, the constraints that tie the kind to the direction, the guard that freezes the direction with a booking, the store (capture,
 * list, change of the direction) and the booking of an income receipt as income received under cash-basis VAT.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('the direction of a receipt on PostgreSQL (ADR-0045, migration 0072)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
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
  const accountId = async (templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  const capture = (salt: string, extra: Record<string, unknown> = {}) => run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)), ...extra });

  async function incomeReceipt(salt: string, extra: Record<string, unknown> = {}) {
    const receiptId = (await capture(salt, { direction: 'income' }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Plattform GmbH',
      documentNumber: `P-${salt}`,
      issueDate: '2026-07-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Auszahlung', accountId: await accountId('AT:ea.revenue_services'), taxCodeKey: STD, net: 100_00, tax: 20_00 }],
      ...extra,
    });
    await run('receipt.mark_ready', { id: receiptId });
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
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is stored, listed and filtered: a receipt is an expense unless it was captured as income', async () => {
    const expense = (await capture('e1'))['receipt'];
    const income = (await capture('i1', { direction: 'income' }))['receipt'];
    expect(expense).toMatchObject({ direction: 'expense', kind: 'invoice' });
    expect(income).toMatchObject({ direction: 'income', kind: 'other' });
    expect((await run('receipt.list', { direction: 'income' }))['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([income.id]);
    expect((await run('receipt.list', { direction: 'expense' }))['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([expense.id]);
    expect((await run('receipt.get', { id: income.id }))['direction']).toBe('income');
    expect((await capture('i2', { direction: 'income', kind: 'self_billing' }))['receipt']).toMatchObject({ direction: 'income', kind: 'self_billing' });
  });

  it('keeps the kind and the direction a pair in the database, and a series away from income', async () => {
    const asApp = (sql: string, params: unknown[] = []) => inOrganization(t.app, org.id, (client) => client.query(sql, params));
    const id = (await capture('pair'))['receipt'].id as string;
    await expect(asApp(`UPDATE receipt SET direction = 'income' WHERE id = $1`, [id])).rejects.toThrow(/receipt_kind_fits_direction/);
    await expect(asApp(`UPDATE receipt SET kind = 'self_billing' WHERE id = $1`, [id])).rejects.toThrow(/receipt_kind_fits_direction/);
    await asApp(`UPDATE receipt SET direction = 'income', kind = 'self_billing' WHERE id = $1`, [id]);
    await expect(asApp(`UPDATE receipt SET kind = 'credit_note' WHERE id = $1`, [id])).rejects.toThrow(/receipt_kind_fits_direction/);
    await expect(asApp(`UPDATE receipt SET direction = 'sideways' WHERE id = $1`, [id])).rejects.toThrow(/violates check constraint/);
    const series = (
      await rows(`INSERT INTO receipt_series (organization_id, name, interval_months, start_date, origin, created_by_actor_type, created_by_actor_id) VALUES ($1, 'Rent', 1, '2026-01-01', 'import', 'user', $2) RETURNING id`, [org.id, org.user])
    )[0]?.id as string;
    await expect(asApp(`UPDATE receipt SET series_id = $2 WHERE id = $1`, [id, series])).rejects.toThrow(/receipt_series_is_expense/);
  });

  it('changes the direction while the receipt is not booked: the lines keep their amounts and lose category and tax code', async () => {
    const id = (await capture('chg'))['receipt'].id as string;
    await run('receipt.update', { id, issueDate: '2026-07-10', currency: 'EUR', lines: [{ description: 'Paper', accountId: await accountId('AT:ea.office_supplies'), taxCodeKey: STD, net: 100_00, tax: 20_00 }] });
    await run('receipt.mark_ready', { id });
    const changed = await run('receipt.update', { id, direction: 'income' });
    expect(changed).toMatchObject({ direction: 'income', kind: 'other', status: 'needs_review' });
    expect(changed['lines']).toEqual([expect.objectContaining({ description: 'Paper', net: 100_00, tax: 20_00, accountId: null, taxCodeKey: null })]);
    expect(await rows(`SELECT direction, kind FROM receipt WHERE id = $1`, [id])).toEqual([{ direction: 'income', kind: 'other' }]);
    // an expense category is refused on an income receipt, an income category on an expense receipt
    await refused('receipt.update', { id, lines: [{ description: 'x', accountId: await accountId('AT:ea.office_supplies'), taxCodeKey: STD, net: 100, tax: 20 }] });
    // the kind `other` fits both directions and stays
    expect(await run('receipt.update', { id, direction: 'expense' })).toMatchObject({ direction: 'expense', kind: 'other' });
  });

  describe('an income receipt booked as income received (Austrian module, cash-basis VAT)', () => {
    let receiptId: string;
    let entryId: string;

    it('makes a draft entry: bank debit, income credit, output VAT credit; posting books the receipt', async () => {
      receiptId = await incomeReceipt('book');
      const out = await run('receipt.book', { id: receiptId, paymentDate: '2026-07-20', paymentAccount: 'bank' });
      entryId = out['entry'].id as string;
      const lines = out['entry'].lines as Array<{ accountId: string; amount: number; tax?: { code: string; amount: number; pointDate: string } }>;
      const income = lines.find((line) => line.amount === -100_00);
      expect(income).toMatchObject({ accountId: await accountId('AT:ea.revenue_services'), tax: { code: STD, amount: 20_00, pointDate: '2026-07-20' } });
      expect(lines.find((line) => line.amount === -20_00)?.accountId).toBe((await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'vat_payable'`, [org.id]))[0]?.id);
      expect(lines.find((line) => line.amount === 120_00)?.accountId).toBe((await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'bank'`, [org.id]))[0]?.id);
      expect(await rows(`SELECT status, direction FROM receipt WHERE id = $1`, [receiptId])).toEqual([{ status: 'ready', direction: 'income' }]);
      await run('journal.post', { id: entryId });
      expect(await rows(`SELECT status FROM receipt WHERE id = $1`, [receiptId])).toEqual([{ status: 'booked' }]);
    });

    it('shows in the VAT return of the month of the payment as turnover and output tax, like income without a document', async () => {
      const result = await run('vat_return.compute', { period: { kind: 'month', year: 2026, month: 7 } });
      const amount = (key: string) => (result['lines'] as Array<{ lineKey: string; amount: number }>).find((line) => line.lineKey === key)?.amount;
      expect(amount('000')).toBe(100_00);
      expect(amount('022')).toBe(100_00);
    });

    it('freezes the direction with the booking', async () => {
      const asApp = (sql: string, params: unknown[] = []) => inOrganization(t.app, org.id, (client) => client.query(sql, params));
      await expect(asApp(`UPDATE receipt SET direction = 'expense', kind = 'invoice' WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
      expect(await refused('receipt.update', { id: receiptId, direction: 'expense' })).toMatchObject({ code: 'frozen' });
    });

    it('is released when the posted entry is reversed, and rejecting and reopening works as for an expense', async () => {
      await run('journal.reverse', { id: entryId });
      expect(await rows(`SELECT status, journal_entry_id FROM receipt WHERE id = $1`, [receiptId])).toEqual([{ status: 'ready', journal_entry_id: null }]);
      expect((await run('receipt.get', { id: receiptId }))['entries']).toHaveLength(2);
      await run('receipt.reject', { id: receiptId, reason: 'wrong organization' });
      expect(await run('receipt.reopen', { id: receiptId })).toMatchObject({ status: 'needs_review', direction: 'income' });
    });

    it('refuses a foreign currency with a typed error', async () => {
      const id = await incomeReceipt('usd');
      await run('receipt.update', { id, currency: 'USD', lines: [{ description: 'x', accountId: await accountId('AT:ea.revenue_services'), taxCodeKey: 'AT:vat.out_of_scope', net: 100_00, tax: 0 }], taxTotal: 0, grossTotal: 100_00 }).catch(() => undefined);
      const detail = await run('receipt.get', { id });
      expect(detail['checks'].map((check: { code: string }) => check.code)).toContain('income_receipt_foreign_currency');
      expect(await refused('receipt.mark_ready', { id })).toMatchObject({ code: 'not_ready' });
    });
  });

  describe('migration 0072', () => {
    it('applies on top of 0071 with receipts in it: every receipt is an expense, every kind it had is kept', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0072-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0072')) {
          await writeFile(join(directory, name), await readFile(join(MIGRATIONS_DIRECTORY, name)));
        }
        const upTo71 = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(upTo71.applied.at(-1)).toBe('0071_refund_of_cancelled_invoice.sql');
        const organization = await seedOrganization(blank.admin);
        for (const kind of ['invoice', 'till_receipt', 'credit_note', 'other']) {
          await blank.admin.query(`INSERT INTO receipt (organization_id, kind, payment_hints, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, '{}', 'user', $3::text)`, [organization, kind, organization]);
        }
        const after = await migrate({ connectionString: blank.ownerUrl });
        expect(after.applied).toEqual(['0072_receipt_direction.sql']);
        expect((await blank.admin.query(`SELECT kind, direction FROM receipt ORDER BY kind`)).rows).toEqual([
          { kind: 'credit_note', direction: 'expense' },
          { kind: 'invoice', direction: 'expense' },
          { kind: 'other', direction: 'expense' },
          { kind: 'till_receipt', direction: 'expense' },
        ]);
        await blank.admin.query(`INSERT INTO receipt (organization_id, kind, direction, payment_hints, created_by_actor_type, created_by_actor_id) VALUES ($1, 'self_billing', 'income', '{}', 'user', $2::text)`, [organization, organization]);
        await expect(blank.admin.query(`INSERT INTO receipt (organization_id, kind, direction, payment_hints, created_by_actor_type, created_by_actor_id) VALUES ($1, 'invoice', 'income', '{}', 'user', $2::text)`, [organization, organization])).rejects.toThrow(/receipt_kind_fits_direction/);
        await expect(blank.admin.query(`INSERT INTO receipt (organization_id, kind, payment_hints, created_by_actor_type, created_by_actor_id) VALUES ($1, 'self_billing', '{}', 'user', $2::text)`, [organization, organization])).rejects.toThrow(/receipt_kind_fits_direction/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
