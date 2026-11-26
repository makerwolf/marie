/**
 * The interface every MARIE country module implements.
 *
 * The core imports this package and nothing country-specific. A country module
 * imports this package and nothing from the core. See docs/ARCHITECTURE.md,
 * section 4, and docs/adr/0008-country-modules.md.
 *
 * This is the second slice of the interface: metadata, tax profile schemes, tax
 * codes (with the form lines they feed), thresholds, retention and chart
 * templates. Invoice rules, forms and e-invoice formats are added as the
 * features that need them are built.
 */

/** A calendar date as `YYYY-MM-DD`. Business dates never carry a time. */
export type IsoDate = string;

/** An amount in the smallest unit of its currency (cents). Always an integer. */
export type MinorUnits = number;

/** A percentage as integer basis points: 20 % is 2000, 4.9 % is 490. */
export type BasisPoints = number;

/** Where a rule or number comes from, and whether a tax advisor has confirmed it. */
export interface SourceRef {
  /** Legal citation, e.g. `§ 6 Abs 1 Z 27 UStG`. */
  readonly citation: string;
  readonly url: string;
  /** The day the source was last read. */
  readonly checkedOn: IsoDate;
  readonly reviewedByTaxAdvisor: boolean;
}

export interface CountryMeta {
  /** ISO 3166-1 alpha-2 code. */
  readonly code: string;
  readonly name: string;
  readonly defaultCurrency: string;
  readonly locales: readonly string[];
  readonly moduleVersion: string;
  /**
   * The module's rules are valid for business dates in this range (inclusive).
   * Outside it the module refuses to answer rather than guess.
   */
  readonly knowledgeFrom: IsoDate;
  readonly knowledgeUntil: IsoDate;
}

export interface VatScheme {
  /** Stable key, e.g. `AT:small_business`. */
  readonly key: string;
  readonly chargesVat: boolean;
  readonly mayDeductInputVat: boolean;
  /**
   * Set when the scheme leaves no choice for the gross or net presentation of
   * VAT in the profit calculation. The core rejects a tax profile that says
   * otherwise. Absent: the taxpayer chooses.
   */
  readonly forcedProfitVatTreatment?: { readonly value: 'gross' | 'net'; readonly source: SourceRef };
  readonly source: SourceRef;
}

export type TaxDirection = 'output' | 'input' | 'both';

export type TaxCategory =
  | 'taxable'
  | 'exempt'
  | 'outside_scope'
  | 'reverse_charge'
  | 'intra_community'
  | 'small_business';

/** EN 16931 / UNCL5305 VAT category code of an e-invoice breakdown. */
export type En16931Category = 'S' | 'Z' | 'E' | 'AE' | 'K' | 'G' | 'O' | 'L' | 'M';

/**
 * Which side of a return a booked amount lands on. `output` is tax owed
 * (sales, and the owed half of a reverse charge); `input` is tax deducted.
 */
export type TaxReportSide = 'output' | 'input';

/**
 * One form line that receives an amount of a tax code: the net base or the tax.
 * A code lists as many as it needs, so reverse charge (tax owed on one line and
 * the same tax deducted on another) is plain data.
 */
export interface TaxReportLine {
  /** Form key, prefixed with the country code, e.g. `AT:U30`. */
  readonly formKey: string;
  /** Version of the form the line number refers to, e.g. `2026`. Must be one `forms.versions(on)` returns. */
  readonly formVersion: string;
  readonly lineKey: string;
  readonly side: TaxReportSide;
  readonly amount: 'base' | 'tax';
}

export interface TaxCode {
  /** Stable key, e.g. `AT:vat.standard`. Stored on lines together with a rate snapshot. */
  readonly key: string;
  readonly direction: TaxDirection;
  readonly category: TaxCategory;
  readonly rate: BasisPoints;
  /**
   * Short display names by locale ("20 % Normalsteuersatz"), so that screens name a code without knowing the country. Optional
   * for a module that has none yet; when present, the module's first locale is required and every locale must be one of the
   * module's. A name says what the code is, with no legal claim; the sources are on the code.
   */
  readonly labels?: Readonly<Record<string, string>>;
  /** VAT category on an e-invoice, where the module has verified one. */
  readonly en16931Category?: En16931Category;
  /** Key of the mandatory invoice text (the text itself lives in the module's messages). */
  readonly invoiceNoteKey?: string;
  /**
   * Whether the tax of this code may be deducted as input tax, for codes that
   * have an input side. Absent means `true`. Whether the taxpayer may deduct at
   * all is decided separately by `VatScheme.mayDeductInputVat`; both must hold.
   */
  readonly inputDeductible?: boolean;
  /** Form lines that receive this code's amounts. Empty or absent: none. */
  readonly reportLines?: readonly TaxReportLine[];
  /** Required when `reportLines` is not empty. */
  readonly reportLinesSource?: SourceRef;
  readonly validFrom: IsoDate;
  /** Inclusive. Absent means open-ended within the module's knowledge range. */
  readonly validUntil?: IsoDate;
  readonly source: SourceRef;
}

