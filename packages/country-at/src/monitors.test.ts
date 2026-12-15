import type { MonitorCashRow, MonitorEvaluation, MonitorInput, MonitorTurnoverRow } from '@marie/country-api';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MONITOR_VOCABULARY } from './monitors.js';
import { austria } from './index.js';

const STD = 'AT:vat.standard';
const SB = 'AT:vat.exempt.small_business';
const EU = 'AT:vat.out_of_scope.eu_b2b_service';
const NO_SUPPLY = 'AT:vat.out_of_scope.no_supply';
const NOT_COUNTED = 'AT:vat.exempt.no_deduction_not_counted';
const e = (euro: number): number => euro * 100;

const row = (year: number, month: number, amount: number, extra: Partial<MonitorTurnoverRow> = {}): MonitorTurnoverRow => ({
  year,
  month,
  taxCode: STD,
  categoryKey: 'AT:ea.revenue_services',
  net: amount,
  gross: amount,
  basis: 'supply',
  ...extra,
});

function input(patch: Partial<MonitorInput> & { turnover?: readonly MonitorTurnoverRow[]; cash?: readonly MonitorCashRow[] } = {}): MonitorInput {
  return {
    on: '2026-12-12',
    currency: 'EUR',
    schemeKey: 'AT:small_business',
    vatFilingFrequency: 'none',
    taxProfileYears: [2024, 2025, 2026],
    turnover: [],
    cash: [],
    foreignCurrencyDocuments: 0,
    ...patch,
  };
}

const evaluate = (key: string, value: MonitorInput): MonitorEvaluation => {
  const result = austria.thresholds.evaluate(key, value);
  if (result === undefined) throw new Error('no evaluation');
  return result;
};
const factOf = (result: MonitorEvaluation, key: string) => result.facts.find((f) => f.key === key)?.value;

