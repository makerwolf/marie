/**
 * The threshold monitors of Austria (ADR-0051, section 4): the small-business limit, the VAT return period, the cash register and the duty
 * to keep books. The core measures turnover by month and the cash received (`MonitorInput`); this file decides which rows count for which
 * limit, compares them with the limits and says what follows. Pure functions, no clock: `input.on` is the day.
 *
 * Limits are data by date (ADR-0017): `LIMITS_BY_YEAR`. Outside the module's range (`knowledge.ts`) nothing is said.
 * Sources: spike notes 0043 part 2, sections A to D (read at RIS, Findok and the BMF on 2026-12-11/12). Nothing here was reviewed by a tax
 * advisor; what is uncertain is marked `[uncertain]` and named in the `unknowns` of the answer (Q-79).
 */
import type {
  IsoDate,
  MinorUnits,
  MonitorEvaluation,
  MonitorFact,
  MonitorInput,
  MonitorState,
  MonitorTurnoverRow,
  SourceRef,
  TaxCode,
  ThresholdMonitor,
} from '@marie/country-api';
import { KNOWLEDGE_UNTIL } from './knowledge.js';
import { BAO_URL, USTG_URL } from './sources.js';

export const SMALL_BUSINESS_MONITOR = 'AT:small_business_turnover';
export const VAT_RETURN_PERIOD_MONITOR = 'AT:vat_return_period';
export const CASH_REGISTER_MONITOR = 'AT:cash_register';
export const BOOKKEEPING_MONITOR = 'AT:bookkeeping';

/**
 * Every key an evaluation of the four monitors can carry (ADR-0051, section 4): the sentence keys, the fact keys, the codes of what a figure does
 * not know and the keys of what follows. A screen needs words for each of them; a test of the web app walks these lists, and a test of this module
 * checks that the code uses no key that is missing here.
 */
export const MONITOR_VOCABULARY = {
  messageKeys: [
    'AT:small_business.info_would_allow',
    'AT:small_business.info_would_not_allow',
    'AT:small_business.previous_year_exceeded',
    'AT:small_business.exceeded',
    'AT:small_business.tolerance',
    'AT:small_business.near',
    'AT:small_business.ok',
    'AT:vat_return_period.small_business',
    'AT:vat_return_period.first_year',
    'AT:vat_return_period.no_frequency',
    'AT:vat_return_period.ok',
    'AT:vat_return_period.must_file_monthly',
    'AT:vat_return_period.could_file_quarterly',
    'AT:cash_register.exceeded',
    'AT:cash_register.continues',
    'AT:cash_register.near',
    'AT:cash_register.ok',
    'AT:bookkeeping.exceeded',
    'AT:bookkeeping.above_once',
    'AT:bookkeeping.near',
    'AT:bookkeeping.ok',
  ],
  factKeys: [
    'previous_year_amount',
    'current_year_amount',
    'tolerance_limit',
    'previous_year_within_limit',
    'current_year_within_limit',
    'waiver_binding_years',
    'previous_year_above_limit',
    'tolerance_crossed_in_month',
    'limit_crossed_in_month',
    'previous_year_net',
    'filing_frequency',
    'no_return_limit',
    'returns_only_when_tax_owed',
    'required_frequency',
    'no_return_needed',
    'cash_amount',
    'cash_limit',
    'turnover_limit_passed',
    'cash_limit_passed',
    'return_period',
    'previous_year_both_exceeded',
    'both_exceeded_in',
    'duty_started',
    'turnover_current_year',
    'turnover_previous_year',
    'turnover_two_years_back',
    'limit_single_year',
  ],
  unknownCodes: [
    'payment_basis_rows',
    'auxiliary_transactions_counted',
    'foreign_currency_documents',
    'other_activities_of_the_person',
    'first_year',
    'card_payments_not_known',
    'net_or_gross_not_stated',
    'free_professions_exempt',
    'raise_announced',
  ],
  consequenceKeys: [
    'AT:small_business.taxable_from_year_start',
    'AT:small_business.taxable_from_crossing_supply',
    'AT:small_business.taxable_next_year',
    'AT:vat_return_period.file_monthly',
    'AT:cash_register.duty_from',
    'AT:bookkeeping.duty_from',
  ],
} as const;

