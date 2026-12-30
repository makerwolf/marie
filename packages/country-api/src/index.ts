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

import type { BookingFileProgram } from './booking-file.js';

export { NO_INVOICING } from './no-invoicing.js';
export * from './booking-file.js';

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
   * False for a code that only fits money received without an invoice (a grant, damages): invoices and estimates never offer it
   * and refuse it. Absent means the code may be used on an invoice (when its direction allows it).
   */
  readonly forInvoices?: boolean;
  /**
   * For an output code whose supplies belong in the recapitulative statement (ADR-0051, slice 5): which kind of line they make there.
   * `goods`: intra-Community supply of goods; `service`: a service to a business in another member state whose recipient owes the tax;
   * `triangular`: a triangular transaction. Absent: the supplies of the code are not reported.
   */
  readonly recapitulativeKind?: RecapitulativeKind;
  /**
   * For an exempt output code: whether the turnover counts towards the small-business limit (§ 6 Abs 1 Z 27 UStG leaves some exempt
   * turnover out). Absent: not stated (counts). The monitor `AT:small_business_turnover` reads it; turnover from auxiliary transactions
   * (Hilfsgeschäfte), which Z 27 also leaves out, is not modelled (the monitor names it among the unknowns).
   */
  readonly countsForSmallBusinessLimit?: boolean;
  /**
   * For an output code: the supply is exempt without a right to deduct input tax on the expenses that belong to it. Only a hint for
   * screens ("choose the non-deductible code for such expenses"); the core excludes and apportions nothing. Absent: not stated.
   */
  readonly noInputDeduction?: boolean;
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

/** What a supply is, for the recapitulative statement: it decides the period (goods by the invoice, services by the day of performance). */
export type RecapitulativeKind = 'goods' | 'service' | 'triangular';

/** A period of the recapitulative statement: a calendar month (`number` 1 to 12) or quarter (1 to 4). */
export interface RecapitulativePeriod {
  readonly kind: 'month' | 'quarter';
  readonly year: number;
  readonly number: number;
}

/**
 * The rules of the recapitulative statement ("Zusammenfassende Meldung", ADR-0051 slice 5) as data and pure functions. A module
 * without it has no statement. None of the functions reads storage; the dates they take are business dates.
 */
export interface RecapitulativeStatementRules {
  /** Name of the form or report by locale ("Zusammenfassende Meldung (ZM)"). */
  readonly formName: LocalizedText;
  /** Where the person files it by locale ("FinanzOnline"). MARIE transmits nothing. */
  readonly portal: LocalizedText;
  /** Whether a period without any supply is filed (false: nothing is filed for an empty period). */
  readonly emptyPeriodFiled: boolean;
  /** Month or quarter for a tax profile (the scheme key and the filing frequency of the VAT return). */
  periodKind(profile: { readonly schemeKey: string; readonly vatFilingFrequency: 'monthly' | 'quarterly' | 'none' }): 'month' | 'quarter';
  /**
   * The period a supply is reported in. Goods: the period of the invoice's issue date, at the latest the period in which the month after
   * the supply month ends; services: the period in which the service was performed. Throws `OutsideKnowledgeError` outside the knowledge range.
   */
  periodOf(input: { readonly kind: RecapitulativeKind; readonly periodKind: 'month' | 'quarter'; readonly issueDate: IsoDate; readonly supplyDate: IsoDate }): RecapitulativePeriod;
  /** First and last day of a period. */
  periodDates(period: RecapitulativePeriod): { readonly from: IsoDate; readonly to: IsoDate };
  /** The amount as typed into the statement: whole currency units, the minor units cut off (not rounded), towards zero. */
  wholeUnits(minor: MinorUnits): number;
  /** The last day to file a period. */
  dueDate(period: RecapitulativePeriod): IsoDate;
  /**
   * Whether a VAT ID with this prefix (the first two letters as written in the ID, Greece `EL`) is one a supply of this kind may be reported
   * under: the prefix of another EU member state (not the module's own country: the module's caller excludes that). Format only.
   */
  isReportableVatIdPrefix(prefix: string, kind: RecapitulativeKind): boolean;
  readonly sources: readonly SourceRef[];
}

/** On what the tax of a supply falls due: payments (`cash`) or the invoice / supply (`accrual`). */
export type VatBasis = 'cash' | 'accrual';

export interface TaxPointInput {
  readonly category: TaxCategory;
  readonly vatBasis: VatBasis;
  readonly paymentDate: IsoDate;
  /** Date of the supply, or the end of the service period. */
  readonly supplyDate?: IsoDate;
  /** Date of the invoice or credit note (the document date, not the payment). */
  readonly invoiceDate?: IsoDate;
  /** `input`: a purchase or expense (input tax); `output`: a sale. */
  readonly side: 'input' | 'output';
  /**
   * The line reduces the consideration of an earlier supply (credit note,
   * discount, refund). Such a change belongs to the period of the change
   * (ADR-0021).
   */
  readonly considerationChange?: boolean;
}

