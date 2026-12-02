/**
 * The VAT of the old time on PostgreSQL (ADR-0027, section 3, slice 2): `opening.set_vat_carry_over` keyed by the period itself
 * (no filing record, no return form), the `vatPeriods` of `opening.overview`, and that the opening line never enters a VAT return
 * of the period that contains the carry-over date.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import {
  registerBankAccountCommands,
  registerBookingCommands,
  registerImportCommands,
  registerLedgerCommands,
  registerOpeningCommands,
  registerTaxProfileCommands,
  registerVatReturnCommands,
} from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('VAT carried over on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let scopes: Set<string>;

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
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
  const month = (year: number, m: number) => ({ kind: 'month', year, month: m });
  const quarter = (year: number, q: number) => ({ kind: 'quarter', year, quarter: q });

  /** An organization whose import ran up to 31 March 2026 with the years closed: the carry-over date is the cut-over date, 2026-04-01 (the module of Austria has a VAT return form from 2026 only) (`closedThroughYear` 2026). */
  async function newOrg(name: string, options: { imported?: boolean; cutover?: string; closedThrough?: number } = {}): Promise<Org> {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2020-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    if (options.imported !== false) {
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: options.cutover ?? '2026-04-01', closedThroughYear: options.closedThrough ?? 2026 });
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });
    }
    return org;
  }
  const filedElsewhere = async (org: Org, year: number, m: number) => (await run(org, 'vat_return.record_external', { period: month(year, m), submittedOn: `${m === 12 ? year + 1 : year}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-15`, note: 'sevdesk' }))['id'] as string;
  const overview = async (org: Org) => run(org, 'opening.overview', {});
  const accountOf = async (org: Org, role: string) => ((await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>).find((account) => account.systemRole === role)?.id as string;
  const roleLines = (entryId: string) =>
    rows(`SELECT a.system_role, l.amount::int AS amount, l.tax_code FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [entryId]);

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerImportCommands(registry);
    registerVatReturnCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerOpeningCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    scopes = new Set(registry.list().map((command) => command.scope));
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, []) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('sets the amount owed: one entry of source type opening on the carry-over date, vat_payable credited against opening_balance, no tax code', async () => {
    const org = await newOrg('set');
    const set = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 123_45 });
    expect(set).toMatchObject({ changed: true, reversedEntryId: null, period: { openingAmount: 123_45, period: { kind: 'month', from: '2026-03-01', to: '2026-03-31' }, filedElsewhere: null } });
    expect(set['entry']).toMatchObject({ sourceType: 'opening', status: 'posted', entryDate: '2026-04-01' });
    expect(await roleLines(set['entry'].id)).toEqual([
      { system_role: 'vat_payable', amount: -123_45, tax_code: null },
      { system_role: 'opening_balance', amount: 123_45, tax_code: null },
    ]);
    const [row] = await rows(`SELECT id, period_kind, period_start::text AS s, period_end::text AS e FROM vat_carry_over WHERE organization_id = $1`, [org.id]);
    expect(row).toMatchObject({ period_kind: 'month', s: '2026-03-01', e: '2026-03-31' });
    expect(await rows(`SELECT source_type, source_id FROM journal_entry WHERE id = $1`, [set['entry'].id])).toEqual([{ source_type: 'opening', source_id: row.id }]);
    expect((await overview(org))['vatPeriods']).toEqual([
      { period: { kind: 'month', from: '2026-03-01', to: '2026-03-31' }, openingAmount: 123_45, entryId: set['entry'].id, filedElsewhere: null },
    ]);
  });

  it('a credit is a debit on vat_payable', async () => {
    const org = await newOrg('credit');
    const set = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 2), amount: -50_00 });
    expect(await roleLines(set['entry'].id)).toEqual([
      { system_role: 'vat_payable', amount: 50_00, tax_code: null },
      { system_role: 'opening_balance', amount: -50_00, tax_code: null },
    ]);
    expect((await overview(org))['vatPeriods'][0]).toMatchObject({ openingAmount: -50_00 });
  });

  it('a change reverses the entry in force and posts a new one; the same amount changes nothing; 0 removes it', async () => {
    const org = await newOrg('change');
    const first = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 100_00 });
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 100_00 })).toMatchObject({ changed: false, entry: null, reversedEntryId: null, period: { openingAmount: 100_00, entryId: first['entry'].id } });
    const second = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 80_00 });
    expect(second).toMatchObject({ changed: true, reversedEntryId: first['entry'].id, period: { openingAmount: 80_00 } });
    expect(await rows(`SELECT id, reverses_entry_id, status FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening' ORDER BY sequence_no`, [org.id])).toEqual([
      { id: first['entry'].id, reverses_entry_id: null, status: 'posted' },
      { id: expect.any(String), reverses_entry_id: first['entry'].id, status: 'posted' },
      { id: second['entry'].id, reverses_entry_id: null, status: 'posted' },
    ]);
    const removed = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 0 });
    expect(removed).toMatchObject({ changed: true, entry: null, reversedEntryId: second['entry'].id, period: { openingAmount: 0, entryId: null } });
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 0 })).toMatchObject({ changed: false });
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [org.id])).toEqual([{ n: 4 }]);
    // The period row stays; the period is still listed, as stated nothing open (0).
    expect(await rows(`SELECT count(*)::int AS n FROM vat_carry_over WHERE organization_id = $1`, [org.id])).toEqual([{ n: 1 }]);
    expect((await overview(org))['vatPeriods'][0]).toMatchObject({ openingAmount: 0, entryId: null });
  });

  it('0 for a period without a row creates the row and posts nothing; the overview shows 0, not null', async () => {
    const org = await newOrg('zero_new');
    const jan = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 1), amount: 0 });
    expect(jan).toMatchObject({ changed: true, entry: null, reversedEntryId: null, period: { openingAmount: 0, entryId: null } });
    expect(await rows(`SELECT count(*)::int AS n FROM vat_carry_over WHERE organization_id = $1`, [org.id])).toEqual([{ n: 1 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [org.id])).toEqual([{ n: 0 }]);
    expect((await overview(org))['vatPeriods']).toEqual([{ period: { kind: 'month', from: '2026-01-01', to: '2026-01-31' }, openingAmount: 0, entryId: null, filedElsewhere: null }]);
    // Again: the row exists and nothing is in force, so nothing changes.
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2026, 1), amount: 0 })).toMatchObject({ changed: false, period: { openingAmount: 0 } });
    // Then an amount works, and 0 afterwards shows 0.
    const set = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 1), amount: 70_00 });
    expect(set).toMatchObject({ changed: true, reversedEntryId: null, period: { openingAmount: 70_00 } });
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2026, 1), amount: 0 })).toMatchObject({ changed: true, reversedEntryId: set['entry'].id, period: { openingAmount: 0, entryId: null } });
    expect((await overview(org))['vatPeriods'][0]).toMatchObject({ openingAmount: 0, entryId: null });
  });

  it('a stated 0 does not block an amount for an overlapping period; the overlap is refused for an amount only', async () => {
    const org = await newOrg('zero_overlap', { cutover: '2026-01-01', closedThrough: 2025 });
    await run(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 900_00 });
    // 0 for the overlapping month is not refused, even while the quarter has an amount.
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 0 })).toMatchObject({ changed: true, period: { openingAmount: 0 } });
    // An amount for it is refused.
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 300_00 })).toMatchObject({ code: 'vat_carry_over_overlap' });
    await run(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 0 });
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 300_00 })).toMatchObject({ changed: true, period: { openingAmount: 300_00 } });
  });

  it('a stale expectedEntryId with 0 writes nothing; the refusals of the period still apply', async () => {
    const org = await newOrg('zero_stale');
    const first = await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 100_00 });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 0, expectedEntryId: null })).toMatchObject({ code: 'opening_changed' });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2026, 2), amount: 0, expectedEntryId: first['entry'].id })).toMatchObject({ code: 'opening_changed' });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2026, 4), amount: 0 })).toMatchObject({ code: 'period_not_before_carry_over' });
    expect(await rows(`SELECT count(*)::int AS n FROM vat_carry_over WHERE organization_id = $1`, [org.id])).toEqual([{ n: 1 }]);
    expect((await overview(org))['vatPeriods']).toHaveLength(1);
  });

  it('refuses a stale expectedEntryId and accepts the current one', async () => {
    const org = await newOrg('stale');
    const set = (amount: number, expectedEntryId?: string | null) => ({ period: month(2026, 3), amount, ...(expectedEntryId !== undefined && { expectedEntryId }) });
    // Nothing in force: null is current, an id is stale.
    expect((await refused(org, 'opening.set_vat_carry_over', set(100_00, crypto.randomUUID())))['code']).toBe('opening_changed');
    expect(await rows(`SELECT count(*)::int AS n FROM vat_carry_over WHERE organization_id = $1`, [org.id])).toEqual([{ n: 0 }]);
    const first = await run(org, 'opening.set_vat_carry_over', set(100_00, null));
    expect(first).toMatchObject({ changed: true });
    // The page still shows "none": stale now; nothing changed.
    expect((await refused(org, 'opening.set_vat_carry_over', set(200_00, null)))['code']).toBe('opening_changed');
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [org.id])).toEqual([{ n: 1 }]);
    const second = await run(org, 'opening.set_vat_carry_over', set(200_00, first['entry'].id));
    expect(second).toMatchObject({ changed: true, reversedEntryId: first['entry'].id });
    // The entry the first caller saw is stale after the change.
    expect((await refused(org, 'opening.set_vat_carry_over', set(300_00, first['entry'].id)))['code']).toBe('opening_changed');
  });

  it('carries over 2025-Q4 and 2025-12 with a carry-over date of 2026-01-01, without any record of a filing', async () => {
    const org = await newOrg('year_end', { cutover: '2026-01-01', closedThrough: 2025 });
    expect((await overview(org))['carryOverDate']).toBe('2026-01-01');
    const q4 = await run(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 900_00 });
    expect(q4['entry']).toMatchObject({ sourceType: 'opening', entryDate: '2026-01-01' });
    expect(q4['period']).toMatchObject({ period: { kind: 'quarter', from: '2025-10-01', to: '2025-12-31' }, openingAmount: 900_00 });
    // The month inside the quarter is refused while the quarter has an amount; allowed once the quarter is at 0.
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 300_00 })).toMatchObject({ code: 'vat_carry_over_overlap' });
    await run(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 0 });
    const dec = await run(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 300_00 });
    expect(dec['period']).toMatchObject({ period: { kind: 'month', from: '2025-12-01', to: '2025-12-31' }, openingAmount: 300_00 });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 900_00 })).toMatchObject({ code: 'vat_carry_over_overlap' });
    // A month of another quarter does not overlap.
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2025, 9), amount: 10_00 })).toMatchObject({ changed: true });
    // Removing the month frees the quarter again; setting 0 is never refused for an overlap.
    await run(org, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 0 });
    expect(await run(org, 'opening.set_vat_carry_over', { period: quarter(2025, 4), amount: 900_00 })).toMatchObject({ changed: true });
    expect((await overview(org))['vatPeriods']).toEqual([
      { period: { kind: 'month', from: '2025-09-01', to: '2025-09-30' }, openingAmount: 10_00, entryId: expect.any(String), filedElsewhere: null },
      { period: { kind: 'quarter', from: '2025-10-01', to: '2025-12-31' }, openingAmount: 900_00, entryId: expect.any(String), filedElsewhere: null },
      { period: { kind: 'month', from: '2025-12-01', to: '2025-12-31' }, openingAmount: 0, entryId: null, filedElsewhere: null },
    ]);
  });

  it('lists a period filed elsewhere with its record, with or without a carry-over, oldest first', async () => {
    const org = await newOrg('listed');
    const feb = await filedElsewhere(org, 2026, 2);
    const mar = await filedElsewhere(org, 2026, 3);
    await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 5_00 });
    expect((await overview(org))['vatPeriods']).toEqual([
      { period: { kind: 'month', from: '2026-02-01', to: '2026-02-28' }, openingAmount: null, entryId: null, filedElsewhere: { filingId: feb, note: 'sevdesk' } },
      { period: { kind: 'month', from: '2026-03-01', to: '2026-03-31' }, openingAmount: 5_00, entryId: expect.any(String), filedElsewhere: { filingId: mar, note: 'sevdesk' } },
    ]);
    // A record can be withdrawn whatever the carry-over says; the period with an amount stays listed, the other one goes.
    await run(org, 'vat_return.withdraw_external', { filingId: mar, reason: 'wrong' });
    await run(org, 'vat_return.withdraw_external', { filingId: feb, reason: 'wrong' });
    expect((await overview(org))['vatPeriods']).toEqual([{ period: { kind: 'month', from: '2026-03-01', to: '2026-03-31' }, openingAmount: 5_00, entryId: expect.any(String), filedElsewhere: null }]);
  });

  it('is refused without a carry-over date and for a period that does not end before it', async () => {
    const org = await newOrg('refusals');
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2026, 4), amount: 1 })).toMatchObject({ code: 'period_not_before_carry_over' });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: quarter(2026, 2), amount: 1 })).toMatchObject({ code: 'period_not_before_carry_over' });
    expect(await refused(org, 'opening.set_vat_carry_over', { period: month(2027, 1), amount: 1 })).toMatchObject({ code: 'period_not_before_carry_over' });
    // Q1 2026 ends on 31 March: before 2026-04-01.
    expect(await run(org, 'opening.set_vat_carry_over', { period: quarter(2026, 1), amount: 1 })).toMatchObject({ changed: true });
    // A carry-over date of 2026-01-01: nothing of 2026 can be carried over.
    const jan = await newOrg('refusals_jan', { cutover: '2026-01-01', closedThrough: 2025 });
    expect(await refused(jan, 'opening.set_vat_carry_over', { period: month(2026, 1), amount: 1 })).toMatchObject({ code: 'period_not_before_carry_over' });
    expect(await refused(jan, 'opening.set_vat_carry_over', { period: quarter(2026, 1), amount: 1 })).toMatchObject({ code: 'period_not_before_carry_over' });
    expect(await rows(`SELECT count(*)::int AS n FROM vat_carry_over WHERE organization_id = $1`, [jan.id])).toEqual([{ n: 0 }]);

    // No import, no carry-over date: nothing is offered and nothing can be set.
    const bare = await newOrg('bare', { imported: false });
    expect(await refused(bare, 'opening.set_vat_carry_over', { period: month(2025, 12), amount: 1 })).toMatchObject({ code: 'carry_over_date_missing' });
    expect(await overview(bare)).toMatchObject({ carryOverDate: null, vatPeriods: [] });
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [bare.id])).toEqual([{ n: 0 }]);
  });

  it('keeps a carry-over period row for good', async () => {
    const org = await newOrg('kept');
    await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 1_00 });
    await expect(t.admin.query(`DELETE FROM vat_carry_over WHERE organization_id = $1`, [org.id])).rejects.toThrow(/vat_carry_over_kept/);
  });

  it('never shows in a VAT return of the period that contains the carry-over date, and does not move its estimate', async () => {
    const org = await newOrg('january');
    const accounts = (await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const fees = accounts.find((account) => account.templateKey === 'AT:ea.bank_fees')?.id as string;
    const bought = await run(org, 'booking.record_expense', { paymentDate: '2026-04-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
    await run(org, 'journal.post', { id: bought['entry'].id });
    const before = await run(org, 'vat_return.compute', { period: month(2026, 4) });
    const april = async () => ((await run(org, 'vat_return.periods', { year: 2026 }))['periods'] as Array<Record<string, any>>).find((period) => period['from'] === '2026-04-01');
    const periodBefore = await april();
    expect(before['lines'].some((line: { amount: number }) => line.amount !== 0)).toBe(true);

    await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 777_00 });
    await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 888_00 });

    expect(await run(org, 'vat_return.compute', { period: month(2026, 4) })).toEqual(before);
    expect(await april()).toEqual(periodBefore);
    expect(periodBefore).toMatchObject({ state: 'figures', payable: expect.any(Number) });
    // Prepared, the filing carries the same lines and no contribution of the opening entries.
    const prepared = await run(org, 'vat_return.prepare', { period: month(2026, 4) });
    expect(JSON.stringify(prepared['lines'])).not.toContain('"description":"VAT carried over');
    expect(prepared['summary']).toEqual(before['summary']);
    expect(await rows(`SELECT count(*)::int AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE e.organization_id = $1 AND e.source_type = 'opening' AND l.tax_code IS NOT NULL`, [org.id])).toEqual([{ n: 0 }]);
    // A filed April does not block the carry-over (the entry has no tax line).
    await run(org, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-05-15' });
    expect(await run(org, 'opening.set_vat_carry_over', { period: month(2026, 3), amount: 999_00 })).toMatchObject({ changed: true });
    expect(await accountOf(org, 'vat_payable')).toEqual(expect.any(String));
  });
});