/** On what the tax of a supply falls due: payments (`cash`) or the invoice / supply (`accrual`). */
export type VatBasis = 'cash' | 'accrual';

export interface TaxPointInput {
  readonly category: TaxCategory;
  readonly vatBasis: VatBasis;
  readonly paymentDate: IsoDate;
  /** Date of the supply, or the end of the service period. */
  readonly supplyDate?: IsoDate;
  readonly invoiceDate?: IsoDate;
}

export interface TaxPointResult {
  /** The date the tax belongs to (`tax_point_date` on a journal line). */
  readonly date: IsoDate;
  /**
   * True when the rule needs a date the caller did not give and the module
   * used a stand-in (for example the payment date). The caller should tell the user.
   */
  readonly assumed: boolean;
  readonly source: SourceRef;
}

export interface RateDateInput {
  readonly paymentDate: IsoDate;
  /** Date of the supply, or the end of the service period, if known. */
  readonly supplyDate?: IsoDate;
}

export interface RateDateResult {
  /** The date whose tax codes and rates apply to the booking (`tax.codes(date)`). */
  readonly date: IsoDate;
  /**
   * True when the rule needs a date the caller did not give and the module
   * used a stand-in (for example the payment date). Callers may warn when
   * that stand-in could change the outcome.
   */
  readonly assumed: boolean;
  readonly source: SourceRef;
}

/** Thrown for a case the module knows exists but does not implement yet (for example the accrual basis). */
export class NotSupportedYetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSupportedYetError';
  }
}

export interface ThresholdMonitor {
  /** Stable key, e.g. `AT:small_business_turnover`. */
  readonly key: string;
  /** What is measured, and on which date basis. */
  readonly measure: 'turnover_by_supply_date';
  readonly window: 'calendar_year';
  readonly source: SourceRef;
}

export type ThresholdStatus = 'within' | 'tolerance' | 'exceeded';

export interface ThresholdEvaluation {
  readonly status: ThresholdStatus;
  /** Key of the message explaining the consequence; the text lives in the module's messages. */
  readonly messageKey: string;
}

export type ChartAccountKind = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

/**
 * What the posting rules need to find without the user choosing: the module
 * names the template account that plays each role. Minimal set for cash-basis
 * accounting with VAT treated net (docs/spikes/0011-at-chart-tax-codes-notes.md).
 */
export type SystemRole = 'bank' | 'cash' | 'vat_payable' | 'vat_input' | 'private' | 'suspense';

/** A line of an official form, e.g. `{ formKey: 'AT:E1a', lineKey: '9230' }`. */
export interface ReportLineRef {
  readonly formKey: string;
  /** Version of the form the line number refers to, e.g. `2026`. */
  readonly formVersion: string;
  readonly lineKey: string;
}

/** The roles of a form the core looks up by purpose. */
export type FormPurpose = 'periodic_vat_return';

/** One version of an official form and the period it covers. */
export interface FormVersion {
  /** Form key, prefixed with the country code, e.g. `AT:E1a`. */
  readonly formKey: string;
  readonly version: string;
  readonly validFrom: IsoDate;
  /** Inclusive. The last day the form covers. */
  readonly validUntil: IsoDate;
  /** What the form is for, where the core needs to find it without knowing its key (a periodic VAT return). Absent: no role the core uses. */
  readonly purpose?: FormPurpose;
  /** `assumed`: no form was published yet and the lines of `assumedFrom` are carried over. */
  readonly status: 'published' | 'assumed';
  /** The version whose lines were carried over. Required when `status` is `assumed`, absent otherwise. */
  readonly assumedFrom?: string;
  readonly source: SourceRef;
}

/** A calendar month or quarter a periodic return covers. */
export type ReturnPeriod =
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'quarter'; readonly year: number; readonly quarter: number };