export interface TaxPointResult {
  /** The date the tax belongs to (`tax_point_date` on a journal line). */
  readonly date: IsoDate;
  /**
   * True when the rule needs a date the caller did not give and the module
   * used a stand-in (for example the payment date). The caller should tell the user.
   */
  readonly assumed: boolean;
  /** When `assumed`: the dates the rule needed and did not get, so the caller can name them. */
  readonly missing?: readonly ('supply_date' | 'invoice_date')[];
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

/**
 * A threshold monitor (ADR-0051, section 4): a limit of the law that a person approaches without a notice from anyone (the small-business limit,
 * the VAT return period, the cash register, the duty to keep books). The module declares it; the core measures; the module evaluates.
 * A monitor never changes the tax profile.
 */
export interface ThresholdMonitor {
  /** Stable key, e.g. `AT:small_business_turnover`. */
  readonly key: string;
  /** Short names by locale; the module's first locale is required. */
  readonly labels: Readonly<Record<string, string>>;
  /** The keys of the VAT schemes the monitor is shown for. */
  readonly schemes: readonly string[];
  /** Where the limits and rules of the monitor come from. */
  readonly sources: readonly SourceRef[];
}

/** `ok`; `near`: from 80 % of a limit (a constant of the module); `tolerance`: above the limit, inside a tolerance the law gives; `exceeded`; `info`: no limit is at stake, the monitor only informs. */
export type MonitorState = 'ok' | 'near' | 'tolerance' | 'exceeded' | 'info';

/**
 * One month of turnover as the core measured it, in the base currency, per tax code and income category. `taxCode` and `categoryKey` are null where
 * the booking knows none (income booked without a document, a year imported as closed). `basis` says how the date was found: `supply` (the day of the
 * supply: issued invoices, income receipts) or `payment` (the day of the booking).
 */
export interface MonitorTurnoverRow {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
  readonly taxCode: string | null;
  /** The template key of the income account the amount sits on; null: the account has none. */
  readonly categoryKey: string | null;
  readonly net: MinorUnits;
  readonly gross: MinorUnits;
  readonly basis: 'supply' | 'payment';
}

/** Money received in cash (the system account `cash`) in one month, from income events. */
export interface MonitorCashRow {
  readonly year: number;
  readonly month: number;
  readonly amount: MinorUnits;
}

/** What the core hands a monitor: the measures of the year of `on` and the two years before, up to `on`, and the tax profile of `on`. */
export interface MonitorInput {
  readonly on: IsoDate;
  readonly currency: string;
  /** The VAT scheme and the filing frequency of the tax profile in force on `on`. */
  readonly schemeKey: string;
  readonly vatFilingFrequency: 'monthly' | 'quarterly' | 'none';
  /** The calendar years among the year of `on` and the two before in which a tax profile existed. */
  readonly taxProfileYears: readonly number[];
  readonly turnover: readonly MonitorTurnoverRow[];
  readonly cash: readonly MonitorCashRow[];
  /** Documents in another currency than the base currency that the measures left out. */
  readonly foreignCurrencyDocuments: number;
}

export type MonitorFactValue = string | number | boolean;

export interface MonitorFact {
  readonly key: string;
  readonly value: MonitorFactValue;
}

/** What a monitor says. All amounts are minor units of `currency`. */
export interface MonitorEvaluation {
  readonly state: MonitorState;
  /** The figure that is compared with the limit. */
  readonly amount: MinorUnits;
  readonly limit: MinorUnits;
  /** `limit - amount`; negative above the limit. */
  readonly distance: MinorUnits;
  readonly currency: string;
  /** Key of the sentence that explains the state; the text lives with the screens. */
  readonly messageKey: string;
  /** Figures and findings behind the state. Values are amounts (minor units), counts, dates (ISO) or flags. */
  readonly facts: readonly MonitorFact[];
  /** Codes of what the figure does not know. */
  readonly unknowns: readonly string[];
  /** What follows from the state, and from when (when it is known). */
  readonly consequence?: { readonly key: string; readonly from?: IsoDate };
  readonly sources: readonly SourceRef[];
}

export type ChartAccountKind = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

/**
 * What the posting rules need to find without the user choosing: the module
 * names the template account that plays each role. Minimal set for cash-basis
 * accounting with VAT treated net (docs/spikes/0011-at-chart-tax-codes-notes.md).
 */
export type SystemRole = 'bank' | 'cash' | 'vat_payable' | 'vat_input' | 'private' | 'suspense' | 'opening_balance' | 'fixed_assets' | 'owed_tax';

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

/** How a counterparty was recognised as the tax office: `name`; `iban` (the published list); `iban_other_period` (a list for another date); `iban_form` (only the form of the number, not on the list). */
export type TaxOfficeBasis = 'name' | 'iban' | 'iban_other_period' | 'iban_form';

export interface TaxOfficeRecognition {
  readonly recognised: boolean;
  readonly basis: TaxOfficeBasis | null;
}

/** What a code of the remittance means for the tax account; `charges` is surcharge or interest whose tax is not named, `other` an unknown code. */
export type TaxOfficeSegmentKind = 'vat' | 'income_tax' | 'income_tax_charges' | 'charges' | 'other';

export type TaxOfficePeriod =
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'quarter'; readonly year: number; readonly quarter: number }
  | { readonly kind: 'year'; readonly year: number };

/** One settlement instruction of a remittance: the code of the kind of tax and, only when an unambiguous pattern was found, its period. */
export interface TaxOfficeSegment {
  /** Upper case, as written (for example "U", "E", "SZA"). */
  readonly code: string;
  readonly kind: TaxOfficeSegmentKind;
  readonly period: TaxOfficePeriod | null;
}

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
  /** Values of the form's declared parameters (`forms.parameters`) that the rules of the form need; absent means none given. */
  readonly parameters?: Readonly<Record<string, string>>;
}

/**
 * An extra fact a form needs besides what the ledger holds and besides the tax number, declared by the country module so that
 * the commands and screens stay country-neutral (Austria: the number of the § 6 Abs 1 UStG provision for line 020, key `exemptSection`).
 * The module validates the value; the ledger passes it through and stores it with a prepared return.
 */
