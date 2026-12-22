/**
 * The payment-difference line of a receipt (migration 0110) on PostgreSQL with the Austrian module: the column and its constraints, what
 * get and list return, and the posted entry that moves what was paid.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read']);

describe.skipIf(!databaseTestsEnabled)('the payment-difference line of a receipt on PostgreSQL (migration 0110)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-12T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'Muster e.U.', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'difference@example.test', ownerName: 'difference' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry, countries);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is stored, read by get and list, constrained, and booked with the document', async () => {
    const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
    const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [org.id]))[0]?.id as string;
    const receiptId = ((await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('difference')) }))['receipt'] as Record<string, any>)['id'] as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Papier Müller',
      documentNumber: 'ER-1',
      issueDate: '2026-07-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [
        { description: 'Papier', accountId: category, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 },
        { description: 'Differenz', accountId: category, taxCodeKey: 'AT:vat.input.none', net: -2, tax: 0, paymentDifference: true },
      ],
    });
    const stored = await run('receipt.get', { id: receiptId });
    expect(stored).toMatchObject({ grossTotal: 120_00, paidTotal: 119_98, checks: [] });
    expect(stored['lines'].map((line: Record<string, unknown>) => line['paymentDifference'])).toEqual([false, true]);
    expect((await run('receipt.list', {}))['receipts'][0]).toMatchObject({ grossTotal: 120_00, paidTotal: 119_98 });

    const insert = (tax: number, difference: boolean, position: number) =>
      t.admin.query(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net, tax, payment_difference) VALUES ($1, $2, $3, 'x', 1, $4, $5)`, [org.id, receiptId, position, tax, difference]);
    await expect(insert(1, true, 3)).rejects.toThrow(/receipt_line_payment_difference_plain/);
    await expect(insert(0, true, 3)).rejects.toThrow(/receipt_line_one_payment_difference/);

    await run('receipt.mark_ready', { id: receiptId });
    const booked = await run('receipt.book', { id: receiptId, paymentDate: '2026-07-15', paymentAccount: 'bank' });
    await run('journal.post', { id: booked['entry'].id });
    const lines = await rows(`SELECT a.system_role, l.amount::int AS amount FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [booked['entry'].id]);
    expect(lines.at(-1)).toEqual({ system_role: 'bank', amount: -119_98 });
  });
});