describe('AT:small_business_turnover', () => {
  const key = 'AT:small_business_turnover';
  const sb = (patch: Partial<MonitorInput>) => input({ schemeKey: 'AT:small_business', ...patch });

  it.each([
    [e(0), 'ok'],
    [e(43_999), 'ok'],
    [e(44_000), 'near'],
    [e(55_000), 'near'],
    [e(55_000) + 1, 'tolerance'],
    [e(60_500), 'tolerance'],
    [e(60_500) + 1, 'exceeded'],
  ])('the current year %i is %s (exactly at a limit is not above it)', (amount, state) => {
    const result = evaluate(key, sb({ turnover: [row(2026, 3, amount, { taxCode: SB })] }));
    expect(result.state).toBe(state);
    expect(result.limit).toBe(e(55_000));
    expect(result.amount).toBe(amount);
    expect(result.distance).toBe(e(55_000) - amount);
  });

  it('names the consequence of the tolerance and of crossing it', () => {
    const tolerance = evaluate(key, sb({ turnover: [row(2026, 2, e(30_000)), row(2026, 7, e(27_000))] }));
    expect(tolerance.state).toBe('tolerance');
    expect(tolerance.consequence).toEqual({ key: 'AT:small_business.taxable_next_year', from: '2027-01-01' });
    expect(factOf(tolerance, 'limit_crossed_in_month')).toBe('2026-07');
    const exceeded = evaluate(key, sb({ turnover: [row(2026, 2, e(30_000)), row(2026, 9, e(31_000))] }));
    expect(exceeded.state).toBe('exceeded');
    expect(exceeded.consequence).toEqual({ key: 'AT:small_business.taxable_from_crossing_supply' });
    expect(factOf(exceeded, 'tolerance_crossed_in_month')).toBe('2026-09');
  });

  it('a previous year above 55 000 is exceeded, also inside the tolerance of that year', () => {
    const result = evaluate(key, sb({ turnover: [row(2025, 5, e(55_500))] }));
    expect(result.state).toBe('exceeded');
    expect(result.messageKey).toBe('AT:small_business.previous_year_exceeded');
    expect(result.consequence).toEqual({ key: 'AT:small_business.taxable_from_year_start', from: '2026-01-01' });
    expect(factOf(result, 'previous_year_above_limit')).toBe(true);
    // exactly 55 000 in the previous year is not above it
    expect(evaluate(key, sb({ turnover: [row(2025, 5, e(55_000))] })).state).toBe('ok');
  });

  it('counts the tax codes by § 6 Abs 1 Z 27: services abroad, grants and the exempt supplies Z 27 leaves out do not count; a payment row counts and is flagged', () => {
    const result = evaluate(
      key,
      sb({ turnover: [row(2026, 1, e(50_000), { taxCode: EU }), row(2026, 1, e(50_000), { taxCode: NO_SUPPLY }), row(2026, 1, e(50_000), { taxCode: NOT_COUNTED }), row(2026, 2, e(10_000), { taxCode: SB })] }),
    );
    expect(result.amount).toBe(e(10_000));
    expect(result.state).toBe('ok');
    expect(result.unknowns).toEqual(['other_activities_of_the_person']);
    const payment = evaluate(key, sb({ turnover: [row(2026, 1, e(1_000), { taxCode: null, categoryKey: null, basis: 'payment' }), row(2026, 2, e(2_000), { categoryKey: 'AT:ea.asset_sale_proceeds' })], foreignCurrencyDocuments: 2 }));
    expect(payment.amount).toBe(e(3_000));
    expect(payment.unknowns).toEqual(['payment_basis_rows', 'auxiliary_transactions_counted', 'foreign_currency_documents', 'other_activities_of_the_person']);
  });

  it('is only information for the standard scheme: would last year have allowed the scheme', () => {
    const allowed = evaluate(key, input({ schemeKey: 'AT:standard', turnover: [row(2025, 4, e(55_000))] }));
    expect(allowed).toMatchObject({ state: 'info', amount: e(55_000), messageKey: 'AT:small_business.info_would_allow' });
    expect(factOf(allowed, 'previous_year_within_limit')).toBe(true);
    expect(factOf(allowed, 'waiver_binding_years')).toBe(5);
    const not = evaluate(key, input({ schemeKey: 'AT:standard', turnover: [row(2025, 4, e(55_001))] }));
    expect(not.messageKey).toBe('AT:small_business.info_would_not_allow');
    expect(factOf(not, 'previous_year_within_limit')).toBe(false);
  });

  it('says nothing outside the module range and refuses an unknown monitor', () => {
    expect(austria.thresholds.evaluate(key, sb({ on: '2024-12-31' }))).toBeUndefined();
    expect(austria.thresholds.evaluate(key, sb({ on: '2028-01-01' }))).toBeUndefined();
    expect(austria.thresholds.evaluate(key, sb({ on: '2025-01-01' }))).toBeDefined();
    expect(austria.thresholds.evaluate(key, sb({ on: '2027-12-31' }))).toBeDefined();
    expect(() => austria.thresholds.evaluate('AT:nope', sb({}))).toThrow(RangeError);
    expect(() => austria.thresholds.evaluate(key, sb({ turnover: [row(2026, 1, 100.5)] }))).toThrow(RangeError);
  });
});