export interface FormParameter {
  readonly key: string;
  /** Name of the field by locale (the module's first locale is required). */
  readonly labels: Readonly<Record<string, string>>;
  /** A sentence that says what to enter and why, by locale. */
  readonly hints: Readonly<Record<string, string>>;
  /** The parameter is needed when this form line is not zero. Absent: the parameter is never required by a line. */
  readonly neededWhenLine?: string;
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
  /**
   * Plain-language examples of what belongs to the category, by locale, shown when a person chooses one. An illustration,
   * not a legal statement. Optional; a locale without a text shows none.
   */
  readonly examples?: Readonly<Record<string, string>>;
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

/** A text in each language the module offers; the module's first locale is always present. */
export type LocalizedText = Readonly<Record<string, string>>;

export type SupplyKind = 'service' | 'goods';

/** What the tax-code resolver needs to know about one supply. */
export interface SupplyContext {
  /** Key of the seller's VAT scheme valid on the date of supply, e.g. `AT:standard`. */
  readonly sellerScheme: string;
  /** Date of supply, or the end of the service period. */
  readonly supplyDate: IsoDate;
  /** ISO 3166-1 alpha-2; absent when the buyer's country is unknown. */
  readonly buyerCountry?: string | undefined;
  /** The buyer is a business (or a legal person) acting as such. */
  readonly buyerIsBusiness: boolean;
  /** The buyer's VAT identification number is on record. */
  readonly buyerHasVatId: boolean;
  readonly kind: SupplyKind;
}

export interface TaxSuggestion {
  readonly taxCodeKey: string;
  /** Why this code, in each language. */
  readonly reason: LocalizedText;
  /** Notes the invoice must carry with this code (keys of `invoiceRules.requiredNotes`). */
  readonly noteKeys: readonly string[];
  /** The code the user gets without choosing; at most one suggestion is the default. */
  readonly isDefault: boolean;
  readonly source: SourceRef;
}

export interface TaxResolution {
  /** Ranked, best first. Empty when the module has no verified rule for the case. */
  readonly suggestions: readonly TaxSuggestion[];
  /** Set when `suggestions` is empty: why nothing is suggested. The user picks a code by hand. */
  readonly noSuggestionReason?: LocalizedText;
}

export type IssueSeverity = 'error' | 'warning';

/** One finding of the invoice rules. `path` points into the document, e.g. `buyer.vatId` or `lines[2].description`. */
export interface InvoiceIssue {
  readonly severity: IssueSeverity;
  readonly path: string;
  /** Stable key, e.g. `AT:invoice.buyer_vat_id_missing`. */
  readonly messageKey: string;
  readonly message: LocalizedText;
  readonly source: SourceRef;
}

export interface InvoiceParty {
  readonly name: string;
  readonly address: { readonly line1: string; readonly line2?: string | undefined; readonly postCode: string; readonly city: string; readonly countryCode: string };
  readonly vatId?: string | undefined;
  readonly taxNumber?: string | undefined;
  /** Counterparty only: a business (or legal person); the seller is always one. */
  readonly isBusiness?: boolean | undefined;
}

export interface InvoiceLineFacts {
  readonly description: string;
  readonly quantityMilli: number;
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly category: TaxCategory;
  readonly net: MinorUnits;
  readonly tax: MinorUnits;
}

/** The document as the country rules see it: a draft being checked, or the frozen snapshot being printed. */
export interface InvoiceFacts {
  readonly type: 'invoice' | 'cancellation';
  /** The kind of invoice (ADR-0023); absent: an ordinary invoice. */
  readonly kind?: 'regular' | 'advance' | 'final' | undefined;
  /** Advance invoice: what the document says about the time of supply (`dated`: the service dates are the expected period; `none_agreed`); absent: nothing said yet. */
  readonly expectedSupply?: 'dated' | 'none_agreed' | undefined;
  /** Final invoice: the advance invoices it names with what was received on each (gross, minor units; 0 when nothing was received). */
  readonly advances?: readonly { readonly number: string; readonly issueDate: IsoDate; readonly receivedGross: MinorUnits }[] | undefined;
  readonly number?: string | undefined;
  readonly issueDate?: IsoDate | undefined;
  readonly serviceFrom?: IsoDate | undefined;
  readonly serviceTo?: IsoDate | undefined;
  readonly currency: string;
  readonly seller: InvoiceParty;
  readonly buyer: InvoiceParty;
  readonly lines: readonly InvoiceLineFacts[];
  readonly netTotal: MinorUnits;
  readonly taxTotal: MinorUnits;
  readonly grossTotal: MinorUnits;
  /** A cancellation names the invoice it cancels. */
  readonly cancels?: { readonly number: string; readonly issueDate: IsoDate } | undefined;
  /**
   * An invoice issued again under the same number replaces a version that had already left the business: the date of
   * that earlier version. The document then carries a note saying so.
   */
  readonly replaces?: { readonly issueDate: IsoDate } | undefined;
}

/** An estimate as the country rules see it. */
export interface EstimateFacts {
  /** The customer is a business (or legal person); false: a consumer. */
  readonly buyerIsBusiness: boolean;
  /** Every text of its own that is printed around the lines: title, texts above and below, payment terms, footer of the business, texts of the layout. */
  readonly texts: readonly string[];
}

export interface InvoiceContext {
  /** VAT scheme of the seller on the date of supply. */
  readonly sellerScheme: string;
  /** The date the rules are applied on (normally the date of issue). */
  readonly on: IsoDate;
  /** How the seller's VAT is taxed on the date of supply (`cash`: by received payments; `accrual`: by agreed consideration). Needed for advance and final invoices. */
  readonly vatBasis?: VatBasis | undefined;
}

/** Whether the module can issue advance and final invoices for a way of taxation (ADR-0023). */
export type AdvanceFinalSupport = { readonly supported: true } | { readonly supported: false; readonly reason: LocalizedText };

export interface InvoiceNote {
  /** Stable key, e.g. `AT:invoice_note.recipient_liable`. */
  readonly key: string;
  /** The text to print, in each language. */
  readonly texts: LocalizedText;
  /** The wording is a proposal of MARIE that no tax advisor has confirmed; the law prescribes none. */
  readonly wordingNeedsReview: boolean;
  readonly source: SourceRef;
}

export interface NumberingConstraints {
  /** Longest printed number MARIE accepts (a technical limit, not a legal one). */
  readonly maxLength: number;
  /** Characters allowed in a printed number. */
  readonly allowedCharacters: RegExp;
  /** The number must identify the invoice once and be consecutive within its series. */
  readonly consecutiveWithinSeries: true;
  /** Several series (prefixes, yearly restarts) are allowed when each number stays unique. */
  readonly multipleSeriesAllowed: boolean;
  readonly source: SourceRef;
}

export type IdentifierKind = 'vat_id' | 'tax_number';

export interface IdentifierCheck {
  readonly valid: boolean;
  /** Only the syntax is checked. A check digit is verified only where the module found its algorithm in an official source. */
  readonly level: 'format';
  /** The normalised form (upper case, no spaces) when valid. */
  readonly normalized?: string;
  readonly message?: LocalizedText;
  /** False where the module could not verify the format against an official source: callers show a hint, never an error. */
  readonly formatVerified: boolean;
}

export const INVOICE_LABEL_KEYS = [
  'title.invoice', 'title.cancellation', 'title.estimate', 'estimateNumber', 'estimateDate', 'validUntil', 'number', 'issueDate', 'serviceDate', 'servicePeriod', 'dueDate', 'customerVatId',
  // the contact person and the customer's reference (ADR-0071)
  'attention', 'yourReference',
  'sellerVatId', 'sellerTaxNumber', 'position', 'description', 'quantity', 'unit', 'unitPrice', 'discount', 'vatRate', 'amount',
  'net', 'vat', 'gross', 'total', 'netByRate', 'paymentTerms', 'iban', 'bic', 'accountHolder', 'bank', 'paymentReference', 'page',
  'carriedForward', 'carriedOver', 'cancelsInvoice', 'companyRegister', 'phone', 'email', 'web', 'draft', 'reference',
  'unit.piece', 'unit.hour', 'unit.day', 'unit.month', 'unit.flat', 'unit.km', 'unit.set',
  'unit.minute', 'unit.week', 'unit.year', 'unit.m', 'unit.lfm', 'unit.m2', 'unit.m3', 'unit.g', 'unit.kg', 'unit.t', 'unit.l', 'priceNet', 'priceGross', 'issuedAs',
  // advance and final invoices (ADR-0023)
  'title.advance', 'title.final', 'expectedSupply', 'noSupplyTimeAgreed', 'deductionsHeading', 'advanceInvoice', 'deductedTotal', 'amountDue',
  // a discount on the whole document (ADR-0037)
  'linesTotal', 'netAfterDiscount',
  // a payment QR code (ADR-0039)
  'scanToPay',
  // the last column of the line table (ADR-0050); layouts frozen before 2026-12-16 print `amount`
  'lineTotal',
] as const;
export type InvoiceLabelKey = (typeof INVOICE_LABEL_KEYS)[number];
/** The fixed words of the printed invoice. Keys are shared by every module; values are the module's own wording. */
export type InvoiceLabelTable = Readonly<Record<InvoiceLabelKey, string>>;

/**
 * What the asset register needs from a country (ADR-0028). A module without it offers no capitalising: the core answers
 * `assets_not_supported`.
 */
export interface AssetClassRule {
  /** Stable key, prefixed with the country code, e.g. `AT:asset.computer`. */
  readonly key: string;
  readonly labels: LocalizedText;
  /** A useful life in whole years the person is offered. A suggestion, not a statement of the law unless `source` says so. */
  readonly proposedLifeYears: number;
  /** The shortest useful life the law allows for the class, enforced by the core; absent when there is none. */
  readonly minLifeYears?: number;
  /** Source of `minLifeYears`; required with it. */
  readonly source?: SourceRef;
}

/** The last day of the year up to which an asset put into service gets the full yearly amount in its first year. */
export interface HalfYearRule {
  readonly fullYearUpToMonth: number;
  readonly fullYearUpToDay: number;
  readonly source: SourceRef;
}

export interface CapitaliseSuggestion {
  /** `capitalise`: above the low-value limit, the asset must be capitalised. `choice`: up to it, either way. */
  readonly suggestion: 'capitalise' | 'choice';
  readonly limit: MinorUnits;
  /** What the limit is compared with: net when the input tax of the line is deductible, gross otherwise. */
  readonly basis: 'net' | 'gross';
}

export interface AssetRules {
  /** Largest cost of an asset that may be deducted at once, minor units of the base currency. */
  readonly lowValueLimit: MinorUnits;
  readonly lowValueSource: SourceRef;
  /** Template key of the expense category a low-value asset is booked on (the core refuses it above the limit). */
  readonly lowValueCategoryKey: string;
  /**
   * Template keys of expense categories whose receipts buy no asset (rent, insurance, wages ...). A help for screens that offer the
   * asset choice only where it can make sense; the booking refuses nothing because of it. Must not contain `lowValueCategoryKey`.
   */
  readonly neverAssetCategoryKeys: readonly string[];
  /** Template key of the expense category the yearly depreciation is booked on (ADR-0028, slice 2). */
  readonly depreciationCategoryKey: string;
  /** Template key of the expense category the book value of a disposed asset is booked on (ADR-0028, slice 3; Austria: E 1a line 9210). */
  readonly bookValueDisposedCategoryKey: string;
  /** Template key of the income category the proceeds of a sold asset are booked on (ADR-0028, slice 3; Austria: E 1a line 9060). */
  readonly saleProceedsCategoryKey: string;
  readonly classes: readonly AssetClassRule[];
  readonly halfYear: HalfYearRule;
  /** `cost` is the cost of the line (net plus any input tax that is not deductible); `deductible` says whether its input tax is. */
  suggestCapitalise(cost: MinorUnits, deductible: boolean): CapitaliseSuggestion;
}

export type RecordType = 'journal' | 'receipt' | 'issued_invoice' | 'bank_statement';

/**
 * A statement of the business that must stand on the first page of an outgoing document (ADR-0050, section 3). Defined here, not
 * imported: this package depends on nothing. It has the same members as `RequiredSellerStatement` of @marie/einvoice.
 */
export type RequiredSellerStatement = 'name' | 'address' | 'vatId' | 'taxNumber' | 'companyRegister';

/** What of the business's data decides which statements are required: whether it holds an identifier or a register number. */
export interface SellerStatementFacts {
  readonly vatId: string | null;
  readonly taxNumber: string | null;
  readonly companyRegisterNumber: string | null;
}

/** Where a line of an annual profit form lies: the profit calculation has income, expense, correction and allowance blocks. */
export type AnnualProfitSection = 'income' | 'expense' | 'correction' | 'allowance';

/** One line of an annual profit form (Austria: E 1a), in form order. */
export interface AnnualProfitLine {
  /** The number or key of the line on the form, e.g. `9230`. */
  readonly lineKey: string;
  readonly section: AnnualProfitSection;
  /** The wording by locale; the module's first locale is required. */
  readonly labels: LocalizedText;
  /** Whether the books can fill the line: a template category feeds it, or it is derived from the books (corrections, VAT presentation). A line that is not kept is shown as such and left to the person. */
  readonly kept: boolean;
  /** Citation of the form guide behind the line. */
  readonly source: SourceRef;
}

/**
 * The annual profit form of a year for a cash-basis taxpayer: the lines in form order and the few rules the report needs that are
 * not in the chart template (which line takes what a category does not name, which line corrects which, how the VAT is presented, the
 * basic allowance). Which line a category feeds stays `chart.template(...)[].reportLines`.
 */
export interface AnnualProfitForm {
  readonly formKey: string;
  readonly version: string;
  /** `assumed`: no form of this year was published and the lines of `assumedFrom` are carried over. */
  readonly status: 'published' | 'assumed';
  readonly assumedFrom?: string;
  readonly source: SourceRef;
  /** The name of the online portal the figures are typed into (Austria: FinanzOnline); absent: not named. */
  readonly filingPortal?: string;
  readonly lines: readonly AnnualProfitLine[];
  /** The "usual choice" for what has no line of its own, per kind (Austria: 9090 and 9230); nothing is assigned to it silently. */
  readonly residualLines: { readonly income: string; readonly expense: string };
  /** Template keys of the categories that feed the residual lines: the usual choice for an account that has no line (Austria: AT:ea.revenue_other, AT:ea.other_expenses). */
  readonly residualCategories: { readonly income: string; readonly expense: string };
  /** Lines that are mandatory fields of the form: a person sees them even when both years are 0 (Austria: 9040 and 9050, E 2 notes 18 and 19). */
  readonly mandatoryLines: readonly string[];
  /**
   * The correction line for the part of a line that the law does not allow (Austria: 9280 for 9200). The report shows the line in
   * full and raises the profit by the non-deductible share of its accounts (`deductibleBasisPoints`) in the correction line.
   */
  readonly nonDeductibleCorrections: readonly { readonly lineKey: string; readonly correctionLineKey: string; readonly source: SourceRef }[];
  /**
   * The net presentation of the VAT under the gross method (Austria: E 2 note 24): lines for the VAT received, the VAT paid on
   * purchases, a payment to the tax office and a credit from it. Absent: the form has no such presentation.
   */
  readonly vatNetPresentation?: {
    readonly received: string;
    readonly paid: string;
    readonly taxOfficePayment: string;
    readonly taxOfficeCredit: string;
    readonly source: SourceRef;
  };
  /** The basic allowance proposed below the profit: a share of it, at most a cap per person and year. */
  readonly allowance?: {
    readonly lineKey: string;
    readonly rateBp: BasisPoints;
    /** Minor units. */
    readonly capAmount: MinorUnits;
    readonly source: SourceRef;
  };
}

/** What a kind of purchase usually is in the country's books: a category of the chart template and a tax code, both by key. A proposal a person checks. */
export interface PurchaseProposal {
  readonly categoryKey: string;
  readonly taxCodeKey: string;
  readonly source: SourceRef;
}

export interface CountryModule {
  readonly meta: CountryMeta;