/** First and last day (inclusive) of a return period. Throws `RangeError` for a month or quarter that does not exist. */
export function returnPeriodDates(period: ReturnPeriod): { readonly from: IsoDate; readonly to: IsoDate } {
  if (!Number.isInteger(period.year) || period.year < 1000 || period.year > 9999) throw new RangeError(`Invalid year: ${period.year}`);
  const pad = (n: number): string => String(n).padStart(2, '0');
  let first: number;
  let last: number;
  if (period.kind === 'month') {
    if (!Number.isInteger(period.month) || period.month < 1 || period.month > 12) throw new RangeError(`Invalid month: ${period.month}`);
    first = last = period.month;
  } else {
    if (!Number.isInteger(period.quarter) || period.quarter < 1 || period.quarter > 4) throw new RangeError(`Invalid quarter: ${period.quarter}`);
    first = (period.quarter - 1) * 3 + 1;
    last = first + 2;
  }
  const lastDay = new Date(Date.UTC(period.year, last, 0)).getUTCDate();
  return { from: `${period.year}-${pad(first)}-01`, to: `${period.year}-${pad(last)}-${pad(lastDay)}` };
}

/** The amount the booked journal lines add up to for one line of a form, in minor units. */
export interface FormLineAmount {
  readonly lineKey: string;
  readonly amount: MinorUnits;
}

/** One line of a finished form. */
export interface FormLine extends FormLineAmount {
  /** The form's own wording of the line, in the module's first locale; absent where the module has none. */
  readonly label?: string;
  /**
   * The line's wording by locale (every locale of the module that has one). The module's first locale is the form's own
   * wording; any other locale is the module's own translation and not official, which screens must say.
   */
  readonly labels?: Readonly<Record<string, string>>;
  /** `ledger`: the sum of booked lines. `derived`: the module computed it (a correction, a rule of the form). */
  readonly origin: 'ledger' | 'derived';
}

/** A rule of the form that the figures break or come close to. `error`: the form cannot be filed like this. */
export interface FormProblem {
  readonly severity: 'error' | 'warning';
  /** Which rule, in the module's words (a rule name or code). */
  readonly rule: string;
  readonly message: string;
  readonly lineKeys: readonly string[];
}

/** A figure of the form that is not one of its lines, e.g. the amount payable. */
export interface FormSummaryItem {
  readonly key: string;
  readonly label: string;
  readonly amount: MinorUnits;
  /** True when the authority computes the figure and this is the module's own calculation of it. */
  readonly estimate: boolean;
  /** The line of the form the figure belongs to, if any. */
  readonly lineKey?: string;
  readonly note?: string;
  /** A stable key for `note`, so that screens show the note in their own language; `note` stays as the fallback text. */
  readonly noteKey?: string;
}

export interface FinalizedForm {
  /** Every line with an amount; the lines the form always carries are present even at zero. Sorted by line key. */
  readonly lines: readonly FormLine[];
  readonly problems: readonly FormProblem[];
  readonly summary: readonly FormSummaryItem[];
}

export interface FinalizeFormInput {
  readonly formKey: string;
  readonly formVersion: string;
  readonly period: ReturnPeriod;
  /** Sum per form line of the booked amounts mapped by the tax codes' `reportLines`. Lines with no booking may be absent. */
  readonly amounts: readonly FormLineAmount[];
}

export interface ExportFormInput {
  readonly formKey: string;
  readonly formVersion: string;
  readonly period: ReturnPeriod;
  /** The lines `finalize` returned for the same period. */
  readonly lines: readonly FormLineAmount[];
  /** Facts the file needs and the ledger does not hold (e.g. `taxNumber`). */
  readonly parameters: Readonly<Record<string, string>>;
  /** Time of creation, written into the file. */
  readonly createdAt: Date;
}

export interface FormExport {
  readonly fileName: string;
  readonly mediaType: string;
  readonly content: string;
}

export type FormErrorCode =
  /** The module has no such form or version. */
  | 'unknown_form'
  /** The module can compute the form for this period but has no file format for it. */
  | 'period_not_supported'
  /** A parameter the file needs is missing or malformed. */
  | 'invalid_parameters'
  /** The figures break a rule of the form; the file would be rejected. */
  | 'checks_failed';

export class FormError extends Error {
  constructor(
    readonly code: FormErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FormError';
  }
}

export interface ChartTemplateAccount {
  /** Stable key, prefixed with the country code, e.g. `AT:ea.office_supplies`. */
  readonly key: string;
  readonly kind: ChartAccountKind;
  /** Display names by locale; the module's first locale is required. */
  readonly labels: Readonly<Record<string, string>>;
  readonly parentKey?: string;
  readonly systemRole?: SystemRole;
  /** Tax code proposed for bookings on this account (the user can change it). */
  readonly defaultTaxCode?: string;
  /**
   * Share of the expense that is deductible for income tax, in basis points.
   * Absent means fully deductible. The cap applies when its conditions are met.
   */
  readonly deductibleBasisPoints?: BasisPoints;
  /** Cash-basis users see only these (system accounts are hidden). */
  readonly visibleInSimpleMode: boolean;
  /** Form lines the account's amounts feed. */
  readonly reportLines?: readonly ReportLineRef[];
  /** Citation of the form guide behind `reportLines`. Required when there are lines. */
  readonly source?: SourceRef;
  /** Citation of the law behind `deductibleBasisPoints`. Required when it is set. */
  readonly deductibilitySource?: SourceRef;
}

