/**
 * The proposals of the mappings (ADR-0038): the standard table (a small fixture table of its own, never the real one), the name search that
 * stays for the customer's accounts, the rule for tax type `default`, the groupable flag, and the reading of file versions 1 and 2.
 */
import { describe, expect, it } from 'vitest';
import { AccountMappingError, accountCombinations, buildAccountMappingTemplate, parseAccountMapping, type AccountCombination, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { proposeAccountRow, proposeExpenseRefund, standardEntryFor } from './account-proposals.js';
import { INVOICE_MAPPING_VERSION, InvoiceMappingError, buildInvoiceMappingTemplate, invoiceCombinations, parseInvoiceMapping, proposeInvoiceRow } from './invoice-mapping.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import { readProvenance } from './provenance.js';
import type { StandardAccountEntry } from './standard-accounts.js';
import { STANDARD_ACCOUNTS_AT } from './standard-accounts-at.data.js';
import { ExportBuilder, fileChecksOf, openYearExport, toExportData } from './testing.js';

const entry = (over: Partial<StandardAccountEntry> & Pick<StandardAccountEntry, 'id'>): StandardAccountEntry => ({
  translationCode: `T_${over.id}`,
  name: null,
  skrAt: null,
  type: null,
  target: 'receipt',
  category: 'office',
  taxCodeKey: 'vat.std',
  state: 'checked',
  note: null,
  ...over,
});
const TABLE: readonly StandardAccountEntry[] = [
  entry({ id: '1' }),
  entry({ id: '2', state: 'unchecked' }),
  entry({ id: '3', target: 'tax_office_vat', category: null, taxCodeKey: null }),
  entry({ id: '31', translationCode: 'T_31', target: 'private', category: null, taxCodeKey: null }),
  entry({ id: '32', translationCode: 'T_32', target: 'income_tax', category: null, taxCodeKey: null }),
  entry({ id: '4', target: 'not_an_expense', category: null, taxCodeKey: null, state: 'unchecked' }),
  entry({ id: '5', taxCodeKey: null }),
  entry({ id: '6', category: 'unknown_category' }),
  entry({ id: '7', target: null, category: null, taxCodeKey: null }),
  entry({ id: '8', category: 'vehicle_costs', taxCodeKey: 'vat.input.non_deductible' }),
];

const combo = (over: Partial<AccountCombination> = {}): AccountCombination => ({
  direction: 'expense',
  accountId: '1',
  accountNumber: null,
  accountName: 'Some name',
  taxType: 'default',
  taxSetId: null,
  rateBp: 2000,
  positions: 1,
  firstDate: '2026-01-05',
  lastDate: '2026-02-05',
  taxAllZero: false,
  builtIn: true,
  translationCode: 'T_1',
  ...over,
});
const CATEGORIES = [{ key: 'XX:ea.office' }, { key: 'XX:ea.vehicle_costs' }, { key: 'XX:ea.other', defaultTaxCode: 'XX:vat.std' }];
const TAX_CODES = [{ key: 'XX:vat.std' }, { key: 'XX:vat.input.non_deductible' }];

describe('the standard table', () => {
  it('proposes the entry of a built-in account whose translation code is the entry', () => {
    expect(proposeAccountRow(combo(), CATEGORIES, TAX_CODES, TABLE)).toEqual({ origin: 'standard', reason: 'standard_checked', target: 'receipt', category: 'XX:ea.office', taxCodeKey: 'XX:vat.std', groupable: true, complete: true });
  });

  it('says unchecked for an unchecked entry, and does not allow to confirm it in a group', () => {
    expect(proposeAccountRow(combo({ accountId: '2', translationCode: 'T_2' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'standard', reason: 'standard_unchecked', groupable: false, complete: true });
  });

  it('proposes the other targets without category and tax code', () => {
    expect(proposeAccountRow(combo({ accountId: '3', translationCode: 'T_3' }), CATEGORIES, TAX_CODES, TABLE)).toEqual({ origin: 'standard', reason: 'standard_checked', target: 'tax_office_vat', category: null, taxCodeKey: null, groupable: true, complete: true });
    expect(proposeAccountRow(combo({ accountId: '4', translationCode: 'T_4' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ target: 'not_an_expense', reason: 'standard_unchecked', groupable: false, complete: true });
  });

  it('proposes the targets private and income_tax without category and tax code', () => {
    expect(proposeAccountRow(combo({ accountId: '31', translationCode: 'T_31' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'standard', target: 'private', category: null, taxCodeKey: null, complete: true });
    expect(proposeAccountRow(combo({ accountId: '32', translationCode: 'T_32' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'standard', target: 'income_tax', category: null, taxCodeKey: null, complete: true });
  });

  it('gives no standard proposal when the translation code differs, the account is the customer\'s, or the entry proposes nothing', () => {
    expect(standardEntryFor(combo({ translationCode: 'T_OTHER' }), TABLE)).toBeUndefined();
    expect(standardEntryFor(combo({ translationCode: null }), TABLE)).toBeUndefined();
    expect(standardEntryFor(combo({ builtIn: false }), TABLE)).toBeUndefined();
    expect(standardEntryFor(combo({ accountId: '99', translationCode: 'T_99' }), TABLE)).toBeUndefined();
    // no standard proposal: a mismatch is no entry, the name search (none here) and the rule decide
    expect(proposeAccountRow(combo({ translationCode: 'T_OTHER', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
  });

  it('takes the tax code of the category, or the only one that fits, when the entry has none; a category the country does not offer stays open', () => {
    expect(proposeAccountRow(combo({ accountId: '5', translationCode: 'T_5' }), [{ key: 'XX:ea.office', defaultTaxCode: 'XX:vat.input.non_deductible' }], TAX_CODES, TABLE)).toMatchObject({ category: 'XX:ea.office', taxCodeKey: 'XX:vat.input.non_deductible', complete: true });
    expect(proposeAccountRow(combo({ accountId: '5', translationCode: 'T_5' }), CATEGORIES, [{ key: 'XX:vat.std' }], TABLE)).toMatchObject({ category: 'XX:ea.office', taxCodeKey: 'XX:vat.std' });
    expect(proposeAccountRow(combo({ accountId: '5', translationCode: 'T_5' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ category: 'XX:ea.office', taxCodeKey: null, complete: false });
    expect(proposeAccountRow(combo({ accountId: '6', translationCode: 'T_6' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ category: null, taxCodeKey: 'XX:vat.std', complete: false });
    // a tax code that does not pass the check of the combination is not proposed
    expect(proposeAccountRow(combo(), CATEGORIES, [{ key: 'XX:vat.other' }, { key: 'XX:vat.third' }], TABLE)).toMatchObject({ category: 'XX:ea.office', taxCodeKey: null, complete: false });
  });

  it('replaces the name search for built-in accounts: the name of a vehicle account is not looked at when the entry says otherwise', () => {
    expect(proposeAccountRow(combo({ accountName: 'Benzin' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'standard', category: 'XX:ea.office' });
    expect(proposeAccountRow(combo({ accountId: '8', translationCode: 'T_8', accountName: 'Büromaterial' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'standard', category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.non_deductible' });
  });
});

describe('the rules', () => {
  it('proposes nothing by name for a built-in account whose entry has no target (on purpose: for example a car that must be capitalised)', () => {
    expect(standardEntryFor(combo({ accountId: '7', translationCode: 'T_7' }), TABLE)?.target).toBeNull();
    expect(proposeAccountRow(combo({ accountId: '7', translationCode: 'T_7', accountName: 'Benzin', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
    expect(proposeAccountRow(combo({ accountId: '7', translationCode: 'T_7', accountName: 'bezahlte Umsatzsteuer', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
  });

  it('keep the name search for the customer\'s own accounts and for built-in accounts without an entry (origin rule)', () => {
    expect(proposeAccountRow(combo({ builtIn: false, accountName: 'bezahlte Umsatzsteuer' }), CATEGORIES, TAX_CODES, TABLE)).toEqual({ origin: 'rule', reason: 'rule_name_vat_payment', target: 'tax_office_vat', category: null, taxCodeKey: null, groupable: true, complete: true });
    expect(proposeAccountRow(combo({ builtIn: false, accountName: 'Benzin', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'rule', reason: 'rule_name_vehicle', category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.non_deductible', complete: true, groupable: true });
    expect(proposeAccountRow(combo({ accountId: '99', translationCode: 'T_99', accountName: 'Benzin', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ origin: 'rule', reason: 'rule_name_vehicle' });
  });

  it('propose the single tax code that fits a combination of tax type default, partial, and nothing for other tax types', () => {
    expect(proposeAccountRow(combo({ builtIn: false }), CATEGORIES, [{ key: 'XX:vat.std' }], TABLE)).toEqual({ origin: 'rule', reason: 'rule_single_tax_code', target: 'receipt', category: null, taxCodeKey: 'XX:vat.std', groupable: true, complete: false });
    expect(proposeAccountRow(combo({ builtIn: false }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
    expect(proposeAccountRow(combo({ builtIn: false, taxType: 'custom' }), CATEGORIES, [{ key: 'XX:vat.std' }], TABLE)).toBeNull();
  });

  it('propose, for the invoice mapping, the category for services and the single output code for tax type default', () => {
    const categories = [{ key: 'XX:revenue.goods' }, { key: 'XX:revenue.revenue_services' }];
    expect(proposeInvoiceRow({ taxType: 'default' }, categories, [{ key: 'XX:out' }])).toEqual({ origin: 'rule', reason: 'rule_default_services', category: 'XX:revenue.revenue_services', taxCodeKey: 'XX:out', groupable: true, complete: true });
    expect(proposeInvoiceRow({ taxType: 'default' }, categories, [{ key: 'XX:out' }, { key: 'XX:out10' }])).toMatchObject({ category: 'XX:revenue.revenue_services', taxCodeKey: null, complete: false });
    expect(proposeInvoiceRow({ taxType: 'default' }, [{ key: 'XX:revenue.goods' }], [{ key: 'XX:out' }])).toMatchObject({ category: null, taxCodeKey: 'XX:out', complete: false });
    expect(proposeInvoiceRow({ taxType: 'default' }, [{ key: 'XX:revenue.goods' }], [])).toBeNull();
    expect(proposeInvoiceRow({ taxType: 'custom' }, categories, [{ key: 'XX:out' }])).toBeNull();
  });
});

describe('the vehicles (ADR-0038, section 8)', () => {
  const knowledge = {
    categoryKeys: ['XX:ea.vehicle_costs', 'XX:ea.vehicle_costs_zero'],
    treatment: (kind: string, cost: number | null) => (kind === 'zero_emission' && cost !== null && cost > 8_000_000 ? { inputTaxDeductible: false, categoryKey: 'XX:ea.vehicle_costs', costBand: 'none' } : kind === 'zero_emission' && cost !== null && cost > 4_000_000 ? { inputTaxDeductible: true, categoryKey: 'XX:ea.vehicle_costs_zero', costBand: 'self_supply' } : kind === 'zero_emission' || kind === 'light_truck' ? { inputTaxDeductible: true, categoryKey: kind === 'zero_emission' ? 'XX:ea.vehicle_costs_zero' : 'XX:ea.vehicle_costs' } : { inputTaxDeductible: false, categoryKey: 'XX:ea.vehicle_costs' }),
  };
  const cats = [...CATEGORIES, { key: 'XX:ea.vehicle_costs_zero' }];
  const codes = [
    { key: 'XX:vat.std', rateBp: 2000, inputDeductible: true, reverseCharge: false, direction: 'input' as const },
    { key: 'XX:vat.input.non_deductible', rateBp: 2000, inputDeductible: false, reverseCharge: false, direction: 'input' as const },
    { key: 'XX:vat.input.none', rateBp: null, inputDeductible: true, reverseCharge: false, direction: 'input' as const },
  ];
  const car = (over: Partial<{ kind: 'passenger_car' | 'zero_emission' | 'light_truck' | 'motorcycle'; acquisitionCostGross: number | null; from: string; until: string | null }> = {}) => ({ kind: 'passenger_car' as const, from: '2025-01-01', until: null, ...over });
  const propose = (vehicles: ReturnType<typeof car>[], over: Partial<AccountCombination> = {}) =>
    proposeAccountRow(combo({ accountId: '8', translationCode: 'T_8', ...over }), cats, codes, TABLE, { knowledge, vehicles });

  it('proposes the non-deductible code of a passenger car when exactly one vehicle covers the dates', () => {
    expect(propose([car()])).toEqual({ origin: 'rule', reason: 'rule_vehicle_passenger_car', target: 'receipt', category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.non_deductible', groupable: true, complete: true, vehicle: 'covered' });
  });

  it('proposes the category and the deductible code of a zero-emission vehicle or a light truck', () => {
    expect(propose([car({ kind: 'zero_emission' })])).toMatchObject({ reason: 'rule_vehicle_zero_emission', category: 'XX:ea.vehicle_costs_zero', taxCodeKey: 'XX:vat.std' });
    expect(propose([car({ kind: 'light_truck' })])).toMatchObject({ reason: 'rule_vehicle_light_truck', category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.std' });
  });

  it('proposes a zero-emission car above 80 000 Euro like a passenger car, and names the self-supply band', () => {
    expect(propose([car({ kind: 'zero_emission', acquisitionCostGross: 8_000_001 })])).toMatchObject({ reason: 'rule_vehicle_zero_emission_none', category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.non_deductible', complete: true });
    expect(propose([car({ kind: 'zero_emission', acquisitionCostGross: 4_500_000 })])).toMatchObject({ reason: 'rule_vehicle_zero_emission_self_supply', category: 'XX:ea.vehicle_costs_zero', taxCodeKey: 'XX:vat.std' });
    expect(propose([car({ kind: 'zero_emission', acquisitionCostGross: 4_000_000 })])).toMatchObject({ reason: 'rule_vehicle_zero_emission', taxCodeKey: 'XX:vat.std' });
  });

  it('leaves the tax code open when no vehicle or several vehicles cover the dates, or the period only touches them', () => {
    expect(propose([])).toMatchObject({ origin: 'standard', category: 'XX:ea.vehicle_costs', taxCodeKey: null, complete: false, vehicle: 'none' });
    expect(propose([car(), car({ kind: 'zero_emission' })])).toMatchObject({ category: 'XX:ea.vehicle_costs', taxCodeKey: null, vehicle: 'several' });
    expect(propose([car({ until: '2026-01-31' })])).toMatchObject({ taxCodeKey: null, vehicle: 'none' });
    expect(propose([car({ from: '2026-01-06' })])).toMatchObject({ taxCodeKey: null, vehicle: 'none' });
    expect(propose([car({ from: '2026-01-05', until: '2026-02-05' })])).toMatchObject({ vehicle: 'covered' });
  });

  it('does not propose a code that fails the check, and keeps the code for no input tax', () => {
    expect(proposeAccountRow(combo({ accountId: '8', translationCode: 'T_8' }), cats, [codes[0] as (typeof codes)[0]], TABLE, { knowledge, vehicles: [car()] })).toMatchObject({ category: 'XX:ea.vehicle_costs', taxCodeKey: null, complete: false });
    expect(proposeAccountRow(combo({ builtIn: false, accountName: 'Kfz-Versicherung', taxType: 'custom' }), cats, codes, TABLE, { knowledge, vehicles: [] })).toMatchObject({ reason: 'rule_name_vehicle', taxCodeKey: 'XX:vat.input.none' });
  });

  it('touches no row that is not a vehicle combination, and keeps the old default without vehicle knowledge', () => {
    expect(proposeAccountRow(combo(), cats, codes, TABLE, { knowledge, vehicles: [] })).toMatchObject({ category: 'XX:ea.office', taxCodeKey: 'XX:vat.std' });
    expect(proposeAccountRow(combo({ accountId: '8', translationCode: 'T_8' }), cats, codes, TABLE)).toMatchObject({ taxCodeKey: 'XX:vat.input.non_deductible' });
  });
});

describe('the provenance of a row of a file', () => {
  it('is a decision of the person in version 1, and has its defaults in version 2', () => {
    expect(readProvenance({}, 1)).toEqual({ origin: 'person', reason: null, confirmed: true });
    expect(readProvenance({}, 2)).toEqual({ origin: 'person', reason: null, confirmed: true });
    expect(readProvenance({ origin: 'agent', reason: 'it looks like paper', confirmed: false }, 2)).toEqual({ origin: 'agent', reason: 'it looks like paper', confirmed: false });
    expect(readProvenance({ origin: 'guess' }, 2)).toBeNull();
    expect(readProvenance({ confirmed: 'yes' }, 2)).toBeNull();
    expect(readProvenance({ reason: 5 }, 2)).toBeNull();
  });
});

describe('a mapping file with proposals', () => {
  const OPTIONS: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' };
  const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, label: null, ...over });
  const country: OpenYearCountry = {
    knowledgeFrom: '2026-01-01',
    knowledgeUntil: '2026-12-31',
    taxCodes: () => [code('XX:std'), code('XX:red', { rateBp: 1000 }), code('XX:zero', { rateBp: 0 }), code('XX:out', { direction: 'output' }), code('XX:out10', { direction: 'output', rateBp: 1000 })],
    expenseCategories: () => [{ key: 'XX:office', label: 'Office' }],
    incomeCategories: () => [{ key: 'XX:sales', label: 'Sales' }],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
  const plan: ImportPlan = buildPlan(toExportData(openYearExport()), fileChecksOf(openYearExport()), OPTIONS);
  const combinations = accountCombinations(plan, country);
  const parseOptions = { until: plan.cutover, closedThroughYear: plan.closedThroughYear };
  type Row = Record<string, unknown>;
  type File = { version: number; combinations: Row[] } & Record<string, unknown>;
  const decided = (): File => {
    const file = JSON.parse(JSON.stringify(buildAccountMappingTemplate(plan, country))) as File;
    for (const row of file.combinations) {
      row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    }
    return file;
  };
  const refusal = (file: unknown): Record<string, number> => {
    try {
      parseAccountMapping(file, combinations, country, parseOptions);
    } catch (error) {
      expect(error).toBeInstanceOf(AccountMappingError);
      return Object.fromEntries((error as AccountMappingError).problems.map((problem) => [problem.code, problem.count]));
    }
    throw new Error('the mapping was not refused');
  };

  it('is read in version 2 and in version 1 (every value in it is a decision of the person)', () => {
    const file = decided();
    expect(file.version).toBe(2);
    expect(() => parseAccountMapping(file, combinations, country, parseOptions)).not.toThrow();
    const old = decided();
    old.version = 1;
    for (const row of old.combinations) for (const key of ['origin', 'reason', 'confirmed']) delete row[key];
    expect(() => parseAccountMapping(old, combinations, country, parseOptions)).not.toThrow();
    // version 1 has no provenance fields: one in it is a typo
    const typo = JSON.parse(JSON.stringify(old)) as File;
    (typo.combinations[0] as Row)['origin'] = 'standard';
    expect(refusal(typo)).toEqual({ account_mapping_unknown_field: 1 });
  });

  it('refuses a proposal that is open, counting rows only, and accepts it once it is confirmed (keeping its origin)', () => {
    const file = decided();
    Object.assign(file.combinations[0] as Row, { origin: 'standard', reason: 'standard_checked', confirmed: false });
    Object.assign(file.combinations[1] as Row, { origin: 'agent', reason: 'looks like paper', confirmed: false, taxCodeKey: null });
    expect(refusal(file)).toEqual({ account_mapping_proposal_open: 2 });
    Object.assign(file.combinations[0] as Row, { confirmed: true });
    Object.assign(file.combinations[1] as Row, { confirmed: true, taxCodeKey: 'XX:std' });
    expect(() => parseAccountMapping(file, combinations, country, parseOptions)).not.toThrow();
  });

  it('treats an unconfirmed row without a value as undecided, and a not-an-expense proposal as a proposal', () => {
    const file = decided();
    Object.assign(file.combinations[0] as Row, { confirmed: false, category: null, taxCodeKey: null });
    Object.assign(file.combinations[1] as Row, { confirmed: false, target: 'not_an_expense', category: null, taxCodeKey: null });
    expect(refusal(file)).toEqual({ account_mapping_proposal_open: 1, account_mapping_undecided: 1 });
  });

  it('refuses a provenance that is not one', () => {
    const file = decided();
    (file.combinations[0] as Row)['origin'] = 'guess';
    expect(refusal(file)).toEqual({ account_mapping_target_invalid: 1 });
  });

  it('is the same for the invoice mapping', () => {
    const builder = new ExportBuilder();
    builder.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').contact({ id: 33 });
    builder.invoice({ id: 8001, date: '2026-02-10', status: '200', number: 'RE-2026-0001', positions: [{ rate: 20, net: 10000 }] });
    builder.invoice({ id: 8002, date: '2026-03-10', status: '200', number: 'RE-2026-0002', positions: [{ rate: 10, net: 10000 }] });
    const invoicePlan = buildPlan(toExportData(builder.build()), fileChecksOf(builder.build()), OPTIONS);
    const invoiceCombos = invoiceCombinations(invoicePlan, country);
    expect(invoiceCombos).toHaveLength(2);
    const template = JSON.parse(JSON.stringify(buildInvoiceMappingTemplate(invoicePlan, country))) as File;
    expect(template.version).toBe(INVOICE_MAPPING_VERSION);
    const fill = (file: File): File => {
      for (const row of file.combinations) {
        row['category'] = 'XX:sales';
        row['taxCodeKey'] = 'XX:out';
        if (row['ratePercent'] === 10) row['taxCodeKey'] = 'XX:out10';
      }
      return file;
    };
    const parse = (file: File) => parseInvoiceMapping(file, invoiceCombos, country, parseOptions);
    const codesOf = (file: File): Record<string, number> => {
      try {
        parse(file);
      } catch (error) {
        expect(error).toBeInstanceOf(InvoiceMappingError);
        return Object.fromEntries((error as InvoiceMappingError).problems.map((problem) => [problem.code, problem.count]));
      }
      return {};
    };
    const file = fill(template);
    Object.assign(file.combinations[0] as Row, { origin: 'rule', reason: 'rule_default_services', confirmed: false });
    expect(codesOf(file)).toMatchObject({ invoice_mapping_proposal_open: 1 });
    Object.assign(file.combinations[0] as Row, { confirmed: true });
    expect(codesOf(file)).not.toHaveProperty('invoice_mapping_proposal_open');
    file.version = 1;
    for (const row of file.combinations) for (const key of ['origin', 'reason', 'confirmed']) delete row[key];
    expect(codesOf(file)).not.toHaveProperty('invoice_mapping_proposal_open');
  });
});

describe('the real standard table (ADR-0040)', () => {
  it('proposes private for the private accounts and income_tax for income tax', () => {
    const targetOf = (id: string): string | null | undefined => STANDARD_ACCOUNTS_AT.find((entry) => entry.id === id)?.target;
    expect([targetOf('76'), targetOf('37'), targetOf('2818'), targetOf('85')]).toEqual(['private', 'private', 'private', 'income_tax']);
  });
});

describe('the refund of an expense on a revenue voucher (ADR-0045)', () => {
  it('proposes what the expense side proposes for the same account, as the target expense_refund, never groupable', () => {
    expect(proposeExpenseRefund(combo({ direction: 'income' }), CATEGORIES, TAX_CODES, TABLE)).toEqual({ origin: 'rule', reason: 'rule_expense_account_refund', target: 'expense_refund', category: 'XX:ea.office', taxCodeKey: 'XX:vat.std', groupable: false, complete: true });
  });

  it('keeps a missing tax code open, and proposes nothing where the expense side proposes no receipt with a category', () => {
    expect(proposeExpenseRefund(combo({ accountId: '5', translationCode: 'T_5' }), CATEGORIES, TAX_CODES, TABLE)).toMatchObject({ target: 'expense_refund', category: 'XX:ea.office', taxCodeKey: null, complete: false });
    for (const id of ['3', '31', '32', '4', '7']) expect(proposeExpenseRefund(combo({ accountId: id, translationCode: `T_${id}` }), CATEGORIES, TAX_CODES, TABLE), id).toBeNull();
    // no category on the expense side
    expect(proposeExpenseRefund(combo({ accountId: '6', translationCode: 'T_6' }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
    expect(proposeExpenseRefund(combo({ translationCode: 'T_OTHER', taxType: 'custom' }), CATEGORIES, TAX_CODES, TABLE)).toBeNull();
  });
});
