/**
 * The asset register on PostgreSQL (ADR-0028, slice 1): capitalising a receipt line, the asset following its entry (migration 0035),
 * the low-value limit, the system account `fixed_assets` (also for an organization whose chart predates it), the register queries,
 * and that no figure of profit or VAT moves because of the account.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerAssetCommands, registerBankAccountCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
const STD = 'AT:vat.standard';
const NON_DEDUCTIBLE = 'AT:vat.input.non_deductible';
const CAMERA = { designation: 'Kamera Body', assetClass: 'AT:asset.camera', inServiceDate: '2026-07-20', usefulLifeYears: 5 };

describe.skipIf(!databaseTestsEnabled)('the asset register on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'old' | 'other', Org>;
  let salt = 0;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  const lineSummary = (entryId: string) =>
    rows(
      `SELECT a.system_role, a.kind, a.template_key, l.amount::int, l.tax_code, l.tax_base_amount::int, l.tax_amount::int
         FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`,
      [entryId],
    );
  const assetsOf = (receiptId: string) => rows(`SELECT id, state, journal_entry_id, cost::int, designation, supplier_name, acquisition_date::text, in_service_date::text, useful_life_years, asset_class, receipt_line_position FROM fixed_asset WHERE receipt_id = $1 ORDER BY created_at, id`, [receiptId]);

  type LineSpec = { description: string; category?: string; taxCode?: string; net: number; tax?: number; asset?: Record<string, unknown> | null };
  /** A ready receipt with the given lines (a category is a template key). */
  async function readyReceipt(org: Org, lines: LineSpec[], issueDate = '2026-07-10'): Promise<string> {
    salt += 1;
    const receiptId = (await run(org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`asset-${salt}`)) }))['receipt'].id as string;
    const net = lines.reduce((sum, line) => sum + line.net, 0);
    const tax = lines.reduce((sum, line) => sum + (line.tax ?? 0), 0);
    await run(org, 'receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: `R-${salt}`,
      issueDate,
      currency: 'EUR',
      netTotal: net,
      taxTotal: tax,
      grossTotal: net + tax,
      lines: await Promise.all(
        lines.map(async (line) => ({
          description: line.description,
          accountId: line.category === undefined ? null : await accountId(org, line.category),
          taxCodeKey: line.taxCode ?? STD,
          net: line.net,
          tax: line.tax ?? 0,
          asset: line.asset ?? null,
        })),
      ),
    });
    await run(org, 'receipt.mark_ready', { id: receiptId });
    return receiptId;
  }
  const book = (org: Org, receiptId: string, paymentDate = '2026-07-20') => run(org, 'receipt.book', { id: receiptId, paymentDate, paymentAccount: 'bank' });
  const cameraReceipt = (org: Org, net = 1_500_00, tax = 300_00) => readyReceipt(org, [{ description: 'Camera body', taxCode: STD, net, tax, asset: CAMERA }]);

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'old', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerAssetCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'old', 'other'] as const) {
      const org = orgs[key];
      let accounts = austria.chart.template('AT:standard', '2026-03-15');
      const systemAccounts: Record<string, string> = { ...austria.chart.systemAccounts('AT:standard') } as Record<string, string>;
      if (key === 'old') {
        // the chart as it was installed before the account existed
        accounts = accounts.filter((account) => account.systemRole !== 'fixed_assets');
        delete systemAccounts['fixed_assets'];
      }
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts, systemAccounts });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('the chart template carries the hidden asset account "Anlagevermögen" without tax code', async () => {
    expect(await rows(`SELECT key, name, kind, visible_in_simple_mode, default_tax_code FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [orgs.main.id])).toEqual([
      { key: 'at:sys.fixed_assets', name: 'Anlagevermögen', kind: 'asset', visible_in_simple_mode: false, default_tax_code: null },
    ]);
  });

  describe('capitalising a receipt line', () => {
    let receiptId: string;
    let entryId: string;

    it('posts the cost to fixed_assets and no expense; the input tax goes the ordinary way; the asset is a draft', async () => {
      receiptId = await cameraReceipt(orgs.main);
      const booked = await book(orgs.main, receiptId);
      entryId = booked['entry'].id;
      expect(await lineSummary(entryId)).toEqual([
        { system_role: 'fixed_assets', kind: 'asset', template_key: 'AT:sys.fixed_assets', amount: 1_500_00, tax_code: STD, tax_base_amount: 1_500_00, tax_amount: 300_00 },
        { system_role: 'vat_input', kind: 'asset', template_key: 'AT:sys.vat_input', amount: 300_00, tax_code: null, tax_base_amount: null, tax_amount: null },
        { system_role: 'bank', kind: 'asset', template_key: 'AT:sys.bank', amount: -1_800_00, tax_code: null, tax_base_amount: null, tax_amount: null },
      ]);
      expect(await rows(`SELECT count(*)::int AS n FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 AND a.kind IN ('expense', 'income')`, [entryId])).toEqual([{ n: 0 }]);
      expect(await assetsOf(receiptId)).toEqual([
        {
          id: expect.any(String),
          state: 'draft',
          journal_entry_id: entryId,
          cost: 1_500_00,
          designation: 'Kamera Body',
          supplier_name: 'Foto Handel GmbH',
          acquisition_date: '2026-07-10',
          in_service_date: '2026-07-20',
          useful_life_years: 5,
          asset_class: 'AT:asset.camera',
          receipt_line_position: 1,
        },
      ]);
    });

    it('the asset is active once the entry is posted, and the receipt line shows its choice', async () => {
      await run(orgs.main, 'journal.post', { id: entryId });
      expect((await assetsOf(receiptId))[0]).toMatchObject({ state: 'active', journal_entry_id: entryId });
      const receipt = await run(orgs.main, 'receipt.get', { id: receiptId });
      expect(receipt['lines'][0]).toMatchObject({ asset: { designation: 'Kamera Body', assetClass: 'AT:asset.camera', usefulLifeYears: 5, inServiceDate: '2026-07-20' } });
    });

    it('the asset is void after the posted entry is reversed, and the receipt can be booked again as a new asset', async () => {
      // the reversal is posted at once
      await run(orgs.main, 'journal.reverse', { id: entryId });
      expect((await assetsOf(receiptId))[0]).toMatchObject({ state: 'void', journal_entry_id: entryId });
      const again = await book(orgs.main, receiptId);
      await run(orgs.main, 'journal.post', { id: again['entry'].id });
      const assets = await assetsOf(receiptId);
      expect(assets.map((asset) => asset.state)).toEqual(['void', 'active']);
    });

    it('a record cannot be changed or deleted, and a void asset stays void', async () => {
      const assets = await assetsOf(receiptId);
      const active = assets.find((asset) => asset.state === 'active');
      const voided = assets.find((asset) => asset.state === 'void');
      await expect(rows(`DELETE FROM fixed_asset WHERE id = $1`, [active?.id])).rejects.toThrow(/fixed_asset_kept/);
      await expect(rows(`UPDATE fixed_asset SET cost = cost + 1 WHERE id = $1`, [active?.id])).rejects.toThrow(/fixed_asset_kept/);
      await expect(rows(`UPDATE fixed_asset SET state = 'active' WHERE id = $1`, [voided?.id])).rejects.toThrow(/fixed_asset_transition/);
    });

    it('an asset of a receipt without an entry is refused by the database (0039: the check of 0038 passed on NULL)', async () => {
      const voided = (await assetsOf(receiptId)).find((asset) => asset.state === 'void');
      await expect(
        rows(
          `INSERT INTO fixed_asset (organization_id, designation, asset_class, acquisition_date, in_service_date, cost, useful_life_years, receipt_id, receipt_line_position, state, created_by_actor_type, created_by_actor_id)
           SELECT organization_id, designation, asset_class, acquisition_date, in_service_date, cost, useful_life_years, receipt_id, receipt_line_position + 50, 'active', created_by_actor_type, created_by_actor_id
             FROM fixed_asset WHERE id = $1`,
          [voided?.id],
        ),
      ).rejects.toThrow(/fixed_asset_entry/);
    });
  });

  it('the asset is void after the draft entry is discarded', async () => {
    const receiptId = await cameraReceipt(orgs.main, 800_00, 160_00);
    const booked = await book(orgs.main, receiptId, '2026-08-05');
    expect((await assetsOf(receiptId))[0]).toMatchObject({ state: 'draft' });
    await run(orgs.main, 'journal.draft.discard', { id: booked['entry'].id });
    expect((await assetsOf(receiptId))[0]).toMatchObject({ state: 'void', journal_entry_id: null });
    expect((await rows(`SELECT status, journal_entry_id FROM receipt WHERE id = $1`, [receiptId]))[0]).toMatchObject({ status: 'ready', journal_entry_id: null });
  });

  it('puts input tax that is not deductible into the cost', async () => {
    const receiptId = await readyReceipt(orgs.main, [{ description: 'Company car', taxCode: NON_DEDUCTIBLE, net: 20_000_00, tax: 4_000_00, asset: { designation: 'Pkw', assetClass: 'AT:asset.passenger_car', inServiceDate: '2026-09-01', usefulLifeYears: 8 } }]);
    const booked = await book(orgs.main, receiptId, '2026-09-10');
    expect(await lineSummary(booked['entry'].id)).toEqual([
      { system_role: 'fixed_assets', kind: 'asset', template_key: 'AT:sys.fixed_assets', amount: 24_000_00, tax_code: NON_DEDUCTIBLE, tax_base_amount: 20_000_00, tax_amount: 4_000_00 },
      { system_role: 'bank', kind: 'asset', template_key: 'AT:sys.bank', amount: -24_000_00, tax_code: null, tax_base_amount: null, tax_amount: null },
    ]);
    expect((await assetsOf(receiptId))[0]).toMatchObject({ cost: 24_000_00 });
  });

  it('books a mixed receipt: the asset line on fixed_assets, the other line on its expense category', async () => {
    const receiptId = await readyReceipt(orgs.main, [
      { description: 'Lens', taxCode: STD, net: 1_200_00, tax: 240_00, asset: { ...CAMERA, designation: 'Objektiv', usefulLifeYears: 6 } },
      { description: 'Cleaning kit', category: 'AT:ea.office_supplies', taxCode: STD, net: 50_00, tax: 10_00 },
    ]);
    const booked = await book(orgs.main, receiptId, '2026-10-02');
    expect(await lineSummary(booked['entry'].id)).toEqual([
      { system_role: 'fixed_assets', kind: 'asset', template_key: 'AT:sys.fixed_assets', amount: 1_200_00, tax_code: STD, tax_base_amount: 1_200_00, tax_amount: 240_00 },
      { system_role: null, kind: 'expense', template_key: 'AT:ea.office_supplies', amount: 50_00, tax_code: STD, tax_base_amount: 50_00, tax_amount: 10_00 },
      { system_role: 'vat_input', kind: 'asset', template_key: 'AT:sys.vat_input', amount: 250_00, tax_code: null, tax_base_amount: null, tax_amount: null },
      { system_role: 'bank', kind: 'asset', template_key: 'AT:sys.bank', amount: -1_500_00, tax_code: null, tax_base_amount: null, tax_amount: null },
    ]);
    const assets = await assetsOf(receiptId);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ designation: 'Objektiv', cost: 1_200_00, receipt_line_position: 1, useful_life_years: 6 });
  });

  describe('the low-value limit', () => {
    it('refuses to book a line above the limit on low_value_assets, and accepts it capitalised or up to the limit', async () => {
      const above = await readyReceipt(orgs.main, [{ description: 'Laptop', category: 'AT:ea.low_value_assets', taxCode: STD, net: 1_000_01, tax: 200_00 }]);
      expect(await refused(orgs.main, 'receipt.book', { id: above, paymentDate: '2026-11-03', paymentAccount: 'bank' })).toMatchObject({ code: 'capitalise_required' });
      expect((await rows(`SELECT status, journal_entry_id FROM receipt WHERE id = $1`, [above]))[0]).toMatchObject({ status: 'ready', journal_entry_id: null });

      const atLimit = await readyReceipt(orgs.main, [{ description: 'Tablet', category: 'AT:ea.low_value_assets', taxCode: STD, net: 1_000_00, tax: 200_00 }]);
      const booked = await book(orgs.main, atLimit, '2026-11-03');
      expect((await lineSummary(booked['entry'].id))[0]).toMatchObject({ template_key: 'AT:ea.low_value_assets', amount: 1_000_00 });
      expect(await assetsOf(atLimit)).toEqual([]);

      const capitalised = await readyReceipt(orgs.main, [{ description: 'Laptop', category: 'AT:ea.low_value_assets', taxCode: STD, net: 1_000_01, tax: 200_00, asset: { designation: 'Laptop', assetClass: 'AT:asset.computer', inServiceDate: '2026-11-04', usefulLifeYears: 3 } }]);
      expect((await lineSummary((await book(orgs.main, capitalised, '2026-11-03'))['entry'].id))[0]).toMatchObject({ system_role: 'fixed_assets', amount: 1_000_01 });
    });

    it('compares gross when the input tax is not deductible', async () => {
      // net 900,00 + 200,00 not deductible = 1 100,00 gross: above the limit although the net is below
      const receiptId = await readyReceipt(orgs.main, [{ description: 'Car accessory', category: 'AT:ea.low_value_assets', taxCode: NON_DEDUCTIBLE, net: 900_00, tax: 180_00 }]);
      expect(await refused(orgs.main, 'receipt.book', { id: receiptId, paymentDate: '2026-11-05', paymentAccount: 'bank' })).toMatchObject({ code: 'capitalise_required' });
      const below = await readyReceipt(orgs.main, [{ description: 'Car accessory', category: 'AT:ea.low_value_assets', taxCode: NON_DEDUCTIBLE, net: 800_00, tax: 160_00 }]);
      expect((await lineSummary((await book(orgs.main, below, '2026-11-05'))['entry'].id))[0]).toMatchObject({ template_key: 'AT:ea.low_value_assets', amount: 960_00 });
    });
  });

  describe('the low-value limit with a private share (EStR Rz 3894)', () => {
    const withShare = async (net: number, tax: number, taxCode: string, privateShareBp: number): Promise<string> => {
      const id = await readyReceipt(orgs.main, [{ description: 'Notebook', category: 'AT:ea.low_value_assets', taxCode, net, tax }]);
      const line = ((await run(orgs.main, 'receipt.get', { id }))['lines'] as Array<Record<string, any>>)[0] as Record<string, any>;
      await run(orgs.main, 'receipt.reopen', { id });
      await run(orgs.main, 'receipt.update', { id, lines: [{ description: 'Notebook', accountId: line['accountId'], taxCodeKey: taxCode, net, tax, privateShareBp }] });
      await run(orgs.main, 'receipt.mark_ready', { id });
      return id;
    };

    it('compares the whole cost, not the business part', async () => {
      // 1 800,00 net, half private: the business part of 900,00 is below the limit, the asset is not
      const above = await withShare(1_800_00, 360_00, STD, 5000);
      expect(await refused(orgs.main, 'receipt.book', { id: above, paymentDate: '2026-11-06', paymentAccount: 'bank' })).toMatchObject({ code: 'capitalise_required' });
      // not deductible: 900,00 net is 1 080,00 gross
      const gross = await withShare(900_00, 180_00, NON_DEDUCTIBLE, 2000);
      expect(await refused(orgs.main, 'receipt.book', { id: gross, paymentDate: '2026-11-06', paymentAccount: 'bank' })).toMatchObject({ code: 'capitalise_required' });
    });

    it('books a line up to the limit with its business part, and a wholly private line above it', async () => {
      const atLimit = await withShare(1_000_00, 200_00, STD, 5000);
      expect((await lineSummary((await book(orgs.main, atLimit, '2026-11-06'))['entry'].id))[0]).toMatchObject({ template_key: 'AT:ea.low_value_assets', amount: 500_00 });
      const allPrivate = await withShare(1_800_00, 360_00, STD, 10_000);
      expect((await lineSummary((await book(orgs.main, allPrivate, '2026-11-06'))['entry'].id))[0]).toMatchObject({ system_role: 'private', amount: 2_160_00 });
    });
  });

  describe('the asset choice is checked when it is entered', () => {
    const update = (receiptId: string, asset: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      refused(orgs.main, 'receipt.update', { id: receiptId, ...extra, lines: [{ description: 'Car', taxCodeKey: NON_DEDUCTIBLE, net: 10_000_00, tax: 2_000_00, asset }] });

    it('refuses a useful life below the minimum of the class and an unknown class', async () => {
      const receiptId = (await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('choice')) }))['receipt'].id as string;
      expect(await update(receiptId, { designation: 'Pkw', assetClass: 'AT:asset.passenger_car', inServiceDate: '2026-09-01', usefulLifeYears: 7 })).toMatchObject({ code: 'asset_life_too_short' });
      expect(await update(receiptId, { designation: 'Boot', assetClass: 'AT:asset.boat', inServiceDate: '2026-09-01', usefulLifeYears: 7 })).toMatchObject({ code: 'unknown_asset_class' });
      await run(orgs.main, 'receipt.update', { id: receiptId, lines: [{ description: 'Car', taxCodeKey: NON_DEDUCTIBLE, net: 10_000_00, tax: 2_000_00, asset: { designation: 'Pkw', assetClass: 'AT:asset.passenger_car', inServiceDate: '2026-09-01', usefulLifeYears: 8 } }] });
    });

    it('refuses a credit note with an asset', async () => {
      const receiptId = (await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('credit')) }))['receipt'].id as string;
      expect(await update(receiptId, CAMERA, { kind: 'credit_note' })).toMatchObject({ code: 'asset_on_credit_note' });
    });
  });

  it('creates the account fixed_assets on first use for an organization whose chart predates it', async () => {
    expect(await rows(`SELECT 1 FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [orgs.old.id])).toEqual([]);
    const receiptId = await cameraReceipt(orgs.old);
    // booking something that is no asset does not create it
    expect(await rows(`SELECT 1 FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [orgs.old.id])).toEqual([]);
    const booked = await book(orgs.old, receiptId);
    expect(await rows(`SELECT key, name, kind, template_key, visible_in_simple_mode FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [orgs.old.id])).toEqual([
      { key: 'at:sys.fixed_assets', name: 'Anlagevermögen', kind: 'asset', template_key: 'AT:sys.fixed_assets', visible_in_simple_mode: false },
    ]);
    expect((await lineSummary(booked['entry'].id))[0]).toMatchObject({ system_role: 'fixed_assets', amount: 1_500_00 });
    // a template install run later finds it
    await run(orgs.old, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    expect((await rows(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [orgs.old.id]))[0]).toEqual({ n: 1 });
  });

  describe('profit and VAT', () => {
    it('no income or expense moves, and the VAT return sees the input tax as for an expense', async () => {
      const [capitalised, expense] = [orgs.other, orgs.other];
      // the invoice date is before the payment: on the cash basis the input tax belongs to the later of the two
      const asset = await readyReceipt(capitalised, [{ description: 'Camera body', taxCode: STD, net: 2_000_00, tax: 400_00, asset: CAMERA }], '2026-04-01');
      await run(capitalised, 'journal.post', { id: (await book(capitalised, asset, '2026-04-10'))['entry'].id });
      const profitLines = await rows(
        `SELECT coalesce(sum(l.amount), 0)::int AS total FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
          WHERE l.organization_id = $1 AND e.status = 'posted' AND a.kind IN ('income', 'expense')`,
        [capitalised.id],
      );
      expect(profitLines).toEqual([{ total: 0 }]);
      const april = await run(capitalised, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 4 } });
      const amountOf = (result: Record<string, any>, key: string) => (result['lines'] as Array<{ lineKey: string; amount: number }>).find((line) => line.lineKey === key)?.amount;
      expect(amountOf(april, '060')).toBe(400_00);
      expect(april['problems']).toEqual([]);

      // the same purchase booked as an expense gives the same VAT figures
      const plain = await readyReceipt(expense, [{ description: 'Camera body', category: 'AT:ea.office_supplies', taxCode: STD, net: 2_000_00, tax: 400_00 }], '2026-05-01');
      await run(expense, 'journal.post', { id: (await book(expense, plain, '2026-05-10'))['entry'].id });
      const may = await run(expense, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 5 } });
      expect(amountOf(may, '060')).toBe(400_00);
      expect((may['lines'] as Array<{ lineKey: string }>).map((line) => line.lineKey)).toEqual((april['lines'] as Array<{ lineKey: string }>).map((line) => line.lineKey));
    });
  });

  describe('the register', () => {
    it('lists the active assets of a year with the fields of § 7 Abs 3 EStG, the depreciation of the year and the remaining value', async () => {
      const receiptId = await readyReceipt(orgs.other, [{ description: 'Lens', taxCode: STD, net: 3_000_00, tax: 600_00, asset: { designation: 'Objektiv 70-200', assetClass: 'AT:asset.camera', inServiceDate: '2026-07-01', usefulLifeYears: 5 } }]);
      const booked = await book(orgs.other, receiptId, '2026-07-02');
      // a draft is left out until it is posted
      expect((await run(orgs.other, 'asset.list', { year: 2026 }))['assets'].map((asset: any) => asset.designation)).not.toContain('Objektiv 70-200');
      expect((await run(orgs.other, 'asset.list', { year: 2026, includeDrafts: true }))['assets'].map((asset: any) => asset.designation)).toContain('Objektiv 70-200');
      await run(orgs.other, 'journal.post', { id: booked['entry'].id });

      const list2026 = await run(orgs.other, 'asset.list', { year: 2026 });
      const item = (list2026['assets'] as Array<Record<string, any>>).find((asset) => asset['designation'] === 'Objektiv 70-200');
      expect(item).toMatchObject({
        assetClass: 'AT:asset.camera',
        supplierName: 'Foto Handel GmbH',
        supplierAddress: null,
        acquisitionDate: '2026-07-10',
        inServiceDate: '2026-07-01',
        cost: 3_000_00,
        usefulLifeYears: 5,
        method: 'straight_line',
        state: 'active',
        // put into service on 1 July: half of 600,00 in the first year
        depreciation: 300_00,
        remainingValue: 2_700_00,
      });
      const item2027 = ((await run(orgs.other, 'asset.list', { year: 2027 }))['assets'] as Array<Record<string, any>>).find((asset) => asset['designation'] === 'Objektiv 70-200');
      expect(item2027).toMatchObject({ depreciation: 600_00, remainingValue: 2_100_00 });
      const item2031 = ((await run(orgs.other, 'asset.list', { year: 2031 }))['assets'] as Array<Record<string, any>>).find((asset) => asset['designation'] === 'Objektiv 70-200');
      expect(item2031).toMatchObject({ depreciation: 300_00, remainingValue: 0 });
      const item2032 = ((await run(orgs.other, 'asset.list', { year: 2032 }))['assets'] as Array<Record<string, any>>).find((asset) => asset['designation'] === 'Objektiv 70-200');
      expect(item2032).toMatchObject({ depreciation: 0, remainingValue: 0 });
      // before its year the asset is not in the register
      expect(((await run(orgs.other, 'asset.list', { year: 2025 }))['assets'] as unknown[]).length).toBe(0);

      // amount filter on the acquisition cost, inclusive; the totals are those of the assets returned
      const costs = (list2026['assets'] as Array<Record<string, any>>).map((asset) => asset['cost'] as number);
      const same = await run(orgs.other, 'asset.list', { year: 2026, amountFrom: 3_000_00, amountTo: 3_000_00 });
      expect((same['assets'] as unknown[]).length).toBe(costs.filter((cost) => cost === 3_000_00).length);
      expect(same['totals']).toMatchObject({ cost: 3_000_00 * costs.filter((cost) => cost === 3_000_00).length });
      const none = await run(orgs.other, 'asset.list', { year: 2026, amountFrom: 3_000_01 });
      expect((none['assets'] as Array<Record<string, any>>).every((asset) => asset['cost'] >= 3_000_01)).toBe(true);
      expect((await run(orgs.other, 'asset.list', { year: 2026, amountTo: 2_999_99 }))['assets'] as Array<Record<string, any>>).not.toContainEqual(expect.objectContaining({ designation: 'Objektiv 70-200' }));

      const got = await run(orgs.other, 'asset.get', { id: item?.['id'] });
      expect(got['plan'].map((year: any) => [year.year, year.amount, year.remainingValue])).toEqual([
        [2026, 300_00, 2_700_00],
        [2027, 600_00, 2_100_00],
        [2028, 600_00, 1_500_00],
        [2029, 600_00, 900_00],
        [2030, 600_00, 300_00],
        [2031, 300_00, 0],
      ]);
      expect(list2026['totals']).toEqual({
        cost: (list2026['assets'] as Array<Record<string, any>>).reduce((sum, asset) => sum + asset['cost'], 0),
        depreciation: (list2026['assets'] as Array<Record<string, any>>).reduce((sum, asset) => sum + asset['depreciation'], 0),
        posted: 0,
        remainingValue: (list2026['assets'] as Array<Record<string, any>>).reduce((sum, asset) => sum + asset['remainingValue'], 0),
      });
    });

    it('leaves out void assets unless asked', async () => {
      const receiptId = await cameraReceipt(orgs.other, 700_00, 140_00);
      const booked = await book(orgs.other, receiptId, '2026-06-02');
      await run(orgs.other, 'journal.draft.discard', { id: booked['entry'].id });
      const without = await run(orgs.other, 'asset.list', { year: 2026, includeDrafts: true });
      const withVoid = await run(orgs.other, 'asset.list', { year: 2026, includeDrafts: true, includeVoid: true });
      expect((withVoid['assets'] as unknown[]).length).toBe((without['assets'] as unknown[]).length + 1);
    });

    it('does not show the assets of another organization', async () => {
      expect((await run(orgs.old, 'asset.list', { year: 2026 }))['assets'].every((asset: any) => asset.designation !== 'Objektiv 70-200')).toBe(true);
    });

    it('says what the country module offers', async () => {
      const classes = await run(orgs.main, 'asset.classes', {});
      expect(classes).toMatchObject({ lowValueLimit: 100_000, lowValueCategoryKey: 'AT:ea.low_value_assets', halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30 } });
      expect(classes['neverAssetCategoryKeys']).toEqual(expect.arrayContaining(['AT:ea.rent_leasing', 'AT:ea.insurance']));
      expect(classes['neverAssetCategoryKeys']).not.toContain('AT:ea.low_value_assets');
      expect(typeof classes['mayDeductInputVat']).toBe('boolean');
      expect((classes['classes'] as Array<Record<string, any>>).map((assetClass) => [assetClass['key'], assetClass['proposedLifeYears'], assetClass['minLifeYears']])).toEqual([
        ['AT:asset.computer', 3, null],
        ['AT:asset.camera', 5, null],
        ['AT:asset.furniture', 10, null],
        ['AT:asset.passenger_car', 8, 8],
        ['AT:asset.other', 5, null],
      ]);
    });
  });
});