describe('AT:vat_return_period', () => {
  const key = 'AT:vat_return_period';
  const std = (patch: Partial<MonitorInput>) => input({ schemeKey: 'AT:standard', vatFilingFrequency: 'quarterly', ...patch });

  it('quarterly up to 100 000 net: ok; above it a quarterly filer must file monthly', () => {
    const ok = evaluate(key, std({ turnover: [row(2025, 1, e(100_000))] }));
    expect(ok).toMatchObject({ state: 'ok', limit: e(100_000), amount: e(100_000) });
    expect(factOf(ok, 'required_frequency')).toBe('quarterly');
    const must = evaluate(key, std({ turnover: [row(2025, 1, e(100_000) + 1)] }));
    expect(must).toMatchObject({ state: 'exceeded', messageKey: 'AT:vat_return_period.must_file_monthly' });
    expect(must.consequence).toEqual({ key: 'AT:vat_return_period.file_monthly', from: '2026-01-01' });
  });

  it('a monthly filer that could file by quarter gets information; a monthly filer above the limit is ok', () => {
    const could = evaluate(key, std({ vatFilingFrequency: 'monthly', turnover: [row(2025, 1, e(20_000))] }));
    expect(could).toMatchObject({ state: 'info', messageKey: 'AT:vat_return_period.could_file_quarterly' });
    expect(evaluate(key, std({ vatFilingFrequency: 'monthly', turnover: [row(2025, 1, e(120_000))] })).state).toBe('ok');
  });

  it('uses the net turnover and leaves out what is outside the scope', () => {
    const result = evaluate(key, std({ turnover: [row(2025, 1, e(90_000), { net: e(75_000) }), row(2025, 2, e(80_000), { taxCode: EU })] }));
    expect(result.amount).toBe(e(75_000));
  });

  it('no return has to be filed up to 55 000 of the previous year (the fact)', () => {
    expect(factOf(evaluate(key, std({ turnover: [row(2025, 1, e(55_000))] })), 'no_return_needed')).toBe(true);
    expect(factOf(evaluate(key, std({ turnover: [row(2025, 1, e(55_000) + 1)] })), 'no_return_needed')).toBe(false);
  });

  it('first year without a previous year: information with the unknown', () => {
    const result = evaluate(key, std({ taxProfileYears: [2026] }));
    expect(result).toMatchObject({ state: 'info', messageKey: 'AT:vat_return_period.first_year' });
    expect(result.unknowns).toEqual(['first_year']);
  });

  it('is information for the small-business scheme: returns only when tax is owed', () => {
    const result = evaluate(key, input({ schemeKey: 'AT:small_business', turnover: [row(2025, 1, e(120_000))] }));
    expect(result.state).toBe('info');
    expect(factOf(result, 'returns_only_when_tax_owed')).toBe(true);
  });

  it('a standard profile without a filing frequency is information', () => {
    expect(evaluate(key, std({ vatFilingFrequency: 'none' })).state).toBe('info');
  });
});