  readonly taxProfile: {
    schemes(): readonly VatScheme[];
    /**
     * Where the country's rule on changing the treatment of VAT in the profit calculation is written (a citation and, where useful, how well it was
     * checked). The core names it in the messages that refuse such a change; without it the messages name no source.
     */
    readonly profitVatTreatmentRuleSource?: string;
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
    /**
     * Ranked tax codes for a supply, with the reasons and the notes the invoice needs. Only cases whose rule the module
     * has verified get a suggestion; for every other case `suggestions` is empty and says so.
     * Throws `OutsideKnowledgeError` outside the knowledge range.
     */
    resolve(context: SupplyContext): TaxResolution;
  };

  readonly invoiceRules: {
    /** What is missing or doubtful on an invoice. An `error` blocks issuing; a `warning` needs an acknowledgement. */
    validate(document: InvoiceFacts, context: InvoiceContext): readonly InvoiceIssue[];
    /** What is doubtful on an estimate before it is issued. An estimate is no invoice: `validate` is not asked about it. */
    validateEstimate(estimate: EstimateFacts): readonly InvoiceIssue[];
    /** The notes the invoice must print. */
    requiredNotes(document: InvoiceFacts, context: InvoiceContext): readonly InvoiceNote[];
    /** Whether reduced contents suffice (a small-amount invoice, a small business). */
    simplified(document: InvoiceFacts, context: InvoiceContext): boolean;
    /** Whether advance and final invoices are supported for the seller's way of taxation (`context.vatBasis`); when not, the reason in each language (ADR-0023). */
    advanceFinalSupport(context: InvoiceContext): AdvanceFinalSupport;
    numbering(): NumberingConstraints;
    /** The statements of the business that must stand on the first page of an outgoing document, given what the business's data holds (ADR-0050). */
    requiredSellerStatements(seller: SellerStatementFacts): readonly RequiredSellerStatement[];
    /** Template key of the income account a new invoice line of this kind is booked on unless the user chooses another, if the chart has one. */
    defaultIncomeAccount(schemeKey: string, kind: SupplyKind): string | undefined;
  };