export type RecordType = 'journal' | 'receipt' | 'issued_invoice' | 'bank_statement';

export interface CountryModule {
  readonly meta: CountryMeta;

  readonly taxProfile: {
    schemes(): readonly VatScheme[];
  };

  readonly tax: {
    /** Tax codes valid on the given date. Throws `OutsideKnowledgeError` outside the knowledge range. */
    codes(on: IsoDate): readonly TaxCode[];
    /**
     * The tax point of a booked supply. Throws `OutsideKnowledgeError` outside
     * the knowledge range and `NotSupportedYetError` for bases it cannot handle.
     */
    taxPointDate(input: TaxPointInput): TaxPointResult;
    /**
     * The date that selects the tax codes and rates of a booking. Not the same
     * question as the tax point: a country may tie the rate to the supply while
     * the tax arises on payment. Throws `OutsideKnowledgeError` when either date
     * is outside the knowledge range.
     */
    rateDate(input: RateDateInput): RateDateResult;
  };

  readonly forms: {
    /** The form versions covering the given date. Throws `OutsideKnowledgeError` outside the knowledge range. */
    versions(on: IsoDate): readonly FormVersion[];
    /**
     * Turns the booked amounts per form line into the finished form: the lines
     * the form derives itself, the rules it applies to the figures, and figures
     * the authority computes (as estimates). Throws `FormError` (`unknown_form`)
     * for a form or version the module does not have and `OutsideKnowledgeError`
     * for a period outside the knowledge range. Figures that break a rule come
     * back as problems; they do not throw.
     */
    finalize(input: FinalizeFormInput): FinalizedForm;
    /** The wording of every line of a form version, by line key and then by locale. Empty for a form the module does not have. */
    lineLabels(formKey: string, formVersion: string): Readonly<Record<string, Readonly<Record<string, string>>>>;
    /**
     * The file for submitting the form. Throws `FormError`: `period_not_supported`
     * when the module has no file format for the period (the figures from
     * `finalize` still stand), `invalid_parameters`, `checks_failed`.
     */
    exportFile(input: ExportFormInput): FormExport;
  };

  readonly thresholds: {
    monitors(schemeKey: string): readonly ThresholdMonitor[];
    /** `amount` is the measured figure for the monitor's window that contains `on`. */
    evaluate(monitorKey: string, amount: MinorUnits, on: IsoDate): ThresholdEvaluation;
  };

  readonly chart: {
    /** The accounts a new organization with this scheme starts from. Throws `OutsideKnowledgeError` outside the knowledge range. */
    template(schemeKey: string, on: IsoDate): readonly ChartTemplateAccount[];
    /** Which template account plays each system role. */
    systemAccounts(schemeKey: string): Readonly<Partial<Record<SystemRole, string>>>;
  };

  readonly retention: {
    /** The last day on which the record must still be kept. */
    retainUntil(recordType: RecordType, relatesTo: IsoDate): IsoDate;
  };

  readonly conformance: {
    fixtures(): readonly ConformanceFixture[];
  };
}

/** Thrown when a module is asked about a date its rules do not cover. */
export class OutsideKnowledgeError extends Error {
  constructor(
    readonly countryCode: string,
    readonly on: IsoDate,
    readonly knowledgeFrom: IsoDate,
    readonly knowledgeUntil: IsoDate,
  ) {
    super(
      `Country module ${countryCode} has no verified rules for ${on} (known range: ${knowledgeFrom} to ${knowledgeUntil}).`,
    );
    this.name = 'OutsideKnowledgeError';
  }
}

/**
 * A scenario with an expected answer that a module ships about itself. The
 * conformance suite runs every fixture of every module the same way.
 */
