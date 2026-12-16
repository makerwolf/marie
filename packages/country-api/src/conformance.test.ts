import { describe, expect, it } from 'vitest';
import {
  NO_INVOICING,
  runConformance,
  type ChartTemplateAccount,
  type CountryModule,
  type FormVersion,
  type SourceRef,
  type TaxCode,
} from './index.js';

const source: SourceRef = { citation: 'x', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };

const account = (key: string, extra: Partial<ChartTemplateAccount> = {}): ChartTemplateAccount => ({
  key,
  kind: 'expense',
  labels: { en: key },
  visibleInSimpleMode: true,
  ...extra,
});

function moduleWith(options: { accounts?: readonly ChartTemplateAccount[]; codes?: readonly TaxCode[]; roles?: Record<string, string>; forms?: readonly FormVersion[] }): CountryModule {
  const codes: readonly TaxCode[] = options.codes ?? [
    { key: 'XX:vat.std', direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source },
  ];
  return {
    meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2026-12-31' },
    taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
    tax: {
      codes: () => codes,
      taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
      resolve: NO_INVOICING.resolve,
      rateDate: (input) => ({ date: input.supplyDate ?? input.paymentDate, assumed: input.supplyDate === undefined, source }),
    },
    chart: { template: () => options.accounts ?? [account('XX:a')], systemAccounts: () => (options.roles ?? {}) as never },
    forms: { lineLabels: () => ({}), dueDate: () => undefined, finalize: () => ({ lines: [], problems: [], summary: [] }), exportFile: () => { throw new Error('not needed'); }, versions: () => options.forms ?? [{ formKey: 'XX:F', version: '1', validFrom: '2026-01-01', validUntil: '2026-12-31', status: 'published', source }] },
    thresholds: { monitors: () => [], evaluate: () => undefined },
    invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
    retention: { retainUntil: () => '2030-12-31' },
    conformance: { fixtures: () => [{ kind: 'retention', name: 'r', recordType: 'journal', relatesTo: '2026-01-01', expectRetainUntil: '2030-12-31', source }] },
  };
}

const problems = (module: CountryModule) => runConformance(module).map((f) => f.message);

describe('conformance of form versions', () => {
  const lines = [{ formKey: 'XX:F', formVersion: '2', lineKey: '1' }];
  it('rejects report lines that refer to a version forms.versions does not return', () => {
    expect(problems(moduleWith({ accounts: [account('XX:a', { reportLines: lines, source })] }))).toContainEqual(expect.stringContaining('version 2'));
  });
  it('rejects assumed without assumedFrom and published with it', () => {
    const base = { formKey: 'XX:F', version: '1', validFrom: '2026-01-01', validUntil: '2026-12-31', source } as const;
    expect(problems(moduleWith({ forms: [{ ...base, status: 'assumed' }] }))).toContainEqual(expect.stringContaining('no assumedFrom'));
    expect(problems(moduleWith({ forms: [{ ...base, status: 'published', assumedFrom: '0' }] }))).toContainEqual(expect.stringContaining('must not have assumedFrom'));
    expect(problems(moduleWith({ forms: [{ ...base, status: 'assumed', assumedFrom: '0' }] }))).toEqual([]);
    expect(problems(moduleWith({ forms: [{ ...base, status: 'published', validUntil: '2025-01-01' }] }))).toContainEqual(expect.stringContaining('validFrom after validUntil'));
    expect(problems(moduleWith({ forms: [{ ...base, status: 'published' }, { ...base, version: '2', status: 'published' }] }))).toContainEqual(expect.stringContaining('more than one version'));
  });
});

