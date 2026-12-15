/**
 * Depreciation of the asset register on PostgreSQL (ADR-0028, slice 2): `asset.post_depreciation` (full and half first year, again
 * without harm, too early, a closed year, an asset bought after a first run, the preview), the depreciation in force on the register
 * queries, the guard on the cost entry (migration 0036) and the refusal to close a year with depreciation missing.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerAssetCommands, registerBankAccountCommands, registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
type Key = 'main' | 'closing' | 'nocategory';
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('depreciation of the asset register on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<Key, Org>;
  let salt = 0;
  /** The clock of the commands: from 1 December the depreciation can be posted. */
  let now = new Date('2026-12-05T09:00:00Z');

  /** The commands run in December; a year can be closed only once it is over (ADR-0051), so closing takes a clock after 31 December. */
  const later = async <T,>(work: () => Promise<T>): Promise<T> => {
    const before = now;
    now = new Date('2027-01-10T09:00:00Z');
    try {
      return await work();
    } finally {
      now = before;
    }
  };
  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now });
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
  const lines = (entryId: string) =>
    rows(
      `SELECT a.template_key, a.system_role, l.amount::int, l.tax_code FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`,
      [entryId],
    );
  const countEntries = async (org: Org) => (await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'fixed_asset'`, [org.id]))[0]?.n as number;

  /** A capitalised receipt line, booked and posted: the asset is active. */
  async function activeAsset(org: Org, input: { designation: string; net: number; inServiceDate: string; life: number; paymentDate?: string }): Promise<{ assetId: string; entryId: string }> {
    salt += 1;
    const receiptId = (await run(org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`depreciation-${salt}`)) }))['receipt'].id as string;
    await run(org, 'receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: `D-${salt}`,
      issueDate: '2026-03-01',
      currency: 'EUR',
      netTotal: input.net,
      taxTotal: 0,
      grossTotal: input.net,
      lines: [{ description: input.designation, accountId: null, taxCodeKey: STD, net: input.net, tax: 0, asset: { designation: input.designation, assetClass: 'AT:asset.camera', inServiceDate: input.inServiceDate, usefulLifeYears: input.life } }],
    });
    await run(org, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(org, 'receipt.book', { id: receiptId, paymentDate: input.paymentDate ?? '2026-03-02', paymentAccount: 'bank' });
    await run(org, 'journal.post', { id: booked['entry'].id });
    const asset = (await rows(`SELECT id FROM fixed_asset WHERE receipt_id = $1 AND state = 'active'`, [receiptId]))[0];
    return { assetId: asset?.id as string, entryId: booked['entry'].id as string };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'closing', 'nocategory'] as const) {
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
    registerImportCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const early = new Date('2026-03-15T09:00:00Z');
    for (const key of ['main', 'closing', 'nocategory'] as const) {
      const org = orgs[key];
      let accounts = austria.chart.template('AT:standard', '2026-03-15');
      // the organization whose chart has no depreciation category
      if (key === 'nocategory') accounts = accounts.filter((account) => account.key !== 'AT:ea.depreciation');
      const result = await executor.execute('chart.install_template', { locale: 'de-AT', accounts, systemAccounts: austria.chart.systemAccounts('AT:standard') }, { ...ctx(org), now: early });
      expect(result.status).toBe('executed');
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the year 2026 of the main organization', () => {
    let full: { assetId: string; entryId: string };
    let half: { assetId: string; entryId: string };
    let later: { assetId: string; entryId: string };
    let entryOfFull: string;

    it('is refused before 1 December of the year, in the preview as well, and for a later year', async () => {
      full = await activeAsset(orgs.main, { designation: 'Kamera A', net: 1_200_00, inServiceDate: '2026-03-01', life: 4 });
      half = await activeAsset(orgs.main, { designation: 'Kamera B', net: 1_500_00, inServiceDate: '2026-07-20', life: 5 });
      now = new Date('2026-11-30T23:00:00Z');
      expect(await refused(orgs.main, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ code: 'depreciation_too_early' });
      expect(await refused(orgs.main, 'asset.post_depreciation', { year: 2027 })).toMatchObject({ code: 'depreciation_too_early' });
      now = new Date('2026-12-05T09:00:00Z');
      expect(await refused(orgs.main, 'asset.post_depreciation', { year: 2027 })).toMatchObject({ code: 'depreciation_too_early' });
      expect(await countEntries(orgs.main)).toBe(0);
    });

    it('is a book command with journal.reverse as its inverse, and has a preview', () => {
      const registry = new CommandRegistry();
      registerAssetCommands(registry, new CountryRegistry());
      expect(registry.get('asset.post_depreciation')).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'journal.reverse' });
      expect(registry.get('asset.post_depreciation')?.preview).toBeTypeOf('function');
    });

    it('posts one entry per asset dated 31 December: full first year and half first year', async () => {
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(out).toMatchObject({ year: 2026, entryDate: '2026-12-31', planned: 2, posted: 2, skipped: 0, postedAmount: 450_00 });
      const byAsset = Object.fromEntries((out['entries'] as Array<Record<string, any>>).map((entry) => [entry['assetId'], entry]));
      expect(byAsset[full.assetId]).toMatchObject({ amount: 300_00, status: 'posted' });
      expect(byAsset[half.assetId]).toMatchObject({ amount: 150_00, status: 'posted' });
      entryOfFull = byAsset[full.assetId].entryId as string;
      expect(await lines(entryOfFull)).toEqual([
        { template_key: 'AT:ea.depreciation', system_role: null, amount: 300_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -300_00, tax_code: null },
      ]);
      expect(await rows(`SELECT source_type, source_id, entry_date::text AS entry_date, status FROM journal_entry WHERE id = $1`, [entryOfFull])).toEqual([
        { source_type: 'fixed_asset', source_id: full.assetId, entry_date: '2026-12-31', status: 'posted' },
      ]);
    });

    it('the depreciation category belongs to line 9130 of the return', () => {
      const account = austria.chart.template('AT:standard', '2026-03-15').find((candidate) => candidate.key === 'AT:ea.depreciation');
      expect(account?.reportLines?.map((line) => line.lineKey)).toEqual(['9130']);
    });

    it('runs again without harm: nothing is posted twice', async () => {
      const before = await countEntries(orgs.main);
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(out).toMatchObject({ planned: 2, posted: 0, skipped: 2, postedAmount: 0 });
      expect((out['entries'] as Array<Record<string, any>>).map((entry) => entry['status'])).toEqual(['already_posted', 'already_posted']);
      expect(await countEntries(orgs.main)).toBe(before);
    });

    it('the register shows the plan as planned and the entry as posted', async () => {
      const list = await run(orgs.main, 'asset.list', { year: 2026 });
      const items = list['assets'] as Array<Record<string, any>>;
      expect(items.find((item) => item['id'] === full.assetId)).toMatchObject({ depreciation: 300_00, posted: { entryId: entryOfFull, amount: 300_00 } });
      expect(items.find((item) => item['id'] === half.assetId)).toMatchObject({ depreciation: 150_00, posted: { amount: 150_00 } });
      expect(list['totals']).toMatchObject({ depreciation: 450_00, posted: 450_00 });
      const next = await run(orgs.main, 'asset.list', { year: 2027 });
      expect((next['assets'] as Array<Record<string, any>>).every((item) => item['posted'] === null)).toBe(true);
      expect(next['totals']).toMatchObject({ depreciation: 300_00 + 300_00, posted: 0 });
      const detail = await run(orgs.main, 'asset.get', { id: full.assetId });
      expect(detail['plan'][0]).toMatchObject({ year: 2026, amount: 300_00, posted: { entryId: entryOfFull, amount: 300_00 } });
      expect(detail['plan'][1]).toMatchObject({ year: 2027, amount: 300_00, posted: null });
    });

    it('an asset bought after a first run is posted by a second run, the others are skipped', async () => {
      later = await activeAsset(orgs.main, { designation: 'Kamera C', net: 600_00, inServiceDate: '2026-12-01', life: 3, paymentDate: '2026-12-02' });
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(out).toMatchObject({ planned: 3, posted: 1, skipped: 2, postedAmount: 100_00 });
      expect((out['entries'] as Array<Record<string, any>>).find((entry) => entry['status'] === 'posted')).toMatchObject({ assetId: later.assetId, amount: 100_00 });
    });

    it('the preview lists what a run would post and changes nothing', async () => {
      const extra = await activeAsset(orgs.main, { designation: 'Kamera D', net: 900_00, inServiceDate: '2026-12-10', life: 3, paymentDate: '2026-12-03' });
      const before = await countEntries(orgs.main);
      const registry = new CommandRegistry();
      const countries = new CountryRegistry();
      countries.register(austria);
      registerAssetCommands(registry, countries);
      const preview = registry.get('asset.post_depreciation')?.preview;
      const unit = new PgUnitOfWork(t.db, []);
      const shown = await unit.run(ctx(orgs.main), async (scope) => preview?.({ year: 2026 }, { ...ctx(orgs.main), tx: scope.tx }));
      expect(shown).toMatchObject({ year: 2026, entryDate: '2026-12-31', skipped: 3, amount: 150_00, wouldPost: [{ assetId: extra.assetId, designation: 'Kamera D', amount: 150_00 }] });
      expect(await countEntries(orgs.main)).toBe(before);
      await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(await countEntries(orgs.main)).toBe(before + 1);
    });

    it('the cost entry cannot be reversed while its depreciation is in force; after reversing the depreciation it can', async () => {
      const refusal = await refused(orgs.main, 'journal.reverse', { id: later.entryId });
      expect(refusal).toMatchObject({ code: 'asset_has_depreciation' });
      expect((await rows(`SELECT state FROM fixed_asset WHERE id = $1`, [later.assetId]))[0]).toEqual({ state: 'active' });
      const depreciation = (await rows(`SELECT id FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = $1 AND reverses_entry_id IS NULL`, [later.assetId]))[0]?.id as string;
      await run(orgs.main, 'journal.reverse', { id: depreciation });
      // the depreciation is no longer in force: the register shows nothing posted, and the next run posts it again
      const item = ((await run(orgs.main, 'asset.list', { year: 2026 }))['assets'] as Array<Record<string, any>>).find((entry) => entry['id'] === later.assetId);
      expect(item?.['posted']).toBeNull();
      const again = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(again).toMatchObject({ posted: 1 });
      // reverse it again and take the purchase back
      const second = (await rows(`SELECT id FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = $1 AND reverses_entry_id IS NULL AND id NOT IN (SELECT reverses_entry_id FROM journal_entry WHERE reverses_entry_id IS NOT NULL)`, [later.assetId]))[0]?.id as string;
      await run(orgs.main, 'journal.reverse', { id: second });
      await run(orgs.main, 'journal.reverse', { id: later.entryId });
      expect((await rows(`SELECT state FROM fixed_asset WHERE id = $1`, [later.assetId]))[0]).toEqual({ state: 'void' });
    });

    it('the guard does not touch an asset without depreciation, and a void asset is not posted', async () => {
      const plain = await activeAsset(orgs.main, { designation: 'Kamera E', net: 300_00, inServiceDate: '2026-12-02', life: 3, paymentDate: '2026-12-04' });
      await run(orgs.main, 'journal.reverse', { id: plain.entryId });
      expect((await rows(`SELECT state FROM fixed_asset WHERE id = $1`, [plain.assetId]))[0]).toEqual({ state: 'void' });
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(out).toMatchObject({ posted: 0 });
      expect((out['entries'] as Array<Record<string, any>>).map((entry) => entry['assetId'])).not.toContain(plain.assetId);
    });

    it('the depreciation of the year is an expense on the journal: the expense accounts add up to the posted amounts', async () => {
      const [row] = await rows(
        `SELECT COALESCE(sum(l.amount), 0)::int AS total
           FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
          WHERE a.organization_id = $1 AND a.template_key = 'AT:ea.depreciation' AND e.status = 'posted' AND e.entry_date BETWEEN '2026-01-01' AND '2026-12-31'`,
        [orgs.main.id],
      );
      // 300 + 150 + (the entries of Kamera C and D: 100 + 150), the reversed pair of Kamera C nets to the one that stands
      expect(row?.total).toBe(300_00 + 150_00 + 150_00);
    });
  });

  describe('closing the year', () => {
    it('is refused while an active asset has depreciation planned and not posted, then allowed after posting; posting into the closed year is refused', async () => {
      await activeAsset(orgs.closing, { designation: 'Kamera X', net: 1_200_00, inServiceDate: '2026-03-01', life: 4 });
      await activeAsset(orgs.closing, { designation: 'Kamera Y', net: 800_00, inServiceDate: '2026-04-01', life: 4 });
      const refusal = await later(() => refused(orgs.closing, 'fiscal_year.close', { year: 2026 }));
      expect(refusal).toMatchObject({ code: 'depreciation_missing' });
      expect(String(refusal['details'])).toContain('2 assets');
      expect(await rows(`SELECT count(*)::int AS n FROM fiscal_period WHERE organization_id = $1 AND status = 'closed'`, [orgs.closing.id])).toEqual([{ n: 0 }]);
      await run(orgs.closing, 'asset.post_depreciation', { year: 2026 });
      expect(await later(() => run(orgs.closing, 'fiscal_year.close', { year: 2026 }))).toMatchObject({ year: 2026, status: 'closed' });
      expect(await refused(orgs.closing, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ code: 'period_closed' });
    });

    it('a year without any planned depreciation closes as before, and an imported year is not checked', async () => {
      expect(await later(() => run(orgs.main, 'fiscal_year.close', { year: 2020 }))).toMatchObject({ year: 2020, status: 'closed' });
      expect(await run(orgs.main, 'fiscal_year.close', { year: 2026, imported: true })).toMatchObject({ year: 2026, status: 'closed', imported: true });
    });
  });

  it('refuses with depreciation_account_missing where the organization has no depreciation category', async () => {
    await activeAsset(orgs.nocategory, { designation: 'Kamera Z', net: 1_200_00, inServiceDate: '2026-03-01', life: 4 });
    expect(await refused(orgs.nocategory, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ code: 'depreciation_account_missing' });
    expect(await countEntries(orgs.nocategory)).toBe(0);
  });

  it('serializes concurrent asset.post_depreciation runs without double-posting', async () => {
    const conc = await createOrganization(t.db, { name: 'dep-concurrent', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'dep-conc@example.test', ownerName: 'Conc' });
    const concOrg: Org = { id: conc.organizationId, user: conc.ownerUserId };
    await executor.execute(
      'chart.install_template',
      { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') },
      { ...ctx(concOrg), now: new Date('2026-03-15T09:00:00Z') },
    );
    await run(concOrg, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const asset = await activeAsset(concOrg, { designation: 'Kamera Conc', net: 1_200_00, inServiceDate: '2026-02-01', life: 4 });
    const [a, b] = await Promise.all([
      run(concOrg, 'asset.post_depreciation', { year: 2026 }),
      run(concOrg, 'asset.post_depreciation', { year: 2026 }),
    ]);
    expect((a['posted'] as number) + (b['posted'] as number)).toBe(1);
    const postedDeps = await rows(
      `SELECT id FROM journal_entry WHERE organization_id = $1 AND source_type = 'fixed_asset' AND source_id = $2 AND reverses_entry_id IS NULL`,
      [concOrg.id, asset.assetId],
    );
    expect(postedDeps).toHaveLength(1);
  });
});