  readonly identifiers: {
    validate(kind: IdentifierKind, value: string, country: string): IdentifierCheck;
  };

  readonly invoiceTexts: {
    /** The words printed on an issued invoice, by locale; no legal claim. An unknown locale gets the module's first. */
    labels(locale: string): InvoiceLabelTable;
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
    /**
     * The extra parameters of a form version besides the tax number (`ExportFormInput.parameters`, `FinalizeFormInput.parameters`).
     * A key that is not declared is refused by the commands. Absent or empty: the form needs none.
     */
    parameters?(formKey: string, formVersion: string): readonly FormParameter[];
    /** The wording of every line of a form version, by line key and then by locale. Empty for a form the module does not have. */
    lineLabels(formKey: string, formVersion: string): Readonly<Record<string, Readonly<Record<string, string>>>>;
    /**
     * The file for submitting the form. Throws `FormError`: `period_not_supported`
     * when the module has no file format for the period (the figures from
     * `finalize` still stand), `invalid_parameters`, `checks_failed`.
     */
    exportFile(input: ExportFormInput): FormExport;
    /**
     * The last day to submit (and pay) the form for a periodic return period,
     * with the rule it follows; `undefined` for a form without a rule. Pure:
     * does not throw outside the knowledge range.
     */
    dueDate(formKey: string, period: ReturnPeriod): { readonly date: IsoDate; readonly source: SourceRef } | undefined;
  };

