import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgTaxProfileRepository } from './tax-profile-repository.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { bindTransaction, PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const agentFor = (userId: string): Actor => ({ type: 'agent', id: 'agent-1', onBehalfOfUserId: userId, grantId: '00000000-0000-7000-8000-000000000001', scopes: SCOPES });

describe.skipIf(!databaseTestsEnabled)('tax profiles and cash-basis bookings on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs: Record<'a' | 'b' | 'c' | 'd', { id: string; user: string }> = {} as never;

  const ctx = (organizationId: string, actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId, now: new Date('2026-11-26T09:00:00Z') });
  const run = async (org: { id: string; user: string }, name: string, input: unknown, actor: Actor = user(org.user)) => {
    const result = await executor.execute(name, input, ctx(org.id, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  /** A command a rule refused: the rejected result, not an exception. */
  const refused = async (org: { id: string; user: string }, name: string, input: unknown, actor: Actor = user(org.user)) => {
    const result = await executor.execute(name, input, ctx(org.id, actor));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const profile = { vatBasis: 'cash', vatFilingFrequency: 'monthly' } as const;
  const accountId = async (org: { id: string }, templateKey: string) =>
    (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  const install = (org: { id: string; user: string }, schemeKey: string) =>
    run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(schemeKey, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(schemeKey) });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['a', 'b', 'c', 'd'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    // The grant an agent's draft names (migration 0121).
    await t.admin.query(`INSERT INTO agent_grant (id, organization_id, client_id, client_name, granted_by_user_id) VALUES ($1, $2, 'agent-1', 'Agent', $3)`, [agentFor(orgs.c.user).grantId, orgs.c.id, orgs.c.user]);
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('tax profile repository', () => {
    it('closes the open period when a new one starts, and answers by date with an exclusive end', async () => {
      const a = orgs.a;
      expect(await run(a, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'AT:small_business' })).toMatchObject({
        validTo: null,
        profitVatTreatment: 'gross',
        profitMethod: 'cash_basis',
        flatRateScheme: null,
      });
      await run(a, 'tax_profile.set', { ...profile, validFrom: '2027-01-01', vatScheme: 'AT:standard', profitVatTreatment: 'net' });

      expect(await rows(`SELECT valid_from::text, valid_to::text, vat_scheme FROM tax_profile_period WHERE organization_id = $1 ORDER BY valid_from`, [a.id])).toEqual([
        { valid_from: '2026-01-01', valid_to: '2027-01-01', vat_scheme: 'AT:small_business' },
        { valid_from: '2027-01-01', valid_to: null, vat_scheme: 'AT:standard' },
      ]);
      const at = async (date: string) => (await run(a, 'tax_profile.get', { date }))['period']?.vatScheme ?? null;
      expect(await at('2025-12-31')).toBeNull();
      expect(await at('2026-12-31')).toBe('AT:small_business');
      expect(await at('2027-01-01')).toBe('AT:standard');
      expect(((await run(a, 'tax_profile.list', {}))['periods'] as unknown[]).length).toBe(2);
      expect(await rows(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'tax_profile.set'`, [a.id])).toEqual([{ n: 2 }]);
    });

    it('rejects overlaps, unknown schemes and a net treatment for the small-business scheme', async () => {
      const a = orgs.a;
      expect(await refused(a, 'tax_profile.set', { ...profile, validFrom: '2027-01-01', vatScheme: 'AT:standard', profitVatTreatment: 'gross' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_overlap' });
      expect(await refused(a, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'AT:standard', profitVatTreatment: 'gross' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_overlap' });
      expect(await refused(a, 'tax_profile.set', { ...profile, validFrom: '2027-06-01', vatScheme: 'AT:nope' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
      expect(await refused(a, 'tax_profile.set', { ...profile, validFrom: '2027-06-01', vatScheme: 'AT:small_business', profitVatTreatment: 'net' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
      expect(await refused(a, 'tax_profile.set', { ...profile, validFrom: '2027-06-01', vatScheme: 'AT:standard' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
      expect(await rows(`SELECT count(*)::int AS n FROM tax_profile_period WHERE organization_id = $1`, [a.id])).toEqual([{ n: 2 }]);
    });

    it('the exclusion constraint is the backstop, translated to a ledger error', async () => {
      const a = orgs.a;
      await expect(
        t.db.transaction().execute(async (trx) => {
          await bindTransaction(trx, a.id, user(a.user));
          // The open period starts 2026-07-01 and has no end: anything after it overlaps.
          await new PgTaxProfileRepository(trx, a.id).insert({ validFrom: '2026-09-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'gross', flatRateScheme: null });
        }),
      ).rejects.toMatchObject({ name: 'LedgerError', code: 'tax_profile_overlap' });
      await expect(
        t.admin.query(`INSERT INTO tax_profile_period (organization_id, valid_from, valid_to, vat_scheme, vat_basis, vat_filing_frequency, profit_method, profit_vat_treatment) VALUES ($1, '2026-02-01', '2026-03-01', 'x', 'cash', 'none', 'cash_basis', 'gross')`, [a.id]),
      ).rejects.toMatchObject({ constraint: 'tax_profile_period_no_overlap' });
    });

    it('keeps tenants apart', async () => {
      const [a, b] = [orgs.a, orgs.b];
      expect(((await run(b, 'tax_profile.list', {}))['periods'] as unknown[]).length).toBe(0);
      expect((await run(b, 'tax_profile.get', { date: '2026-08-01' }))['period']).toBeNull();
      // The same dates are free in another organization.
      await run(b, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'AT:standard', profitVatTreatment: 'gross' });
      // A repository cannot write a row for a tenant other than the one the transaction is bound to.
      await expect(
        t.db.transaction().execute(async (trx) => {
          await bindTransaction(trx, b.id, user(b.user));
          await new PgTaxProfileRepository(trx, a.id).insert({ validFrom: '2028-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'gross', flatRateScheme: null });
        }),
      ).rejects.toMatchObject({ code: '42501' });
      // And a command run for one organization never sees the other's booking accounts or profile.
      expect(await refused(b, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: '00000000-0000-7000-8000-000000000002', taxCodeKey: 'AT:vat.standard', net: 100, tax: 20 }] })).toMatchObject({ reason: 'domain_error', code: 'unknown_account' });
    });
  });

  describe('end to end: standard scheme', () => {
    const org = () => orgs.c;
    let expenseId: string;
    let reverseChargeId: string;

    it('installs the template, sets a profile and records an expense at 20 % and a reverse-charge expense as drafts', async () => {
      const c = org();
      await install(c, 'AT:standard');
      await run(c, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'AT:standard', profitVatTreatment: 'gross' });

      const expense = await run(c, 'booking.record_expense', {
        paymentDate: '2026-03-15',
        invoiceDate: '2026-03-10',
        paymentAccount: 'bank',
        description: 'Printer paper',
        lines: [{ accountId: await accountId(c, 'AT:ea.office_supplies'), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      });
      expect(expense['warnings']).toEqual([]);
      expect(expense['entry']).toMatchObject({ status: 'draft', entryDate: '2026-03-15' });
      expenseId = expense['entry'].id;

      const reverseCharge = await run(c, 'booking.record_expense', {
        paymentDate: '2026-03-15',
        supplyDate: '2026-02-10',
        paymentAccount: 'bank',
        description: 'Hosting subscription, foreign supplier',
        lines: [{ accountId: await accountId(c, 'AT:ea.software_subscriptions'), taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 50_00, tax: 0 }],
      });
      expect(reverseCharge['warnings']).toEqual([]);
      reverseChargeId = reverseCharge['entry'].id;
    });

    it('posts both and leaves the expected balances per system account and the stored tax fields', async () => {
      const c = org();
      expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND status = 'posted'`, [c.id])).toEqual([{ n: 0 }]);
      await run(c, 'journal.post', { id: expenseId });
      await run(c, 'journal.post', { id: reverseChargeId });

      const balances = await rows(
        `SELECT a.template_key, sum(l.amount)::int AS balance
           FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
          WHERE e.organization_id = $1 AND e.status = 'posted' GROUP BY a.template_key ORDER BY a.template_key`,
        [c.id],
      );
      expect(Object.fromEntries(balances.map((r) => [r.template_key, r.balance]))).toEqual({
        'AT:ea.office_supplies': 100_00,
        'AT:ea.software_subscriptions': 50_00,
        'AT:sys.vat_input': 20_00 + 10_00,
        'AT:sys.vat_payable': -10_00,
        'AT:sys.bank': -120_00 - 50_00,
      });
      expect(balances.reduce((total, r) => total + (r.balance as number), 0)).toBe(0);

      const tax = await rows(
        `SELECT a.template_key, l.tax_code, l.tax_rate_bp, l.tax_base_amount::int AS base, l.tax_amount::int AS tax, l.tax_point_date::text AS point
           FROM journal_line l JOIN account a ON a.id = l.account_id
          WHERE l.organization_id = $1 AND l.tax_code IS NOT NULL ORDER BY a.template_key`,
        [c.id],
      );
      expect(tax).toEqual([
        { template_key: 'AT:ea.office_supplies', tax_code: 'AT:vat.standard', tax_rate_bp: 2000, base: 100_00, tax: 20_00, point: '2026-03-15' },
        { template_key: 'AT:ea.software_subscriptions', tax_code: 'AT:vat.reverse_charge.foreign_service', tax_rate_bp: 2000, base: 50_00, tax: 10_00, point: '2026-02-28' },
      ]);
      expect(await run(c, 'audit.verify', {})).toMatchObject({ intact: true });
    });

    it('records income and a posting by an agent needs a human', async () => {
      const c = org();
      const income = await run(c, 'booking.record_income', {
        paymentDate: '2026-04-02',
        paymentAccount: 'cash',
        description: 'Consulting',
        lines: [{ accountId: await accountId(c, 'AT:ea.revenue_services'), taxCodeKey: 'AT:vat.standard', net: 200_00, tax: 40_00 }],
      });
      expect(income['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([-200_00, -40_00, 240_00]);
      const result = await executor.execute('journal.post', { id: income['entry'].id }, ctx(c.id, agentFor(c.user)));
      expect(result.status).toBe('confirmation_required');
      // Recording is a draft: the agent may do it alone.
      const draft = await executor.execute(
        'booking.record_expense',
        { paymentDate: '2026-04-03', paymentAccount: 'bank', description: 'x', lines: [{ accountId: await accountId(c, 'AT:ea.office_supplies'), taxCodeKey: 'AT:vat.standard', net: 100, tax: 20 }] },
        ctx(c.id, agentFor(c.user)),
      );
      expect(draft.status).toBe('executed');
    });

    it('refuses a profile that would start on or before a posted entry with tax', async () => {
      const c = org();
      expect(await refused(c, 'tax_profile.set', { ...profile, validFrom: '2026-03-15', vatScheme: 'AT:small_business' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
      await run(c, 'tax_profile.set', { ...profile, validFrom: '2026-12-01', vatScheme: 'AT:small_business' });
      expect(await rows(`SELECT valid_to::text FROM tax_profile_period WHERE organization_id = $1 AND valid_from = '2026-01-01'`, [c.id])).toEqual([{ valid_to: '2026-12-01' }]);
    });

    it('refuses dates outside the module knowledge, rolling back without a trace', async () => {
      const c = org();
      // The module's knowledge ends 2027-12-31; a profile can already be set for the next year.
      await run(c, 'tax_profile.set', { ...profile, validFrom: '2028-01-01', vatScheme: 'AT:standard', profitVatTreatment: 'gross' });
      const before = (await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [c.id]))[0]?.n;
      expect(await refused(c, 'booking.record_expense', { paymentDate: '2028-01-05', paymentAccount: 'bank', description: 'x', lines: [{ accountId: await accountId(c, 'AT:ea.office_supplies'), taxCodeKey: 'AT:vat.standard', net: 100, tax: 20 }] })).toMatchObject({ reason: 'domain_error', code: 'outside_knowledge' });
      expect((await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [c.id]))[0]?.n).toBe(before);
    });
  });

  describe('end to end: small business', () => {
    it('books income without VAT, refuses a taxable code and keeps the gross treatment', async () => {
      const d = orgs.d;
      await install(d, 'AT:small_business');
      const set = await run(d, 'tax_profile.set', { vatBasis: 'cash', vatFilingFrequency: 'none', validFrom: '2026-01-01', vatScheme: 'AT:small_business' });
      expect(set['profitVatTreatment']).toBe('gross');
      const revenue = await accountId(d, 'AT:ea.revenue_services');

      const income = await run(d, 'booking.record_income', { paymentDate: '2026-05-05', paymentAccount: 'bank', description: 'Invoice 1', lines: [{ accountId: revenue, taxCodeKey: 'AT:vat.exempt.small_business', net: 500_00, tax: 0 }] });
      expect(income['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([-500_00, 500_00]);
      await run(d, 'journal.post', { id: income['entry'].id });

      expect(await refused(d, 'booking.record_income', { paymentDate: '2026-05-06', paymentAccount: 'bank', description: 'x', lines: [{ accountId: revenue, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] })).toMatchObject({ reason: 'domain_error', code: 'scheme_does_not_charge_vat' });

      // An expense with VAT: the tax is part of the cost, and the template has no input-VAT account to miss.
      const expense = await run(d, 'booking.record_expense', { paymentDate: '2026-05-07', paymentAccount: 'bank', description: 'Laptop bag', lines: [{ accountId: await accountId(d, 'AT:ea.office_supplies'), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
      expect(expense['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([120_00, -120_00]);
      expect(await rows(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [d.id])).toEqual([{ n: 2 }]);
    });
  });
});