export type ConformanceFixture =
  | {
      readonly kind: 'tax_code_rate';
      readonly name: string;
      readonly on: IsoDate;
      readonly taxCodeKey: string;
      /** `null` means the code must not be offered on that date. */
      readonly expectRate: BasisPoints | null;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'tax_code_lines';
      readonly name: string;
      readonly on: IsoDate;
      readonly taxCodeKey: string;
      /** Compared as a set. */
      readonly expectLines: readonly TaxReportLine[];
      /** The code's own flag, defaulting to true when the module leaves it out. */
      readonly expectInputDeductible: boolean;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'chart_account_line';
      readonly name: string;
      readonly schemeKey: string;
      readonly on: IsoDate;
      readonly accountKey: string;
      /** Compared as a set. */
      readonly expectLines: readonly ReportLineRef[];
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'chart_account_deductible';
      readonly name: string;
      readonly schemeKey: string;
      readonly on: IsoDate;
      readonly accountKey: string;
      /** `null` means no cap (fully deductible). */
      readonly expectBasisPoints: BasisPoints | null;
      readonly source: SourceRef;
    }
  | {
      /**
       * Every account of the given kinds has exactly one line of the given
       * form. This is a rule of a module's template, not of the interface:
       * the core cannot know which forms need it.
       */
      readonly kind: 'chart_report_coverage';
      readonly name: string;
      readonly schemeKey: string;
      readonly on: IsoDate;
      readonly kinds: readonly ChartAccountKind[];
      readonly formKey: string;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'tax_point_date';
      readonly name: string;
      readonly input: TaxPointInput;
      readonly expectDate: IsoDate;
      readonly expectAssumed: boolean;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'rate_date';
      readonly name: string;
      readonly input: RateDateInput;
      readonly expectDate: IsoDate;
      readonly expectAssumed: boolean;
      /** If set, the code must be offered (and have this rate) on the resulting date; `null` means it must not be offered. */
      readonly taxCodeKey?: string;
      readonly expectRate?: BasisPoints | null;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'form_version';
      readonly name: string;
      readonly on: IsoDate;
      readonly formKey: string;
      /** `null` means no version of the form covers that date. */
      readonly expectVersion: string | null;
      readonly expectStatus?: FormVersion['status'];
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'threshold';
      readonly name: string;
      readonly monitorKey: string;
      readonly amount: MinorUnits;
      readonly on: IsoDate;
      readonly expectStatus: ThresholdStatus;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'retention';
      readonly name: string;
      readonly recordType: RecordType;
      readonly relatesTo: IsoDate;
      readonly expectRetainUntil: IsoDate;
      readonly source: SourceRef;
    };

