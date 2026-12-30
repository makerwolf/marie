import { CommandExecutor, CommandRegistry, CountryRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type UnitOfWork } from '@marie/core';
import { NO_INVOICING, OutsideKnowledgeError, type AnnualProfitForm, type AnnualProfitLine, type ChartTemplateAccount, type CountryModule, type SourceRef } from '@marie/country-api';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerAnnualReportCommands } from './annual-report.js';
import { registerLedgerCommands } from './commands.js';
import { InMemoryLedgerRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository } from './memory.js';
import { profitOfRange } from './profit.js';
import { LEDGER_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE, type JournalLine, type ProfitVatTreatment } from './repository.js';

const ORG = 'org-1';
const source: SourceRef = { citation: 'toy form', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const FORM = 'XX:PF';

const line = (lineKey: string, section: AnnualProfitLine['section'], kept = true): AnnualProfitLine => ({ lineKey, section, labels: { en: `Line ${lineKey}`, 'xx-XX': `Zeile ${lineKey}` }, kept, source });
const LINES = [
  line('1000', 'income'),
  line('1010', 'income'),
  line('1020', 'income'),
  line('2000', 'expense'),
  line('2010', 'expense'),
  line('2020', 'expense'),
  line('2030', 'expense'),
  line('2900', 'correction'),
  line('4000', 'correction', false),
  line('3000', 'allowance', false),
];

/** A form for 2026 (published) and 2027 (assumed); no other year. */
const formOf = (year: number): AnnualProfitForm | undefined =>
  year === 2026 || year === 2027
    ? {
        formKey: FORM,
        version: String(year),
        status: year === 2026 ? 'published' : 'assumed',
        ...(year === 2027 && { assumedFrom: '2026' }),
        source,
        filingPortal: 'Portal',
        lines: LINES,
        residualLines: { income: '1010', expense: '2020' },
        residualCategories: { income: 'XX:other_income', expense: 'XX:other_expense' },
        mandatoryLines: ['1000'],
        nonDeductibleCorrections: [{ lineKey: '2010', correctionLineKey: '2900', source }],
        vatNetPresentation: { received: '1020', paid: '2030', taxOfficePayment: '2020', taxOfficeCredit: '1010', source },
        allowance: { lineKey: '3000', rateBp: 1500, capAmount: 495_000, source },
      }
    : undefined;

const category = (key: string, kind: 'income' | 'expense', lineKey: string, deductibleBasisPoints?: number): ChartTemplateAccount => ({
  key,
  kind,
  labels: { en: key },
  visibleInSimpleMode: true,
  reportLines: [{ formKey: FORM, formVersion: '', lineKey }],
  ...(deductibleBasisPoints !== undefined && { deductibleBasisPoints }),
});
const CATEGORIES = [
  category('XX:sales', 'income', '1000'),
  category('XX:other_income', 'income', '1010'),
  category('XX:goods', 'expense', '2000'),
  category('XX:advertising', 'expense', '2010'),
  category('XX:hospitality', 'expense', '2010', 5000),
  category('XX:other_expense', 'expense', '2020'),
];

const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2027-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: { codes: () => [], taxPointDate: NO_INVOICING.resolve as never, resolve: NO_INVOICING.resolve, rateDate: NO_INVOICING.resolve as never },
  chart: {
    template: (_scheme, on) => {
      if (on < '2026-01-01' || on > '2027-12-31') throw new OutsideKnowledgeError('XX', on, '2026-01-01', '2027-12-31');
      return CATEGORIES.map((entry) => ({ ...entry, reportLines: (entry.reportLines ?? []).map((ref) => ({ ...ref, formVersion: on.slice(0, 4) })) }));
    },
    systemAccounts: () => ({}),
  },
  annualReport: { form: formOf },
  forms: { lineLabels: () => ({}), dueDate: () => undefined, versions: () => [], finalize: () => ({ lines: [], problems: [], summary: [] }), exportFile: () => { throw new Error('not needed'); } },
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: NO_INVOICING.invoiceRules,
  identifiers: NO_INVOICING.identifiers,
  invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: () => '2030-12-31' },
  conformance: { fixtures: () => [] },
};

const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read', 'ledger:write', 'ledger:post']) };
const taxed = (amount: number): JournalLine['tax'] => ({ code: 'XX:vat', rateBp: 2000, baseAmount: amount, amount: Math.round(amount / 5) });

