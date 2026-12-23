/**
 * Assets taken over from the old system on PostgreSQL (ADR-0028, slice 4; ADR-0027 section 4): `asset.take_over` (opening entry on the carry-over
 * date, plan from the carry-over year, remaining value 0, typed remaining life), its refusals, `asset.remove_taken_over`, depreciation, disposal
 * and closing a year for such an asset, and the proposals of the import (`asset.take_over_candidates`, `asset.dismiss_candidate`).
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerAssetCommands, registerBankAccountCommands, registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write', 'import:write', 'import:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };
type Key = 'main' | 'nocarry' | 'closing' | 'candidates';

describe.skipIf(!databaseTestsEnabled)('assets taken over on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<Key, Org>;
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
    rows(`SELECT a.template_key, a.system_role, l.amount::int, l.tax_code FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [entryId]);
  const entryOf = async (entryId: string) => (await rows(`SELECT source_type, source_id, entry_date::text AS entry_date, status FROM journal_entry WHERE id = $1`, [entryId]))[0];
  const assetRow = async (id: string) =>
    (await rows(`SELECT state, journal_entry_id, receipt_id, supplier_name, supplier_address, import_candidate_key, remaining_life_half_years FROM fixed_asset WHERE id = $1`, [id]))[0];
  const listed = async (org: Org, year: number) => (await run(org, 'asset.list', { year }))['assets'] as Array<Record<string, any>>;

  const camera = {
    designation: 'Kamera Alt',
    assetClass: 'AT:asset.camera',
    acquisitionDate: '2024-03-01',
    inServiceDate: '2024-03-01',
    cost: 3_000_00,
    usefulLifeYears: 5,
    remainingValue: 1_800_00,
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'nocarry', 'closing', 'candidates'] as const) {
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
    for (const key of ['main', 'nocarry', 'closing', 'candidates'] as const) {
      const org = orgs[key];
      const result = await executor.execute(
        'chart.install_template',
        { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') },
        { ...ctx(org), now: early },
      );
      expect(result.status).toBe('executed');
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      // an import run that closed everything through 2025: the carry-over date is 1 January 2026
      if (key === 'nocarry') continue;
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-01-01', closedThroughYear: 2025 });
      if (key === 'candidates') continue;
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is a book command with a preview and an inverse; the proposals are queries', () => {
    const registry = new CommandRegistry();
    registerAssetCommands(registry, new CountryRegistry());
    expect(registry.get('asset.take_over')).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'asset.remove_taken_over' });
    expect(registry.get('asset.take_over')?.preview).toBeTypeOf('function');
    expect(registry.get('asset.remove_taken_over')).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'asset.take_over' });
    expect(registry.get('asset.take_over_candidates')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    expect(registry.get('asset.dismiss_candidate')).toMatchObject({ scope: 'ledger:post', inverse: 'asset.undo_dismiss_candidate' });
  });

  describe('taking over, depreciating, disposing of and removing', () => {
    let taken: Record<string, any>;

    it('shows what it would do without doing it, then posts one opening entry on the carry-over date', async () => {
      const registry = new CommandRegistry();
      const countries = new CountryRegistry();
      countries.register(austria);
      registerAssetCommands(registry, countries);
      const unit = new PgUnitOfWork(t.db, []);
      const shown = await unit.run(ctx(orgs.main), async (scope) => registry.get('asset.take_over')?.preview?.(camera, { ...ctx(orgs.main), tx: scope.tx }));
      expect(shown).toMatchObject({ carryOverDate: '2026-01-01', remainingValue: 1_800_00, computedValue: 1_800_00, remainingLifeYears: 3, entry: { amount: 1_800_00 } });
      expect(await listed(orgs.main, 2026)).toEqual([]);

      taken = await run(orgs.main, 'asset.take_over', camera);
      expect(taken).toMatchObject({ carryOverDate: '2026-01-01', remainingValue: 1_800_00, computedValue: 1_800_00, remainingLifeYears: 3 });
      expect((taken['plan'] as Array<Record<string, number>>).map((row) => [row['year'], row['amount'], row['remainingValue']])).toEqual([[2026, 600_00, 1_200_00], [2027, 600_00, 600_00], [2028, 600_00, 0]]);
      // source `opening`, not `fixed_asset`: it is no depreciation; no tax code; no expense or income
      expect(await entryOf(taken['entryId'])).toEqual({ source_type: 'opening', source_id: taken['id'], entry_date: '2026-01-01', status: 'posted' });
      expect(await lines(taken['entryId'])).toEqual([
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: 1_800_00, tax_code: null },
        { template_key: 'AT:sys.opening_balance', system_role: 'opening_balance', amount: -1_800_00, tax_code: null },
      ]);
      expect(await assetRow(taken['id'])).toMatchObject({ state: 'active', journal_entry_id: taken['entryId'], import_candidate_key: null, remaining_life_half_years: null });
    });

    it('lists it from the carry-over year with the typed value beside the one of MARIE\'s own plan; nothing before that year', async () => {
      const item = (await listed(orgs.main, 2026)).find((entry) => entry['id'] === taken['id']);
      expect(item).toMatchObject({
        cost: 3_000_00,
        depreciation: 600_00,
        remainingValue: 1_200_00,
        posted: null,
        carriedOver: { on: '2026-01-01', value: 1_800_00, computedValue: 1_800_00, remainingLifeYears: 3, remainingLifeTyped: false },
      });
      expect((await listed(orgs.main, 2025)).map((entry) => entry['id'])).not.toContain(taken['id']);
      const detail = await run(orgs.main, 'asset.get', { id: taken['id'] });
      expect((detail['plan'] as Array<Record<string, any>>).map((row) => row['year'])).toEqual([2026, 2027, 2028]);
    });

    it('posts its depreciation from the remaining value, and the entry is a depreciation entry of the asset', async () => {
      const out = await run(orgs.main, 'asset.post_depreciation', { year: 2026 });
      expect(out).toMatchObject({ planned: 1, posted: 1, postedAmount: 600_00 });
      const entryId = (out['entries'] as Array<Record<string, any>>)[0]?.['entryId'] as string;
      expect(await lines(entryId)).toEqual([
        { template_key: 'AT:ea.depreciation', system_role: null, amount: 600_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -600_00, tax_code: null },
      ]);
      // the opening entry was not counted as a depreciation: the second run posts nothing
      expect(await run(orgs.main, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ planned: 1, posted: 0, skipped: 1 });
      const item = (await listed(orgs.main, 2026)).find((entry) => entry['id'] === taken['id']);
      expect(item?.['posted']).toEqual({ entryId, amount: 600_00 });
    });

    it('cannot be removed while a depreciation of it stands; reversing that first allows it, the opening entry is reversed and the asset is void', async () => {
      expect(await refused(orgs.main, 'asset.remove_taken_over', { id: taken['id'] })).toMatchObject({ code: 'asset_has_depreciation' });
      const entryId = (await rows(`SELECT id FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = $1 AND reverses_entry_id IS NULL`, [taken['id']]))[0]?.id as string;
      await run(orgs.main, 'journal.reverse', { id: entryId });
      // a direct reversal of the opening entry would have been refused by the database while the depreciation stood; now it is the command
      const out = await run(orgs.main, 'asset.remove_taken_over', { id: taken['id'] });
      expect(out['reversedEntryId']).toBeTypeOf('string');
      expect((await entryOf(out['reversedEntryId']))?.status).toBe('posted');
      expect(await assetRow(taken['id'])).toMatchObject({ state: 'void' });
      expect((await listed(orgs.main, 2026)).map((entry) => entry['id'])).not.toContain(taken['id']);
      expect(await refused(orgs.main, 'asset.remove_taken_over', { id: taken['id'] })).toMatchObject({ code: 'asset_not_active' });
    });

    it('is disposed of like any asset: the depreciation of the disposal year from the remaining plan, the rest on line 9210', async () => {
      const again = await run(orgs.main, 'asset.take_over', { ...camera, designation: 'Kamera Alt 2' });
      const out = await run(orgs.main, 'asset.dispose', { id: again['id'], date: '2026-09-01', kind: 'sold', proceeds: 900_00 });
      // 1 800 remaining, three years left: a full year is 600 (disposed after 1 July), the book value is 1 200
      expect(out).toMatchObject({ depreciation: 600_00, bookValue: 1_200_00 });
      expect(await lines(out['bookValueEntryId'])).toEqual([
        { template_key: 'AT:ea.asset_book_value_disposed', system_role: null, amount: 1_200_00, tax_code: null },
        { template_key: 'AT:sys.fixed_assets', system_role: 'fixed_assets', amount: -1_200_00, tax_code: null },
      ]);
      expect(await refused(orgs.main, 'asset.remove_taken_over', { id: again['id'] })).toMatchObject({ code: 'asset_disposed' });
      expect(await refused(orgs.main, 'asset.dispose', { id: again['id'], date: '2025-12-31', kind: 'scrapped' })).toMatchObject({ code: 'asset_already_disposed' });
      await run(orgs.main, 'asset.undo_disposal', { id: again['id'] });
      // a disposal before the carry-over date belongs to the old books
      expect(await refused(orgs.main, 'asset.dispose', { id: again['id'], date: '2025-12-31', kind: 'scrapped' })).toMatchObject({ code: 'disposal_before_in_service' });
      await run(orgs.main, 'asset.remove_taken_over', { id: again['id'] });
    });

    it('takes a remaining value of 0 without an entry: listed as active (fully depreciated, still used), nothing to depreciate, removable', async () => {
      const entriesBefore = (await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [orgs.main.id]))[0]?.n as number;
      const zero = await run(orgs.main, 'asset.take_over', { ...camera, designation: 'Stativ', cost: 400_00, inServiceDate: '2018-05-01', acquisitionDate: '2018-05-01', remainingValue: 0 });
      expect(zero).toMatchObject({ entryId: null, remainingValue: 0, plan: [] });
      expect((await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [orgs.main.id]))[0]?.n).toBe(entriesBefore);
      expect(await assetRow(zero['id'])).toMatchObject({ state: 'active', journal_entry_id: null });
      const item = (await listed(orgs.main, 2026)).find((entry) => entry['id'] === zero['id']);
      expect(item).toMatchObject({ depreciation: 0, remainingValue: 0, carriedOver: { value: 0, computedValue: 0 } });
      expect(await run(orgs.main, 'asset.post_depreciation', { year: 2026 })).toMatchObject({ planned: 0, posted: 0 });
      expect(await run(orgs.main, 'asset.remove_taken_over', { id: zero['id'] })).toMatchObject({ reversedEntryId: null });
      expect(await assetRow(zero['id'])).toMatchObject({ state: 'void' });
    });

    it('lets the typed remaining life override the derived one, and needs it where nothing of the own plan is left', async () => {
      const old = { ...camera, designation: 'Objektiv Alt', cost: 1_000_00, inServiceDate: '2016-03-01', acquisitionDate: '2016-03-01', remainingValue: 500_00 };
      expect(await refused(orgs.main, 'asset.take_over', old)).toMatchObject({ code: 'remaining_life_missing' });
      const typed = await run(orgs.main, 'asset.take_over', { ...old, remainingLifeYears: 2.5 });
      expect(typed).toMatchObject({ remainingLifeYears: 2.5, computedValue: 0 });
      expect((typed['plan'] as Array<Record<string, number>>).map((row) => [row['year'], row['amount']])).toEqual([[2026, 200_00], [2027, 200_00], [2028, 100_00]]);
      expect(await assetRow(typed['id'])).toMatchObject({ remaining_life_half_years: 5 });
      const item = (await listed(orgs.main, 2027)).find((entry) => entry['id'] === typed['id']);
      expect(item?.['carriedOver']).toMatchObject({ remainingLifeYears: 2.5, remainingLifeTyped: true });
      await run(orgs.main, 'asset.remove_taken_over', { id: typed['id'] });
    });

    it('takes the supplier from a contact', async () => {
      const contact = (
        await rows(
          `INSERT INTO contact (organization_id, kind, is_business, name, address_line1, postal_code, city, country) VALUES ($1, 'company', true, 'Foto Alt GmbH', 'Hauptstraße 1', '1010', 'Wien', 'AT') RETURNING id`,
          [orgs.main.id],
        )
      )[0]?.id as string;
      const out = await run(orgs.main, 'asset.take_over', { ...camera, designation: 'Blitz', supplierContactId: contact });
      expect(await assetRow(out['id'])).toMatchObject({ supplier_name: 'Foto Alt GmbH', supplier_address: 'Hauptstraße 1, 1010 Wien, AT' });
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, supplierContactId: '0198a3b2-0000-7000-8000-000000000000' })).toMatchObject({ code: 'not_found' });
    });
  });

  describe('refusals', () => {
    it('without a carry-over date', async () => {
      expect(await refused(orgs.nocarry, 'asset.take_over', camera)).toMatchObject({ code: 'carry_over_date_missing' });
    });

    it('dates not before the carry-over date, a remaining value above the cost, the minimum life of a car, an unknown class', async () => {
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, inServiceDate: '2026-01-01' })).toMatchObject({ code: 'take_over_date_invalid' });
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, acquisitionDate: '2026-02-01' })).toMatchObject({ code: 'take_over_date_invalid' });
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, remainingValue: 3_000_01 })).toMatchObject({ code: 'remaining_value_invalid' });
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, assetClass: 'AT:asset.passenger_car', usefulLifeYears: 7 })).toMatchObject({ code: 'asset_life_too_short' });
      expect(await refused(orgs.main, 'asset.take_over', { ...camera, assetClass: 'AT:asset.boat' })).toMatchObject({ code: 'unknown_asset_class' });
      // a negative value or a remaining life that is no multiple of half a year is not valid input at all
      const negative = await executor.execute('asset.take_over', { ...camera, remainingValue: -1 }, ctx(orgs.main));
      expect(negative.status).not.toBe('executed');
      const odd = await executor.execute('asset.take_over', { ...camera, remainingLifeYears: 2.25 }, ctx(orgs.main));
      expect(odd.status).not.toBe('executed');
    });

    it('a closed carry-over year; the asset taken over earlier cannot be removed then', async () => {
      const taken = await run(orgs.closing, 'asset.take_over', camera);
      // the depreciation of 2026 is due before the year can be closed
      expect(await later(() => refused(orgs.closing, 'fiscal_year.close', { year: 2026 }))).toMatchObject({ code: 'depreciation_missing' });
      await run(orgs.closing, 'asset.post_depreciation', { year: 2026 });
      await later(() => run(orgs.closing, 'fiscal_year.close', { year: 2026 }));
      expect(await refused(orgs.closing, 'asset.take_over', { ...camera, designation: 'Zu spät' })).toMatchObject({ code: 'period_closed' });
      expect(await refused(orgs.closing, 'asset.remove_taken_over', { id: taken['id'] })).toMatchObject({ code: 'asset_has_depreciation' });
    });

    it('an asset of a receipt is no taken-over asset', async () => {
      expect(await refused(orgs.main, 'asset.remove_taken_over', { id: '0198a3b2-0000-7000-8000-000000000000' })).toMatchObject({ code: 'asset_not_found' });
    });
  });

  describe('the proposals of the import', () => {
    const org = (): Org => orgs.candidates;
    let key: string;
    let otherKey: string;
    let receiptId: string;

    const importReceipt = async (sourceId: string, runId: string, lineAssetFlags: boolean[]) =>
      run(org(), 'receipt.import', {
        runId,
        sourceSystem: 'sevdesk',
        sourceKind: 'voucher',
        sourceId,
        kind: 'invoice',
        supplierName: 'Foto Handel GmbH',
        supplierVatId: null,
        documentNumber: `R-${sourceId}`,
        issueDate: '2023-06-15',
        dueDate: null,
        currency: 'EUR',
        netTotal: 1_000_00 * lineAssetFlags.length,
        taxTotal: 0,
        grossTotal: 1_000_00 * lineAssetFlags.length,
        paymentHints: {},
        lines: lineAssetFlags.map((flag, index) => ({ description: `Position ${index + 1}`, accountId: null, net: 1_000_00, tax: 0, rateBp: 0, ...(flag && { isAsset: true }) })),
        relatesTo: '2023-06-15',
      });

    it('lists the positions the old system marked as assets, with a stable key; none without an import', async () => {
      expect(await run(orgs.nocarry, 'asset.take_over_candidates', {})).toEqual({ carryOverDate: null, candidates: [] });
      const runs = await run(org(), 'import.list_runs', {});
      const runId = ((runs['runs'] as Array<Record<string, any>>)[0] as Record<string, any>)['id'] as string;
      const first = await importReceipt('4711', runId, [false, true]);
      receiptId = first['id'];
      await importReceipt('4712', runId, [true]);
      await importReceipt('4713', runId, [false]);
      // receipt.import is idempotent: the flag of the first import stays
      await importReceipt('4711', runId, [false, true]);
      await run(org(), 'import.finish_run', { id: runId, status: 'completed', counts: {} });
      const out = await run(org(), 'asset.take_over_candidates', {});
      expect(out['carryOverDate']).toBe('2026-01-01');
      const candidates = out['candidates'] as Array<Record<string, any>>;
      expect(candidates.map((candidate) => candidate['key'])).toEqual(['sevdesk:4711:2', 'sevdesk:4712:1']);
      expect(candidates[0]).toMatchObject({ receiptId, position: 2, description: 'Position 2', net: 1_000_00, currency: 'EUR', date: '2023-06-15', supplierName: 'Foto Handel GmbH', status: 'open', assetId: null });
      key = candidates[0]?.['key'];
      otherKey = candidates[1]?.['key'];
    });

    it('takes a proposal over with its key, takes the receipt along, and shows it as taken over', async () => {
      expect(await refused(org(), 'asset.take_over', { ...camera, candidateKey: 'sevdesk:nope:1' })).toMatchObject({ code: 'candidate_not_found' });
      const out = await run(org(), 'asset.take_over', { ...camera, designation: 'Position 2', candidateKey: key, supplierName: 'Foto Handel GmbH' });
      expect(await assetRow(out['id'])).toMatchObject({ import_candidate_key: key, receipt_id: receiptId, supplier_name: 'Foto Handel GmbH', state: 'active' });
      const listedCandidates = (await run(org(), 'asset.take_over_candidates', {}))['candidates'] as Array<Record<string, any>>;
      expect(listedCandidates[0]).toMatchObject({ key, status: 'taken_over', assetId: out['id'] });
      expect(await refused(org(), 'asset.take_over', { ...camera, candidateKey: key })).toMatchObject({ code: 'candidate_taken_over' });
      expect(await refused(org(), 'asset.dismiss_candidate', { key })).toMatchObject({ code: 'candidate_taken_over' });
      // taking it back opens the proposal again
      await run(org(), 'asset.remove_taken_over', { id: out['id'] });
      expect(((await run(org(), 'asset.take_over_candidates', {}))['candidates'] as Array<Record<string, any>>)[0]).toMatchObject({ key, status: 'open', assetId: null });
      await run(org(), 'asset.take_over', { ...camera, candidateKey: key });
    });

    it('stores what the old asset register said by key, idempotently, replaces a changed value and leaves a taken-over one alone', async () => {
      const details = { designation: 'Kamera Zzyzx', assetNumber: 'A-7', acquisitionDate: '2023-06-15', cost: 1_000_00, usefulLifeYears: 5, saleDate: null, remainingValue: 600_00 };
      const items = [{ key: otherKey, ...details }, { key, ...details }];
      expect(await run(org(), 'import.asset_details_pending', { items })).toEqual({ keys: [otherKey] });
      expect(await run(org(), 'import.set_asset_details', { items })).toEqual({ added: 1, updated: 0, unchanged: 0, takenOver: 1 });
      expect(await run(org(), 'import.set_asset_details', { items })).toEqual({ added: 0, updated: 0, unchanged: 1, takenOver: 1 });
      expect(await run(org(), 'import.set_asset_details', { items: [{ key: otherKey, ...details, remainingValue: 500_00 }] })).toEqual({ added: 0, updated: 1, unchanged: 0, takenOver: 0 });
      const candidates = (await run(org(), 'asset.take_over_candidates', {}))['candidates'] as Array<Record<string, any>>;
      expect(candidates[0]).not.toHaveProperty('oldSystem');
      expect(candidates[1]?.['oldSystem']).toEqual({ ...details, remainingValue: 500_00 });
      // the audit log holds keys and a count, no name and no amount
      const logged = await rows(`SELECT (entry -> 'input')::text AS input FROM audit_event WHERE organization_id = $1 AND command = 'import.set_asset_details'`, [org().id]);
      expect(logged.length).toBeGreaterThan(0);
      for (const entry of logged) expect(entry.input).not.toMatch(/Zzyzx|50000|60000/u);
    });

    it('dismisses a proposal (a low-value asset expensed at once), refuses to take a dismissed one over, and takes the dismissal back', async () => {
      expect(await refused(org(), 'asset.dismiss_candidate', { key: 'sevdesk:nope:1' })).toMatchObject({ code: 'candidate_not_found' });
      expect(await run(org(), 'asset.dismiss_candidate', { key: otherKey })).toEqual({ key: otherKey, dismissed: true });
      // dismissing again changes nothing
      await run(org(), 'asset.dismiss_candidate', { key: otherKey });
      expect(((await run(org(), 'asset.take_over_candidates', {}))['candidates'] as Array<Record<string, any>>)[1]).toMatchObject({ key: otherKey, status: 'dismissed' });
      expect(await refused(org(), 'asset.take_over', { ...camera, candidateKey: otherKey })).toMatchObject({ code: 'candidate_dismissed' });
      expect(await run(org(), 'asset.undo_dismiss_candidate', { key: otherKey })).toEqual({ key: otherKey, dismissed: false });
      expect(((await run(org(), 'asset.take_over_candidates', {}))['candidates'] as Array<Record<string, any>>)[1]).toMatchObject({ key: otherKey, status: 'open' });
    });
  });
});