describe('conformance of tax-code labels', () => {
  const code = (labels?: Record<string, string>): TaxCode => ({ key: 'XX:vat.std', direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...(labels !== undefined && { labels }) });
  it('labels are optional, and when present need the module\'s first locale and only its locales', () => {
    expect(problems(moduleWith({ codes: [code()] }))).toEqual([]);
    expect(problems(moduleWith({ codes: [code({ en: '10% standard' })] }))).toEqual([]);
    expect(problems(moduleWith({ codes: [code({ en: ' ' })] }))).toContainEqual(expect.stringContaining('no label for en'));
    expect(problems(moduleWith({ codes: [code({ fr: 'dix' })] }))).toEqual(expect.arrayContaining([expect.stringContaining('no label for en'), expect.stringContaining('"fr" is not one of')]));
  });
});

describe('conformance of chart templates and tax-code lines', () => {
  it('accepts a minimal consistent module', () => {
    expect(problems(moduleWith({}))).toEqual([]);
  });

  it('rejects wrong prefixes, duplicates, missing labels and foreign locales', () => {
    expect(problems(moduleWith({ accounts: [account('YY:a')] }))).toContainEqual(expect.stringContaining('lacks the "XX:" prefix'));
    expect(problems(moduleWith({ accounts: [account('XX:a'), account('XX:a')] }))).toContainEqual(expect.stringContaining('appears twice'));
    expect(problems(moduleWith({ accounts: [account('XX:a'), account('XX:A')] }))).toContainEqual(expect.stringContaining('letter case'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { labels: {} })] }))).toContainEqual(expect.stringContaining('no label for en'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { labels: { en: 'a', fr: 'a' } })] }))).toContainEqual(expect.stringContaining('locale "fr"'));
  });

  it('rejects missing parents, cycles and parents of another kind', () => {
    expect(problems(moduleWith({ accounts: [account('XX:a', { parentKey: 'XX:zzz' })] }))).toContainEqual(expect.stringContaining('not in the template'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { parentKey: 'XX:b' }), account('XX:b', { parentKey: 'XX:a' })] }))).toContainEqual(expect.stringContaining('cycle'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { parentKey: 'XX:b' }), account('XX:b', { kind: 'income' })] }))).toContainEqual(expect.stringContaining('different kind'));
  });

  it('checks system roles against systemAccounts and hides them from simple mode', () => {
    const bank = account('XX:bank', { kind: 'asset', systemRole: 'bank', visibleInSimpleMode: false });
    expect(problems(moduleWith({ accounts: [bank], roles: { bank: 'XX:bank' } }))).toEqual([]);
    expect(problems(moduleWith({ accounts: [bank], roles: {} }))).toContainEqual(expect.stringContaining('does not list'));
    expect(problems(moduleWith({ accounts: [bank], roles: { cash: 'XX:bank' } }))).toContainEqual(expect.stringContaining('does not carry that role'));
    expect(problems(moduleWith({ accounts: [{ ...bank, visibleInSimpleMode: true }], roles: { bank: 'XX:bank' } }))).toContainEqual(expect.stringContaining('hidden'));
  });

  it('requires sources for report lines and deductibility, and a valid cap', () => {
    const lines = [{ formKey: 'XX:F', formVersion: '1', lineKey: '1' }];
    expect(problems(moduleWith({ accounts: [account('XX:a', { reportLines: lines })] }))).toContainEqual(expect.stringContaining('without source'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { reportLines: lines, source })] }))).toEqual([]);
    expect(problems(moduleWith({ accounts: [account('XX:a', { reportLines: [{ formKey: 'YY:F', formVersion: '1', lineKey: '1' }], source })] }))).toContainEqual(expect.stringContaining('malformed'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { deductibleBasisPoints: 5000 })] }))).toContainEqual(expect.stringContaining('without deductibilitySource'));
    expect(problems(moduleWith({ accounts: [account('XX:a', { deductibleBasisPoints: 12_000, deductibilitySource: source })] }))).toContainEqual(expect.stringContaining('0 to 10000'));
  });

  it('checks default tax codes against the offered codes and their direction', () => {
    expect(problems(moduleWith({ accounts: [account('XX:a', { defaultTaxCode: 'XX:vat.nope' })] }))).toContainEqual(expect.stringContaining('not offered'));
    const inputOnly: TaxCode = { key: 'XX:vat.in', direction: 'input', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source };
    expect(problems(moduleWith({ codes: [inputOnly], accounts: [account('XX:a', { kind: 'income', defaultTaxCode: 'XX:vat.in' })] }))).toContainEqual(expect.stringContaining('input-only'));
  });

  it('checks the form lines of tax codes: sides, deductibility and source', () => {
    const base: TaxCode = { key: 'XX:vat.rc', direction: 'both', category: 'reverse_charge', rate: 1000, validFrom: '2026-01-01', source };
    const rcLines = [
      { formKey: 'XX:F', formVersion: '1', lineKey: '1', side: 'output', amount: 'tax' },
      { formKey: 'XX:F', formVersion: '1', lineKey: '2', side: 'input', amount: 'tax' },
    ] as const;
    expect(problems(moduleWith({ codes: [{ ...base, reportLines: rcLines, reportLinesSource: source }] }))).toEqual([]);
    expect(problems(moduleWith({ codes: [{ ...base, reportLines: rcLines }] }))).toContainEqual(expect.stringContaining('no reportLinesSource'));
    expect(problems(moduleWith({ codes: [{ ...base, inputDeductible: false, reportLines: rcLines, reportLinesSource: source }] }))).toContainEqual(expect.stringContaining('not input-deductible'));
    expect(problems(moduleWith({ codes: [{ ...base, direction: 'output', reportLines: rcLines, reportLinesSource: source }] }))).toContainEqual(expect.stringContaining('output-only but feeds an input'));
    expect(problems(moduleWith({ codes: [{ ...base, direction: 'output', inputDeductible: true }] }))).toContainEqual(expect.stringContaining('output-only and cannot say'));
  });

  it('runs the chart and tax-code fixtures', () => {
    const lines = [{ formKey: 'XX:F', formVersion: '1', lineKey: '1' }];
    const m = moduleWith({ accounts: [account('XX:a', { reportLines: lines, source, deductibleBasisPoints: 5000, deductibilitySource: source }), account('XX:b')] });
    const withFixtures = (fixtures: CountryModule['conformance']['fixtures'] extends () => infer F ? F : never): CountryModule => ({ ...m, conformance: { fixtures: () => fixtures } });
    const ok = withFixtures([
      { kind: 'chart_account_line', name: 'l', schemeKey: 'XX:standard', on: '2026-03-01', accountKey: 'XX:a', expectLines: lines, source },
      { kind: 'chart_account_deductible', name: 'd', schemeKey: 'XX:standard', on: '2026-03-01', accountKey: 'XX:a', expectBasisPoints: 5000, source },
      { kind: 'chart_account_deductible', name: 'd2', schemeKey: 'XX:standard', on: '2026-03-01', accountKey: 'XX:b', expectBasisPoints: null, source },
      { kind: 'tax_code_lines', name: 't', on: '2026-03-01', taxCodeKey: 'XX:vat.std', expectLines: [], expectInputDeductible: true, source },
    ]);
    expect(problems(ok)).toEqual([]);
    const bad = withFixtures([
      { kind: 'chart_account_line', name: 'l', schemeKey: 'XX:standard', on: '2026-03-01', accountKey: 'XX:a', expectLines: [], source },
      { kind: 'chart_account_deductible', name: 'd', schemeKey: 'XX:standard', on: '2026-03-01', accountKey: 'XX:a', expectBasisPoints: null, source },
      { kind: 'tax_code_lines', name: 't', on: '2026-03-01', taxCodeKey: 'XX:vat.std', expectLines: [], expectInputDeductible: false, source },
      { kind: 'chart_report_coverage', name: 'c', schemeKey: 'XX:standard', on: '2026-03-01', kinds: ['expense'], formKey: 'XX:F', source },
    ]);
    expect(problems(bad)).toEqual([
      'expected lines [], got [XX:F@1/1]',
      'expected null, got 5000',
      'expected inputDeductible false',
      'XX:b has 0 lines of XX:F, expected exactly 1',
    ]);
  });

  it('runs rate_date fixtures: date, assumed flag and the rate on the resulting date', () => {
    const input = { paymentDate: '2026-07-05', supplyDate: '2026-06-30' };
    const m = moduleWith({});
    const withFixtures = (fixtures: ReturnType<CountryModule['conformance']['fixtures']>): CountryModule => ({ ...m, conformance: { fixtures: () => fixtures } });
    const good = withFixtures([
      { kind: 'rate_date', name: 'supply wins', input, expectDate: '2026-06-30', expectAssumed: false, taxCodeKey: 'XX:vat.std', expectRate: 1000, source },
      { kind: 'rate_date', name: 'fallback', input: { paymentDate: '2026-07-05' }, expectDate: '2026-07-05', expectAssumed: true, source },
    ]);
    expect(problems(good)).toEqual([]);
    const bad = withFixtures([
      { kind: 'rate_date', name: 'r1', input, expectDate: '2026-07-05', expectAssumed: false, source },
      { kind: 'rate_date', name: 'r2', input, expectDate: '2026-06-30', expectAssumed: false, taxCodeKey: 'XX:vat.std', expectRate: null, source },
    ]);
    expect(problems(bad)).toEqual([
      'expected 2026-07-05 (assumed false), got 2026-06-30 (assumed false)',
      'expected rate null for XX:vat.std, got 1000',
    ]);
  });

  it('checks dated AssetRules bounds and chart template category integrity', async () => {
    const base = moduleWith({
      accounts: [
        account('XX:low'),
        account('XX:dep'),
        account('XX:disp'),
        account('XX:proc'),
      ],
    });
    const assetRules = {
      lowValueLimit: 100_000,
      lowValueSource: source,
      lowValueCategoryKey: 'XX:low',
      neverAssetCategoryKeys: ['XX:dep'],
      depreciationCategoryKey: 'XX:dep',
      bookValueDisposedCategoryKey: 'XX:disp',
      saleProceedsCategoryKey: 'XX:proc',
      classes: [{ key: 'XX:other', labels: { en: 'Other' }, proposedLifeYears: 5 }],
      halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, source },
      suggestCapitalise: () => ({ suggestion: 'choice' as const, limit: 100_000, basis: 'net' as const }),
    };
    const good: CountryModule = {
      ...base,
      assets: {
        rules: (on) => {
          if (on < '2026-01-01' || on > '2026-12-31') {
            throw Object.assign(new Error('outside'), { name: 'OutsideKnowledgeError' });
          }
          return assetRules;
        },
      },
    };
    // Real OutsideKnowledgeError required, not plain Error
    expect(problems(good)).toContainEqual(expect.stringContaining('OutsideKnowledgeError'));

    const { OutsideKnowledgeError } = await import('./index.js');
    const valid: CountryModule = {
      ...base,
      assets: {
        rules: (on) => {
          if (on < '2026-01-01' || on > '2026-12-31') throw new OutsideKnowledgeError('XX', on, '2026-01-01', '2026-12-31');
          return assetRules;
        },
      },
    };
    expect(problems(valid)).toEqual([]);

    const missingCategory: CountryModule = {
      ...valid,
      chart: { template: () => [account('XX:low')], systemAccounts: () => ({}) as never },
    };
    expect(problems(missingCategory)).toContainEqual(expect.stringContaining('missing from chart template'));

    const withRules = (change: Partial<typeof assetRules>): CountryModule => ({ ...valid, assets: { rules: (on) => ({ ...valid.assets!.rules(on), ...change }) } });
    expect(problems(withRules({ neverAssetCategoryKeys: ['XX:low'] }))).toContainEqual(expect.stringContaining('must not contain the low-value category'));
    expect(problems(withRules({ neverAssetCategoryKeys: ['YY:rent'] }))).toContainEqual(expect.stringContaining('lacks the'));
    expect(problems(withRules({ neverAssetCategoryKeys: ['XX:rent'] }))).toContainEqual(expect.stringContaining('never-asset category "XX:rent" is missing'));
  });
});