const SMALL_BUSINESS_SCHEME = 'AT:small_business';
const STANDARD_SCHEME = 'AT:standard';

/** The template key of the category of the sale of a fixed asset (an auxiliary transaction, Q-79 b). */
const ASSET_SALE_CATEGORY = 'AT:ea.asset_sale_proceeds';
/** A grant or damages: no exchange of supplies, no turnover of any kind. */
const NO_SUPPLY_CODE = 'AT:vat.out_of_scope.no_supply';

/** From this share of a limit on, a monitor says `near` (80 %). A module constant, not a rule of the law. */
const NEAR_PERCENT = 80;

interface Limits {
  /** § 6 Abs 1 Z 27 UStG: gross, previous year and so far this year. */
  readonly smallBusiness: MinorUnits;
  /** The 10 % over the limit in which the exemption lasts to the end of the year. */
  readonly smallBusinessTolerance: MinorUnits;
  /** § 21 Abs 2 UStG: net turnover of the previous year up to which the quarter is the return period. */
  readonly vatReturnQuarterly: MinorUnits;
  /** VO BGBl. II 206/1998 § 1: up to this turnover of the previous year no return has to be filed when the payment is made in time. */
  readonly vatReturnNoFiling: MinorUnits;
  /** § 131b Abs 1 Z 2 BAO: yearly turnover per business, and the cash turnover that must be exceeded as well. */
  readonly cashRegisterTurnover: MinorUnits;
  readonly cashRegisterCash: MinorUnits;
  /** § 189 Abs 1 Z 3 UGB: turnover in two years running; and in one year (§ 189 Abs 2 Z 2: 300 000 over). */
  readonly bookkeeping: MinorUnits;
  readonly bookkeepingSingleYear: MinorUnits;
}

const LIMITS: Limits = {
  smallBusiness: 55_000_00,
  smallBusinessTolerance: 60_500_00,
  vatReturnQuarterly: 100_000_00,
  vatReturnNoFiling: 55_000_00,
  cashRegisterTurnover: 15_000_00,
  cashRegisterCash: 7_500_00,
  bookkeeping: 700_000_00,
  bookkeepingSingleYear: 1_000_000_00,
};

/** The same for 2025, 2026 and 2027 (read at RIS and the BMF on 2026-12-12; a raise of the bookkeeping limit is announced, not law). */
const LIMITS_BY_YEAR: ReadonlyMap<number, Limits> = new Map([2025, 2026, 2027].map((year) => [year, LIMITS]));

function limitsOn(on: IsoDate): Limits | undefined {
  if (on > KNOWLEDGE_UNTIL) return undefined;
  return LIMITS_BY_YEAR.get(Number(on.slice(0, 4)));
}

const CHECKED_ON: IsoDate = '2026-12-12';
const src = (citation: string, url: string): SourceRef => ({ citation, url, checkedOn: CHECKED_ON, reviewedByTaxAdvisor: false });

const RIS_VO_URL = 'https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10005119';
const RIS_UGB_URL = 'https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10001702';
const USTR_RZ_995_URL = 'https://findok.bmf.gv.at/findok/resources/pdf/39afba0b-7962-48c7-a045-a5cc12f9a653/83240.1.1.pdf';
const USTR_RZ_2751_URL = 'https://findok.bmf.gv.at/findok/resources/pdf/1eb7ad5c-3fcc-434a-902c-e59c52daebd2/84008.1.1.pdf';
const BMF_BOOKKEEPING_PRESS_URL = 'https://www.bmf.gv.at/presse/pressemeldungen/2026/april-2026/buchfuehrungsgrenzen.html';