  /** The recapitulative statement (Austria: ZM); absent in a module without one (ADR-0051 slice 5). */
  readonly recapitulativeStatement?: RecapitulativeStatementRules;

  /** The annual profit form of a year (the E 1a in Austria); absent in a module without one (ADR-0051). */
  readonly annualReport?: {
    /** The form of a calendar year, or `undefined` for a year the module does not know. Does not throw. */
    form(year: number): AnnualProfitForm | undefined;
  };

  readonly thresholds: {
    monitors(schemeKey: string): readonly ThresholdMonitor[];
    /**
     * What the monitor says for the measures. `undefined` outside the module's knowledge range (the limits are data by date, ADR-0017). Throws
     * for a key the module does not declare.
     */
    evaluate(monitorKey: string, input: MonitorInput): MonitorEvaluation | undefined;
  };

  readonly chart: {
    /** The accounts a new organization with this scheme starts from. Throws `OutsideKnowledgeError` outside the knowledge range. */
    template(schemeKey: string, on: IsoDate): readonly ChartTemplateAccount[];
    /** Which template account plays each system role. */
    systemAccounts(schemeKey: string): Readonly<Partial<Record<SystemRole, string>>>;
    /** What a parking ticket that shows no tax is proposed as (ADR-0057 "A parking ticket without tax"); absent: the module makes no proposal. */
    readonly parkingWithoutTax?: PurchaseProposal;
    /**
     * The tax code proposed for an invoice of a supplier outside the European Union that shows no tax, taken as a service to a business
     * (ADR-0057 "A supplier outside the EU without tax"); absent: the module makes no proposal.
     */
    readonly serviceFromThirdCountry?: { readonly taxCodeKey: string; readonly source: SourceRef };
  };

  /** The asset register rules on a given date; absent in a module that does not support capitalising (ADR-0028). */
  readonly assets?: {
    /** Asset rules valid on the given date. Throws `OutsideKnowledgeError` outside the knowledge range. */
    rules(on: IsoDate): AssetRules;
  };

  /**
   * What the tax account at the tax office needs from the chart (a payment or refund that is not a plain VAT payment).
   * Absent in a module that does not know such a split.
   */
  readonly taxOffice?: {
    /** Template key of the expense category for late-payment surcharges and deferral interest on the VAT (Austria: E 1a line 9230). */
    readonly vatChargesCategoryKey: string;
    /**
     * Recognising a payment to or from the tax office and reading its remittance. Pure, no storage. Absent where the module does not know
     * the forms of the remittance; then no tax-office booking is proposed.
     */
    readonly recognition?: {
      /** Whether the counterparty is the tax office: by its name, or by an account number of the authority's published list valid on `on`. */
      recognise(counterparty: { readonly name: string | null; readonly iban: string | null }, on: IsoDate): TaxOfficeRecognition;
      /** The settlement instructions (Verrechnungsweisung) found in the remittance texts; third-party text, read tolerantly, never trusted. */
      parseRemittance(texts: readonly string[]): readonly TaxOfficeSegment[];
    };
  };

