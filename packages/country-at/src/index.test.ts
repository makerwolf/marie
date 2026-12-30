import { OutsideKnowledgeError, runConformance } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from './index.js';
import { VEHICLE_CATEGORY_KEYS, VEHICLE_DEDUCTION_LIMIT, VEHICLE_FULL_DEDUCTION_LIMIT, vehicleTreatment } from './vehicles.js';
import { isKz, lineOf } from './uva/index.js';

describe('vehicle knowledge', () => {
  it('names a source for every kind and keeps its categories in the chart', () => {
    const keys = new Set(austria.chart.template('AT:standard', '2026-12-01').map((account) => account.key));
    for (const kind of ['passenger_car', 'zero_emission', 'light_truck', 'motorcycle'] as const) {
      const treatment = vehicleTreatment(kind);
      expect(treatment.source.url, kind).toMatch(/^https:\/\/www\.ris\.bka\.gv\.at\//);
      expect(keys.has(treatment.categoryKey), kind).toBe(true);
      expect(VEHICLE_CATEGORY_KEYS).toContain(treatment.categoryKey);
    }
    expect(vehicleTreatment('passenger_car').inputTaxDeductible).toBe(false);
    expect(vehicleTreatment('motorcycle').inputTaxDeductible).toBe(false);
    expect(vehicleTreatment('zero_emission').inputTaxDeductible).toBe(true);
    expect(vehicleTreatment('light_truck').inputTaxDeductible).toBe(true);
  });
});

describe('vehicle cost limits of a zero-emission vehicle (UStR Rz 1985)', () => {
  it('names the limits in cents with a source', () => {
    expect(VEHICLE_FULL_DEDUCTION_LIMIT).toBe(4_000_000);
    expect(VEHICLE_DEDUCTION_LIMIT).toBe(8_000_000);
    expect(vehicleTreatment('zero_emission', 4_500_000).source).toMatchObject({ url: 'https://findok.bmf.gv.at', checkedOn: '2026-12-17', reviewedByTaxAdvisor: false });
  });

  it('is deductible without a statement, and says the limits could not be checked', () => {
    expect(vehicleTreatment('zero_emission')).toMatchObject({ inputTaxDeductible: true, costBand: 'not_stated', selfSupplyExcess: null, categoryKey: 'AT:ea.vehicle_costs_zero_emission' });
    expect(vehicleTreatment('zero_emission', null).uncertain).toMatch(/not stated/u);
  });

  it('gives full deduction up to and including 40 000,00', () => {
    for (const cost of [1, 3_999_999, 4_000_000]) expect(vehicleTreatment('zero_emission', cost)).toMatchObject({ inputTaxDeductible: true, costBand: 'full', selfSupplyExcess: null, uncertain: null, categoryKey: 'AT:ea.vehicle_costs_zero_emission' });
  });

  it('keeps the deduction and names the self-supply above 40 000,00 up to and including 80 000,00', () => {
    expect(vehicleTreatment('zero_emission', 4_000_001)).toMatchObject({ inputTaxDeductible: true, costBand: 'self_supply', selfSupplyExcess: 1 });
    expect(vehicleTreatment('zero_emission', 4_500_000)).toMatchObject({ costBand: 'self_supply', selfSupplyExcess: 500_000, categoryKey: 'AT:ea.vehicle_costs_zero_emission' });
    expect(vehicleTreatment('zero_emission', 8_000_000)).toMatchObject({ inputTaxDeductible: true, costBand: 'self_supply', selfSupplyExcess: 4_000_000 });
  });

  it('gives no deduction above 80 000,00, in the category of the non-deductible costs', () => {
    expect(vehicleTreatment('zero_emission', 8_000_001)).toMatchObject({ inputTaxDeductible: false, costBand: 'none', categoryKey: 'AT:ea.vehicle_costs', selfSupplyExcess: null });
  });

  it('changes nothing for the other kinds', () => {
    for (const kind of ['passenger_car', 'motorcycle', 'light_truck'] as const) {
      expect(vehicleTreatment(kind, 9_000_000)).toEqual(vehicleTreatment(kind));
      expect(vehicleTreatment(kind, 9_000_000).costBand).toBeNull();
    }
  });
});

describe('country module AT', () => {
  it('passes the conformance suite', () => {
    expect(runConformance(austria)).toEqual([]);
  });

  it('names every tax code in German and English', () => {
    for (const code of austria.tax.codes('2026-12-01')) {
      expect(code.labels?.['de-AT'], code.key).toBeTruthy();
      expect(code.labels?.['en'], code.key).toBeTruthy();
    }
  });

  it('has a code for money received without a supply, for income receipts only (ADR-0045)', () => {
    const code = austria.tax.codes('2026-12-01').find((candidate) => candidate.key === 'AT:vat.out_of_scope.no_supply');
    expect(code).toMatchObject({ direction: 'output', category: 'outside_scope', rate: 0, forInvoices: false });
    expect(code?.reportLines ?? []).toEqual([]);
    expect(code?.en16931Category).toBeUndefined();
    expect(code?.source.citation).toContain('§ 1 Abs 1 Z 1 UStG');
  });

  it.each([
    ['', 2000, '072'],
    ['_10', 1000, '073'],
    ['_13', 1300, '008'],
    ['_4_9', 490, '125'],
    ['_19', 1900, '088'],
  ])('has an acquisition code%s with and without deduction (ADR-0070)', (suffix, rate, line) => {
    const codes = austria.tax.codes('2026-12-01');
    const linesOf = (key: string) => codes.find((code) => code.key === key)?.reportLines?.filter((entry) => entry.formVersion === '2026').map((entry) => entry.lineKey);
    const key = `AT:vat.intra_community_acquisition${suffix}`;
    expect(codes.find((code) => code.key === key)).toMatchObject({ category: 'intra_community', rate, inputDeductible: true });
    expect(codes.find((code) => code.key === `${key}_non_deductible`)).toMatchObject({ category: 'intra_community', rate, inputDeductible: false });
    expect(linesOf(key)).toEqual(['070', line, '065']);
    expect(linesOf(`${key}_non_deductible`)).toEqual(['070', line]);
    expect(codes.find((code) => code.key === key)?.labels?.['de-AT']).toContain(`${String(rate / 100).replace('.', ',')} %`);
  });

  it('offers the 4.9 % acquisition codes only from 2026-07-01', () => {
    const keys = (on: string) => austria.tax.codes(on).map((code) => code.key).filter((key) => key.includes('_4_9'));
    expect(keys('2026-06-30')).toEqual([]);
    expect(keys('2026-07-01')).toEqual(expect.arrayContaining(['AT:vat.intra_community_acquisition_4_9', 'AT:vat.intra_community_acquisition_4_9_non_deductible']));
  });

  it('owes the tax of a service from abroad without deducting it', () => {
    const code = austria.tax.codes('2026-12-01').find((candidate) => candidate.key === 'AT:vat.reverse_charge.foreign_service_non_deductible');
    expect(code).toMatchObject({ category: 'reverse_charge', rate: 2000, inputDeductible: false });
    expect(code?.reportLines?.filter((entry) => entry.formVersion === '2026').map((entry) => entry.lineKey)).toEqual(['057']);
  });

  it('refuses dates outside its verified range', () => {
    expect(() => austria.tax.codes('2024-12-31')).toThrow(OutsideKnowledgeError);
    expect(() => austria.tax.codes('2028-01-01')).toThrow(OutsideKnowledgeError);
  });

  it('answers for 2025 with E 1a 2025 and no U 30', () => {
    expect(austria.forms.versions('2025-06-15').map((v) => `${v.formKey}@${v.version}`)).toEqual(['AT:E1a@2025']);
    for (const code of austria.tax.codes('2025-06-15')) expect(code.reportLines ?? [], code.key).toEqual([]);
    for (const account of austria.chart.template('AT:standard', '2025-06-15')) {
      for (const line of account.reportLines ?? []) expect(line.formVersion).toBe('2025');
    }
    expect(() =>
      austria.forms.finalize({ formKey: 'AT:U30', formVersion: '2026', period: { kind: 'month', year: 2025, month: 6 }, amounts: [] }),
    ).toThrow(/before 2026-01-01/);
  });

  it('marks every rule as not yet reviewed by a tax advisor', () => {
    const sources = [
      ...austria.taxProfile.schemes().map((s) => s.source),
      ...austria.tax.codes('2026-12-01').map((c) => c.source),
    ];
    expect(sources.every((s) => s.reviewedByTaxAdvisor === false)).toBe(true);
  });

  it('offers the four threshold monitors for both schemes', () => {
    const keys = ['AT:small_business_turnover', 'AT:vat_return_period', 'AT:cash_register', 'AT:bookkeeping'];
    expect(austria.thresholds.monitors('AT:small_business').map((m) => m.key)).toEqual(keys);
    expect(austria.thresholds.monitors('AT:standard').map((m) => m.key)).toEqual(keys);
    expect(austria.thresholds.monitors('AT:other')).toHaveLength(0);
    for (const monitor of austria.thresholds.monitors('AT:standard')) {
      expect(monitor.labels['de-AT']).toBeTruthy();
      expect(monitor.labels.en).toBeTruthy();
      expect(monitor.sources.length).toBeGreaterThan(0);
    }
  });
});

describe('country module AT: chart template and form lines', () => {
  const on = '2026-03-15';
  const schemes = ['AT:standard', 'AT:small_business'] as const;

  it.each(schemes)('gives every income and expense category of %s exactly one E 1a line and a source', (scheme) => {
    const accounts = austria.chart.template(scheme, on);
    const categories = accounts.filter((a) => a.kind === 'income' || a.kind === 'expense');
    expect(categories.length).toBeGreaterThanOrEqual(25);
    expect(categories.length).toBeLessThanOrEqual(40);
    for (const account of categories) {
      expect(account.reportLines?.filter((l) => l.formKey === 'AT:E1a'), account.key).toHaveLength(1);
      expect(account.source?.url, account.key).toMatch(/^https:\/\//);
      expect(account.visibleInSimpleMode).toBe(true);
      expect(account.labels['de-AT']).toBeTruthy();
    }
    expect(accounts.filter((a) => a.systemRole !== undefined).every((a) => !a.visibleInSimpleMode)).toBe(true);
  });

  it('only uses E 1a lines of the 2025 guide for cash-basis taxpayers', () => {
    const known = new Set(['9040', '9050', '9060', '9090', '9100', '9110', '9120', '9130', '9150', '9160', '9170', '9180', '9190', '9200', '9210', '9220', '9225', '9230', '9275']);
    for (const account of austria.chart.template('AT:standard', on)) {
      for (const line of account.reportLines ?? []) expect(known.has(line.lineKey), account.key).toBe(true);
    }
  });

  it('differs between the profiles only in tax codes and the input-tax account', () => {
    const standard = austria.chart.template('AT:standard', on);
    const small = austria.chart.template('AT:small_business', on);
    expect(standard.length - small.length).toBe(1);
    expect(small.some((a) => a.systemRole === 'vat_input')).toBe(false);
    expect(small.some((a) => a.systemRole === 'vat_payable')).toBe(true);
    expect(small.filter((a) => a.kind === 'expense').every((a) => a.defaultTaxCode === undefined)).toBe(true);
    expect(small.find((a) => a.key === 'AT:ea.revenue_services')?.defaultTaxCode).toBe('AT:vat.exempt.small_business');
    expect(standard.find((a) => a.key === 'AT:ea.revenue_services')?.defaultTaxCode).toBe('AT:vat.standard');
    expect(standard.find((a) => a.key === 'AT:ea.vehicle_costs')?.defaultTaxCode).toBe('AT:vat.input.non_deductible');
    expect(standard.find((a) => a.key === 'AT:ea.vehicle_costs_zero_emission')?.defaultTaxCode).toBe('AT:vat.standard');
  });

  it('carries plain-language examples in German for the categories a person chooses', () => {
    const standard = austria.chart.template('AT:standard', on);
    expect(standard.find((a) => a.key === 'AT:ea.office_supplies')?.examples).toEqual({ 'de-AT': 'z. B. Papier, Stifte, Druckerpatronen, Ordner' });
    expect(standard.find((a) => a.key === 'AT:ea.revenue_services')?.examples?.['de-AT']).toContain('Rechnungen');
    // every example text is written in the module's first locale and is not empty
    for (const account of standard) if (account.examples !== undefined) expect(account.examples['de-AT']?.trim()).not.toBe('');
  });

  it('maps every system role to a template account and refuses unknown schemes and dates', () => {
    expect(austria.chart.systemAccounts('AT:standard')).toEqual({
      bank: 'AT:sys.bank',
      cash: 'AT:sys.cash',
      vat_payable: 'AT:sys.vat_payable',
      vat_input: 'AT:sys.vat_input',
      private: 'AT:sys.private',
      suspense: 'AT:sys.suspense',
      opening_balance: 'AT:sys.opening_balance',
      fixed_assets: 'AT:sys.fixed_assets',
      owed_tax: 'AT:sys.owed_tax',
    });
    expect(() => austria.chart.template('AT:flat_rate', on)).toThrow(RangeError);
    expect(() => austria.chart.systemAccounts('AT:flat_rate')).toThrow(RangeError);
    expect(() => austria.chart.template('AT:standard', '2028-01-01')).toThrow(OutsideKnowledgeError);
  });

  it('caps business meals at half and marks the cap with its law source', () => {
    const meals = austria.chart.template('AT:standard', on).find((a) => a.key === 'AT:ea.hospitality');
    expect(meals?.deductibleBasisPoints).toBe(5000);
    expect(meals?.deductibilitySource?.citation).toBe('§ 20 Abs 1 Z 3 EStG');
  });

  it('expresses reverse charge as one code with both sides', () => {
    const code = austria.tax.codes(on).find((c) => c.key === 'AT:vat.reverse_charge.foreign_service');
    expect(code?.direction).toBe('both');
    expect(code?.reportLines?.map((l) => `${l.side}:${l.lineKey}:${l.amount}`).sort()).toEqual(['input:066:tax', 'output:057:tax']);
  });

  it('only references U 30 lines that exist in the verified line table', () => {
    for (const code of austria.tax.codes('2026-12-01')) {
      for (const line of code.reportLines ?? []) {
        expect(line.formKey).toBe('AT:U30');
        expect(isKz(line.lineKey), `${code.key} ${line.lineKey}`).toBe(true);
        // a line fed with a tax amount must be a tax line, one fed with a base a base line
        const kind = lineOf(line.lineKey).kind;
        expect(line.amount === 'tax' ? ['tax', 'input_tax'] : ['base']).toContain(kind);
      }
    }
  });

  it('keeps every tax code with form lines on a source and flags none as reviewed', () => {
    for (const code of austria.tax.codes('2026-12-01')) {
      if ((code.reportLines ?? []).length > 0) expect(code.reportLinesSource?.url).toMatch(/^https:\/\//);
      expect(code.source.reviewedByTaxAdvisor).toBe(false);
    }
  });

  describe('asset rules (ADR-0028)', () => {
    const rules = austria.assets?.rules('2026-06-01');

    it('refuses dates outside Austria knowledge range (ADR-0017)', () => {
      expect(() => austria.assets?.rules('2024-12-31')).toThrow(OutsideKnowledgeError);
      expect(() => austria.assets?.rules('2028-01-01')).toThrow(OutsideKnowledgeError);
    });

    it('has the low-value limit of § 13 EStG and the low-value category of the chart', () => {
      expect(rules?.lowValueLimit).toBe(100_000);
      expect(rules?.lowValueSource.citation).toContain('§ 13 EStG');
      expect(austria.chart.template('AT:standard', '2026-03-15').some((account) => account.key === rules?.lowValueCategoryKey)).toBe(true);
    });

    it('suggests capitalising above the limit and a choice up to it, net or gross by the input tax', () => {
      expect(rules?.suggestCapitalise(100_000, true)).toEqual({ suggestion: 'choice', limit: 100_000, basis: 'net' });
      expect(rules?.suggestCapitalise(100_001, true)).toEqual({ suggestion: 'capitalise', limit: 100_000, basis: 'net' });
      expect(rules?.suggestCapitalise(100_000, false)).toEqual({ suggestion: 'choice', limit: 100_000, basis: 'gross' });
      expect(rules?.suggestCapitalise(120_000, false).suggestion).toBe('capitalise');
    });

    it('proposes lives per class, with a statutory minimum for the passenger car only', () => {
      const lives = Object.fromEntries((rules?.classes ?? []).map((assetClass) => [assetClass.key, [assetClass.proposedLifeYears, assetClass.minLifeYears ?? null]]));
      expect(lives).toEqual({
        'AT:asset.computer': [3, null],
        'AT:asset.camera': [5, null],
        'AT:asset.furniture': [10, null],
        'AT:asset.passenger_car': [8, 8],
        'AT:asset.other': [5, null],
      });
      expect(rules?.classes.find((assetClass) => assetClass.key === 'AT:asset.passenger_car')?.source?.citation).toBe('§ 8 Abs 6 Z 1 EStG');
    });

    it('lets a person put an asset into service on 30 June and still get the full first year', () => {
      expect(rules?.halfYear).toMatchObject({ fullYearUpToMonth: 6, fullYearUpToDay: 30 });
    });
  });
});

describe('a service of a supplier outside the EU (ADR-0057)', () => {
  it('names the reverse-charge code at the standard rate', () => {
    const proposal = austria.chart.serviceFromThirdCountry;
    expect(austria.tax.codes('2026-12-20').find((code) => code.key === proposal?.taxCodeKey)).toMatchObject({ category: 'reverse_charge', rate: 2000 });
  });
});

describe('a parking ticket that shows no tax (ADR-0057)', () => {
  it('names an expense category of the template and a code without input tax', () => {
    const proposal = austria.chart.parkingWithoutTax;
    for (const scheme of ['AT:standard', 'AT:small_business']) {
      expect(austria.chart.template(scheme, '2026-06-01').find((account) => account.key === proposal?.categoryKey)?.kind).toBe('expense');
    }
    expect(austria.tax.codes('2026-06-01').find((code) => code.key === proposal?.taxCodeKey)).toMatchObject({ direction: 'input', rate: 0 });
  });
});