const SMALL_BUSINESS_SOURCES: readonly SourceRef[] = [
  src('§ 6 Abs 1 Z 27 UStG (55 000 Euro, 10 % tolerance, Hilfsgeschäfte and listed exemptions left out)', USTG_URL('6')),
  src('UStR 2000 Rz 995, 996 (supply date decides, not the payment; tolerance not carried into the next year)', USTR_RZ_995_URL),
  src('§ 6 Abs 3 UStG (waiver binds for five calendar years)', USTG_URL('6')),
];
const VAT_RETURN_SOURCES: readonly SourceRef[] = [
  src('§ 21 Abs 2 UStG (quarter up to 100 000 Euro of the previous year, month may be chosen)', USTG_URL('21')),
  src('UStR 2000 Rz 2751 (the turnover is net)', USTR_RZ_2751_URL),
  src('Verordnung BGBl. II 206/1998 § 1 (no return up to 55 000 Euro when the payment is made in time)', RIS_VO_URL),
];
const CASH_REGISTER_SOURCES: readonly SourceRef[] = [
  src('§ 131b Abs 1 Z 2, Z 3, Abs 3 BAO (15 000 Euro yearly turnover and 7 500 Euro cash turnover; duty from the fourth month after the return period; it falls away at the start of a calendar year only after a year in which the limits were not exceeded and are foreseeably not exceeded in future)', BAO_URL('131b')),
];
const BOOKKEEPING_SOURCES: readonly SourceRef[] = [
  src('§ 189 Abs 1 Z 3, Abs 2, Abs 4 UGB; § 189a Z 5 UGB (net turnover); § 124 BAO', RIS_UGB_URL),
  src('BMF press release of 2026-04-16 (a raise to 1 000 000 Euro is announced, not law on 2026-12-12)', BMF_BOOKKEEPING_PRESS_URL),
];

const ALL_SCHEMES = [STANDARD_SCHEME, SMALL_BUSINESS_SCHEME] as const;

const DECLARED: readonly ThresholdMonitor[] = [
  { key: SMALL_BUSINESS_MONITOR, labels: { 'de-AT': 'Kleinunternehmergrenze', en: 'Small-business limit' }, schemes: ALL_SCHEMES, sources: SMALL_BUSINESS_SOURCES },
  { key: VAT_RETURN_PERIOD_MONITOR, labels: { 'de-AT': 'Voranmeldungszeitraum', en: 'VAT return period' }, schemes: ALL_SCHEMES, sources: VAT_RETURN_SOURCES },
  { key: CASH_REGISTER_MONITOR, labels: { 'de-AT': 'Registrierkassenpflicht', en: 'Cash register duty' }, schemes: ALL_SCHEMES, sources: CASH_REGISTER_SOURCES },
  { key: BOOKKEEPING_MONITOR, labels: { 'de-AT': 'Buchführungspflicht', en: 'Duty to keep books' }, schemes: ALL_SCHEMES, sources: BOOKKEEPING_SOURCES },
];

// --- helpers -----------------------------------------------------------------------------------------------------

type CodeTable = ReadonlyMap<string, TaxCode>;

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const near = (amount: number, limit: number): boolean => amount * 100 >= limit * NEAR_PERCENT;
const unique = (values: readonly string[]): string[] => [...new Set(values)];
const monthKey = (year: number, month: number): string => `${year}-${String(month).padStart(2, '0')}`;

/** The code of a row when the module knows it; an unknown code (the `imported` code of a year from another system) counts as none. */
function codeOf(row: MonitorTurnoverRow, codes: CodeTable): TaxCode | undefined {
  return row.taxCode === null ? undefined : codes.get(row.taxCode);
}

/** § 6 Abs 1 Z 27 UStG: a row counts when its code counts (an exempt supply that Z 27 leaves out, a supply with its place abroad and a grant do not); a row without a code counts. */
function countsForSmallBusiness(row: MonitorTurnoverRow, codes: CodeTable): boolean {
  const code = codeOf(row, codes);
  return code === undefined || code.countsForSmallBusinessLimit !== false;
}

/** § 1 Abs 1 Z 1 and 2 UStG (UStR Rz 2751; § 131b BAO "Jahresumsatz" `[uncertain]`): every supply in Austria, exempt ones too; what is outside the scope does not count. */
function countsAsTurnover(row: MonitorTurnoverRow, codes: CodeTable): boolean {
  const code = codeOf(row, codes);
  return code === undefined || code.category !== 'outside_scope';
}