describe('AT:cash_register', () => {
  const key = 'AT:cash_register';
  const month = (m: number, turnover: number, cash: number) => ({ turnover: row(2026, m, turnover), cash: { year: 2026, month: m, amount: cash } });

  it('needs both limits: above 15 000 turnover and above 7 500 cash', () => {
    const a = month(1, e(15_000), e(7_500));
    expect(evaluate(key, input({ turnover: [a.turnover], cash: [a.cash] })).state).toBe('near');
    const b = month(1, e(15_000) + 1, e(7_500));
    const onlyTurnover = evaluate(key, input({ turnover: [b.turnover], cash: [b.cash] }));
    expect(onlyTurnover.state).toBe('near');
    expect(factOf(onlyTurnover, 'turnover_limit_passed')).toBe(true);
    expect(factOf(onlyTurnover, 'cash_limit_passed')).toBe(false);
    const c = month(1, e(15_000) + 1, e(7_500) + 1);
    const both = evaluate(key, input({ turnover: [c.turnover], cash: [c.cash] }));
    expect(both.state).toBe('exceeded');
    expect(both.limit).toBe(e(15_000));
  });

  it('is ok below 80 % of either limit and near from 80 % of both', () => {
    expect(evaluate(key, input({ turnover: [row(2026, 1, e(11_999))], cash: [{ year: 2026, month: 1, amount: e(7_000) }] })).state).toBe('ok');
    expect(evaluate(key, input({ turnover: [row(2026, 1, e(12_000))], cash: [{ year: 2026, month: 1, amount: e(5_999) }] })).state).toBe('ok');
    expect(evaluate(key, input({ turnover: [row(2026, 1, e(12_000))], cash: [{ year: 2026, month: 1, amount: e(6_000) }] })).state).toBe('near');
  });

  it('the duty starts with the fourth month after the return period in which both were first exceeded', () => {
    // turnover passes in February, cash in May: both in May. Quarterly: Q2 ends June, the fourth month after is October.
    const turnover = [row(2026, 2, e(16_000))];
    const cash = [{ year: 2026, month: 5, amount: e(8_000) }];
    const quarterly = evaluate(key, input({ vatFilingFrequency: 'quarterly', turnover, cash }));
    expect(quarterly.state).toBe('exceeded');
    expect(quarterly.consequence).toEqual({ key: 'AT:cash_register.duty_from', from: '2026-10-01' });
    expect(factOf(quarterly, 'both_exceeded_in')).toBe('2026-05');
    expect(factOf(quarterly, 'duty_started')).toBe(true);
    // monthly: the period is May, the fourth month after is September
    expect(evaluate(key, input({ vatFilingFrequency: 'monthly', turnover, cash })).consequence?.from).toBe('2026-09-01');
    // exceeded in November (quarterly: Q4 ends December): April 2027
    const late = evaluate(key, input({ vatFilingFrequency: 'quarterly', turnover: [row(2026, 11, e(16_000))], cash: [{ year: 2026, month: 11, amount: e(8_000) }] }));
    expect(late.consequence?.from).toBe('2027-04-01');
    expect(factOf(late, 'duty_started')).toBe(false);
  });

  it('keeps the duty that follows from the previous year, also while this year is still below the limits', () => {
    const previous = { turnover: [row(2025, 3, e(16_000))], cash: [{ year: 2025, month: 3, amount: e(8_000) }] };
    // both exceeded in March 2025, quarterly: Q1 ends March, the fourth month after is July 2025: the duty began in 2025 and holds in 2026
    const early = evaluate(key, input({ vatFilingFrequency: 'quarterly', ...previous }));
    expect(early.state).toBe('exceeded');
    expect(early.messageKey).toBe('AT:cash_register.continues');
    expect(early.consequence).toEqual({ key: 'AT:cash_register.duty_from', from: '2025-07-01' });
    expect(factOf(early, 'previous_year_both_exceeded')).toBe(true);
    expect(factOf(early, 'duty_started')).toBe(true);
    // both exceeded in December 2025: the duty begins in April 2026, after the date of this evaluation (February)
    const late = evaluate(key, input({ on: '2026-02-01', vatFilingFrequency: 'monthly', turnover: [row(2025, 12, e(16_000))], cash: [{ year: 2025, month: 12, amount: e(8_000) }] }));
    expect(late.state).toBe('exceeded');
    expect(late.consequence?.from).toBe('2026-04-01');
    expect(factOf(late, 'duty_started')).toBe(false);
    // only one limit last year: nothing follows
    expect(evaluate(key, input({ turnover: previous.turnover, cash: [] })).state).toBe('ok');
    // both limits again this year: still the earlier start
    const again = evaluate(key, input({ vatFilingFrequency: 'quarterly', turnover: [...previous.turnover, row(2026, 1, e(16_000))], cash: [...previous.cash, { year: 2026, month: 1, amount: e(8_000) }] }));
    expect(again.messageKey).toBe('AT:cash_register.exceeded');
    expect(again.consequence?.from).toBe('2025-07-01');
  });

  it('names what it does not know and leaves out services abroad', () => {
    const result = evaluate(key, input({ turnover: [row(2026, 1, e(20_000), { taxCode: EU })], cash: [] }));
    expect(result.amount).toBe(0);
    expect(result.unknowns).toEqual(['card_payments_not_known', 'net_or_gross_not_stated']);
  });
});

