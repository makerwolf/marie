/**
 * Opening balances on PostgreSQL (ADR-0027, slice 1): `opening.set_balance` and `opening.overview`, the system account
 * `opening_balance`, the carry-over date from an import run, and that no figure of profit or VAT moves.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBankAccountCommands, registerImportCommands, registerLedgerCommands, registerOpeningCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'bank:read', 'bank:write', 'import:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('opening balances on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let countries: CountryRegistry;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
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

  /** A new organization with the chart; `withoutOpening` installs the template as it was before the account existed. */
  async function newOrg(name: string, options: { withoutOpening?: boolean } = {}): Promise<Org> {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    let accounts = austria.chart.template('AT:standard', '2026-03-15');
    const systemAccounts: Record<string, string> = { ...austria.chart.systemAccounts('AT:standard') } as Record<string, string>;
    if (options.withoutOpening) {
      accounts = accounts.filter((account) => account.systemRole !== 'opening_balance');
      delete systemAccounts['opening_balance'];
    }
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts, systemAccounts });
    await run(org, 'tax_profile.set', { validFrom: '2020-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    return org;
  }
  const bank = async (org: Org, name: string, startDate = '2026-01-01') => (await run(org, 'bank_account.create', { name, startDate }))['bankAccount'] as Record<string, any>;
  const importRun = async (org: Org, cutoverDate: string, closedThroughYear: number | null) => {
    const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate, closedThroughYear });
    await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerImportCommands(registry);
    registerVatReturnCommands(registry, countries);
    registerOpeningCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, []) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('the chart template carries the hidden equity account opening_balance without tax code', async () => {
    const org = await newOrg('template');
    expect(await rows(`SELECT key, name, kind, visible_in_simple_mode, default_tax_code FROM account WHERE organization_id = $1 AND system_role = 'opening_balance'`, [org.id])).toEqual([
      { key: 'at:sys.opening_balance', name: 'Eröffnungssalden', kind: 'equity', visible_in_simple_mode: false, default_tax_code: null },
    ]);
  });

  it('sets the balance of a bank account: one posted entry of source type opening on the start date, bank against opening_balance', async () => {
    const org = await newOrg('bank');
    const account = await bank(org, 'Girokonto', '2026-01-01');
    const set = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 123_450 });
    expect(set).toMatchObject({ changed: true, reversedEntryId: null, target: { kind: 'bank_account', openingAmount: 123_450, entryDate: '2026-01-01', ledgerBalance: 123_450 } });
    expect(set['entry']).toMatchObject({ entryDate: '2026-01-01', sourceType: 'opening', status: 'posted' });
    const lines = await rows(`SELECT a.system_role, l.amount::int AS amount, l.tax_code FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [set['entry'].id]);
    expect(lines).toEqual([
      { system_role: 'bank', amount: 123_450, tax_code: null },
      { system_role: 'opening_balance', amount: -123_450, tax_code: null },
    ]);
    const overview = await run(org, 'opening.overview', {});
    expect(overview['carryOverDate']).toBeNull();
    expect(overview['bankAccounts']).toEqual([
      expect.objectContaining({ bankAccountId: account['id'], openingAmount: 123_450, entryId: set['entry'].id, entryDate: '2026-01-01', date: '2026-01-01', ledgerBalance: 123_450 }),
    ]);
  });

  it('changes it by a reversal and a new entry; the same amount changes nothing; 0 removes it; a negative balance is fine', async () => {
    const org = await newOrg('change');
    const account = await bank(org, 'Girokonto');
    const first = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 1000 });
    const same = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 1000 });
    expect(same).toMatchObject({ changed: false, entry: null, reversedEntryId: null, target: { openingAmount: 1000, entryId: first['entry'].id } });
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [org.id])).toEqual([{ n: 1 }]);

    const second = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: -2500 });
    expect(second).toMatchObject({ changed: true, reversedEntryId: first['entry'].id, target: { openingAmount: -2500, ledgerBalance: -2500 } });
    expect(await rows(`SELECT id, reverses_entry_id, status FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening' ORDER BY sequence_no`, [org.id])).toEqual([
      { id: first['entry'].id, reverses_entry_id: null, status: 'posted' },
      { id: expect.any(String), reverses_entry_id: first['entry'].id, status: 'posted' },
      { id: second['entry'].id, reverses_entry_id: null, status: 'posted' },
    ]);

    const removed = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 0 });
    expect(removed).toMatchObject({ changed: true, entry: null, reversedEntryId: second['entry'].id, target: { openingAmount: null, entryId: null, ledgerBalance: 0 } });
    // Nothing in force and 0 again: nothing to do.
    expect(await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 0 })).toMatchObject({ changed: false });
    // A new one after the removal starts again.
    const again = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 700 });
    expect(again).toMatchObject({ changed: true, reversedEntryId: null, target: { openingAmount: 700 } });
  });

  it('refuses a stale expectedEntryId and accepts the current one', async () => {
    const org = await newOrg('stale');
    const account = await bank(org, 'Girokonto');
    const set = (amount: number, expectedEntryId?: string | null) => ({ target: 'bank_account', bankAccountId: account['id'], amount, ...(expectedEntryId !== undefined && { expectedEntryId }) });
    // Nothing in force: null is current, an id is stale.
    expect((await refused(org, 'opening.set_balance', set(1000, crypto.randomUUID())))['code']).toBe('opening_changed');
    const first = await run(org, 'opening.set_balance', set(1000, null));
    expect(first).toMatchObject({ changed: true });
    // The page still shows "none": stale now; nothing changed.
    expect((await refused(org, 'opening.set_balance', set(2000, null)))['code']).toBe('opening_changed');
    expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'opening'`, [org.id])).toEqual([{ n: 1 }]);
    const second = await run(org, 'opening.set_balance', set(2000, first['entry'].id));
    expect(second).toMatchObject({ changed: true, reversedEntryId: first['entry'].id });
    // The entry the first caller saw is stale after the change.
    expect((await refused(org, 'opening.set_balance', set(3000, first['entry'].id)))['code']).toBe('opening_changed');
  });

  it('moves the entry when the start date of the bank account moved', async () => {
    const org = await newOrg('startdate');
    const account = await bank(org, 'Girokonto', '2026-01-01');
    const first = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 500 });
    await run(org, 'bank_account.update', { id: account['id'], startDate: '2026-03-01' });
    const moved = await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 500 });
    expect(moved).toMatchObject({ changed: true, reversedEntryId: first['entry'].id, entry: { entryDate: '2026-03-01' }, target: { ledgerBalance: 500 } });
  });

  it('sets the cash box on the date given (a 1 January) when there is no import', async () => {
    const org = await newOrg('cash');
    expect((await refused(org, 'opening.set_balance', { target: 'cash', amount: 5000 }))['code']).toBe('opening_date_required');
    expect((await refused(org, 'opening.set_balance', { target: 'cash', amount: 5000, date: '2026-03-01' }))['code']).toBe('opening_date_invalid');
    const set = await run(org, 'opening.set_balance', { target: 'cash', amount: 5000, date: '2026-01-01' });
    expect(set).toMatchObject({ changed: true, target: { kind: 'cash', bankAccountId: null, openingAmount: 5000, entryDate: '2026-01-01', ledgerBalance: 5000 } });
    expect(await rows(`SELECT a.system_role FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.position`, [set['entry'].id])).toEqual([{ system_role: 'cash' }, { system_role: 'opening_balance' }]);
    const overview = await run(org, 'opening.overview', {});
    expect(overview['cash']).toMatchObject({ kind: 'cash', openingAmount: 5000, ledgerBalance: 5000 });
    const changed = await run(org, 'opening.set_balance', { target: 'cash', amount: 4000, date: '2026-01-01' });
    expect(changed).toMatchObject({ changed: true, reversedEntryId: set['entry'].id, target: { openingAmount: 4000, ledgerBalance: 4000 } });
  });

  it('derives the carry-over date from the latest completed import run and dates the cash box on it', async () => {
    const open = await newOrg('import_open');
    await importRun(open, '2026-01-01', 2024);
    expect((await run(open, 'opening.overview', {}))['carryOverDate']).toBe('2025-01-01');
    expect((await refused(open, 'opening.set_balance', { target: 'cash', amount: 100, date: '2026-01-01' }))['code']).toBe('opening_date_conflict');
    expect(await run(open, 'opening.set_balance', { target: 'cash', amount: 100 })).toMatchObject({ target: { entryDate: '2025-01-01' } });

    const closed = await newOrg('import_closed');
    await importRun(closed, '2026-01-01', 2025);
    expect((await run(closed, 'opening.overview', {}))['carryOverDate']).toBe('2026-01-01');
    expect(await run(closed, 'opening.set_balance', { target: 'cash', amount: 100, date: '2026-01-01' })).toMatchObject({ target: { entryDate: '2026-01-01' } });

    // A run that has not finished says nothing.
    const running = await newOrg('import_running');
    await run(running, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-01-01', closedThroughYear: 2025 });
    expect((await run(running, 'opening.overview', {}))['carryOverDate']).toBeNull();
  });

  it('creates the account opening_balance for an organization whose chart was installed before it existed', async () => {
    const org = await newOrg('legacy', { withoutOpening: true });
    expect(await rows(`SELECT 1 FROM account WHERE organization_id = $1 AND system_role = 'opening_balance'`, [org.id])).toEqual([]);
    const account = await bank(org, 'Girokonto');
    // Only reading does not create it.
    await run(org, 'opening.overview', {});
    expect(await rows(`SELECT 1 FROM account WHERE organization_id = $1 AND system_role = 'opening_balance'`, [org.id])).toEqual([]);
    await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 900 });
    expect(await rows(`SELECT key, name, kind, template_key, visible_in_simple_mode FROM account WHERE organization_id = $1 AND system_role = 'opening_balance'`, [org.id])).toEqual([
      { key: 'at:sys.opening_balance', name: 'Eröffnungssalden', kind: 'equity', template_key: 'AT:sys.opening_balance', visible_in_simple_mode: false },
    ]);
    // A later template install finds it and adds nothing.
    const installed = await run(org, 'chart.install_template', {
      locale: 'de-AT',
      accounts: austria.chart.template('AT:standard', '2026-03-15'),
      systemAccounts: austria.chart.systemAccounts('AT:standard'),
    });
    expect(installed['created']).toEqual([]);
  });

  it('touches no income or expense account and no tax line: profit and VAT figures stay empty', async () => {
    const org = await newOrg('figures');
    const account = await bank(org, 'Girokonto');
    await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 250_000 });
    await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 260_000 });
    await run(org, 'opening.set_balance', { target: 'cash', amount: 10_000, date: '2026-01-01' });
    expect(await rows(`SELECT count(*)::int AS n FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.organization_id = $1 AND a.kind IN ('income', 'expense')`, [org.id])).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM journal_line WHERE organization_id = $1 AND tax_code IS NOT NULL`, [org.id])).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.organization_id = $1 AND a.system_role IN ('vat_payable', 'vat_input')`, [org.id])).toEqual([{ n: 0 }]);
    const vat = await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 1 } });
    expect(JSON.stringify(vat['lines'] ?? [])).not.toMatch(/"(amount|base|tax)":[1-9]/);
    expect(vat['problems'] ?? []).toEqual([]);
  });

  it('is refused for a closed year (period_closed); the filing lock never fires because the entry has no tax line', async () => {
    const org = await newOrg('locks');
    const account = await bank(org, 'Girokonto', '2026-01-01');
    await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 100 });
    expect(await run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 200 })).toMatchObject({ changed: true });
    // A closed year locks everything in it: the entry in force cannot be reversed.
    // closed after the year is over (the clock of the other commands stays in July)
    const closing = await executor.execute('fiscal_year.close', { year: 2026, imported: false }, { ...ctx(org), now: new Date('2027-01-10T09:00:00Z') });
    expect(closing.status).toBe('executed');
    expect((await refused(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 300 }))['code']).toBe('period_closed');
    expect((await run(org, 'opening.overview', {}))['bankAccounts'][0]).toMatchObject({ openingAmount: 200 });
  });

  it('refuses an unknown or deactivated bank account', async () => {
    const org = await newOrg('errors');
    expect((await refused(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: '0199c0de-0000-7000-8000-000000000000', amount: 1 }))['code']).toBe('unknown_bank_account');
    const account = await bank(org, 'Girokonto');
    await run(org, 'bank_account.update', { id: account['id'], active: false });
    expect((await refused(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 1 }))['code']).toBe('bank_account_inactive');
  });

  it('serializes concurrent opening.set_balance calls via lockLedger without duplicate opening entries', async () => {
    const org = await newOrg('concurrent-opening');
    const account = await bank(org, 'Girokonto', '2026-01-01');
    const outcomes = await Promise.all([
      run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 100_00 }),
      run(org, 'opening.set_balance', { target: 'bank_account', bankAccountId: account['id'], amount: 200_00 }),
    ]);
    expect(outcomes.every((o) => o['changed'] === true)).toBe(true);
    const overview = await run(org, 'opening.overview', {});
    const listed = overview['bankAccounts'].find((b: Record<string, unknown>) => b['bankAccountId'] === account['id']);
    expect(listed['openingAmount']).toBe(listed['ledgerBalance']);
    const postedInForce = await rows(
      `SELECT e.id FROM journal_entry e
        WHERE e.organization_id = $1 AND e.source_type = 'opening' AND e.source_id = $2 AND e.status = 'posted' AND e.reverses_entry_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted')`,
      [org.id, account['id']],
    );
    expect(postedInForce).toHaveLength(1);
  });
});