/** § 189a Z 5 UGB, Umsatzerlöse: all revenue from supplies, also those with their place abroad; a grant without a supply is none. */
function countsAsRevenue(row: MonitorTurnoverRow, _codes: CodeTable): boolean {
  return row.taxCode !== NO_SUPPLY_CODE;
}

interface Measured {
  readonly rows: readonly MonitorTurnoverRow[];
  readonly gross: (year: number) => MinorUnits;
  readonly net: (year: number) => MinorUnits;
  readonly unknowns: readonly string[];
}

function measure(input: MonitorInput, counts: (row: MonitorTurnoverRow, codes: CodeTable) => boolean, codes: CodeTable): Measured {
  const rows = input.turnover.filter((row) => counts(row, codes));
  const unknowns: string[] = [];
  if (rows.some((row) => row.basis === 'payment' && (row.net !== 0 || row.gross !== 0))) unknowns.push('payment_basis_rows');
  if (rows.some((row) => row.categoryKey === ASSET_SALE_CATEGORY && row.net !== 0)) unknowns.push('auxiliary_transactions_counted');
  if (input.foreignCurrencyDocuments > 0) unknowns.push('foreign_currency_documents');
  return {
    rows,
    gross: (year) => sum(rows.filter((row) => row.year === year).map((row) => row.gross)),
    net: (year) => sum(rows.filter((row) => row.year === year).map((row) => row.net)),
    unknowns,
  };
}

/** The first month of `year` in which the running sum of the rows' amounts is above `limit`, as `YYYY-MM`. */
function crossedIn(rows: readonly MonitorTurnoverRow[], year: number, field: 'net' | 'gross', limit: MinorUnits): string | undefined {
  let running = 0;
  for (let month = 1; month <= 12; month += 1) {
    running += sum(rows.filter((row) => row.year === year && row.month === month).map((row) => row[field]));
    if (running > limit) return monthKey(year, month);
  }
  return undefined;
}

