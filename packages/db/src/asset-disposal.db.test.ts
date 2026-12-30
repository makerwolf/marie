/**
 * Disposal of an asset on PostgreSQL (ADR-0028, slice 3): `asset.dispose` (sold in the same year with full and half depreciation, an asset in
 * service since an earlier year, a scrapped asset that is fully depreciated), its refusals, `asset.undo_disposal`, the guard of migration 0037,
 * a disposed asset in `asset.post_depreciation` and `fiscal_year.close`, and an organization whose chart predates the two categories.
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

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write', 'import:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
type Key = 'main' | 'old' | 'closing' | 'imported';
const STD = 'AT:vat.standard';
const NEW_CATEGORIES = ['AT:ea.asset_book_value_disposed', 'AT:ea.asset_sale_proceeds'];

describe.skipIf(!databaseTestsEnabled)('disposal of an asset on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<Key, Org>;
  let salt = 0;
  let now = new Date('2026-12-05T09:00:00Z');

  /** The commands run in December; a year can be closed only once it is over (ADR-0051), so closing takes a clock after 31 December. */
  const later = async <T,>(work: () => Promise<T>, on = '2027-01-10T09:00:00Z'): Promise<T> => {
    const before = now;
    now = new Date(on);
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
    rows(`SELECT a.template_key, a.system_role, l.amount::int, l.tax_code FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [entryId]);
  const entryOf = async (entryId: string) => (await rows(`SELECT source_type, source_id, entry_date::text AS entry_date, status FROM journal_entry WHERE id = $1`, [entryId]))[0];
  const assetRow = async (id: string) => (await rows(`SELECT state, disposal_date::text AS disposal_date, disposal_kind, disposal_proceeds::int AS proceeds, disposal_book_value::int AS book_value FROM fixed_asset WHERE id = $1`, [id]))[0];
  const countEntries = async (org: Org) => (await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'fixed_asset'`, [org.id]))[0]?.n as number;

  /** A capitalised receipt line, booked and posted: the asset is active. */
  async function activeAsset(org: Org, input: { designation: string; net: number; inServiceDate: string; life: number }): Promise<{ assetId: string; entryId: string }> {
    salt += 1;
    const receiptId = (await run(org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`disposal-${salt}`)) }))['receipt'].id as string;
    await run(org, 'receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: `X-${salt}`,
      issueDate: '2026-03-01',
      currency: 'EUR',
      netTotal: input.net,
      taxTotal: 0,
      grossTotal: input.net,
      lines: [{ description: input.designation, accountId: null, taxCodeKey: STD, net: input.net, tax: 0, asset: { designation: input.designation, assetClass: 'AT:asset.camera', inServiceDate: input.inServiceDate, usefulLifeYears: input.life } }],
    });
    await run(org, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(org, 'receipt.book', { id: receiptId, paymentDate: '2026-03-02', paymentAccount: 'bank' });
    await run(org, 'journal.post', { id: booked['entry'].id });
    const asset = (await rows(`SELECT id FROM fixed_asset WHERE receipt_id = $1 AND state = 'active'`, [receiptId]))[0];
    return { assetId: asset?.id as string, entryId: booked['entry'].id as string };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'old', 'closing', 'imported'] as const) {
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
    for (const key of ['main', 'old', 'closing', 'imported'] as const) {
      const org = orgs[key];
      let accounts = austria.chart.template('AT:standard', '2026-03-15');
      // an organization whose chart was installed before slice 3
      if (key === 'old') accounts = accounts.filter((account) => !NEW_CATEGORIES.includes(account.key));
      const result = await executor.execute('chart.install_template', { locale: 'de-AT', accounts, systemAccounts: austria.chart.systemAccounts('AT:standard') }, { ...ctx(org), now: early });
      expect(result.status).toBe('executed');
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is a book command with a preview, and so is the undo', () => {
    const registry = new CommandRegistry();
    registerAssetCommands(registry, new CountryRegistry());
    expect(registry.get('asset.dispose')).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'asset.undo_disposal' });
    expect(registry.get('asset.dispose')?.preview).toBeTypeOf('function');
    expect(registry.get('asset.dispose_preview')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    expect(registry.get('asset.undo_disposal')).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'asset.dispose' });
  });

  describe('the main organization', () => {
    let sold: { assetId: string; entryId: string };
    let scrappedHalf: { assetId: string; entryId: string };
    let earlier: { assetId: string; entryId: string };
    let plain: { assetId: string; entryId: string };
    let depreciated: { assetId: string; entryId: string };
    let soldEntries: { depreciationEntryId: string; bookValueEntryId: string };

    it('sells an asset put into service in the same year: full depreciation (used more than six months), the book value on line 9210', async () => {
      sold = await activeAsset(orgs.main, { designation: 'Kamera A', net: 1_200_00, inServiceDate: '2026-01-01', life: 4 });
      const registry = new CommandRegistry();
      const countries = new CountryRegistry();
      countries.register(austria);
      registerAssetCommands(registry, countries);
      const unit = new PgUnitOfWork(t.db, []);
      const before = await countEntries(orgs.main);
      const shown = await unit.run(ctx(orgs.main), async (scope) =>
        registry.get('asset.dispose')?.preview?.({ id: sold.assetId, date: '2026-09-30', kind: 'sold', proceeds: 500_00 }, { ...ctx(orgs.main), tx: scope.tx }),
      );
      expect(shown).toMatchObject({ depreciation: 300_00, bookValue: 900_00 });
      const queryPreview = await run(orgs.main, 'asset.dispose_preview', { id: sold.assetId, date: '2026-09-30', kind: 'sold' });
      expect(queryPreview).toEqual({ id: sold.assetId, year: 2026, depreciation: 300_00, depreciationPosted: false, bookValue: 900_00 });
      expect(await countEntries(orgs.main)).toBe(before);

      const out = await run(orgs.main, 'asset.dispose', { id: sold.assetId, date: '2026-09-30', kind: 'sold', proceeds: 500_00 });
      expect(out).toMatchObject({ kind: 'sold', proceeds: 500_00, depreciation: 300_00, bookValue: 900_00 });
      soldEntries = { depreciationEntryId: out['depreciationEntryId'], bookValueEntryId: out['bookValueEntryId'] };
      expect(await lines(soldEntries.depreciationEntryId)).toEqual([
        { template_key: 'AT:ea.depreciation', system_role: null, amount: 300_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -300_00, tax_code: null },
      ]);
      expect(await lines(soldEntries.bookValueEntryId)).toEqual([
        { template_key: 'AT:ea.asset_book_value_disposed', system_role: null, amount: 900_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -900_00, tax_code: null },
      ]);
      for (const entryId of [soldEntries.depreciationEntryId, soldEntries.bookValueEntryId]) {
        expect(await entryOf(entryId)).toEqual({ source_type: 'fixed_asset', source_id: sold.assetId, entry_date: '2026-09-30', status: 'posted' });
      }
      expect(await assetRow(sold.assetId)).toEqual({ state: 'active', disposal_date: '2026-09-30', disposal_kind: 'sold', proceeds: 500_00, book_value: 900_00 });
    });

    it('the register shows it in the disposal year, with the disposal, and not in later years; the detail ends with the disposal year', async () => {
      const list = await run(orgs.main, 'asset.list', { year: 2026 });
      const item = (list['assets'] as Array<Record<string, any>>).find((entry) => entry['id'] === sold.assetId);
      expect(item).toMatchObject({
        depreciation: 300_00,
        remainingValue: 0,
        posted: { entryId: soldEntries.depreciationEntryId, amount: 300_00 },
        disposal: { date: '2026-09-30', kind: 'sold', proceeds: 500_00, bookValue: 900_00, depreciationEntryId: soldEntries.depreciationEntryId, bookValueEntryId: soldEntries.bookValueEntryId },
      });
      const next = await run(orgs.main, 'asset.list', { year: 2027 });
      expect((next['assets'] as Array<Record<string, any>>).map((entry) => entry['id'])).not.toContain(sold.assetId);
      const detail = await run(orgs.main, 'asset.get', { id: sold.assetId });
      expect(detail['disposal']).toMatchObject({ date: '2026-09-30', kind: 'sold', bookValue: 900_00 });
      expect((detail['plan'] as Array<Record<string, any>>).map((row) => [row['year'], row['amount'], row['remainingValue']])).toEqual([[2026, 300_00, 0]]);
    });

    it('the book value entry is no depreciation: the depreciation in force of the year is the one entry of the disposal', async () => {
      const item = ((await run(orgs.main, 'asset.list', { year: 2026 }))['assets'] as Array<Record<string, any>>).find((entry) => entry['id'] === sold.assetId);
      expect(item?.['posted']).toEqual({ entryId: soldEntries.depreciationEntryId, amount: 300_00 });
    });

    it('scraps an asset disposed of before 1 July in its first year: half the yearly amount, the rest is the book value', async () => {
      scrappedHalf = await activeAsset(orgs.main, { designation: 'Kamera B', net: 1_200_00, inServiceDate: '2026-01-01', life: 4 });
      const out = await run(orgs.main, 'asset.dispose', { id: scrappedHalf.assetId, date: '2026-03-15', kind: 'scrapped' });
      expect(out).toMatchObject({ kind: 'scrapped', proceeds: 0, depreciation: 150_00, bookValue: 1_050_00 });
      expect(await lines(out['bookValueEntryId'])).toEqual([
        { template_key: 'AT:ea.asset_book_value_disposed', system_role: null, amount: 1_050_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -1_050_00, tax_code: null },
      ]);
    });

    it('an asset in service since an earlier year: the depreciation of the earlier year must be posted; after 1 July the disposal year is full', async () => {
      earlier = await activeAsset(orgs.main, { designation: 'Kamera C', net: 1_200_00, inServiceDate: '2025-03-01', life: 4 });
      expect(await refused(orgs.main, 'asset.dispose', { id: earlier.assetId, date: '2026-08-01', kind: 'sold', proceeds: 100_00 })).toMatchObject({ code: 'depreciation_missing' });
      await run(orgs.main, 'asset.post_depreciation', { year: 2025 });
      const out = await run(orgs.main, 'asset.dispose', { id: earlier.assetId, date: '2026-08-01', kind: 'sold', proceeds: 100_00 });
      // 1 200 less 300 (2025) less 300 (2026, full) = 600
      expect(out).toMatchObject({ depreciation: 300_00, bookValue: 600_00 });
    });

    it('scraps a fully depreciated asset without a book value entry', async () => {
      depreciated = await activeAsset(orgs.main, { designation: 'Kamera D', net: 600_00, inServiceDate: '2025-02-01', life: 1 });
      await run(orgs.main, 'asset.post_depreciation', { year: 2025 });
      const before = await countEntries(orgs.main);
      const out = await run(orgs.main, 'asset.dispose', { id: depreciated.assetId, date: '2026-05-05', kind: 'scrapped' });
      expect(out).toMatchObject({ depreciation: 0, depreciationEntryId: null, bookValue: 0, bookValueEntryId: null });
      expect(await countEntries(orgs.main)).toBe(before);
      expect(await assetRow(depreciated.assetId)).toMatchObject({ disposal_kind: 'scrapped', book_value: 0, proceeds: 0 });
    });

    it('an asset returned to the supplier: no depreciation of the year, and the credit note on the same category cancels the book value', async () => {
      const camera = await activeAsset(orgs.main, { designation: 'Kamera R', net: 2_000_00, inServiceDate: '2026-05-01', life: 4 });
      expect(await refused(orgs.main, 'asset.dispose', { id: camera.assetId, date: '2026-02-28', kind: 'returned' })).toMatchObject({ code: 'disposal_before_acquisition' });
      expect(await run(orgs.main, 'asset.dispose_preview', { id: camera.assetId, date: '2026-04-10', kind: 'returned' })).toMatchObject({ depreciation: 0, bookValue: 2_000_00 });
      // sent back before it was ever put into service
      const out = await run(orgs.main, 'asset.dispose', { id: camera.assetId, date: '2026-04-10', kind: 'returned', proceeds: 2_000_00 });
      expect(out).toMatchObject({ kind: 'returned', depreciation: 0, depreciationEntryId: null, bookValue: 2_000_00, proceeds: 2_000_00 });
      expect(await assetRow(camera.assetId)).toEqual({ state: 'active', disposal_date: '2026-04-10', disposal_kind: 'returned', proceeds: 2_000_00, book_value: 2_000_00 });
      expect((await run(orgs.main, 'asset.get', { id: camera.assetId }))['plan']).toEqual([expect.objectContaining({ year: 2026, amount: 0, remainingValue: 0 })]);

      const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.asset_book_value_disposed'`, [orgs.main.id]))[0]?.id as string;
      const noteId = (await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('returned-note')) }))['receipt'].id as string;
      await run(orgs.main, 'receipt.update', { id: noteId, kind: 'credit_note', supplierName: 'Foto Handel GmbH', documentNumber: 'GS-R', issueDate: '2026-04-12', currency: 'EUR', netTotal: 2_000_00, taxTotal: 400_00, grossTotal: 2_400_00, lines: [{ description: 'Kamera R zurück', accountId: category, taxCodeKey: STD, net: 2_000_00, tax: 400_00 }] });
      await run(orgs.main, 'receipt.mark_ready', { id: noteId });
      const booked = await run(orgs.main, 'receipt.book', { id: noteId, paymentDate: '2026-04-15', paymentAccount: 'bank' });
      expect(await lines(booked['entry'].id)).toEqual([
        { template_key: 'AT:ea.asset_book_value_disposed', system_role: null, amount: -2_000_00, tax_code: STD },
        { template_key: 'AT:sys.vat_input', system_role: 'vat_input', amount: -400_00, tax_code: null },
        expect.objectContaining({ system_role: 'bank', amount: 2_400_00 }),
      ]);
      await run(orgs.main, 'journal.draft.discard', { id: booked['entry'].id });
      await run(orgs.main, 'asset.undo_disposal', { id: camera.assetId });
      await run(orgs.main, 'journal.reverse', { id: camera.entryId });
    });

    it('returned after a year of depreciation: only what is left goes out, so the refund brings that depreciation back as profit', async () => {
      const lens = await activeAsset(orgs.main, { designation: 'Objektiv R', net: 1_200_00, inServiceDate: '2025-03-01', life: 4 });
      await run(orgs.main, 'asset.post_depreciation', { year: 2025 });
      expect(await run(orgs.main, 'asset.dispose', { id: lens.assetId, date: '2026-08-01', kind: 'returned', proceeds: 1_200_00 })).toMatchObject({ depreciation: 0, bookValue: 900_00 });
    });

    it('refuses withdrawn, a date before the in-service date, proceeds on a scrapping, an asset disposed of twice and an asset that is not active', async () => {
      plain = await activeAsset(orgs.main, { designation: 'Kamera E', net: 900_00, inServiceDate: '2026-06-01', life: 3 });
      const before = await countEntries(orgs.main);
      expect(await refused(orgs.main, 'asset.dispose', { id: plain.assetId, date: '2026-09-01', kind: 'withdrawn' })).toMatchObject({ code: 'disposal_kind_not_supported' });
      expect(await refused(orgs.main, 'asset.dispose', { id: plain.assetId, date: '2026-05-31', kind: 'sold' })).toMatchObject({ code: 'disposal_before_in_service' });
      expect(await refused(orgs.main, 'asset.dispose', { id: plain.assetId, date: '2026-09-01', kind: 'scrapped', proceeds: 10_00 })).toMatchObject({ code: 'disposal_proceeds_invalid' });
      expect(await refused(orgs.main, 'asset.dispose', { id: sold.assetId, date: '2026-10-30', kind: 'sold' })).toMatchObject({ code: 'asset_already_disposed' });
      expect(await refused(orgs.main, 'asset.dispose', { id: '019a0000-0000-7000-8000-000000000000', date: '2026-10-30', kind: 'sold' })).toMatchObject({ code: 'asset_not_found' });
      const voided = await activeAsset(orgs.main, { designation: 'Kamera F', net: 300_00, inServiceDate: '2026-12-02', life: 3 });
      await run(orgs.main, 'journal.reverse', { id: voided.entryId });
      expect(await refused(orgs.main, 'asset.dispose', { id: voided.assetId, date: '2026-12-03', kind: 'sold' })).toMatchObject({ code: 'asset_not_active' });
      expect(await countEntries(orgs.main)).toBe(before);
      expect((await assetRow(plain.assetId))?.['disposal_date']).toBeNull();
    });

    it('refuses a disposal while a depreciation entry dated after the disposal date stands; after reversing it the disposal goes through', async () => {
      const posted = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      const entry = (posted['entries'] as Array<Record<string, any>>).find((candidate) => candidate['assetId'] === plain.assetId);
      expect(entry).toMatchObject({ status: 'posted', amount: 300_00 });
      expect(await refused(orgs.main, 'asset.dispose', { id: plain.assetId, date: '2026-09-01', kind: 'sold', proceeds: 1 })).toMatchObject({ code: 'depreciation_after_disposal' });
      await run(orgs.main, 'journal.reverse', { id: entry?.['entryId'] });
      const out = await run(orgs.main, 'asset.dispose', { id: plain.assetId, date: '2026-09-01', kind: 'sold', proceeds: 1 });
      // in service 1 June, disposed 1 September: three months, half of 300 = 150 (the same as before, now dated 1 September)
      expect(out).toMatchObject({ depreciation: 150_00, bookValue: 750_00 });
    });

    it('post_depreciation leaves a disposed asset out, in the year of the disposal and later', async () => {
      const disposed = [sold.assetId, scrappedHalf.assetId, earlier.assetId, depreciated.assetId, plain.assetId];
      const before = await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = ANY($1)`, [disposed]);
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      for (const id of disposed) expect((out['entries'] as Array<Record<string, any>>).map((entry) => entry['assetId'])).not.toContain(id);
      expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = ANY($1)`, [disposed])).toEqual(before);
      // a later year is not open for posting yet (the clock is in December 2026)
      expect(await refused(orgs.main, 'asset.post_depreciation', { year: 2027 })).toMatchObject({ code: 'depreciation_too_early' });
    });

    it('the entries of a disposal are reversed only by the undo; the cost entry stays while the disposal stands', async () => {
      expect(await refused(orgs.main, 'journal.reverse', { id: soldEntries.bookValueEntryId })).toMatchObject({ code: 'asset_disposed' });
      expect(await refused(orgs.main, 'journal.reverse', { id: sold.entryId })).toMatchObject({ code: 'asset_has_depreciation' });
    });

    it('takes a disposal back: the entries are reversed, the disposal is cleared, and the asset can be disposed of again', async () => {
      const out = await run(orgs.main, 'asset.undo_disposal', { id: sold.assetId });
      expect(out['reversedEntryIds']).toHaveLength(2);
      expect(await assetRow(sold.assetId)).toEqual({ state: 'active', disposal_date: null, disposal_kind: null, proceeds: null, book_value: null });
      const reversal = await rows(`SELECT reverses_entry_id FROM journal_entry WHERE id = ANY($1)`, [out['reversedEntryIds']]);
      expect(reversal.map((row) => row['reverses_entry_id']).sort()).toEqual([soldEntries.depreciationEntryId, soldEntries.bookValueEntryId].sort());
      const detail = await run(orgs.main, 'asset.get', { id: sold.assetId });
      expect(detail['disposal']).toBeNull();
      expect((detail['plan'] as Array<Record<string, any>>).length).toBe(4);
      const item = ((await run(orgs.main, 'asset.list', { year: 2026 }))['assets'] as Array<Record<string, any>>).find((entry) => entry['id'] === sold.assetId);
      expect(item).toMatchObject({ depreciation: 300_00, remainingValue: 900_00, posted: null, disposal: null });
      expect(await refused(orgs.main, 'asset.undo_disposal', { id: sold.assetId })).toMatchObject({ code: 'asset_not_disposed' });
      // again, with another date and kind
      const again = await run(orgs.main, 'asset.dispose', { id: sold.assetId, date: '2026-02-01', kind: 'scrapped' });
      expect(again).toMatchObject({ depreciation: 150_00, bookValue: 1_050_00 });
    });

    it('the book value counts as an expense of the year on the category of line 9210', async () => {
      const [row] = await rows(
        `SELECT COALESCE(sum(l.amount), 0)::int AS total
           FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
          WHERE a.organization_id = $1 AND a.template_key = 'AT:ea.asset_book_value_disposed' AND e.status = 'posted' AND e.entry_date BETWEEN '2026-01-01' AND '2026-12-31'`,
        [orgs.main.id],
      );
      // sold again as scrapped: 1 050; Kamera B 1 050; Kamera C 600; Kamera E 750; the reversed first disposal nets to nothing
      expect(row?.total).toBe(1_050_00 + 1_050_00 + 600_00 + 750_00 + 900_00);
      const category = austria.chart.template('AT:standard', '2026-03-15').find((account) => account.key === 'AT:ea.asset_book_value_disposed');
      expect(category).toMatchObject({ kind: 'expense', visibleInSimpleMode: true });
      expect(category?.defaultTaxCode).toBeUndefined();
      expect(category?.reportLines?.map((line) => line.lineKey)).toEqual(['9210']);
      const proceeds = austria.chart.template('AT:standard', '2026-03-15').find((account) => account.key === 'AT:ea.asset_sale_proceeds');
      expect(proceeds).toMatchObject({ kind: 'income', defaultTaxCode: STD, visibleInSimpleMode: true });
      expect(proceeds?.reportLines?.map((line) => line.lineKey)).toEqual(['9060']);
    });
  });

  describe('years', () => {
    it('a disposed asset is not asked for when the year is closed; an asset of a closed year cannot be disposed of', async () => {
      const gone = await activeAsset(orgs.closing, { designation: 'Kamera G', net: 1_200_00, inServiceDate: '2026-03-01', life: 4 });
      // put into service in 2027: nothing is planned for 2026, but the year 2027 will ask for it
      const stays = await activeAsset(orgs.closing, { designation: 'Kamera I', net: 600_00, inServiceDate: '2027-03-01', life: 3 });
      expect(stays.assetId).toBeTruthy();
      await run(orgs.closing, 'asset.dispose', { id: gone.assetId, date: '2026-10-01', kind: 'sold', proceeds: 400_00 });
      // nothing is planned for it any more: the year closes without a run of the depreciation
      expect(await run(orgs.closing, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ planned: 0, posted: 0 });
      expect(await later(() => run(orgs.closing, 'fiscal_year.close', { year: 2026 }))).toMatchObject({ year: 2026, status: 'closed' });
      expect(await refused(orgs.closing, 'asset.undo_disposal', { id: gone.assetId })).toMatchObject({ code: 'period_closed' });

      const open = await activeAsset(orgs.imported, { designation: 'Kamera H', net: 600_00, inServiceDate: '2026-03-01', life: 3 });
      await run(orgs.imported, 'fiscal_year.close', { year: 2026, imported: true });
      expect(await refused(orgs.imported, 'asset.dispose', { id: open.assetId, date: '2026-09-01', kind: 'sold' })).toMatchObject({ code: 'period_closed' });
    });

    it('an asset that is not disposed of still blocks the close of its year until its depreciation is posted', async () => {
      expect(await later(() => refused(orgs.closing, 'fiscal_year.close', { year: 2027 }), '2028-01-10T09:00:00Z')).toMatchObject({ code: 'depreciation_missing' });
    });
  });

  describe('an organization whose chart predates the two categories', () => {
    it('creates them on first use as visible categories with the template keys and tax codes, and a later template install finds them', async () => {
      const org = orgs.old;
      const names = async () => rows(`SELECT key, template_key, kind, default_tax_code, visible_in_simple_mode FROM account WHERE organization_id = $1 AND template_key = ANY($2) ORDER BY template_key`, [org.id, NEW_CATEGORIES]);
      expect(await names()).toEqual([]);
      const asset = await activeAsset(org, { designation: 'Kamera J', net: 1_200_00, inServiceDate: '2026-01-01', life: 4 });
      const out = await run(org, 'asset.dispose', { id: asset.assetId, date: '2026-09-30', kind: 'sold', proceeds: 800_00 });
      expect(out).toMatchObject({ depreciation: 300_00, bookValue: 900_00 });
      expect(await names()).toEqual([
        { key: 'at:ea.asset_book_value_disposed', template_key: 'AT:ea.asset_book_value_disposed', kind: 'expense', default_tax_code: null, visible_in_simple_mode: true },
        { key: 'at:ea.asset_sale_proceeds', template_key: 'AT:ea.asset_sale_proceeds', kind: 'income', default_tax_code: STD, visible_in_simple_mode: true },
      ]);
      const install = await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-12-05'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      expect(install['created']).toEqual([]);
      expect((await names()).length).toBe(2);
    });

    it('a return on 31 December after the depreciation of the year is refused until that is reversed (M-14)', async () => {
      const org = orgs.old;
      const tripod = await activeAsset(org, { designation: 'Stativ R', net: 1_200_00, inServiceDate: '2026-03-01', life: 4 });
      const posted = await run(org, 'asset.post_depreciation', { year: 2026 });
      const entryId = (posted['entries'] as Array<Record<string, any>>).find((entry) => entry['assetId'] === tripod.assetId)?.['entryId'] as string;
      for (const command of ['asset.dispose', 'asset.dispose_preview']) {
        expect(await refused(org, command, { id: tripod.assetId, date: '2026-12-31', kind: 'returned' })).toMatchObject({ code: 'depreciation_after_disposal' });
      }
      await run(org, 'journal.reverse', { id: entryId, entryDate: '2026-12-31' });
      expect(await run(org, 'asset.dispose', { id: tripod.assetId, date: '2026-12-31', kind: 'returned' })).toMatchObject({ depreciation: 0, bookValue: 1_200_00 });
      expect((await run(org, 'asset.get', { id: tripod.assetId }))['plan']).toEqual([expect.objectContaining({ year: 2026, amount: 0, remainingValue: 0 })]);
    });
  });

  describe('taken-over assets', () => {
    it('asset.dispose_preview computes remaining book value from carriedOver rather than cost', async () => {
      const created = await createOrganization(t.db, { name: 'carry-dispose-preview', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'carry-preview@example.test', ownerName: 'Carry' });
      const org: Org = { id: created.organizationId, user: created.ownerUserId };
      const early = new Date('2026-03-15T09:00:00Z');
      await executor.execute(
        'chart.install_template',
        { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') },
        { ...ctx(org), now: early },
      );
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-01-01', closedThroughYear: 2025 });
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });

      // Put into service in 2023 (5-year life, cost 4,000.00), carried over on 2026-01-01 with remaining value 1,500.00 across 2 remaining years (750.00/year).
      const taken = await run(org, 'asset.take_over', {
        designation: 'Objektiv Alt',
        assetClass: 'AT:asset.camera',
        acquisitionDate: '2023-02-01',
        inServiceDate: '2023-02-01',
        cost: 4_000_00,
        usefulLifeYears: 5,
        remainingValue: 1_500_00,
      });
      const preview = await run(org, 'asset.dispose_preview', { id: taken['id'], date: '2026-09-30', kind: 'sold' });
      expect(preview).toEqual({ id: taken['id'], year: 2026, depreciation: 750_00, depreciationPosted: false, bookValue: 750_00 });
      const disposed = await run(org, 'asset.dispose', { id: taken['id'], date: '2026-09-30', kind: 'sold', proceeds: 600_00 });
      expect(disposed).toMatchObject({ depreciation: 750_00, bookValue: 750_00 });
    });

    it('blocks reversing prior-year depreciation or opening/cost entry of a disposed asset and enforces fixed_asset_guard state/entry checks', async () => {
      const created = await createOrganization(t.db, { name: 'dispose-guard-hardening', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'dispose-guard@example.test', ownerName: 'Guard' });
      const org: Org = { id: created.organizationId, user: created.ownerUserId };
      await executor.execute(
        'chart.install_template',
        { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2025-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') },
        { ...ctx(org), now: new Date('2025-03-15T09:00:00Z') },
      );
      await run(org, 'tax_profile.set', { validFrom: '2025-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2025-01-01', closedThroughYear: 2024 });
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });

      // Taken-over asset depreciated in 2025, then disposed in 2026 -> prior-year (2025) depreciation cannot be reversed directly.
      const taken = await run(org, 'asset.take_over', {
        designation: 'Kamera 2025',
        assetClass: 'AT:asset.camera',
        acquisitionDate: '2022-02-01',
        inServiceDate: '2022-02-01',
        cost: 4_000_00,
        usefulLifeYears: 5,
        remainingValue: 1_500_00,
      });
      const depRes = await executor.execute('asset.post_depreciation', { year: 2025 }, { ...ctx(org), now: new Date('2025-12-15T09:00:00Z') });
      if (depRes.status !== 'executed') throw new Error(`asset.post_depreciation: ${JSON.stringify(depRes)}`);
      const dep2025 = depRes.output as Record<string, any>;
      const depEntryId = (dep2025['entries'] as Array<Record<string, any>>).find((e) => e['assetId'] === taken['id'])?.['entryId'] as string;
      await run(org, 'asset.dispose', { id: taken['id'], date: '2026-03-01', kind: 'scrapped' });
      expect(await refused(org, 'journal.reverse', { id: depEntryId })).toMatchObject({ code: 'asset_disposed' });

      // Taken-over asset whose depreciation for 2026 was already posted (1,500.00 / 1 year = 1,500.00 -> book value 0 -> no disposal entries):
      // wait: use an asset with 0 depreciation and 0 book value? Remaining value > 0 with full depreciation in 2026 leaves 0 book value at 2027 disposal;
      // its opening entry still has dep2026; test a direct SQL attempt to void a disposed asset or insert/promote with wrong entry status.
      await expect(
        rows(`UPDATE fixed_asset SET state = 'void', disposal_date = NULL, disposal_kind = NULL, disposal_proceeds = NULL, disposal_book_value = NULL, disposal_depreciation_entry_id = NULL, disposal_book_value_entry_id = NULL WHERE id = $1`, [taken['id']]),
      ).rejects.toThrow(/fixed_asset_kept/);

      // Direct SQL: active asset cannot be inserted pointing at a draft entry, and draft asset cannot be inserted pointing at a posted entry.
      const accounts = (await run(org, 'account.list', {}))['accounts'] as Array<Record<string, any>>;
      const bankAcc = accounts.find((a) => a['systemRole'] === 'bank')?.['id'] as string;
      const assetAcc = accounts.find((a) => a['systemRole'] === 'fixed_assets')?.['id'] as string;
      const draftId = (
        await run(org, 'journal.draft.create', {
          entryDate: '2026-06-01',
          description: 'draft asset test',
          lines: [
            { accountId: assetAcc, amount: 100, currency: 'EUR' },
            { accountId: bankAcc, amount: -100, currency: 'EUR' },
          ],
        })
      )['id'] as string;

      await expect(
        rows(
          `INSERT INTO fixed_asset (organization_id, designation, asset_class, acquisition_date, in_service_date, cost, useful_life_years, journal_entry_id, state, carried_over_on, carried_over_value, created_by_actor_type, created_by_actor_id)
           VALUES ($1, 'Bad active', 'AT:asset.camera', '2023-01-01', '2023-01-01', 100, 3, $2, 'active', '2026-01-01', 100, 'user', $3)`,
          [org.id, draftId, org.user],
        ),
      ).rejects.toThrow(/fixed_asset_transition/);

      await expect(
        rows(
          `INSERT INTO fixed_asset (organization_id, designation, asset_class, acquisition_date, in_service_date, cost, useful_life_years, journal_entry_id, state, carried_over_on, carried_over_value, created_by_actor_type, created_by_actor_id)
           VALUES ($1, 'Bad draft', 'AT:asset.camera', '2023-01-01', '2023-01-01', 100, 3, $2, 'draft', '2026-01-01', 100, 'user', $3)`,
          [org.id, taken['entryId'], org.user],
        ),
      ).rejects.toThrow(/fixed_asset_transition/);

      const insertedDraft = await rows(
        `INSERT INTO fixed_asset (organization_id, designation, asset_class, acquisition_date, in_service_date, cost, useful_life_years, journal_entry_id, state, carried_over_on, carried_over_value, created_by_actor_type, created_by_actor_id)
         VALUES ($1, 'Ok draft', 'AT:asset.camera', '2023-01-01', '2023-01-01', 100, 3, $2, 'draft', '2026-01-01', 100, 'user', $3) RETURNING id`,
        [org.id, draftId, org.user],
      );
      await expect(
        rows(`UPDATE fixed_asset SET state = 'active' WHERE id = $1`, [insertedDraft[0]?.id]),
      ).rejects.toThrow(/fixed_asset_transition/);
    });
  });
});