async function setup(treatment: ProfitVatTreatment = 'net') {
  const ledger = new InMemoryLedgerRepository();
  const profiles = new InMemoryTaxProfileRepository();
  await profiles.insert({ validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: treatment, flatRateScheme: null });
  const renders: unknown[] = [];
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit: new InMemoryAuditLog(),
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [TAX_PROFILE_STORE, profiles],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR', name: 'Test GmbH' })],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry, countries);
  registerAnnualReportCommands(registry, countries, { pdf: { render: async (document) => { renders.push(document); return new Uint8Array([37, 80, 68, 70]); } } });
  const executor = new CommandExecutor({ registry, unitOfWork });
  const call = async (name: string, input: unknown, now = '2026-12-12T10:00:00Z'): Promise<Record<string, any>> => {
    const result = await executor.execute(name, input, { actor: user, channel: 'api', organizationId: ORG, now: new Date(now) });
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refusal = async (name: string, input: unknown): Promise<string> => {
    const result = await executor.execute(name, input, { actor: user, channel: 'api', organizationId: ORG, now: new Date('2026-12-12T10:00:00Z') });
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return JSON.stringify(result);
  };

  const account = async (key: string, kind: 'asset' | 'liability' | 'equity' | 'income' | 'expense', extra: { templateKey?: string; systemRole?: string; deductibleBp?: number; imported?: boolean } = {}) =>
    (await ledger.createAccount({ key, name: key, kind, ...extra })).id;
  const ids = {
    bank: await account('bank', 'asset', { systemRole: 'bank' }),
    vatPayable: await account('vat_payable', 'liability', { systemRole: 'vat_payable' }),
    vatInput: await account('vat_input', 'asset', { systemRole: 'vat_input' }),
    sales: await account('sales', 'income', { templateKey: 'XX:sales' }),
    goods: await account('goods', 'expense', { templateKey: 'XX:goods' }),
    hospitality: await account('hospitality', 'expense', { templateKey: 'XX:hospitality', deductibleBp: 5000 }),
    other: await account('other', 'expense', { templateKey: 'XX:other_expense' }),
  };
  const post = async (entryDate: string, lines: readonly JournalLine[], sourceType: 'manual' | 'opening' = 'manual') => {
    const draft = await ledger.createDraft({ entryDate, description: `entry ${entryDate}`, sourceType, lines });
    await ledger.postEntry(draft.id);
    return draft.id;
  };
  const eur = (accountId: string, amount: number, tax?: JournalLine['tax']): JournalLine => ({ accountId, amount, currency: 'EUR', ...(tax !== undefined && { tax }) });
  const profit = (year: number) => profitOfRange(ledger, profiles, { from: `${year}-01-01`, to: `${year}-12-31` }, 'EUR');
  const lineOf = (report: Record<string, any>, key: string) => (report['lines'] as Array<Record<string, any>>).find((entry) => entry['lineKey'] === key) as Record<string, any>;
  return { ledger, registry, call, refusal, account, ids, post, eur, profit, lineOf, renders };
}

type Env = Awaited<ReturnType<typeof setup>>;

/** The invariants of ADR-0051: the result is the profit of the ledger; lines and unassigned add up to the totals. */
async function expectInvariants(env: Env, year: number): Promise<Record<string, any>> {
  const report = await env.call('annual_report.get', { year });
  const profit = await env.profit(year);
  expect(report['totals'].result.amount).toBe(profit.result);
  expect(report['totals'].resultAfterCorrections.amount).toBe(profit.result + report['totals'].corrections.amount);
  const bySection = (section: string): number => (report['lines'] as Array<Record<string, any>>).filter((entry) => entry['section'] === section).reduce((sum, entry) => sum + entry['amount'], 0);
  const unassigned = (kind: string): number => (report['unassigned'] as Array<Record<string, any>>).filter((entry) => entry['kind'] === kind).reduce((sum, entry) => sum + entry['amount'], 0);
  if (report['form'] !== null) {
    expect(bySection('income') + unassigned('income')).toBe(report['totals'].income.amount);
    expect(bySection('expense') + unassigned('expense')).toBe(report['totals'].expenses.amount);
    expect(bySection('correction')).toBe(report['totals'].corrections.amount);
    for (const entry of report['lines'] as Array<Record<string, any>>) {
      expect((entry['accounts'] as Array<Record<string, any>>).reduce((sum, account) => sum + account['amount'], 0)).toBe(entry['amount']);
    }
  }
  expect(profit.profitVatTreatment).toBe(report['profitVatTreatment']);
  return report;
}

describe('annual report (in memory, toy country)', () => {
  let env: Env;
  beforeEach(async () => {
    env = await setup('net');
  });

  it('registers consistently: the draft command has its inverse', () => {
    expect(env.registry.problems()).toEqual([]);
  });

  it('net treatment: lines in form order, the hospitality share in the correction line, result equals the profit', async () => {
    const { ids, post, eur } = env;
    await post('2026-02-01', [eur(ids.bank, 120_00), eur(ids.sales, -100_00, taxed(100_00)), eur(ids.vatPayable, -20_00)]);
    await post('2026-03-01', [eur(ids.goods, 50_00, taxed(50_00)), eur(ids.vatInput, 10_00), eur(ids.bank, -60_00)]);
    await post('2026-04-01', [eur(ids.hospitality, 40_00, taxed(40_00)), eur(ids.vatInput, 8_00), eur(ids.bank, -48_00)]);
    await post('2026-05-01', [eur(ids.vatPayable, 10_00), eur(ids.bank, -10_00)]);
    const report = await expectInvariants(env, 2026);

    expect(report['form']).toEqual({ key: FORM, version: '2026', status: 'published', assumedFrom: null, filingPortal: 'Portal', vatPaid: { lineKey: '2030', citation: source.citation }, usualCategories: { income: 'XX:other_income', expense: 'XX:other_expense' } });
    expect(env.lineOf(report, '1000')).toMatchObject({ mandatory: true, vatPresentation: false });
    expect(env.lineOf(report, '1020')).toMatchObject({ mandatory: false, vatPresentation: true });
    expect(env.lineOf(report, '2030')).toMatchObject({ mandatory: false, vatPresentation: true });
    expect(env.lineOf(report, '2000')).toMatchObject({ mandatory: false, vatPresentation: false });
    expect((report['lines'] as Array<Record<string, any>>).map((entry) => entry['lineKey'])).toEqual(LINES.map((entry) => entry.lineKey));
    expect(report['profitVatTreatment']).toBe('net');
    expect(env.lineOf(report, '1000')).toMatchObject({ amount: 100_00, previousAmount: 0 });
    expect(env.lineOf(report, '2000').amount).toBe(50_00);
    expect(env.lineOf(report, '2010')).toMatchObject({ amount: 40_00 });
    expect(env.lineOf(report, '2900')).toMatchObject({ amount: 20_00, kept: true });
    expect(env.lineOf(report, '2900').accounts).toEqual([expect.objectContaining({ accountId: ids.hospitality, part: 'non_deductible_share', amount: 20_00 })]);
    // the VAT payment and the VAT lines are no part of the profit under the net treatment
    expect(env.lineOf(report, '2020').amount).toBe(0);
    expect(report['vat']).toEqual([]);
    expect(report['totals']).toMatchObject({
      income: { amount: 100_00 },
      expenses: { amount: 90_00 },
      result: { amount: 10_00 },
      corrections: { amount: 20_00 },
      resultAfterCorrections: { amount: 30_00 },
    });
    expect(report['allowanceProposal']).toEqual({ lineKey: '3000', amount: 4_50 });
    expect(report['notes']).toEqual(['figures_for_typing', 'previous_year_without_form']);
    expect(env.lineOf(report, '4000')).toMatchObject({ kept: false, amount: 0 });
  });

  it('rounds the non-deductible share half up per account and year, and caps the allowance', async () => {
    const { ids, post, eur } = env;
    await post('2026-04-01', [eur(ids.hospitality, 1_01, undefined), eur(ids.bank, -1_01)]);
    await post('2026-04-02', [eur(ids.hospitality, 2, undefined), eur(ids.bank, -2)]);
    const first = await env.call('annual_report.get', { year: 2026 });
    // 1,03 * 50 % = 0,515: half up per account and year, not per entry (0,505 + 0,01 would give 0,51 + 0,01)
    expect(env.lineOf(first, '2900').amount).toBe(52);
    await post('2026-06-01', [eur(ids.bank, 100_000_00), eur(ids.sales, -100_000_00)]);
    const big = await env.call('annual_report.get', { year: 2026 });
    expect(big['allowanceProposal']).toEqual({ lineKey: '3000', amount: 4_950_00 });
  });

  it('gross treatment: VAT received, VAT paid, payment and credit of the tax office; reverse charge nets to zero', async () => {
    env = await setup('gross');
    const { ids, post, eur } = env;
    await post('2026-02-01', [eur(ids.bank, 120_00), eur(ids.sales, -100_00, taxed(100_00)), eur(ids.vatPayable, -20_00)]);
    await post('2026-03-01', [eur(ids.goods, 50_00, taxed(50_00)), eur(ids.vatInput, 10_00), eur(ids.bank, -60_00)]);
    // reverse charge with deduction: both VAT lines in one entry, nothing is paid or received
    await post('2026-03-05', [eur(ids.other, 30_00, taxed(30_00)), eur(ids.vatInput, 6_00), eur(ids.vatPayable, -6_00), eur(ids.bank, -30_00)]);
    // a payment to the tax office and a credit from it
    await post('2026-04-15', [eur(ids.vatPayable, 7_00), eur(ids.bank, -7_00)]);
    await post('2026-05-15', [eur(ids.bank, 3_00), eur(ids.vatPayable, -3_00)]);
    // the VAT carried over from the old system is no business event
    await post('2026-01-02', [eur(ids.vatPayable, 99_00), eur(ids.bank, -99_00)], 'opening');
    const report = await expectInvariants(env, 2026);

    expect(report['profitVatTreatment']).toBe('gross');
    expect(env.lineOf(report, '1020')).toMatchObject({ amount: 20_00 });
    expect(env.lineOf(report, '1020').accounts).toEqual([expect.objectContaining({ accountId: ids.vatPayable, part: 'vat_received', amount: 20_00 })]);
    expect(env.lineOf(report, '2030')).toMatchObject({ amount: 10_00 });
    // the payment line 2020 holds the category "other" (30,00) and the payment (7,00)
    expect(env.lineOf(report, '2020').amount).toBe(37_00);
    expect(env.lineOf(report, '2020').accounts.map((entry: Record<string, any>) => [entry['part'], entry['amount']]).sort()).toEqual([['category', 30_00], ['tax_office_payment', 7_00]]);
    expect(env.lineOf(report, '1010')).toMatchObject({ amount: 3_00 });
    expect(report['vat']).toEqual([
      { part: 'vat_received', amount: 20_00, previousAmount: 0 },
      { part: 'vat_paid', amount: 10_00, previousAmount: 0 },
      { part: 'tax_office_payment', amount: 7_00, previousAmount: 0 },
      { part: 'tax_office_credit', amount: 3_00, previousAmount: 0 },
    ]);
    expect(report['notes']).toContain('non_deductible_input_tax_in_vat_paid');
  });

  it('gross treatment: several entries of one account and part add up in the accounts of a line, also for the year before', async () => {
    env = await setup('gross');
    const { ids, post, eur } = env;
    for (const [date, net] of [['2026-02-01', 100_00], ['2026-03-01', 50_00], ['2027-02-01', 10_00], ['2027-03-01', 20_00]] as const) {
      await post(date, [eur(ids.bank, net + net / 5), eur(ids.sales, -net, taxed(net)), eur(ids.vatPayable, -net / 5)]);
    }
    const report = await env.call('annual_report.get', { year: 2027 });
    expect(env.lineOf(report, '1020')).toMatchObject({ amount: 6_00, previousAmount: 30_00 });
    expect(env.lineOf(report, '1020').accounts).toEqual([expect.objectContaining({ accountId: ids.vatPayable, part: 'vat_received', amount: 6_00, previousAmount: 30_00 })]);
  });

  it('annual_report.lines for an account without a part counts the lines of a partly deductible account once', async () => {
    const { ids, post, eur } = env;
    await post('2026-04-01', [eur(ids.hospitality, 40_00), eur(ids.bank, -40_00)]);
    const found = await env.call('annual_report.lines', { year: 2026, accountId: ids.hospitality });
    expect(found['lines'].map((entry: Record<string, any>) => [entry['part'], entry['amount']])).toEqual([['category', 40_00]]);
    expect(found['total']).toEqual({ count: 1, amount: 40_00 });
    expect((await env.call('annual_report.lines', { year: 2026, accountId: ids.hospitality, part: 'non_deductible_share' }))['total']).toEqual({ count: 1, amount: 20_00 });
  });

  it('gives an account a category after the knowledge range of the module', async () => {
    const own = await env.account('fotomodelle', 'expense');
    await env.call('account.set_report_category', { accountId: own, reportsAs: 'XX:other_expense' }, '2028-03-01T10:00:00Z');
    expect(((await env.call('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).find((entry) => entry['id'] === own)?.['reportsAs']).toBe('XX:other_expense');
  });

  it('direct income of the monitors: an income entry and its reversal come to 0 net and 0 gross', async () => {
    const { ids, post, eur, ledger } = env;
    const range = { from: '2026-01-01', to: '2026-12-31' };
    await post('2026-02-01', [eur(ids.bank, 120_00), eur(ids.sales, -100_00, taxed(100_00)), eur(ids.vatPayable, -20_00)]);
    expect(await ledger.directIncomeByMonth(range, 'EUR')).toEqual([expect.objectContaining({ net: 100_00, gross: 120_00 })]);
    // a reversal negates amount and tax together
    await post('2026-02-02', [eur(ids.bank, -120_00), eur(ids.sales, 100_00, { code: 'XX:vat', rateBp: 2000, baseAmount: -100_00, amount: -20_00 }), eur(ids.vatPayable, 20_00)]);
    expect(await ledger.directIncomeByMonth(range, 'EUR')).toEqual([expect.objectContaining({ net: 0, gross: 0 })]);
  });

  it('leaves an own account and an imported archived account in the block without a line, and counts them in the profit', async () => {
    const { ids, post, eur, ledger } = env;
    const own = await env.account('fotomodelle', 'expense');
    const old = await env.account('old.4000', 'income', { imported: true });
    await post('2026-03-01', [eur(own, 25_00), eur(ids.bank, -25_00)]);
    await post('2026-03-02', [eur(ids.bank, 70_00), eur(old, -70_00)]);
    await post('2026-03-03', [eur(ids.bank, 10_00), eur(ids.sales, -10_00)]);
    await ledger.setAccountActive(old, false);
    const report = await expectInvariants(env, 2026);
    expect(report['unassigned'].map((entry: Record<string, any>) => [entry['name'], entry['kind'], entry['origin'], entry['archived'], entry['amount']])).toEqual([
      ['fotomodelle', 'expense', 'native', false, 25_00],
      ['old.4000', 'income', 'import', true, 70_00],
    ]);
    expect(report['totals'].result.amount).toBe(55_00);
    expect(report['notes']).toContain('unassigned_accounts');

    // the person gives the own account a category: it moves into the line, the profit does not change
    await env.call('account.set_report_category', { accountId: own, reportsAs: 'XX:other_expense' });
    await env.call('account.set_report_category', { accountId: old, reportsAs: 'XX:sales' });
    const after = await expectInvariants(env, 2026);
    expect(after['unassigned']).toEqual([]);
    expect(env.lineOf(after, '2020').amount).toBe(25_00);
    expect(env.lineOf(after, '1000').amount).toBe(80_00);
    expect(after['notes']).not.toContain('unassigned_accounts');
    await env.call('account.set_report_category', { accountId: own, reportsAs: null });
    expect((await env.call('annual_report.get', { year: 2026 }))['unassigned']).toHaveLength(1);
  });

  it('refuses a category for a system account, a template account, an unknown key and a category of the other kind', async () => {
    const own = await env.account('own_income', 'income');
    expect(await env.refusal('account.set_report_category', { accountId: env.ids.bank, reportsAs: 'XX:sales' })).toContain('account_is_system');
    expect(await env.refusal('account.set_report_category', { accountId: env.ids.sales, reportsAs: 'XX:sales' })).toContain('account_has_template_category');
    expect(await env.refusal('account.set_report_category', { accountId: own, reportsAs: 'XX:nothing' })).toContain('unknown_report_category');
    expect(await env.refusal('account.set_report_category', { accountId: own, reportsAs: 'XX:goods' })).toContain('report_category_kind_mismatch');
    expect(await env.refusal('account.set_report_category', { accountId: crypto.randomUUID(), reportsAs: 'XX:sales' })).toContain('unknown_account');
    const listed = (await env.call('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(listed.every((entry) => entry['reportsAs'] === null)).toBe(true);
    await env.call('account.set_report_category', { accountId: own, reportsAs: 'XX:sales' });
    expect(((await env.call('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).find((entry) => entry['id'] === own)?.['reportsAs']).toBe('XX:sales');
  });

  it('a year the module does not know has no form and no lines: everything is unassigned, the profit stands', async () => {
    const { ids, post, eur } = env;
    await post('2025-03-01', [eur(ids.bank, 80_00), eur(ids.sales, -80_00)]);
    await post('2025-04-01', [eur(ids.goods, 30_00), eur(ids.bank, -30_00)]);
    const report = await expectInvariants(env, 2025);
    expect(report['form']).toBeNull();
    expect(report['lines']).toEqual([]);
    expect(report['unassigned'].map((entry: Record<string, any>) => [entry['name'], entry['amount']])).toEqual([['goods', 30_00], ['sales', 80_00]]);
    expect(report['totals'].result.amount).toBe(50_00);
    expect(report['notes']).toContain('no_form_for_year');
    expect(report['allowanceProposal']).toBeNull();
  });

  it('compares with the year before by its own form, matched by line key; an assumed form is noted', async () => {
    const { ids, post, eur } = env;
    await post('2026-03-01', [eur(ids.bank, 80_00), eur(ids.sales, -80_00)]);
    await post('2026-04-01', [eur(ids.hospitality, 10_00), eur(ids.bank, -10_00)]);
    await post('2027-03-01', [eur(ids.bank, 90_00), eur(ids.sales, -90_00)]);
    const report = await expectInvariants(env, 2027);
    expect(report['form']).toMatchObject({ version: '2027', status: 'assumed', assumedFrom: '2026' });
    expect(report['notes']).toContain('form_assumed');
    expect(env.lineOf(report, '1000')).toMatchObject({ amount: 90_00, previousAmount: 80_00 });
    expect(env.lineOf(report, '2010')).toMatchObject({ amount: 0, previousAmount: 10_00 });
    expect(env.lineOf(report, '2900')).toMatchObject({ amount: 0, previousAmount: 5_00 });
    expect(report['totals'].result).toEqual({ amount: 90_00, previousAmount: 70_00 });
    expect(report['totals'].resultAfterCorrections).toEqual({ amount: 90_00, previousAmount: 75_00 });
    // 2026 follows a year without a form
    const first = await env.call('annual_report.get', { year: 2026 });
    expect(first['notes']).toContain('previous_year_without_form');
  });

  it('lists the ledger lines behind a line and an account, paged, in the sign of the report', async () => {
    env = await setup('gross');
    const { ids, post, eur } = env;
    await post('2026-02-01', [eur(ids.bank, 120_00), eur(ids.sales, -100_00, taxed(100_00)), eur(ids.vatPayable, -20_00)]);
    await post('2026-02-02', [eur(ids.bank, 60_00), eur(ids.sales, -50_00, taxed(50_00)), eur(ids.vatPayable, -10_00)]);
    await post('2026-02-03', [eur(ids.bank, 12_00), eur(ids.sales, -10_00, taxed(10_00)), eur(ids.vatPayable, -2_00)]);
    await post('2026-04-15', [eur(ids.vatPayable, 7_00), eur(ids.bank, -7_00)]);

    const page1 = await env.call('annual_report.lines', { year: 2026, lineKey: '1000', limit: 2 });
    expect(page1['lines'].map((entry: Record<string, any>) => [entry['entryDate'], entry['amount'], entry['part']])).toEqual([['2026-02-01', 100_00, 'category'], ['2026-02-02', 50_00, 'category']]);
    expect(page1['total']).toEqual({ count: 3, amount: 160_00 });
    expect(page1['nextCursor']).not.toBeNull();
    const page2 = await env.call('annual_report.lines', { year: 2026, lineKey: '1000', limit: 2, cursor: page1['nextCursor'] });
    expect(page2['lines'].map((entry: Record<string, any>) => entry['amount'])).toEqual([10_00]);
    expect(page2['nextCursor']).toBeNull();

    // the VAT received line: the three credit lines, positive; and one part of the payment line
    const received = await env.call('annual_report.lines', { year: 2026, lineKey: '1020' });
    expect(received['lines'].map((entry: Record<string, any>) => [entry['amount'], entry['part'], entry['accountId']])).toEqual([[20_00, 'vat_received', ids.vatPayable], [10_00, 'vat_received', ids.vatPayable], [2_00, 'vat_received', ids.vatPayable]]);
    expect(received['total']).toEqual({ count: 3, amount: 32_00 });
    const payment = await env.call('annual_report.lines', { year: 2026, lineKey: '2020', part: 'tax_office_payment' });
    expect(payment['lines'].map((entry: Record<string, any>) => [entry['entryDate'], entry['amount']])).toEqual([['2026-04-15', 7_00]]);

    // one account, paged across the merge of category and VAT lines
    const account = await env.call('annual_report.lines', { year: 2026, accountId: ids.vatPayable, limit: 2 });
    expect(account['lines']).toHaveLength(2);
    expect(account['total']).toEqual({ count: 4, amount: 39_00 });
    const rest = await env.call('annual_report.lines', { year: 2026, accountId: ids.vatPayable, limit: 2, cursor: account['nextCursor'] });
    expect(rest['lines'].map((entry: Record<string, any>) => [entry['part'], entry['amount']])).toEqual([['vat_received', 2_00], ['tax_office_payment', 7_00]]);
    expect(rest['nextCursor']).toBeNull();

    // the non-deductible share of the hospitality account: the whole lines of the account
    await post('2026-05-01', [eur(ids.hospitality, 40_00), eur(ids.bank, -40_00)]);
    const share = await env.call('annual_report.lines', { year: 2026, lineKey: '2900' });
    expect(share['lines'].map((entry: Record<string, any>) => [entry['accountId'], entry['amount'], entry['part']])).toEqual([[ids.hospitality, 40_00, 'non_deductible_share']]);
    expect(share['total']).toEqual({ count: 1, amount: 20_00 });
  });

  it('asks for exactly one scope and a line the form has', async () => {
    expect(await env.refusal('annual_report.lines', { year: 2026 })).toContain('not_found');
    expect(await env.refusal('annual_report.lines', { year: 2026, lineKey: '1000', accountId: env.ids.sales })).toContain('not_found');
    expect(await env.refusal('annual_report.lines', { year: 2026, lineKey: '7777' })).toContain('not_found');
    expect(await env.refusal('annual_report.lines', { year: 2026, lineKey: '1000', cursor: 'nonsense' })).toContain('not_found');
  });

  it('exports CSV and PDF with the rows of the report, the unassigned block and the notes', async () => {
    const { ids, post, eur } = env;
    const own = await env.account('=cmd', 'expense');
    await post('2026-02-01', [eur(ids.bank, 100_00), eur(ids.sales, -100_00)]);
    await post('2026-03-01', [eur(own, 5_00), eur(ids.bank, -5_00)]);
    const csv = await env.call('annual_report.export', { year: 2026, format: 'csv', locale: 'en' });
    expect(csv).toMatchObject({ fileName: `pf-2026.csv`, mimeType: 'text/csv' });
    const text = Buffer.from(csv['contentBase64'], 'base64').toString('utf8');
    expect(text.startsWith('﻿Line;Description;Amount;Previous year\r\n')).toBe(true);
    expect(text).toContain('1000;Line 1000;100.00;0.00');
    expect(text).toContain("'=cmd (expense);5.00;0.00");
    expect(text).toContain(';Profit/loss after corrections;95.00;0.00');
    expect(text).toContain('4000;Line 4000;not kept in MARIE;');
    expect(text).toContain('Figures for typing into Portal; nothing is transmitted.');
    const pdf = await env.call('annual_report.export', { year: 2026, format: 'pdf', locale: 'de' });
    expect(pdf).toMatchObject({ fileName: 'pf-2026.pdf', mimeType: 'application/pdf', size: 4 });
    expect(env.renders).toHaveLength(1);
    expect(env.renders[0]).toMatchObject({ language: 'de', title: 'Gewinnermittlung 2026 (PF 2026)', totals: ['', 'Gewinn/Verlust nach Korrekturen', '95,00', '0,00'] });
    expect((env.renders[0] as { footnotes: string[] }).footnotes[0]).toContain('Zahlen zum Eintragen in Portal; es wird nichts übermittelt.');
  });

  it('shows only the base currency and ignores draft entries', async () => {
    const { ids, ledger, eur } = env;
    await ledger.createDraft({ entryDate: '2026-02-01', description: 'draft', sourceType: 'manual', lines: [eur(ids.bank, 5_00), eur(ids.sales, -5_00)] });
    const report = await expectInvariants(env, 2026);
    expect(report['totals'].result.amount).toBe(0);
  });
  describe('input tax that is not deducted (E 2 note 24)', () => {
    /** An expense line without deduction: net plus tax on the account, the snapshot says how much of it is tax. */
    const notDeducted = (accountId: string, net: number, tax = Math.round(net / 5)) => ({ accountId, amount: net + tax, currency: 'EUR', tax: { code: 'XX:vat', rateBp: 2000, baseAmount: net, amount: tax } });

    it('gross: the line of the cost shows the net, the line of VAT paid the tax, the totals do not change', async () => {
      env = await setup('gross');
      const { ids, post, eur } = env;
      await post('2026-03-01', [notDeducted(ids.goods, 50_00), eur(ids.bank, -60_00)]);
      const report = await expectInvariants(env, 2026);
      expect(env.lineOf(report, '2000')).toMatchObject({ amount: 50_00 });
      expect(env.lineOf(report, '2030')).toMatchObject({ amount: 10_00 });
      expect(env.lineOf(report, '2030').accounts).toEqual([expect.objectContaining({ accountId: ids.goods, part: 'vat_paid_non_deductible', amount: 10_00 })]);
      expect(report['totals']).toMatchObject({ expenses: { amount: 60_00 }, result: { amount: -60_00 }, corrections: { amount: 0 } });
      expect(report['notes']).toContain('non_deductible_input_tax_in_vat_paid');
      // the sentence of the file names the line and the source of the form, not those of one country
      const file = Buffer.from((await env.call('annual_report.export', { year: 2026, format: 'csv', locale: 'de' }))['contentBase64'], 'base64').toString('utf8');
      expect(file).toContain(`in der Zeile der gezahlten Umsatzsteuer (2030), nicht in der Zeile der Ausgabe (Quelle: ${source.citation})`);
      // the drill-down agrees with the figures
      const behindPaid = await env.call('annual_report.lines', { year: 2026, lineKey: '2030' });
      expect(behindPaid['lines'].map((entry: Record<string, any>) => [entry['part'], entry['amount']])).toEqual([['vat_paid_non_deductible', 10_00]]);
      expect(behindPaid['total']).toEqual({ count: 1, amount: 10_00 });
      const behindCost = await env.call('annual_report.lines', { year: 2026, lineKey: '2000' });
      expect(behindCost['lines'].map((entry: Record<string, any>) => [entry['part'], entry['amount']])).toEqual([['category', 50_00]]);
      expect(behindCost['total']).toEqual({ count: 1, amount: 50_00 });
      const account = await env.call('annual_report.lines', { year: 2026, accountId: ids.goods });
      expect(account['lines'].map((entry: Record<string, any>) => [entry['part'], entry['amount']])).toEqual([['category', 50_00], ['vat_paid_non_deductible', 10_00]]);
      expect(account['total']).toEqual({ count: 2, amount: 60_00 });
    });

    it('net: the tax stays in the cost', async () => {
      const { ids, post, eur } = env;
      await post('2026-03-01', [notDeducted(ids.goods, 50_00), eur(ids.bank, -60_00)]);
      const report = await expectInvariants(env, 2026);
      expect(env.lineOf(report, '2000')).toMatchObject({ amount: 60_00 });
      expect(env.lineOf(report, '2030')).toMatchObject({ amount: 0 });
      expect(report['notes']).not.toContain('non_deductible_input_tax_in_vat_paid');
    });

    it('gross: a reversal and a credit note move the tax back', async () => {
      env = await setup('gross');
      const { ids, post, eur } = env;
      await post('2026-03-01', [notDeducted(ids.goods, 50_00), eur(ids.bank, -60_00)]);
      // a supplier credit note: negative amounts, negative tax
      await post('2026-04-01', [{ accountId: ids.goods, amount: -12_00, currency: 'EUR', tax: { code: 'XX:vat', rateBp: 2000, baseAmount: -10_00, amount: -2_00 } }, eur(ids.bank, 12_00)]);
      // a reversal of the first entry (the posted entry stays, a new one negates all fields)
      await post('2026-05-01', [{ accountId: ids.goods, amount: -60_00, currency: 'EUR', tax: { code: 'XX:vat', rateBp: 2000, baseAmount: -50_00, amount: -10_00 } }, eur(ids.bank, 60_00)]);
      const report = await expectInvariants(env, 2026);
      expect(env.lineOf(report, '2030')).toMatchObject({ amount: -2_00 });
      expect(env.lineOf(report, '2000')).toMatchObject({ amount: -10_00 });
      expect(report['totals'].expenses.amount).toBe(-12_00);
    });

    it('gross: a partly deductible account keeps its correction share from the whole amount', async () => {
      env = await setup('gross');
      const { ids, post, eur } = env;
      await post('2026-04-01', [notDeducted(ids.hospitality, 40_00), eur(ids.bank, -48_00)]);
      const report = await expectInvariants(env, 2026);
      expect(env.lineOf(report, '2010')).toMatchObject({ amount: 40_00 });
      expect(env.lineOf(report, '2030')).toMatchObject({ amount: 8_00 });
      // 48,00 * 50 % as before the move
      expect(env.lineOf(report, '2900').amount).toBe(24_00);
      expect(report['totals']).toMatchObject({ expenses: { amount: 48_00 }, corrections: { amount: 24_00 } });
    });

    it('gross: an entry with a deductible and a non-deductible line moves only the latter', async () => {
      env = await setup('gross');
      const { ids, post, eur } = env;
      await post('2026-03-01', [eur(ids.goods, 50_00, taxed(50_00)), notDeducted(ids.other, 30_00), eur(ids.vatInput, 10_00), eur(ids.bank, -96_00)]);
      const report = await expectInvariants(env, 2026);
      expect(env.lineOf(report, '2000')).toMatchObject({ amount: 50_00 });
      expect(env.lineOf(report, '2020')).toMatchObject({ amount: 30_00 });
      // 6,00 not deducted plus the 10,00 of the deducted line: the line of VAT paid
      expect(env.lineOf(report, '2030')).toMatchObject({ amount: 16_00 });
      expect(env.lineOf(report, '2030').accounts.map((entry: Record<string, any>) => [entry['part'], entry['amount']]).sort()).toEqual([['vat_paid', 10_00], ['vat_paid_non_deductible', 6_00]]);
      expect(report['totals'].expenses.amount).toBe(96_00);
    });
  });
});