/** The first day of the month `months` after the month `YYYY-MM`. */
function firstDayAfter(year: number, month: number, months: number): IsoDate {
  const index = year * 12 + (month - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

const fact = (key: string, value: string | number | boolean): MonitorFact => ({ key, value });

function evaluation(input: MonitorInput, limit: MinorUnits, amount: MinorUnits, state: MonitorState, messageKey: string, sources: readonly SourceRef[], parts: { facts: readonly MonitorFact[]; unknowns: readonly string[]; consequence?: { key: string; from?: IsoDate } }): MonitorEvaluation {
  return {
    state,
    amount,
    limit,
    distance: limit - amount,
    currency: input.currency,
    messageKey,
    facts: parts.facts,
    unknowns: unique(parts.unknowns),
    ...(parts.consequence !== undefined && { consequence: parts.consequence }),
    sources,
  };
}

// --- the four monitors -------------------------------------------------------------------------------------------

function smallBusiness(input: MonitorInput, limits: Limits, codes: CodeTable): MonitorEvaluation {
  const year = Number(input.on.slice(0, 4));
  const measured = measure(input, countsForSmallBusiness, codes);
  const previous = measured.gross(year - 1);
  const current = measured.gross(year);
  const unknowns = [...measured.unknowns, 'other_activities_of_the_person'];
  const facts: MonitorFact[] = [fact('previous_year_amount', previous), fact('current_year_amount', current), fact('tolerance_limit', limits.smallBusinessTolerance)];

  if (input.schemeKey !== SMALL_BUSINESS_SCHEME) {
    // A standard profile: would last year's turnover have allowed the scheme? A waiver binds for five years (§ 6 Abs 3 UStG).
    const allowed = previous <= limits.smallBusiness;
    return evaluation(input, limits.smallBusiness, previous, 'info', allowed ? 'AT:small_business.info_would_allow' : 'AT:small_business.info_would_not_allow', SMALL_BUSINESS_SOURCES, {
      facts: [...facts, fact('previous_year_within_limit', allowed), fact('current_year_within_limit', current <= limits.smallBusiness), fact('waiver_binding_years', 5)],
      unknowns,
    });
  }

  if (previous > limits.smallBusiness) {
    // The tolerance does not carry into the next year (UStR Rz 996, example 1): the previous year is tested against 55 000.
    return evaluation(input, limits.smallBusiness, previous, 'exceeded', 'AT:small_business.previous_year_exceeded', SMALL_BUSINESS_SOURCES, {
      facts: [...facts, fact('previous_year_above_limit', true)],
      unknowns,
      consequence: { key: 'AT:small_business.taxable_from_year_start', from: `${year}-01-01` },
    });
  }
  if (current > limits.smallBusinessTolerance) {
    const crossed = crossedIn(measured.rows, year, 'gross', limits.smallBusinessTolerance);
    return evaluation(input, limits.smallBusiness, current, 'exceeded', 'AT:small_business.exceeded', SMALL_BUSINESS_SOURCES, {
      facts: [...facts, ...(crossed !== undefined ? [fact('tolerance_crossed_in_month', crossed)] : [])],
      unknowns,
      consequence: { key: 'AT:small_business.taxable_from_crossing_supply' },
    });
  }
  if (current > limits.smallBusiness) {
    const crossed = crossedIn(measured.rows, year, 'gross', limits.smallBusiness);
    return evaluation(input, limits.smallBusiness, current, 'tolerance', 'AT:small_business.tolerance', SMALL_BUSINESS_SOURCES, {
      facts: [...facts, ...(crossed !== undefined ? [fact('limit_crossed_in_month', crossed)] : [])],
      unknowns,
      consequence: { key: 'AT:small_business.taxable_next_year', from: `${year + 1}-01-01` },
    });
  }
  return evaluation(input, limits.smallBusiness, current, near(current, limits.smallBusiness) ? 'near' : 'ok', near(current, limits.smallBusiness) ? 'AT:small_business.near' : 'AT:small_business.ok', SMALL_BUSINESS_SOURCES, { facts, unknowns });
}

function vatReturnPeriod(input: MonitorInput, limits: Limits, codes: CodeTable): MonitorEvaluation {
  const year = Number(input.on.slice(0, 4));
  const measured = measure(input, countsAsTurnover, codes);
  const previous = measured.net(year - 1);
  const facts: MonitorFact[] = [fact('previous_year_net', previous), fact('filing_frequency', input.vatFilingFrequency), fact('no_return_limit', limits.vatReturnNoFiling)];
  const unknowns = [...measured.unknowns];
  const sources = VAT_RETURN_SOURCES;

  if (input.schemeKey === SMALL_BUSINESS_SCHEME) {
    return evaluation(input, limits.vatReturnQuarterly, previous, 'info', 'AT:vat_return_period.small_business', sources, { facts: [...facts, fact('returns_only_when_tax_owed', true)], unknowns });
  }
  if (!input.taxProfileYears.includes(year - 1)) {
    // § 21 Abs 2 UStG speaks of the previous year; for the first year of a business no source was found (Q-79 d).
    return evaluation(input, limits.vatReturnQuarterly, previous, 'info', 'AT:vat_return_period.first_year', sources, { facts, unknowns: [...unknowns, 'first_year'] });
  }
  const required = previous > limits.vatReturnQuarterly ? 'monthly' : 'quarterly';
  facts.push(fact('required_frequency', required), fact('no_return_needed', previous <= limits.vatReturnNoFiling));
  const frequency = input.vatFilingFrequency;
  if (frequency === 'none') {
    return evaluation(input, limits.vatReturnQuarterly, previous, 'info', 'AT:vat_return_period.no_frequency', sources, { facts, unknowns });
  }
  if (frequency === required) {
    return evaluation(input, limits.vatReturnQuarterly, previous, 'ok', 'AT:vat_return_period.ok', sources, { facts, unknowns });
  }
  if (frequency === 'quarterly') {
    return evaluation(input, limits.vatReturnQuarterly, previous, 'exceeded', 'AT:vat_return_period.must_file_monthly', sources, {
      facts,
      unknowns,
      consequence: { key: 'AT:vat_return_period.file_monthly', from: `${year}-01-01` },
    });
  }
  // Monthly although the quarter would do: allowed (the month may be chosen), only an offer.
  return evaluation(input, limits.vatReturnQuarterly, previous, 'info', 'AT:vat_return_period.could_file_quarterly', sources, { facts, unknowns });
}

function cashRegister(input: MonitorInput, limits: Limits, codes: CodeTable): MonitorEvaluation {
  const year = Number(input.on.slice(0, 4));
  const measured = measure(input, countsAsTurnover, codes);
  const turnover = measured.net(year);
  const cash = sum(input.cash.filter((row) => row.year === year).map((row) => row.amount));
  const turnoverPassed = turnover > limits.cashRegisterTurnover;
  const cashPassed = cash > limits.cashRegisterCash;
  const period = input.vatFilingFrequency === 'monthly' ? 'month' : 'quarter';
  const previousBoth = measured.net(year - 1) > limits.cashRegisterTurnover && sum(input.cash.filter((row) => row.year === year - 1).map((row) => row.amount)) > limits.cashRegisterCash;
  const facts: MonitorFact[] = [
    fact('cash_amount', cash),
    fact('cash_limit', limits.cashRegisterCash),
    fact('turnover_limit_passed', turnoverPassed),
    fact('cash_limit_passed', cashPassed),
    fact('return_period', period),
    fact('previous_year_both_exceeded', previousBoth),
  ];
  const unknowns = [...measured.unknowns, 'card_payments_not_known', 'net_or_gross_not_stated'];
  const sources = CASH_REGISTER_SOURCES;

  // The month of a year in which both limits were first exceeded in it, if they were (cumulative from January).
  const firstBothMonth = (y: number): number | undefined => {
    let runningTurnover = 0;
    let runningCash = 0;
    for (let m = 1; m <= 12; m += 1) {
      runningTurnover += sum(measured.rows.filter((row) => row.year === y && row.month === m).map((row) => row.net));
      runningCash += sum(input.cash.filter((row) => row.year === y && row.month === m).map((row) => row.amount));
      if (runningTurnover > limits.cashRegisterTurnover && runningCash > limits.cashRegisterCash) return m;
    }
    return undefined;
  };
  // The duty begins with the fourth month after the end of the return period in which both were first exceeded (§ 131b Abs 3 BAO). It falls away only
  // at the start of the calendar year after a year in which the limits were not exceeded again and are foreseeably not exceeded in future (docs/spikes/0043-year-end-notes.md,
  // part C): a duty that follows from the previous year therefore holds through this year. A duty from before the previous year is not seen here.
  const dutyFrom = (y: number, month: number): IsoDate => firstDayAfter(y, period === 'month' ? month : Math.ceil(month / 3) * 3, 4);
  const previousMonth = previousBoth ? (firstBothMonth(year - 1) ?? 12) : undefined;
  if (previousMonth !== undefined) {
    const from = dutyFrom(year - 1, previousMonth);
    return evaluation(input, limits.cashRegisterTurnover, turnover, 'exceeded', turnoverPassed && cashPassed ? 'AT:cash_register.exceeded' : 'AT:cash_register.continues', sources, {
      facts: [...facts, fact('both_exceeded_in', monthKey(year - 1, previousMonth)), fact('duty_started', from <= input.on)],
      unknowns,
      consequence: { key: 'AT:cash_register.duty_from', from },
    });
  }
  if (turnoverPassed && cashPassed) {
    const month = firstBothMonth(year) ?? 12;
    const from = dutyFrom(year, month);
    return evaluation(input, limits.cashRegisterTurnover, turnover, 'exceeded', 'AT:cash_register.exceeded', sources, {
      facts: [...facts, fact('both_exceeded_in', monthKey(year, month)), fact('duty_started', from <= input.on)],
      unknowns,
      consequence: { key: 'AT:cash_register.duty_from', from },
    });
  }
  const isNear = near(turnover, limits.cashRegisterTurnover) && near(cash, limits.cashRegisterCash);
  return evaluation(input, limits.cashRegisterTurnover, turnover, isNear ? 'near' : 'ok', isNear ? 'AT:cash_register.near' : 'AT:cash_register.ok', sources, { facts, unknowns });
}

function bookkeeping(input: MonitorInput, limits: Limits, codes: CodeTable): MonitorEvaluation {
  const year = Number(input.on.slice(0, 4));
  const measured = measure(input, countsAsRevenue, codes);
  const amounts = new Map<number, MinorUnits>([year - 2, year - 1, year].map((y) => [y, measured.net(y)]));
  const of = (y: number): number => amounts.get(y) ?? 0;
  // The earliest year from which the duty starts: above 1 000 000 once: from the next year; above 700 000 in two years running: from the second year after the first.
  const starts: number[] = [];
  for (const y of [year - 2, year - 1, year]) {
    if (of(y) > limits.bookkeepingSingleYear) starts.push(y + 1);
    if (y < year && of(y) > limits.bookkeeping && of(y + 1) > limits.bookkeeping) starts.push(y + 2);
  }
  const largest = Math.max(of(year - 2), of(year - 1), of(year));
  const facts: MonitorFact[] = [
    fact('turnover_current_year', of(year)),
    fact('turnover_previous_year', of(year - 1)),
    fact('turnover_two_years_back', of(year - 2)),
    fact('limit_single_year', limits.bookkeepingSingleYear),
  ];
  // MARIE does not know the profession (free professions are exempt, § 189 Abs 4 UGB); a raise to 1 000 000 Euro is announced, not law.
  const unknowns = [...measured.unknowns, 'free_professions_exempt', 'raise_announced'];
  const sources = BOOKKEEPING_SOURCES;
  const earliest = starts.length === 0 ? undefined : Math.min(...starts);
  if (earliest !== undefined) {
    const from: IsoDate = `${earliest}-01-01`;
    return evaluation(input, limits.bookkeeping, largest, 'exceeded', 'AT:bookkeeping.exceeded', sources, {
      facts: [...facts, fact('duty_started', from <= input.on)],
      unknowns,
      consequence: { key: 'AT:bookkeeping.duty_from', from },
    });
  }
  if (near(largest, limits.bookkeeping)) {
    return evaluation(input, limits.bookkeeping, largest, 'near', largest > limits.bookkeeping ? 'AT:bookkeeping.above_once' : 'AT:bookkeeping.near', sources, { facts, unknowns });
  }
  return evaluation(input, limits.bookkeeping, largest, 'ok', 'AT:bookkeeping.ok', sources, { facts, unknowns });
}

// --- the module's view -------------------------------------------------------------------------------------------

export interface AtThresholds {
  monitors(schemeKey: string): readonly ThresholdMonitor[];
  evaluate(monitorKey: string, input: MonitorInput): MonitorEvaluation | undefined;
}

/** `taxCodes`: the module's tax codes, which say what counts for the small-business limit and what lies outside the scope. */
export function createThresholds(taxCodes: readonly TaxCode[]): AtThresholds {
  const codes: CodeTable = new Map(taxCodes.map((code) => [code.key, code]));
  const evaluators: Readonly<Record<string, (input: MonitorInput, limits: Limits, codes: CodeTable) => MonitorEvaluation>> = {
    [SMALL_BUSINESS_MONITOR]: smallBusiness,
    [VAT_RETURN_PERIOD_MONITOR]: vatReturnPeriod,
    [CASH_REGISTER_MONITOR]: cashRegister,
    [BOOKKEEPING_MONITOR]: bookkeeping,
  };
  return {
    monitors: (schemeKey) => DECLARED.filter((monitor) => monitor.schemes.includes(schemeKey)),
    evaluate(monitorKey, input) {
      const evaluate = evaluators[monitorKey];
      if (evaluate === undefined) throw new RangeError(`Unknown monitor ${monitorKey}.`);
      const limits = limitsOn(input.on);
      if (limits === undefined) return undefined;
      for (const row of [...input.turnover, ...input.cash]) {
        if (!Number.isSafeInteger('net' in row ? row.net : row.amount)) throw new RangeError('Monitor measures must be integer minor units.');
      }
      return evaluate(input, limits, codes);
    },
  };
}
