/**
 * The tax a document in a foreign currency states in the base currency (ADR-0045, slice 3, migration 0073) on PostgreSQL with the Austrian
 * module: the migration on top of 0072, the guard that freezes the field with a booking, and an income receipt in US dollars booked with tax.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('the stated tax of a foreign-currency receipt on PostgreSQL (ADR-0045, migration 0073)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  async function usdIncome(salt: string, statedTaxBase: number | null) {
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)), direction: 'income' }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Platform Inc',
      documentNumber: `P-${salt}`,
      issueDate: '2026-07-10',
      currency: 'USD',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      statedTaxBase,
      lines: [{ description: 'Payout', accountId: await accountId('AT:ea.revenue_services'), taxCodeKey: STD, net: 100_00, tax: 20_00 }],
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
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  let bookedId: string;

  it('stores the field, refuses a negative one, and books the receipt with the warning', async () => {
    const receiptId = await usdIncome('a', 15_00);
    bookedId = receiptId;
    expect(Number((await rows(`SELECT stated_tax_base FROM receipt WHERE id = $1`, [receiptId]))[0]?.stated_tax_base)).toBe(15_00);
    await expect(t.admin.query(`UPDATE receipt SET stated_tax_base = -1 WHERE id = $1`, [receiptId])).rejects.toThrow(/stated_tax_base/);
    // 120.00 USD at 1.25 is 96.00 EUR; the tax of 20.00 USD is 16.00 EUR, the stated 15.00 differs
    const out = await run('receipt.book', { id: receiptId, paymentDate: '2026-07-20', paymentAccount: 'bank', baseAmount: 96_00, vatRate: '1.25' });
    expect(out['warnings']).toEqual([expect.objectContaining({ code: 'stated_tax_differs' })]);
    const lines = out['entry'].lines as Array<{ accountId: string; amount: number; original?: unknown }>;
    expect(lines.map((line) => line.amount)).toEqual([-80_00, -16_00, 96_00]);
    expect(lines[0]?.original).toEqual({ amount: 100_00, currency: 'USD' });
    expect(out['receipt']).toMatchObject({ statedTaxBase: 15_00, fx: { vatRateDate: '2026-07-20', paidBase: 96_00 } });
  });

  it('freezes the field with the booking draft', async () => {
    const asApp = (sql: string, params: unknown[] = []) => inOrganization(t.app, org.id, (client) => client.query(sql, params));
    await expect(asApp(`UPDATE receipt SET stated_tax_base = 1600 WHERE id = $1`, [bookedId])).rejects.toThrow(/receipt_frozen/);
  });

  it('without a stated tax nothing is warned', async () => {
    const receiptId = await usdIncome('b', null);
    const out = await run('receipt.book', { id: receiptId, paymentDate: '2026-07-21', paymentAccount: 'bank', baseAmount: 96_00, vatRate: '1.25' });
    expect(out['warnings']).toEqual([]);
  });

  describe('migration 0073', () => {
    it('applies on top of 0072 with receipts in it: the field is empty, the check refuses a negative amount', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0073-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0073')) {
          await writeFile(join(directory, name), await readFile(join(MIGRATIONS_DIRECTORY, name)));
        }
        const upTo72 = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(upTo72.applied.at(-1)).toBe('0072_receipt_direction.sql');
        const organization = await seedOrganization(blank.admin);
        await blank.admin.query(`INSERT INTO receipt (organization_id, kind, payment_hints, created_by_actor_type, created_by_actor_id) VALUES ($1, 'invoice', '{}', 'user', $2::text)`, [organization, organization]);
        const after = await migrate({ connectionString: blank.ownerUrl });
        expect(after.applied[0]).toBe('0073_receipt_stated_tax_base.sql');
        expect((await blank.admin.query(`SELECT stated_tax_base FROM receipt`)).rows).toEqual([{ stated_tax_base: null }]);
        await blank.admin.query(`UPDATE receipt SET currency = 'USD', stated_tax_base = 500`);
        await expect(blank.admin.query(`UPDATE receipt SET stated_tax_base = -5`)).rejects.toThrow(/stated_tax_base/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });
});