describe('AT:bookkeeping', () => {
  const key = 'AT:bookkeeping';
  const years = (current: number, previous: number, before: number) => [row(2026, 6, current), row(2025, 6, previous), row(2024, 6, before)];

  it('is ok well below 700 000 and near from 80 % of it', () => {
    expect(evaluate(key, input({ turnover: years(e(559_999), 0, 0) })).state).toBe('ok');
    expect(evaluate(key, input({ turnover: years(e(560_000), 0, 0) })).state).toBe('near');
  });

  it('exactly 700 000 is not above it: near, not exceeded', () => {
    const result = evaluate(key, input({ turnover: years(e(700_000), e(700_000), e(700_000)) }));
    expect(result.state).toBe('near');
    expect(result.consequence).toBeUndefined();
  });

  it('above 700 000 in one year only warns (above once)', () => {
    const result = evaluate(key, input({ turnover: years(0, e(700_001), 0) }));
    expect(result).toMatchObject({ state: 'near', messageKey: 'AT:bookkeeping.above_once' });
  });

  it('above 700 000 in two years running: the duty starts in the second year after the first', () => {
    // 2024 and 2025 above: from 2026
    const past = evaluate(key, input({ turnover: years(0, e(701_000), e(702_000)) }));
    expect(past.state).toBe('exceeded');
    expect(past.consequence).toEqual({ key: 'AT:bookkeeping.duty_from', from: '2026-01-01' });
    expect(factOf(past, 'duty_started')).toBe(true);
    // 2025 and the running 2026 above: from 2027
    const running = evaluate(key, input({ turnover: years(e(701_000), e(702_000), 0) }));
    expect(running.consequence?.from).toBe('2027-01-01');
    expect(factOf(running, 'duty_started')).toBe(false);
    // two years that do not follow each other do not count
    expect(evaluate(key, input({ turnover: years(e(701_000), 0, e(702_000)) })).state).toBe('near');
  });

  it('above 1 000 000 in one year: the duty starts the next year; exactly 1 000 000 does not', () => {
    const result = evaluate(key, input({ turnover: years(0, e(1_000_001), 0) }));
    expect(result.state).toBe('exceeded');
    expect(result.consequence?.from).toBe('2026-01-01');
    const running = evaluate(key, input({ turnover: years(e(1_000_001), 0, 0) }));
    expect(running.consequence?.from).toBe('2027-01-01');
    expect(evaluate(key, input({ turnover: years(0, e(1_000_000), 0) })).consequence).toBeUndefined();
  });

  it('counts net revenue of every kind but a grant, and names what it does not know', () => {
    const result = evaluate(key, input({ turnover: [row(2026, 1, e(10_000), { taxCode: EU }), row(2026, 1, e(5_000), { taxCode: NO_SUPPLY })] }));
    expect(result.amount).toBe(e(10_000));
    expect(result.unknowns).toEqual(['free_professions_exempt', 'raise_announced']);
  });
});

describe('the vocabulary of the monitors', () => {
  const source = readFileSync(new URL('./monitors.ts', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('const DECLARED'));
  const literals = (pattern: RegExp): string[] => [...new Set([...code.matchAll(pattern)].map((match) => match[1] as string))];

  it('lists every sentence, consequence, fact and unknown key that the code uses', () => {
    const keys = literals(/'(AT:(?:small_business|vat_return_period|cash_register|bookkeeping)\.[a-z_]+)'/g);
    expect(keys.length).toBeGreaterThanOrEqual(25);
    expect(literals(/\bfact\('([a-z_]+)'/g).length).toBeGreaterThanOrEqual(20);
    const listed = new Set<string>([...MONITOR_VOCABULARY.messageKeys, ...MONITOR_VOCABULARY.consequenceKeys]);
    expect(keys.filter((key) => !listed.has(key))).toEqual([]);
    expect(literals(/\bfact\('([a-z_]+)'/g).filter((key) => !(MONITOR_VOCABULARY.factKeys as readonly string[]).includes(key))).toEqual([]);
    expect(literals(/unknowns\.push\('([a-z_]+)'/g).concat(literals(/unknowns: \[[^\]]*'([a-z_]+)'\]/g), literals(/'(free_professions_exempt|raise_announced|card_payments_not_known|net_or_gross_not_stated|other_activities_of_the_person|first_year)'/g)).filter((key) => !(MONITOR_VOCABULARY.unknownCodes as readonly string[]).includes(key))).toEqual([]);
  });
});