  /**
   * Where the charges a bank keeps within a payment are booked (`bank_transaction.match` with charges). Absent in a module that does not say.
   */
  readonly bankCharges?: {
    /** Template key of the expense category for bank charges. */
    readonly accountTemplateKey: string;
    /** The tax code of the charges: no input tax is split off them. */
    readonly taxCodeKey: string;
  };

  /** The programs of tax advisors the module can write a booking file for (ADR-0080); absent: none. */
  readonly bookingFiles?: { programs(): readonly BookingFileProgram[] };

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
      /** If set, `missing` of the result must equal it (absent `missing` counts as empty). */
      readonly expectMissing?: readonly ('supply_date' | 'invoice_date')[];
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
      readonly input: MonitorInput;
      readonly expectState: MonitorState;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'tax_resolution';
      readonly name: string;
      readonly context: SupplyContext;
      /** The default suggestion's key, or `null` when the module must offer none. */
      readonly expectDefault: string | null;
      readonly expectNoteKeys?: readonly string[];
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'invoice_rules';
      readonly name: string;
      readonly document: InvoiceFacts;
      readonly context: InvoiceContext;
      /** `severity path` pairs that must be reported, compared as a set. */
      readonly expectIssues: readonly string[];
      readonly expectNoteKeys: readonly string[];
      readonly expectSimplified: boolean;
      readonly source: SourceRef;
    }
  | {
      readonly kind: 'identifier';
      readonly name: string;
      readonly identifierKind: IdentifierKind;
      readonly value: string;
      readonly country: string;
      readonly expectValid: boolean;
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

function shiftIsoDay(iso: IsoDate, days: number): IsoDate {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function checkTaxOffice(module: CountryModule, prefix: string, fail: (fixture: string, message: string) => void): void {
  const key = module.taxOffice?.vatChargesCategoryKey ?? '';
  if (!key.startsWith(prefix)) fail('tax_office', `VAT charges category key "${key}" lacks the "${prefix}" prefix`);
  const { knowledgeFrom } = module.meta;
  if (!isIsoDate(knowledgeFrom)) return;
  for (const scheme of module.taxProfile.schemes()) {
    if (!module.chart.template(scheme.key, knowledgeFrom).some((account) => account.key === key)) fail('tax_office', `VAT charges category "${key}" is missing from chart template "${scheme.key}"`);
  }
}

function checkBankCharges(module: CountryModule, prefix: string, fail: (fixture: string, message: string) => void): void {
  const { accountTemplateKey: key, taxCodeKey } = module.bankCharges ?? { accountTemplateKey: '', taxCodeKey: '' };
  if (!key.startsWith(prefix)) fail('bank_charges', `bank charges category key "${key}" lacks the "${prefix}" prefix`);
  const { knowledgeFrom } = module.meta;
  if (!isIsoDate(knowledgeFrom)) return;
  if (!module.tax.codes(knowledgeFrom).some((code) => code.key === taxCodeKey)) fail('bank_charges', `bank charges tax code "${taxCodeKey}" is unknown`);
  for (const scheme of module.taxProfile.schemes()) {
    if (!module.chart.template(scheme.key, knowledgeFrom).some((account) => account.key === key)) fail('bank_charges', `bank charges category "${key}" is missing from chart template "${scheme.key}"`);
  }
}

function checkAssets(module: CountryModule, prefix: string, fail: (fixture: string, message: string) => void): void {
  const assets = module.assets;
  if (assets === undefined) return;
  const { knowledgeFrom, knowledgeUntil } = module.meta;
  if (!isIsoDate(knowledgeFrom) || !isIsoDate(knowledgeUntil)) return;

  let rules: AssetRules;
  try {
    rules = assets.rules(knowledgeFrom);
    assets.rules(knowledgeUntil);
  } catch (error) {
    fail('assets', `assets.rules failed inside the knowledge range: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  for (const out of [shiftIsoDay(knowledgeFrom, -1), shiftIsoDay(knowledgeUntil, 1)]) {
    let threwOutside = false;
    try {
      assets.rules(out);
    } catch (error) {
      threwOutside = error instanceof OutsideKnowledgeError;
    }
    if (!threwOutside) fail('assets', `assets.rules(${out}) must throw OutsideKnowledgeError outside the knowledge range`);
  }

  if (!Number.isInteger(rules.lowValueLimit) || rules.lowValueLimit < 0) fail('assets', 'the low-value limit must be a non-negative integer');
  if (!rules.lowValueSource.citation || !rules.lowValueSource.url) fail('assets', 'the low-value limit has no source');
  if (!rules.lowValueCategoryKey.startsWith(prefix)) fail('assets', `low-value category key "${rules.lowValueCategoryKey}" lacks the "${prefix}" prefix`);
  if (!rules.depreciationCategoryKey.startsWith(prefix)) fail('assets', `depreciation category key "${rules.depreciationCategoryKey}" lacks the "${prefix}" prefix`);
  if (!rules.bookValueDisposedCategoryKey.startsWith(prefix)) fail('assets', `book value category key "${rules.bookValueDisposedCategoryKey}" lacks the "${prefix}" prefix`);
  if (!rules.saleProceedsCategoryKey.startsWith(prefix)) fail('assets', `sale proceeds category key "${rules.saleProceedsCategoryKey}" lacks the "${prefix}" prefix`);

  for (const key of rules.neverAssetCategoryKeys) {
    if (!key.startsWith(prefix)) fail('assets', `never-asset category key "${key}" lacks the "${prefix}" prefix`);
  }
  if (rules.neverAssetCategoryKeys.includes(rules.lowValueCategoryKey)) fail('assets', 'the never-asset categories must not contain the low-value category');

  for (const scheme of module.taxProfile.schemes()) {
    const keys = new Set(module.chart.template(scheme.key, knowledgeFrom).map((account) => account.key));
    for (const neverKey of rules.neverAssetCategoryKeys) {
      if (!keys.has(neverKey)) fail('assets', `never-asset category "${neverKey}" is missing from chart template "${scheme.key}"`);
    }
    for (const requiredKey of [rules.lowValueCategoryKey, rules.depreciationCategoryKey, rules.bookValueDisposedCategoryKey, rules.saleProceedsCategoryKey]) {
      if (!keys.has(requiredKey)) fail('assets', `asset category "${requiredKey}" is missing from chart template "${scheme.key}"`);
    }
  }
  const { fullYearUpToMonth: month, fullYearUpToDay: day } = rules.halfYear;
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 31) fail('assets', 'the half-year rule names no valid day');
  if (rules.classes.length === 0) fail('assets', 'the module has no asset classes');
  const seen = new Set<string>();
  const required = module.meta.locales[0];
  for (const assetClass of rules.classes) {
    if (!assetClass.key.startsWith(prefix)) fail('assets', `asset class key "${assetClass.key}" lacks the "${prefix}" prefix`);
    if (seen.has(assetClass.key)) fail('assets', `asset class "${assetClass.key}" is offered twice`);
    seen.add(assetClass.key);
    if (required !== undefined && (assetClass.labels[required] ?? '').trim() === '') fail('assets', `asset class "${assetClass.key}" has no label for ${required}`);
    if (!Number.isInteger(assetClass.proposedLifeYears) || assetClass.proposedLifeYears < 1) fail('assets', `asset class "${assetClass.key}": the proposed life must be a whole number of years`);
    if (assetClass.minLifeYears !== undefined) {
      if (!Number.isInteger(assetClass.minLifeYears) || assetClass.minLifeYears < 1) fail('assets', `asset class "${assetClass.key}": the minimum life must be a whole number of years`);
      else if (assetClass.proposedLifeYears < assetClass.minLifeYears) fail('assets', `asset class "${assetClass.key}": the proposal is below the minimum`);
      if (assetClass.source === undefined) fail('assets', `asset class "${assetClass.key}" has a minimum life without a source`);
    }
  }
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

  if (module.assets !== undefined) checkAssets(module, prefix, fail);
  if (module.taxOffice !== undefined) checkTaxOffice(module, prefix, fail);
  if (module.bankCharges !== undefined) checkBankCharges(module, prefix, fail);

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
          if (fixture.expectMissing !== undefined && (actual.missing ?? []).join(',') !== fixture.expectMissing.join(',')) {
            fail(fixture.name, `expected missing [${fixture.expectMissing.join(',')}], got [${(actual.missing ?? []).join(',')}]`);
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
          const actual = module.thresholds.evaluate(fixture.monitorKey, fixture.input)?.state;
          if (actual !== fixture.expectState) {
            fail(fixture.name, `expected state ${fixture.expectState}, got ${actual}`);
          }
          break;
        }
        case 'tax_resolution': {
          const resolution = module.tax.resolve(fixture.context);
          const chosen = resolution.suggestions.find((suggestion) => suggestion.isDefault)?.taxCodeKey ?? null;
          if (chosen !== fixture.expectDefault) fail(fixture.name, `expected default ${fixture.expectDefault}, got ${chosen}`);
          if (fixture.expectDefault === null && resolution.suggestions.length === 0 && resolution.noSuggestionReason === undefined) {
            fail(fixture.name, 'no suggestion without a stated reason');
          }
          const notes = resolution.suggestions.find((suggestion) => suggestion.isDefault)?.noteKeys ?? [];
          if (fixture.expectNoteKeys !== undefined && [...notes].sort().join('|') !== [...fixture.expectNoteKeys].sort().join('|')) {
            fail(fixture.name, `expected notes [${fixture.expectNoteKeys.join(', ')}], got [${notes.join(', ')}]`);
          }
          break;
        }
        case 'invoice_rules': {
          const issues = module.invoiceRules.validate(fixture.document, fixture.context).map((issue) => `${issue.severity} ${issue.path}`);
          const seen = [...new Set(issues)].sort().join('|');
          if (seen !== [...fixture.expectIssues].sort().join('|')) {
            fail(fixture.name, `expected issues [${fixture.expectIssues.join(', ')}], got [${[...new Set(issues)].join(', ')}]`);
          }
          const notes = module.invoiceRules.requiredNotes(fixture.document, fixture.context).map((note) => note.key);
          if ([...notes].sort().join('|') !== [...fixture.expectNoteKeys].sort().join('|')) {
            fail(fixture.name, `expected notes [${fixture.expectNoteKeys.join(', ')}], got [${notes.join(', ')}]`);
          }
          if (module.invoiceRules.simplified(fixture.document, fixture.context) !== fixture.expectSimplified) {
            fail(fixture.name, `expected simplified ${fixture.expectSimplified}`);
          }
          break;
        }
        case 'identifier': {
          const actual = module.identifiers.validate(fixture.identifierKind, fixture.value, fixture.country).valid;
          if (actual !== fixture.expectValid) fail(fixture.name, `expected valid ${fixture.expectValid}, got ${actual}`);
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