export interface ConformanceFailure {
  readonly fixture: string;
  readonly message: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string): value is IsoDate {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Checks a module against the structural rules of the interface and runs its
 * own fixtures. Returns the failures; an empty list means the module conforms.
 */
export function runConformance(module: CountryModule): ConformanceFailure[] {
  const failures: ConformanceFailure[] = [];
  const fail = (fixture: string, message: string) => failures.push({ fixture, message });
  const { meta } = module;

  if (!/^[A-Z]{2}$/.test(meta.code)) fail('meta', `code "${meta.code}" is not an ISO 3166-1 alpha-2 code`);
  if (!isIsoDate(meta.knowledgeFrom) || !isIsoDate(meta.knowledgeUntil)) {
    fail('meta', 'knowledgeFrom and knowledgeUntil must be ISO dates');
  } else if (meta.knowledgeFrom > meta.knowledgeUntil) {
    fail('meta', 'knowledgeFrom is after knowledgeUntil');
  }

  const prefix = `${meta.code}:`;
  for (const scheme of module.taxProfile.schemes()) {
    if (!scheme.key.startsWith(prefix)) fail('taxProfile', `scheme key "${scheme.key}" lacks the "${prefix}" prefix`);
    if (scheme.forcedProfitVatTreatment !== undefined && !scheme.forcedProfitVatTreatment.source.citation) {
      fail('taxProfile', `scheme "${scheme.key}" forces a profit VAT treatment without a source`);
    }
  }

  for (const on of [meta.knowledgeFrom, meta.knowledgeUntil]) {
    if (!isIsoDate(on)) continue;
    const seen = new Set<string>();
    for (const code of module.tax.codes(on)) {
      if (!code.key.startsWith(prefix)) fail('tax', `tax code key "${code.key}" lacks the "${prefix}" prefix`);
      if (seen.has(code.key)) fail('tax', `tax code "${code.key}" is offered twice on ${on}`);
      seen.add(code.key);
      if (!Number.isInteger(code.rate) || code.rate < 0) fail('tax', `tax code "${code.key}" has a non-integer or negative rate`);
      if (!code.source.citation || !code.source.url) fail('tax', `tax code "${code.key}" has no source`);
      if (code.labels !== undefined) {
        const required = meta.locales[0];
        if (required !== undefined && (code.labels[required] ?? '').trim() === '') fail('tax', `tax code "${code.key}" has no label for ${required}`);
        for (const [locale, text] of Object.entries(code.labels)) {
          if (!meta.locales.includes(locale)) fail('tax', `tax code "${code.key}": label locale "${locale}" is not one of the module's locales`);
          if (text.trim() === '') fail('tax', `tax code "${code.key}": empty label for ${locale}`);
        }
      }
    }
  }

  if (isIsoDate(meta.knowledgeFrom)) {
    for (const code of module.tax.codes(meta.knowledgeUntil)) checkTaxCodeLines(code, prefix, fail);
    for (const scheme of module.taxProfile.schemes()) checkChart(module, scheme.key, meta.knowledgeFrom, fail);
    for (const on of [meta.knowledgeFrom, meta.knowledgeUntil]) checkForms(module, on, prefix, fail);
  }

  const fixtures = module.conformance.fixtures();
  if (fixtures.length === 0) fail('conformance', 'the module ships no fixtures');

  for (const fixture of fixtures) {
    try {
      switch (fixture.kind) {
        case 'tax_code_rate': {
          const code = module.tax.codes(fixture.on).find((c) => c.key === fixture.taxCodeKey);
          const actual = code?.rate ?? null;
          if (actual !== fixture.expectRate) {
            fail(fixture.name, `expected rate ${fixture.expectRate}, got ${actual}`);
          }
          break;
        }
        case 'tax_code_lines': {
          const code = module.tax.codes(fixture.on).find((c) => c.key === fixture.taxCodeKey);
          if (code === undefined) {
            fail(fixture.name, `tax code ${fixture.taxCodeKey} is not offered on ${fixture.on}`);
            break;
          }
          const actual = (code.reportLines ?? []).map(taxLineId).sort();
          const expected = fixture.expectLines.map(taxLineId).sort();
          if (actual.join('|') !== expected.join('|')) {
            fail(fixture.name, `expected lines [${expected.join(', ')}], got [${actual.join(', ')}]`);
          }
          if ((code.inputDeductible ?? true) !== fixture.expectInputDeductible) {
            fail(fixture.name, `expected inputDeductible ${fixture.expectInputDeductible}`);
          }
          break;
        }
        case 'chart_account_line': {
          const account = module.chart.template(fixture.schemeKey, fixture.on).find((a) => a.key === fixture.accountKey);
          if (account === undefined) {
            fail(fixture.name, `account ${fixture.accountKey} is not in the template`);
            break;
          }
          const actual = (account.reportLines ?? []).map(lineId).sort();
          const expected = fixture.expectLines.map(lineId).sort();
          if (actual.join('|') !== expected.join('|')) {
            fail(fixture.name, `expected lines [${expected.join(', ')}], got [${actual.join(', ')}]`);
          }
          break;
        }
        case 'chart_account_deductible': {
          const account = module.chart.template(fixture.schemeKey, fixture.on).find((a) => a.key === fixture.accountKey);
          if (account === undefined) {
            fail(fixture.name, `account ${fixture.accountKey} is not in the template`);
            break;
          }
          const actual = account.deductibleBasisPoints ?? null;
          if (actual !== fixture.expectBasisPoints) {
            fail(fixture.name, `expected ${fixture.expectBasisPoints}, got ${actual}`);
          }
          break;
        }
        case 'chart_report_coverage': {
          for (const account of module.chart.template(fixture.schemeKey, fixture.on)) {
            if (!fixture.kinds.includes(account.kind)) continue;
            const matching = (account.reportLines ?? []).filter((l) => l.formKey === fixture.formKey);
            if (matching.length !== 1) {
              fail(fixture.name, `${account.key} has ${matching.length} lines of ${fixture.formKey}, expected exactly 1`);
            }
          }
          break;
        }
        case 'tax_point_date': {
          const actual = module.tax.taxPointDate(fixture.input);
          if (actual.date !== fixture.expectDate || actual.assumed !== fixture.expectAssumed) {
            fail(fixture.name, `expected ${fixture.expectDate} (assumed ${fixture.expectAssumed}), got ${actual.date} (assumed ${actual.assumed})`);
          }
          break;
        }
        case 'rate_date': {
          const actual = module.tax.rateDate(fixture.input);
          if (actual.date !== fixture.expectDate || actual.assumed !== fixture.expectAssumed) {
            fail(fixture.name, `expected ${fixture.expectDate} (assumed ${fixture.expectAssumed}), got ${actual.date} (assumed ${actual.assumed})`);
          }
          if (fixture.taxCodeKey !== undefined) {
            const rate = module.tax.codes(actual.date).find((c) => c.key === fixture.taxCodeKey)?.rate ?? null;
            if (rate !== (fixture.expectRate ?? null)) fail(fixture.name, `expected rate ${fixture.expectRate ?? null} for ${fixture.taxCodeKey}, got ${rate}`);
          }
          break;
        }
        case 'form_version': {
          const found = module.forms.versions(fixture.on).filter((v) => v.formKey === fixture.formKey);
          const actual = found.length === 1 ? (found[0]?.version ?? null) : found.length === 0 ? null : `${found.length} versions`;
          if (actual !== fixture.expectVersion) fail(fixture.name, `expected version ${fixture.expectVersion}, got ${actual}`);
          else if (fixture.expectStatus !== undefined && found[0]?.status !== fixture.expectStatus) {
            fail(fixture.name, `expected status ${fixture.expectStatus}, got ${found[0]?.status}`);
          }
          break;
        }
        case 'threshold': {
          const actual = module.thresholds.evaluate(fixture.monitorKey, fixture.amount, fixture.on).status;
          if (actual !== fixture.expectStatus) {
            fail(fixture.name, `expected status ${fixture.expectStatus}, got ${actual}`);
          }
          break;
        }
        case 'retention': {
          const actual = module.retention.retainUntil(fixture.recordType, fixture.relatesTo);
          if (actual !== fixture.expectRetainUntil) {
            fail(fixture.name, `expected ${fixture.expectRetainUntil}, got ${actual}`);
          }
          break;
        }
      }
    } catch (error) {
      fail(fixture.name, `threw ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return failures;
}

const lineId = (line: ReportLineRef): string => `${line.formKey}@${line.formVersion}/${line.lineKey}`;
const taxLineId = (line: TaxReportLine): string => `${line.formKey}@${line.formVersion}/${line.lineKey}/${line.side}/${line.amount}`;

type Fail = (fixture: string, message: string) => unknown;

/** Form versions are well formed, and every report line on the date refers to one of them. */
function checkForms(module: CountryModule, on: IsoDate, prefix: string, fail: Fail): void {
  let versions: readonly FormVersion[];
  try {
    versions = module.forms.versions(on);
  } catch (error) {
    fail('forms', `versions(${on}) threw ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const known = new Set<string>();
  const formKeys = new Set<string>();
  for (const v of versions) {
    const id = `${v.formKey} ${v.version}`;
    if (!v.formKey.startsWith(prefix)) fail('forms', `form key "${v.formKey}" lacks the "${prefix}" prefix`);
    if (formKeys.has(v.formKey)) fail('forms', `form ${v.formKey} has more than one version on ${on}`);
    formKeys.add(v.formKey);
    known.add(`${v.formKey}@${v.version}`);
    if (!isIsoDate(v.validFrom) || !isIsoDate(v.validUntil)) fail('forms', `${id} has a date that is not an ISO date`);
    else if (v.validFrom > v.validUntil) fail('forms', `${id} has validFrom after validUntil`);
    if (v.status === 'assumed' && (v.assumedFrom ?? '') === '') fail('forms', `${id} is assumed but has no assumedFrom`);
    if (v.status === 'published' && v.assumedFrom !== undefined) fail('forms', `${id} is published and must not have assumedFrom`);
    if (!v.source.citation || !v.source.url) fail('forms', `${id} has no source`);
  }
  const check = (where: string, line: { formKey: string; formVersion: string }) => {
    if (!known.has(`${line.formKey}@${line.formVersion}`)) {
      fail(where, `report line refers to ${line.formKey} version ${line.formVersion}, which forms.versions(${on}) does not return`);
    }
  };
  for (const code of module.tax.codes(on)) for (const line of code.reportLines ?? []) check(`tax ${code.key}`, line);
  for (const scheme of module.taxProfile.schemes()) {
    for (const account of module.chart.template(scheme.key, on)) {
      for (const line of account.reportLines ?? []) check(`chart ${scheme.key}: ${account.key}`, line);
    }
  }
}

function checkTaxCodeLines(code: TaxCode, prefix: string, fail: Fail): void {
  const lines = code.reportLines ?? [];
  if (lines.length > 0 && code.reportLinesSource === undefined) {
    fail('tax', `tax code "${code.key}" has report lines but no reportLinesSource`);
  }
  if (code.inputDeductible !== undefined && code.direction === 'output') {
    fail('tax', `tax code "${code.key}" is output-only and cannot say whether input tax is deductible`);
  }
  for (const line of lines) {
    if (!line.formKey.startsWith(prefix) || line.lineKey === '') {
      fail('tax', `tax code "${code.key}" has a malformed report line ${lineId(line)}`);
    }
    if (line.side === 'output' && code.direction === 'input') {
      fail('tax', `tax code "${code.key}" is input-only but feeds an output line`);
    }
    if (line.side === 'input' && code.direction === 'output') {
      fail('tax', `tax code "${code.key}" is output-only but feeds an input line`);
    }
    if (line.side === 'input' && code.inputDeductible === false) {
      fail('tax', `tax code "${code.key}" is not input-deductible but feeds an input line`);
    }
  }
}

/** Structural rules every module's chart template must satisfy. Which accounts need which form line is a module fixture. */
function checkChart(module: CountryModule, schemeKey: string, on: IsoDate, fail: Fail): void {
  const where = `chart ${schemeKey}`;
  const prefix = `${module.meta.code}:`;
  const requiredLocale = module.meta.locales[0];
  let accounts: readonly ChartTemplateAccount[];
  try {
    accounts = module.chart.template(schemeKey, on);
  } catch (error) {
    fail(where, `template threw ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const byKey = new Map<string, ChartTemplateAccount>();
  for (const account of accounts) {
    if (!account.key.startsWith(prefix)) fail(where, `key "${account.key}" lacks the "${prefix}" prefix`);
    if (byKey.has(account.key)) fail(where, `key "${account.key}" appears twice`);
    byKey.set(account.key, account);
  }
  const lowerKeys = new Set(accounts.map((a) => a.key.toLowerCase()));
  if (lowerKeys.size !== byKey.size) fail(where, 'two keys differ only in letter case');

  const codes = new Map(module.tax.codes(on).map((c) => [c.key, c]));
  const roles = new Map<string, string>();
  for (const account of accounts) {
    const id = `${where}: ${account.key}`;
    if (requiredLocale !== undefined && (account.labels[requiredLocale] ?? '').trim() === '') {
      fail(id, `no label for ${requiredLocale}`);
    }
    for (const [locale, text] of Object.entries(account.labels)) {
      if (!module.meta.locales.includes(locale)) fail(id, `label locale "${locale}" is not one of the module's locales`);
      if (text.trim() === '') fail(id, `empty label for ${locale}`);
    }
    if (account.parentKey !== undefined) {
      const parent = byKey.get(account.parentKey);
      if (parent === undefined) fail(id, `parent "${account.parentKey}" is not in the template`);
      else if (parent.kind !== account.kind) fail(id, 'parent has a different kind');
      const seen = new Set<string>([account.key]);
      for (let at = parent; at?.parentKey !== undefined; at = byKey.get(at.parentKey)) {
        if (seen.has(at.parentKey)) {
          fail(id, 'parent chain has a cycle');
          break;
        }
        seen.add(at.parentKey);
      }
    }
    if (account.systemRole !== undefined) {
      if (roles.has(account.systemRole)) fail(id, `system role "${account.systemRole}" is also on ${roles.get(account.systemRole)}`);
      roles.set(account.systemRole, account.key);
      if (account.visibleInSimpleMode) fail(id, 'system accounts must be hidden in simple mode');
    }
    if (account.defaultTaxCode !== undefined) {
      const code = codes.get(account.defaultTaxCode);
      if (code === undefined) fail(id, `default tax code "${account.defaultTaxCode}" is not offered on ${on}`);
      else if (account.kind === 'income' && code.direction === 'input') fail(id, 'income account defaults to an input-only tax code');
      else if (account.kind === 'expense' && code.direction === 'output') fail(id, 'expense account defaults to an output-only tax code');
    }
    if (account.deductibleBasisPoints !== undefined) {
      const bp = account.deductibleBasisPoints;
      if (!Number.isInteger(bp) || bp < 0 || bp > 10_000) fail(id, 'deductibleBasisPoints must be an integer from 0 to 10000');
      if (account.kind !== 'expense') fail(id, 'only expense accounts can have a deductibility cap');
      if (account.deductibilitySource === undefined) fail(id, 'deductibleBasisPoints without deductibilitySource');
    }
    const lines = account.reportLines ?? [];
    if (lines.length > 0) {
      if (account.kind !== 'income' && account.kind !== 'expense') fail(id, 'only income and expense accounts feed form lines');
      if (account.source === undefined) fail(id, 'report lines without source');
      for (const line of lines) {
        if (!line.formKey.startsWith(prefix) || line.lineKey === '') fail(id, `malformed report line ${lineId(line)}`);
      }
    }
  }

  const system = module.chart.systemAccounts(schemeKey);
  for (const [role, key] of Object.entries(system)) {
    if (key === undefined) continue;
    if (byKey.get(key)?.systemRole !== role) fail(where, `systemAccounts maps ${role} to ${key}, which does not carry that role`);
  }
  for (const [role, key] of roles) {
    if (system[role as SystemRole] !== key) fail(where, `account ${key} has role ${role} that systemAccounts does not list`);
  }
}
