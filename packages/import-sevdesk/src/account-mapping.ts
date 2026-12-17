/**
 * The account mapping (ADR-0022, section 3; spike notes 0017, "Open years" and "Account mapping"): which category and which
 * tax code of the country an old booking account, with its tax type and rate, becomes in an open year. The person fills in a
 * JSON file; the import reads it strictly and refuses it as a whole when anything in it is wrong. Three parts:
 *
 *  - `buildAccountMappingTemplate` lists every combination that the expense vouchers of open years use, with a help block
 *    (the tax codes and expense categories the country knows) and the two fields to fill in;
 *  - `parseAccountMapping` checks a filled file against the combinations and the country;
 *  - `applyAccountMapping` turns the candidates of a plan into the planned receipts of open years.
 *
 * This package knows no country. What it needs from one comes through the port `OpenYearCountry`, which the command line
 * fills from the country module (a toy in the tests). The file holds names of booking accounts of the real account: nothing of
 * it is ever returned in a message, a refusal is a list of codes with counts.
 *
 * Nothing here is a legal or tax statement. The choice of category and tax code is the person's; MARIE checks only that the
 * category is in the template, that the tax code is one the country lists as valid for input tax on the dates it is used on,
 * and that its rate equals the rate of the source. None of this was reviewed by a tax advisor.
 */
import { exceptionKey, refineExceptions } from './exceptions.js';
import type { ImportPlan, OpenCandidate, OpenYearPlan, PlannedOpenReceipt, PlannedTaxOfficePayment, ReceiptHeader } from './plan.js';
import { planSettlements } from './settlements.js';
import { seriesRecurringCounts } from './series-template.js';
import { MAPPING_VERSION, MAPPING_VERSIONS_READ, PERSON_DECISION, PROVENANCE_KEYS, hasValue, readProvenance, type RowProvenance } from './provenance.js';
import { Problems, type ReasonCode } from './reasons.js';
import { isVatPaymentAccount, vehicleAccountKind } from './vat-payment.js';

/** The version of the file that is written (2: origin, reason and confirmed per row, ADR-0038); version 1 is still read, every value in it is a decision of the person. */
export const ACCOUNT_MAPPING_VERSION = MAPPING_VERSION;

/** The note an imported receipt carries in its payment hints when a 0 % line was taken over with a tax code that is not deducted; the review screen shows a text for it. */
export const ZERO_RATE_REINTERPRETED_NOTE = 'import:zero_rate_reinterpreted';

/** A tax code as the port gives it. */
export interface OpenYearTaxCode {
  /** The stable key of the country module, for example `AT:vat.standard`. */
  readonly key: string;
  readonly direction: 'input' | 'output' | 'both';
  /** Basis points; `null` for a code that carries no rate of its own (it then fits a source whose tax is zero). */
  readonly rateBp: number | null;
  /**
   * The code makes the buyer compute the tax himself (reverse charge, intra-community acquisition): the document shows none, the
   * booking computes it from the net amount at the rate of the code. Such a code may be chosen for a source whose rate and tax are 0.
   */
  readonly reverseCharge: boolean;
  /** The input tax of the code may be deducted. `false`: the tax is part of the cost (for example passenger cars); output codes are `true`. */
  readonly inputDeductible: boolean;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly label: string | null;
}

/** An expense category of the country's chart template. The key is the template key (for example `AT:ea.office_supplies`). */
export interface OpenYearCategory {
  readonly key: string;
  readonly label: string | null;
  /** Plain-language examples of what belongs here, in the same locale as the label; shown when a person chooses. */
  readonly examples?: string | null;
  /** The key of the tax code the chart gives the category by default (for example `AT:vat.input.non_deductible`); `null`: none. */
  readonly defaultTaxCode?: string | null;
}

/** The kinds of a vehicle of the organization (CONTEXT.md, Vehicle); the country says what each kind means for input tax. */
export const VEHICLE_KINDS = ['passenger_car', 'zero_emission', 'light_truck', 'motorcycle'] as const;
export type VehicleKind = (typeof VEHICLE_KINDS)[number];

/** A vehicle as the proposals need it: what the organization told. `until` null: still in use. Both dates inclusive. */
export interface MappingVehicle {
  readonly kind: VehicleKind;
  /** Acquisition cost, gross, in cents; null or absent: not stated. */
  readonly acquisitionCostGross?: number | null;
  readonly from: string;
  readonly until: string | null;
}

/** What a country says about input tax on the costs of one kind of vehicle (ADR-0038, section 8). */
export interface OpenYearVehicleTreatment {
  /** Input tax on its costs may be deducted. */
  readonly inputTaxDeductible: boolean;
  /** The template key of the expense category its costs go to. */
  readonly categoryKey: string;
  /** Where the stated acquisition cost lies against the country's limits (`not_stated`, `full`, `self_supply`, `none`); null: the cost does not matter for the kind. */
  readonly costBand?: string | null;
}

/** The vehicle knowledge of a country: the categories whose combinations the vehicles decide, and the treatment per kind. */
export interface OpenYearVehicles {
  readonly categoryKeys: readonly string[];
  treatment(kind: VehicleKind, acquisitionCostGross: number | null): OpenYearVehicleTreatment;
}

/**
 * What the plan for open years needs from a country, as a port: the range the module answers for, the tax codes valid on a
 * date and the expense categories of its chart template on a date. Both lists may throw outside the range; the caller asks
 * only inside it. Filled from the country module by `@marie/server`.
 */
export interface OpenYearCountry {
  readonly knowledgeFrom: string;
  readonly knowledgeUntil: string;
  /** What the kinds of vehicle mean for input tax; absent: the country has no such knowledge and the vehicles of the organization are not asked. */
  readonly vehicles?: OpenYearVehicles;
  taxCodes(on: string): readonly OpenYearTaxCode[];
  expenseCategories(on: string): readonly OpenYearCategory[];
  /** The income categories of its chart template on a date (for the invoice mapping). The key is the template key, as for the expense categories. */
  incomeCategories(on: string): readonly OpenYearCategory[];
  /**
   * The tax codes of the output side that an income receipt may take (ADR-0045 slice 4): all output codes, the exempt ones of § 6 UStG included, which
   * `taxCodes` leaves out for the invoice mapping. Absent: `taxCodes` is used.
   */
  incomeTaxCodes?(on: string): readonly OpenYearTaxCode[];
  /**
   * The date whose tax codes a booking of a receipt uses (what `receipt.book` takes for the rate, from the payment date and the
   * date of the supply), so that the apply step checks the codes on the date that will decide. May throw outside the range.
   */
  rateDate(input: { readonly paymentDate: string; readonly supplyDate?: string }): string;
}

/**
 * Whether a tax code fits a line of the source: the rates are equal, or the code carries no rate of its own and the source shows
 * no tax, or the code is of the reverse-charge kind and the source shows neither a rate nor a tax, or the code is an input code whose tax may not be
 * deducted, has a rate and the source shows neither a rate nor a tax (a receipt booked at 0 % that shows tax: it is taken over with the tax split off
 * the gross amount, `splitGross`; the tax stays part of the cost). Shared by the check of the
 * mapping file and the check before the receipts are applied.
 */
export function taxCodeFits(code: OpenYearTaxCode, source: { readonly rateBp: number; readonly taxZero: boolean }): boolean {
  if (code.rateBp === null) return source.taxZero;
  if (code.rateBp === source.rateBp) return true;
  if (source.rateBp !== 0 || !source.taxZero) return false;
  return code.reverseCharge || (!code.inputDeductible && code.direction !== 'output' && code.rateBp > 0);
}

/** The tax codes an income receipt may take on a date: `incomeTaxCodes` of the country where it has them, else `taxCodes`. May throw outside the range. */
export const incomeTaxCodesOf = (country: OpenYearCountry, on: string): readonly OpenYearTaxCode[] => (country.incomeTaxCodes === undefined ? country.taxCodes(on) : country.incomeTaxCodes(on));

/**
 * `taxCodeFits` for the income side (ADR-0045 slice 4), the rule of the expense side mirrored: the code is of the output side (`output` or `both`), is no
 * reverse-charge code, and its rate equals the rate of the source (a code without a rate fits a source whose tax is zero). The reinterpretation of a 0 % source
 * at the rate of a code is an expense rule and has no income counterpart.
 */
export function incomeTaxCodeFits(code: OpenYearTaxCode, source: { readonly rateBp: number; readonly taxZero: boolean }): boolean {
  if (code.direction === 'input' || code.reverseCharge) return false;
  return code.rateBp === null ? source.taxZero : code.rateBp === source.rateBp;
}

/** Net and tax of a gross amount at a rate, in minor units, the net rounded half up (away from zero for a negative amount); gross = net + tax. */
export function splitGross(gross: number, rateBp: number): { readonly net: number; readonly tax: number } {
  const sign = gross < 0 ? -1 : 1;
  const net = sign * Math.floor((Math.abs(gross) * 10_000 * 2 + (10_000 + rateBp)) / (2 * (10_000 + rateBp)));
  return { net, tax: gross - net };
}

/** Whether a line of the source (rate 0 and no tax) is taken over with this code as a reinterpretation (see `taxCodeFits`): the code carries a rate the source does not. */
const isReinterpreted = (code: OpenYearTaxCode | undefined, line: { readonly rateBp: number; readonly tax: number }): code is OpenYearTaxCode & { rateBp: number } =>
  code !== undefined && !code.reverseCharge && !code.inputDeductible && code.direction !== 'output' && code.rateBp !== null && code.rateBp > 0 && line.rateBp === 0 && line.tax === 0;

/**
 * The lines of a receipt with the reinterpretation applied: a line at rate 0 and tax 0 whose chosen code is not input-deductible and has a rate keeps its
 * gross amount and gets net and tax split off it at the rate of the code. The totals of the header move by the same amounts, so gross stays as it was.
 * `changed` says whether any line was reinterpreted.
 */
export function reinterpretZeroRated<L extends { readonly net: number; readonly tax: number; readonly rateBp: number; readonly taxCodeKey: string | null }>(
  lines: readonly L[],
  totals: { readonly netTotal: number; readonly taxTotal: number },
  codeOf: (key: string) => OpenYearTaxCode | undefined,
): { readonly lines: L[]; readonly netTotal: number; readonly taxTotal: number; readonly changed: boolean } {
  let netTotal = totals.netTotal;
  let taxTotal = totals.taxTotal;
  let changed = false;
  const out = lines.map((line) => {
    const code = line.taxCodeKey === null ? undefined : codeOf(line.taxCodeKey);
    if (!isReinterpreted(code, line)) return line;
    const split = splitGross(line.net + line.tax, code.rateBp);
    netTotal += split.net - line.net;
    taxTotal += split.tax - line.tax;
    changed = true;
    return { ...line, net: split.net, tax: split.tax, rateBp: code.rateBp };
  });
  return { lines: out, netTotal, taxTotal, changed };
}

/** What a refusal of a mapping says: a code and how many places it was found in. Never a value of the file or the export. */
export const ACCOUNT_MAPPING_PROBLEMS = {
  account_mapping_unreadable: 'The file is not JSON of the expected shape (an object with "version" 1 or 2, "until", "closedThrough" and the list "combinations"; every combination with accountId, taxType, taxSetId and ratePercent).',
  account_mapping_wrong_until: 'The "until" of the file is not the --until of this run: the template was made for another cut-over date.',
  account_mapping_wrong_closed_through: 'The "closedThrough" of the file is not the --closed-through of this run.',
  account_mapping_unknown_field: 'A field the mapping does not have (a typo would otherwise be ignored).',
  account_mapping_duplicate_combination: 'A combination is listed twice.',
  account_mapping_unknown_combination: 'A combination is listed that the vouchers of the open years do not use (a row of the direction "income" is one of the revenue vouchers).',
  account_mapping_target_invalid: 'A category or tax code key is neither a text nor null, the "target" of a row is none of "receipt", "not_an_expense", "tax_office_vat", "private", "income_tax" and "expense_refund", the "direction" of a row is neither "expense" nor "income", or a row of the direction "income" has a target other than "receipt", "not_an_expense" and "expense_refund", or a row of the direction "expense" has the target "expense_refund".',
  account_mapping_target_conflict: 'A row with the target "not_an_expense", "tax_office_vat", "private" or "income_tax" also has a category or a tax code key: it must have none (null), since no receipt is made for it.',
  account_mapping_undecided: 'A combination in use has no category or no tax code key (null), or is missing from the file.',
  account_mapping_proposal_open: 'A combination still holds a proposal (a row with "confirmed": false that has a value): a person has not confirmed it yet.',
  account_mapping_category_unknown: 'A category key is not an expense category (a row of the direction "income": an income category) of the country template. (The real chart of the organization is checked when the plan is applied.)',
  account_mapping_tax_code_invalid: 'A tax code key is not one the country lists as valid for input tax (a row of the direction "income": output tax, not reverse charge) on a date the combination is used on.',
  account_mapping_tax_code_rate_mismatch: 'The rate of the tax code differs from the rate of the source (a code without a rate needs a source whose tax is 0; a reverse-charge code also fits a source with rate 0 and tax 0).',
} as const;
export type AccountMappingProblemCode = keyof typeof ACCOUNT_MAPPING_PROBLEMS;

export interface AccountMappingProblem {
  readonly code: AccountMappingProblemCode;
  readonly count: number;
}

export class AccountMappingError extends Error {
  constructor(readonly problems: readonly AccountMappingProblem[]) {
    super('The account mapping was refused.');
    this.name = 'AccountMappingError';
  }
}

export const formatAccountMappingProblems = (problems: readonly AccountMappingProblem[]): string => problems.map((problem) => `${problem.code}: ${problem.count}`).join(', ');

/**
 * Which side of the books a combination is on (ADR-0045 slice 4): `expense` (an expense voucher, and a revenue voucher on a tax office, private or income tax account:
 * the older rows) or `income` (any other revenue voucher: an income receipt). A file without a direction is `expense`.
 */
export type AccountDirection = 'expense' | 'income';

/** One combination of the vouchers of open years: what the person decides on. */
export interface AccountCombination {
  /** `income`: a revenue voucher that comes in as an income receipt; the rest are `expense`. */
  readonly direction: AccountDirection;
  readonly accountId: string;
  readonly accountNumber: string | null;
  readonly accountName: string | null;
  readonly taxType: string;
  /** Only for tax type `custom`. */
  readonly taxSetId: string | null;
  readonly rateBp: number;
  readonly positions: number;
  readonly firstDate: string;
  readonly lastDate: string;
  /** Every position of the combination has a tax of zero. */
  readonly taxAllZero: boolean;
  /** The account is one of the old system's built-in chart (no `sevClient` in the export). */
  readonly builtIn: boolean;
  /** The account's `translationCode` in the export; the standard table checks it. */
  readonly translationCode: string | null;
}

/** Called once per position of a combination while the combinations are built: the name of the other party of the document and the text of the position (for the context an agent reads). */
export type CombinationObserver = (key: string, partyName: string | null, positionText: string) => void;

/**
 * The key of a combination. An expense combination keeps the key it always had (four values), so a stored mapping of earlier days finds its rows; an income combination
 * has the direction as a fifth value, which makes two rows of an account that is used in both directions.
 */
export const combinationKey = (accountId: string, taxType: string, taxSetId: string | null, rateBp: number, direction: AccountDirection = 'expense'): string =>
  JSON.stringify(direction === 'income' ? [accountId, taxType, taxSetId, rateBp, 'income'] : [accountId, taxType, taxSetId, rateBp]);

/** The key of a combination as the object holds it. */
export const keyOfCombination = (combination: Pick<AccountCombination, 'accountId' | 'taxType' | 'taxSetId' | 'rateBp' | 'direction'>): string =>
  combinationKey(combination.accountId, combination.taxType, combination.taxSetId, combination.rateBp, combination.direction);

/** The side a candidate's lines are on: a revenue voucher that is no tax office, private or income tax payment is income, every other candidate is an expense. */
export const directionOfCandidate = (candidate: Pick<OpenCandidate, 'direction' | 'vatPaymentOnly'>): AccountDirection => (candidate.direction === 'D' && !candidate.vatPaymentOnly ? 'income' : 'expense');

/** The key of a line of a candidate: the combination its booking account, the tax type of the voucher and the rate of the line make, on the side of the voucher. */
export const lineKeyOf = (candidate: Pick<OpenCandidate, 'direction' | 'vatPaymentOnly' | 'taxType' | 'taxSetId'>, line: Pick<OpenCandidate['candidateLines'][number], 'accountingTypeId' | 'rateBp'>): string =>
  combinationKey(line.accountingTypeId, candidate.taxType, candidate.taxType === 'custom' ? candidate.taxSetId : null, line.rateBp, directionOfCandidate(candidate));

/** The last day before a date. */
function dayBefore(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

/** An open year as far as the run looks at it: its first day up to its last day before the cut-over. */
export function yearSpan(plan: ImportPlan, year: number): { readonly from: string; readonly to: string } {
  const last = dayBefore(plan.cutover);
  return { from: `${year}-01-01`, to: last < `${year}-12-31` ? last : `${year}-12-31` };
}

export const answers = (country: OpenYearCountry, from: string, to: string): boolean => country.knowledgeFrom <= from && to <= country.knowledgeUntil;

/** The open years the country module answers for in full. */
export function insideYears(plan: ImportPlan, country: OpenYearCountry): Set<number> {
  return new Set(plan.openYears.filter((year) => answers(country, yearSpan(plan, year).from, yearSpan(plan, year).to)));
}

/** A document dated before the range the country answers for (its own date is never asked about). */
export const beforeKnowledge = (country: OpenYearCountry, date: string): boolean => date < country.knowledgeFrom;

/**
 * The payment dates of a document dated before the range of the country (ADR-0022, section 3), when every one of them lies in an open year
 * the country answers for in full; `null` when it has no payment or one of them lies elsewhere. The caller decides whether the payments cover
 * the document.
 */
export function paymentDatesInside(plan: ImportPlan, country: OpenYearCountry, payments: readonly { readonly date: string }[]): string[] | null {
  if (payments.length === 0) return null;
  const inside = insideYears(plan, country);
  const dates = payments.map((payment) => payment.date);
  return dates.every((date) => inside.has(Number(date.slice(0, 4))) && answers(country, date, date)) ? dates : null;
}

/** Why a document dated before the range has its tax codes refused (codes only). */
export type BeforeKnowledgeVerdict = 'open_document_before_knowledge_code_unfit' | 'open_document_before_knowledge_tax_at_supply';

/**
 * The check of the tax codes of a document dated before the range of the country: on every payment date the code of every line is valid
 * for the direction and fits the rate of the source; a code of the reverse-charge or intra-Community kind never does (the tax arose in the
 * month of the supply, not of the payment). `null`: the document may be planned. A line without a target (the mapping has no code for its
 * combination) is not planned.
 */
export function beforeKnowledgeVerdict(
  dates: readonly string[],
  lines: readonly { readonly taxCodeKey: string | undefined; readonly rateBp: number; readonly tax: number }[],
  direction: 'input' | 'output',
  country: OpenYearCountry,
): BeforeKnowledgeVerdict | null {
  const wrong = direction === 'input' ? 'output' : 'input';
  let notPlanned = false;
  let atSupply = false;
  for (const date of dates) {
    let codes: readonly OpenYearTaxCode[];
    try {
      codes = direction === 'output' ? incomeTaxCodesOf(country, date) : country.taxCodes(date);
    } catch {
      return 'open_document_before_knowledge_code_unfit';
    }
    for (const line of lines) {
      const code = line.taxCodeKey === undefined ? undefined : codes.find((candidate) => candidate.key === line.taxCodeKey);
      if (code === undefined || code.direction === wrong) notPlanned = true;
      else if (code.reverseCharge) atSupply = true;
      else if (!(direction === 'output' ? incomeTaxCodeFits : taxCodeFits)(code, { rateBp: line.rateBp, taxZero: line.tax === 0 })) notPlanned = true;
    }
  }
  if (atSupply) return 'open_document_before_knowledge_tax_at_supply';
  return notPlanned ? 'open_document_before_knowledge_code_unfit' : null;
}

/**
 * The candidates the mapping is about: not held back whatever the mapping says, in a year and on a date the country answers for, with the
 * dates their tax codes are looked at on. A document dated before the range is among them when it is paid in open years the country answers
 * for (every payment, and the payments cover the total); its dates are those of the payments, never its own.
 */
export function plannable(plan: ImportPlan, country: OpenYearCountry): Array<{ candidate: OpenCandidate; dates: string[] }> {
  const inside = insideYears(plan, country);
  const found: Array<{ candidate: OpenCandidate; dates: string[] }> = [];
  for (const candidate of plan.openCandidates) {
    // a voucher on a VAT payment account is a combination to decide also when its payment is a refund (the opposite direction)
    const mayBeTaxOffice = candidate.vatPaymentOnly && (candidate.hold === 'open_receipt_payment_opposite' || candidate.direction === 'D');
    if ((candidate.hold !== null && !mayBeTaxOffice) || !inside.has(candidate.planYear)) continue;
    if (answers(country, candidate.issueDate, candidate.issueDate)) found.push({ candidate, dates: [candidate.issueDate] });
    else if (beforeKnowledge(country, candidate.issueDate)) {
      const dates = paymentDatesInside(plan, country, candidate.payments);
      if (dates !== null && candidate.payments.reduce((sum, payment) => sum + payment.amount, 0) === candidate.grossTotal) found.push({ candidate, dates });
    }
  }
  return found;
}

/**
 * Every combination (booking account, tax type, tax set, rate, side) that the plannable vouchers use: those of the expense vouchers first, then those of the revenue vouchers. A voucher that is
 * not planned for a reason of its own (part payments, a negative total, a payment that cannot be used, a year the country
 * does not answer for) adds none. Whether its check account is mapped to a bank account is not asked here: a combination
 * that only such vouchers use still has to be decided, so the list does not change with the bank mapping.
 */
export function accountCombinations(plan: ImportPlan, country: OpenYearCountry, observe?: CombinationObserver): AccountCombination[] {
  const found = new Map<string, { combination: AccountCombination }>();
  for (const { candidate, dates } of plannable(plan, country)) {
    const first = [...dates].sort()[0] as string;
    const last = [...dates].sort().at(-1) as string;
    const direction = directionOfCandidate(candidate);
    for (const line of candidate.candidateLines) {
      const key = lineKeyOf(candidate, line);
      const earlier = found.get(key)?.combination;
      observe?.(key, candidate.supplierName, line.description);
      found.set(key, {
        combination: {
          direction,
          accountId: line.accountingTypeId,
          accountNumber: line.accountNumber,
          accountName: line.accountName,
          taxType: candidate.taxType,
          taxSetId: candidate.taxType === 'custom' ? candidate.taxSetId : null,
          rateBp: line.rateBp,
          positions: (earlier?.positions ?? 0) + 1,
          firstDate: earlier === undefined || first < earlier.firstDate ? first : earlier.firstDate,
          lastDate: earlier === undefined || last > earlier.lastDate ? last : earlier.lastDate,
          taxAllZero: (earlier?.taxAllZero ?? true) && line.tax === 0,
          builtIn: line.accountBuiltIn,
          translationCode: line.accountTranslationCode,
        },
      });
    }
  }
  const compare = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a.length !== b.length ? a.length - b.length : a < b ? -1 : 1);
  return [...found.values()]
    .map((entry) => entry.combination)
    .sort((a, b) => (a.direction === b.direction ? 0 : a.direction === 'expense' ? -1 : 1) || compare(a.accountId, b.accountId) || compare(a.taxType, b.taxType) || compare(a.taxSetId, b.taxSetId) || a.rateBp - b.rateBp);
}

export type AccountMappingRowTarget = 'receipt' | 'not_an_expense' | 'tax_office_vat' | 'private' | 'income_tax' | 'expense_refund';

/**
 * The target a combination is proposed with: the booking accounts of payments to the tax office ("bezahlte Umsatzsteuer", DATEV 3500) are
 * proposed as `tax_office_vat`, every other as `receipt`. Only a proposal: the person decides (the template file keeps `receipt`).
 */
export const proposedTarget = (combination: Pick<AccountCombination, 'accountName' | 'accountNumber'>): AccountMappingRowTarget =>
  isVatPaymentAccount({ name: combination.accountName, number: combination.accountNumber }) ? 'tax_office_vat' : 'receipt';

/** The template key of the category of a vehicle's costs and the tax code that keeps its input tax out of the deduction, as the country module names them (suffixes). */
const VEHICLE_CATEGORY_SUFFIX = '.vehicle_costs';
const VEHICLE_TAX_CODE_SUFFIX = ':vat.input.non_deductible';
/** The code for an input without tax (an insurance): no reinterpretation of the source rate. */
const VEHICLE_INSURANCE_TAX_CODE_SUFFIX = ':vat.input.none';

/**
 * The category and tax code a vehicle account is proposed with (its name looks like fuel, car, repair or service costs): `vehicle_costs` and the code
 * for input tax that is not deducted; for a vehicle insurance `vehicle_costs` and the code for no input tax. Only when both pass the checks of the
 * combination (`categoriesFor`, `taxCodesFor`), `null` otherwise. Only a proposal: the person decides.
 */
export function proposedVehicleChoice(
  combination: Pick<AccountCombination, 'accountName' | 'accountNumber'>,
  categories: readonly { readonly key: string }[],
  taxCodes: readonly { readonly key: string }[],
): { readonly category: string; readonly taxCodeKey: string } | null {
  const kind = vehicleAccountKind({ name: combination.accountName, number: combination.accountNumber });
  if (kind === null) return null;
  const category = categories.find((entry) => entry.key.endsWith(VEHICLE_CATEGORY_SUFFIX));
  const suffix = kind === 'insurance' ? VEHICLE_INSURANCE_TAX_CODE_SUFFIX : VEHICLE_TAX_CODE_SUFFIX;
  const taxCode = taxCodes.find((entry) => entry.key.endsWith(suffix));
  return category === undefined || taxCode === undefined ? null : { category: category.key, taxCodeKey: taxCode.key };
}

export interface AccountMappingRow {
  /** Only a row of the direction `income` writes it; a row without it is `expense`. */
  readonly direction?: 'income';
  readonly accountId: string;
  /** The next four are information from the export and are not read back. */
  readonly accountNumber: string | null;
  readonly accountName: string | null;
  readonly taxType: string;
  readonly taxSetId: string | null;
  /** In percent (20, 10, 19.5). */
  readonly ratePercent: number;
  readonly positions: number;
  readonly firstDate: string;
  readonly lastDate: string;
  /**
   * What the combination is: `receipt` (the default when the field is absent in a file): an expense, with a category and a tax code;
   * `not_an_expense`: the booking account is not an expense at all (income tax, a private withdrawal), so
   * no receipt is made for a voucher that uses it and `category` and `taxCodeKey` must be null;
   * `tax_office_vat`: the booking account holds payments of VAT to the tax office (or refunds): no receipt is made, the payment on the bank
   * transaction is booked as a payment to the tax office (part vat) and `category` and `taxCodeKey` must be null;
   * `private` (ADR-0040): a private withdrawal or deposit, the transaction is booked with the kind `private`; `income_tax`: income tax or its
   * refund, booked as a payment to the tax office with the part `income_tax`. Both without category and tax code key.
   * `expense_refund` (only a row of the direction `income`): the revenue voucher is the refund of an expense (a return, a supplier's credit note on an
   * expense account): it comes in as an expense receipt of kind `credit_note`, with an expense category and an input tax code like an expense row.
   */
  readonly target: AccountMappingRowTarget;
  /** The key of an expense category of the country template (a row of the direction `income`: an income category); `null`: not decided. */
  readonly category: string | null;
  /** The key of a tax code of the country; `null`: not decided. */
  readonly taxCodeKey: string | null;
  /** Where the values came from; a row that is not `confirmed` and has a value is a proposal (ADR-0038). */
  readonly origin: RowProvenance['origin'];
  readonly reason: string | null;
  readonly confirmed: boolean;
}

export interface AccountMappingHelp {
  readonly note: string;
  readonly knowledge: { readonly from: string; readonly until: string };
  /** The open years and whether the country module answers for them in full (nothing of an open year it does not answer for is planned). */
  readonly openYears: readonly { readonly year: number; readonly inside: boolean }[];
  readonly taxCodes: readonly { readonly key: string; readonly direction: string; readonly ratePercent: number | null; readonly reverseCharge: boolean; readonly validFrom: string; readonly validUntil: string | null; readonly label: string | null }[];
  readonly expenseCategories: readonly { readonly key: string; readonly label: string | null }[];
  /** Only when a revenue voucher is among the combinations (ADR-0045 slice 4): the income categories and the output tax codes a row of the direction `income` may take. */
  readonly incomeCategories?: readonly { readonly key: string; readonly label: string | null }[];
  readonly incomeTaxCodes?: readonly { readonly key: string; readonly direction: string; readonly ratePercent: number | null; readonly validFrom: string; readonly validUntil: string | null; readonly label: string | null }[];
}

export interface AccountMappingFile {
  readonly version: typeof ACCOUNT_MAPPING_VERSION;
  readonly until: string;
  readonly closedThrough: number | null;
  readonly help: AccountMappingHelp;
  readonly combinations: readonly AccountMappingRow[];
}

const percent = (rateBp: number): number => rateBp / 100;

/** The dates the help block asks the country about: the dates of use and the ends of the open years it answers for. */
function helpDates(plan: ImportPlan, country: OpenYearCountry, combinations: readonly AccountCombination[]): string[] {
  const dates = new Set<string>();
  for (const combination of combinations) {
    dates.add(combination.firstDate);
    dates.add(combination.lastDate);
  }
  for (const year of insideYears(plan, country)) {
    const span = yearSpan(plan, year);
    dates.add(span.from);
    dates.add(span.to);
  }
  return [...dates].filter((date) => answers(country, date, date)).sort();
}

/** The row of a combination as the template has it: the information from the export and nothing decided. */
export const accountMappingTemplateRow = (combination: AccountCombination): AccountMappingRow => ({
  ...(combination.direction === 'income' && { direction: 'income' as const }),
  accountId: combination.accountId,
  accountNumber: combination.accountNumber,
  accountName: combination.accountName,
  taxType: combination.taxType,
  taxSetId: combination.taxSetId,
  ratePercent: percent(combination.rateBp),
  positions: combination.positions,
  firstDate: combination.firstDate,
  lastDate: combination.lastDate,
  target: 'receipt',
  category: null,
  taxCodeKey: null,
  ...PERSON_DECISION,
});

/** The file the person edits: every combination in use, nothing decided, and what the country offers. */
export function buildAccountMappingTemplate(plan: ImportPlan, country: OpenYearCountry): AccountMappingFile {
  const combinations = accountCombinations(plan, country);
  const codes = new Map<string, AccountMappingHelp['taxCodes'][number]>();
  const categories = new Map<string, { key: string; label: string | null }>();
  const incomeCodes = new Map<string, NonNullable<AccountMappingHelp['incomeTaxCodes']>[number]>();
  const incomeCategories = new Map<string, { key: string; label: string | null }>();
  const withIncome = combinations.some((combination) => combination.direction === 'income');
  for (const date of helpDates(plan, country, combinations)) {
    for (const code of country.taxCodes(date)) {
      if (code.direction === 'output' || codes.has(code.key)) continue;
      codes.set(code.key, { key: code.key, direction: code.direction, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, validFrom: code.validFrom, validUntil: code.validUntil, label: code.label });
    }
    for (const category of country.expenseCategories(date)) if (!categories.has(category.key)) categories.set(category.key, { key: category.key, label: category.label });
    if (!withIncome) continue;
    for (const code of incomeTaxCodesOf(country, date)) {
      if (code.direction === 'input' || code.reverseCharge || incomeCodes.has(code.key)) continue;
      incomeCodes.set(code.key, { key: code.key, direction: code.direction, ratePercent: code.rateBp === null ? null : percent(code.rateBp), validFrom: code.validFrom, validUntil: code.validUntil, label: code.label });
    }
    for (const category of country.incomeCategories(date)) if (!incomeCategories.has(category.key)) incomeCategories.set(category.key, { key: category.key, label: category.label });
  }
  const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return {
    version: ACCOUNT_MAPPING_VERSION,
    until: plan.cutover,
    closedThrough: plan.closedThroughYear,
    help: {
      note: 'Choose for every combination a category key and a tax code key from the lists below, and write them into "category" and "taxCodeKey". Every row also has "origin", "reason" and "confirmed" (version 2): a value you write is your decision (origin "person", confirmed true); a row that holds a proposal has "confirmed": false and the import refuses while one is open - set "confirmed" to true to accept it. Every row has "target": "receipt" (the default: the combination is an expense and becomes a receipt). If a booking account holds payments of VAT to the tax office (for example "bezahlte Umsatzsteuer", 3500), set "target": "tax_office_vat" and leave "category" and "taxCodeKey" null: no receipt is made, the payment on its bank transaction is booked as a payment to the tax office (a refund for money in), part VAT. If a booking account holds private withdrawals or deposits, set "target": "private" (null category and tax code key): the payment on its bank transaction is booked as a private withdrawal or deposit. If it holds income tax or its refund, set "target": "income_tax" (null again): booked as a payment to the tax office, part income tax. A voucher needs all its lines on one of these two targets and exactly one payment on a bank account, else it stays open (flagged). If a booking account is not an expense at all (a loan repayment, a transit account), set "target": "not_an_expense" and leave "category" and "taxCodeKey" null: the whole voucher is then not planned as a receipt (flagged open_receipt_not_an_expense), its bank transaction is stored through the bank mapping and stays open, and you book it in MARIE through bank matching. MARIE checks only that the category is an expense category of the country template, that the tax code is valid for input tax on the dates the combination is used on, and that its rate equals the source rate (a code marked reverseCharge also fits a source with rate 0 and tax 0: the document shows no tax and the booking computes it). The choice is yours; nothing here was reviewed by a tax advisor. A row with "direction": "income" is a revenue voucher (a document of another party about money you received: a payout statement, a credit note in place of an invoice): it comes in as an income receipt; give it an income category from "incomeCategories" and an output tax code from "incomeTaxCodes" whose rate equals the source rate (target "receipt"), or "not_an_expense" if the booking account is no income at all; or "expense_refund" if the booking account is an expense account and the voucher is the refund of an expense (goods sent back, a credit note of a supplier): then give an expense category from "expenseCategories" and an input tax code from "taxCodes" as for an expense row, and the voucher comes in as a credit note of a supplier (it reduces the expense and the input tax); the other targets are not for these rows. This block is not read back.',
      knowledge: { from: country.knowledgeFrom, until: country.knowledgeUntil },
      openYears: plan.openYears.map((year) => ({ year, inside: insideYears(plan, country).has(year) })),
      taxCodes: [...codes.values()].sort(byKey),
      expenseCategories: [...categories.values()].sort(byKey),
      ...(withIncome && { incomeCategories: [...incomeCategories.values()].sort(byKey), incomeTaxCodes: [...incomeCodes.values()].sort(byKey) }),
    },
    combinations: combinations.map(accountMappingTemplateRow),
  };
}

/** A mapping that was checked: the target of every combination in use. */
export interface AccountMapping {
  /** The combinations that are expenses: category and tax code. */
  readonly targets: ReadonlyMap<string, { readonly category: string; readonly taxCodeKey: string }>;
  /** The combinations the person marked as not an expense (no receipt is made for a voucher that uses one). */
  readonly notAnExpense: ReadonlySet<string>;
  /** The combinations the person marked as VAT paid to or refunded by the tax office (no receipt; the payment is booked as a tax office payment). Absent: none. */
  readonly taxOfficeVat?: ReadonlySet<string>;
  /** The combinations the person marked as private withdrawals or deposits (ADR-0040). Absent: none. */
  readonly privateTarget?: ReadonlySet<string>;
  /** The combinations the person marked as income tax or its refund (ADR-0040). Absent: none. */
  readonly incomeTax?: ReadonlySet<string>;
  /**
   * The income rows the person marked as the refund of an expense (`expense_refund`): their category and tax code are in `targets` too (an expense category and an
   * input code); a voucher whose lines are all on such rows comes in as a credit note of a supplier. Absent: none.
   */
  readonly expenseRefund?: ReadonlySet<string>;
}

const FILE_KEYS = new Set(['version', 'until', 'closedThrough', 'help', 'combinations']);
const ROW_KEYS_V1 = new Set(['direction', 'accountId', 'accountNumber', 'accountName', 'taxType', 'taxSetId', 'ratePercent', 'positions', 'firstDate', 'lastDate', 'target', 'category', 'taxCodeKey']);
const ROW_KEYS_V2 = new Set([...ROW_KEYS_V1, ...PROVENANCE_KEYS]);

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface ParseAccountMappingOptions {
  readonly until: string;
  readonly closedThroughYear: number | null;
}

/** The problems of one decided row that are about its target: the person can answer them again. */
export type AccountMappingRowProblem = Extract<AccountMappingProblemCode, 'account_mapping_category_unknown' | 'account_mapping_tax_code_invalid' | 'account_mapping_tax_code_rate_mismatch' | 'account_mapping_target_conflict'>;

/** The category and the tax code of a combination, checked against the country on the dates the combination is used on. Codes only. */
export function accountMappingRowProblems(combination: AccountCombination, category: string, taxCodeKey: string, country: OpenYearCountry, target: AccountMappingRowTarget = 'receipt'): AccountMappingRowProblem[] {
  const problems: AccountMappingRowProblem[] = [];
  const dates = [combination.firstDate, combination.lastDate];
  // the refund of an expense is checked as an expense row: an expense category, an input code
  const income = combination.direction === 'income' && target !== 'expense_refund';
  const categoriesAt = (date: string): ReadonlySet<string> => {
    try {
      return new Set((income ? country.incomeCategories(date) : country.expenseCategories(date)).map((entry) => entry.key));
    } catch {
      return new Set();
    }
  };
  const codeAt = (date: string): OpenYearTaxCode | undefined => {
    try {
      return (income ? incomeTaxCodesOf(country, date) : country.taxCodes(date)).find((code) => code.key === taxCodeKey);
    } catch {
      return undefined;
    }
  };
  if (!dates.every((date) => categoriesAt(date).has(category))) problems.push('account_mapping_category_unknown');
  const codes = dates.map(codeAt);
  const source = { rateBp: combination.rateBp, taxZero: combination.taxAllZero };
  if (codes.some((code) => code === undefined || code.direction === (income ? 'input' : 'output') || (income && code.reverseCharge))) {
    problems.push('account_mapping_tax_code_invalid');
  } else if (codes.some((code) => !(income ? incomeTaxCodeFits : taxCodeFits)(code as OpenYearTaxCode, source))) {
    problems.push('account_mapping_tax_code_rate_mismatch');
  }
  return problems;
}

/** One combination of the file as the inspection found it. */
export interface InspectedMappingRow {
  readonly combination: AccountCombination;
  /** The row object of the file (to be changed in place by the dialogue). */
  readonly entry: Record<string, unknown>;
  readonly target: AccountMappingRowTarget;
  readonly category: string | null;
  readonly taxCodeKey: string | null;
  /** The row is a receipt row and has no category or no tax code key, and is no proposal. A `not_an_expense` row is decided. */
  readonly undecided: boolean;
  readonly provenance: RowProvenance;
  /** The row is not confirmed and holds a value (a category, a tax code, or another target than `receipt`): the run refuses while it is open. */
  readonly proposal: boolean;
  /** Only for a decided row. */
  readonly problems: readonly AccountMappingRowProblem[];
}

export interface AccountMappingInspection {
  /** Problems of the file as a whole or of the shape of a row (not the undecided ones, not the ones a row can answer again), with counts. */
  readonly structural: ReadonlyMap<AccountMappingProblemCode, number>;
  readonly rows: ReadonlyMap<string, InspectedMappingRow>;
  /** Combinations in use that the file does not list. */
  readonly missing: readonly AccountCombination[];
}

/**
 * The checks of `parseAccountMapping`, without deciding what is acceptable: what is wrong with the file as a whole, and what is
 * the state of every combination of it. `parseAccountMapping` refuses anything; the dialogue that fills in the file accepts
 * undecided rows and invalid decided rows (it asks for them again).
 */
export function inspectAccountMapping(raw: unknown, combinations: readonly AccountCombination[], country: OpenYearCountry, options: ParseAccountMappingOptions): AccountMappingInspection {
  const structural = new Map<AccountMappingProblemCode, number>();
  const problem = (code: AccountMappingProblemCode): void => {
    structural.set(code, (structural.get(code) ?? 0) + 1);
  };
  const rows = new Map<string, InspectedMappingRow>();
  const version = isRow(raw) && typeof raw['version'] === 'number' && MAPPING_VERSIONS_READ.includes(raw['version']) ? raw['version'] : null;
  if (!isRow(raw) || version === null || typeof raw['until'] !== 'string' || !Array.isArray(raw['combinations'])) {
    problem('account_mapping_unreadable');
    return { structural, rows, missing: [] };
  }
  if (raw['until'] !== options.until) problem('account_mapping_wrong_until');
  if (raw['closedThrough'] !== options.closedThroughYear) problem('account_mapping_wrong_closed_through');
  for (const key of Object.keys(raw)) if (!FILE_KEYS.has(key)) problem('account_mapping_unknown_field');

  const known = new Map(combinations.map((combination) => [keyOfCombination(combination), combination]));
  const seen = new Set<string>();
  for (const entry of raw['combinations'] as unknown[]) {
    if (!isRow(entry)) {
      problem('account_mapping_unreadable');
      continue;
    }
    for (const key of Object.keys(entry)) if (!(version >= 2 ? ROW_KEYS_V2 : ROW_KEYS_V1).has(key)) problem('account_mapping_unknown_field');
    const accountId = typeof entry['accountId'] === 'string' ? entry['accountId'].trim() : null;
    const taxType = entry['taxType'];
    const taxSetRaw = entry['taxSetId'];
    const ratePercent = entry['ratePercent'];
    const rateBp = typeof ratePercent === 'number' && Number.isFinite(ratePercent) ? Math.round(ratePercent * 100) : null;
    if (
      accountId === null ||
      accountId === '' ||
      typeof taxType !== 'string' ||
      !(taxSetRaw === null || taxSetRaw === undefined || typeof taxSetRaw === 'string') ||
      rateBp === null ||
      Math.abs((ratePercent as number) * 100 - rateBp) > 1e-6
    ) {
      problem('account_mapping_unreadable');
      continue;
    }
    const directionRaw = entry['direction'];
    if (!(directionRaw === undefined || directionRaw === 'expense' || directionRaw === 'income')) {
      problem('account_mapping_target_invalid');
      continue;
    }
    const key = combinationKey(accountId, taxType, taxSetRaw === undefined ? null : taxSetRaw, rateBp, directionRaw === 'income' ? 'income' : 'expense');
    if (seen.has(key)) {
      problem('account_mapping_duplicate_combination');
      continue;
    }
    seen.add(key);
    const combination = known.get(key);
    if (combination === undefined) {
      problem('account_mapping_unknown_combination');
      continue;
    }
    const target = entry['target'] === undefined ? 'receipt' : entry['target'];
    const category = entry['category'];
    const taxCodeKey = entry['taxCodeKey'];
    const provenance = readProvenance(entry, version);
    if ((target !== 'receipt' && target !== 'not_an_expense' && target !== 'tax_office_vat' && target !== 'private' && target !== 'income_tax' && target !== 'expense_refund') || (category !== null && typeof category !== 'string') || (taxCodeKey !== null && typeof taxCodeKey !== 'string') || provenance === null) {
      problem('account_mapping_target_invalid');
      continue;
    }
    // a revenue voucher is an income receipt or no income at all: the tax office, private and income tax targets belong to the expense side (ADR-0040)
    if (combination.direction === 'income' && target !== 'receipt' && target !== 'not_an_expense' && target !== 'expense_refund') {
      problem('account_mapping_target_invalid');
      continue;
    }
    // the refund of an expense is a revenue voucher only
    if (combination.direction !== 'income' && target === 'expense_refund') {
      problem('account_mapping_target_invalid');
      continue;
    }
    if (target !== 'receipt' && target !== 'expense_refund') {
      const blank = (value: string | null): boolean => value === null || value.trim() === '';
      rows.set(key, { combination, entry, target, category, taxCodeKey, undecided: false, provenance, proposal: !provenance.confirmed, problems: blank(category) && blank(taxCodeKey) ? [] : ['account_mapping_target_conflict'] });
      continue;
    }
    if (category === null || taxCodeKey === null || category.trim() === '' || taxCodeKey.trim() === '') {
      // an unconfirmed row with one of the two values is a proposal (partial); one with none is just open
      const proposal = !provenance.confirmed && (hasValue(category) || hasValue(taxCodeKey));
      rows.set(key, { combination, entry, target, category, taxCodeKey, undecided: !proposal, provenance, proposal, problems: [] });
      continue;
    }
    rows.set(key, { combination, entry, target, category, taxCodeKey, undecided: false, provenance, proposal: !provenance.confirmed, problems: accountMappingRowProblems(combination, category, taxCodeKey, country, target) });
  }
  const missing = [...known.entries()].filter(([key]) => !seen.has(key)).map(([, combination]) => combination);
  return { structural, rows, missing };
}

/**
 * Checks a mapping file against the combinations in use and the country. Returns the targets, or throws
 * `AccountMappingError` with every problem found (codes and counts). Nothing of the file is in the error.
 */
export function parseAccountMapping(raw: unknown, combinations: readonly AccountCombination[], country: OpenYearCountry, options: ParseAccountMappingOptions): AccountMapping {
  const inspection = inspectAccountMapping(raw, combinations, country, options);
  const found = new Map<AccountMappingProblemCode, number>(inspection.structural);
  const add = (code: AccountMappingProblemCode, count = 1): void => void found.set(code, (found.get(code) ?? 0) + count);
  const targets = new Map<string, { category: string; taxCodeKey: string }>();
  const notAnExpense = new Set<string>();
  const taxOfficeVat = new Set<string>();
  const privateTarget = new Set<string>();
  const incomeTax = new Set<string>();
  const expenseRefund = new Set<string>();
  for (const [key, row] of inspection.rows) {
    if (row.proposal) add('account_mapping_proposal_open');
    else if (row.undecided) add('account_mapping_undecided');
    else {
      for (const code of row.problems) add(code);
      if (row.target === 'not_an_expense') notAnExpense.add(key);
      else if (row.target === 'tax_office_vat') taxOfficeVat.add(key);
      else if (row.target === 'private') privateTarget.add(key);
      else if (row.target === 'income_tax') incomeTax.add(key);
      else {
        if (row.target === 'expense_refund') expenseRefund.add(key);
        targets.set(key, { category: row.category as string, taxCodeKey: row.taxCodeKey as string });
      }
    }
  }
  // a combination in use that the file does not list at all is undecided, too
  add('account_mapping_undecided', inspection.missing.length);
  return finish(found, targets, notAnExpense, taxOfficeVat, privateTarget, incomeTax, expenseRefund);
}

/** The problems as a sorted list. */
export const sortedProblems = (found: ReadonlyMap<AccountMappingProblemCode, number>): AccountMappingProblem[] =>
  [...found.entries()].filter(([, count]) => count > 0).map(([code, count]) => ({ code, count })).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

function finish(found: ReadonlyMap<AccountMappingProblemCode, number>, targets: ReadonlyMap<string, { category: string; taxCodeKey: string }>, notAnExpense: ReadonlySet<string>, taxOfficeVat: ReadonlySet<string>, privateTarget: ReadonlySet<string>, incomeTax: ReadonlySet<string>, expenseRefund: ReadonlySet<string>): AccountMapping {
  const problems = sortedProblems(found);
  if (problems.length > 0) throw new AccountMappingError(problems);
  return { targets, notAnExpense, taxOfficeVat, privateTarget, incomeTax, expenseRefund };
}

/** The reason codes that explain why a document of an open year is left unplanned, in the order they are looked at. */
export type NotPlannedReason = Extract<ReasonCode, 'open_year_outside_knowledge' | 'open_document_before_knowledge_unpaid' | 'open_document_before_knowledge_payment_unusable' | 'open_document_before_knowledge_code_unfit' | 'open_document_before_knowledge_tax_at_supply' | 'open_receipt_part_payments' | 'open_receipt_negative' | 'open_receipt_zero_total' | 'open_receipt_payment_opposite' | 'open_receipt_payment_unresolved' | 'open_receipt_not_an_expense' | 'open_tax_office_mixed_lines' | 'open_tax_office_payment_unusable' | 'open_split_not_an_expense' | 'open_split_kinds_mixed' | 'open_split_several_payments' | 'open_split_unpaid' | 'open_split_payment_not_bank' | 'open_split_amount_differs' | 'open_split_receipt_not_booked' | 'open_private_payment_unusable' | 'open_income_tax_payment_unusable' | 'open_receipt_revenue_voucher' | 'open_receipt_refund_mixed_lines'>;

/** What a voucher with lines on different targets becomes (ADR-0049): a split that the run can book, or the reason why it falls out. */
type SplitVerdict =
  | { readonly reason: NotPlannedReason }
  | { readonly kind: 'parts'; readonly payment: PlannedTaxOfficePayment }
  | {
      readonly kind: 'private_share';
      /** The lines that become the receipt, with its totals and its one payment (reduced to the gross of these lines). */
      readonly lines: readonly OpenCandidate['candidateLines'][number][];
      readonly netTotal: number;
      readonly taxTotal: number;
      readonly payment: PlannedOpenReceipt['payments'][number];
      /** The private lines as a booking of the same transaction. */
      readonly share: PlannedTaxOfficePayment;
    };

/**
 * ADR-0049: a voucher of an open year with lines on `private` or `income_tax` together with lines on other targets. Two shapes are planned, everything
 * else falls out with a reason of its own (nothing is guessed):
 *  - receipt lines + private lines, one bank payment that pays both: a receipt of the receipt lines (its payment reduced to their gross) and a private
 *    withdrawal of the private lines on the same transaction (`share`);
 *  - `tax_office_vat` lines + `income_tax` lines, one bank payment: one transfer booked with two parts.
 * The gross amounts of the parts must add up to the payment to the cent, and to the bank transaction itself where the plan knows it.
 */
function splitVerdict(
  candidate: OpenCandidate,
  mapping: AccountMapping,
  keyOf: (line: OpenCandidate['candidateLines'][number]) => string,
  context: { readonly country: OpenYearCountry; readonly bankOf: ReadonlySet<string>; readonly before: boolean; readonly codesAt: (date: string) => readonly OpenYearTaxCode[] },
): SplitVerdict {
  const fall = (reason: NotPlannedReason): SplitVerdict => ({ reason });
  const hold = candidate.hold;
  if (hold === 'open_receipt_negative' || hold === 'open_receipt_zero_total' || hold === 'open_receipt_payment_opposite') return fall(hold);
  if (hold === 'open_receipt_payment_unresolved') return fall('open_split_payment_not_bank');
  if (hold === 'open_receipt_part_payments') return fall(candidate.payments.length > 1 ? 'open_split_several_payments' : 'open_split_amount_differs');

  type Kind = 'receipt' | 'vat' | 'private' | 'income_tax' | 'not_an_expense';
  const kindOf = (line: OpenCandidate['candidateLines'][number]): Kind => {
    const key = keyOf(line);
    return mapping.notAnExpense.has(key) ? 'not_an_expense' : mapping.taxOfficeVat?.has(key) ? 'vat' : mapping.privateTarget?.has(key) ? 'private' : mapping.incomeTax?.has(key) ? 'income_tax' : 'receipt';
  };
  const kinds = new Set(candidate.candidateLines.map(kindOf));
  if (kinds.has('not_an_expense')) return fall('open_split_not_an_expense');
  const isReceiptAndPrivate = kinds.size === 2 && kinds.has('receipt') && kinds.has('private');
  const isTaxes = kinds.size === 2 && kinds.has('vat') && kinds.has('income_tax');
  if (!isReceiptAndPrivate && !isTaxes) return fall('open_split_kinds_mixed');

  if (candidate.payments.length > 1 || candidate.bankPayments.length > 1) return fall('open_split_several_payments');
  if (candidate.payments.length === 0 && candidate.bankPayments.length === 0) return fall('open_split_unpaid');
  const only = candidate.bankPayments[0];
  const payment = candidate.payments[0];
  if (
    only === undefined ||
    payment === undefined ||
    only.transactionId === null ||
    only.checkAccountId === null ||
    !context.bankOf.has(only.checkAccountId) ||
    payment.transactionId !== only.transactionId
  ) {
    return fall('open_split_payment_not_bank');
  }
  const grossOf = (kind: Kind): number => candidate.candidateLines.filter((line) => kindOf(line) === kind).reduce((sum, line) => sum + line.net + line.tax, 0);
  // the transaction is exactly this payment where the plan knows it (a transaction with other links is not split)
  const transactionFits = only.transactionAmount === undefined || only.transactionAmount === only.amount;
  const paid = Math.abs(only.amount);
  const year = Number(only.date.slice(0, 4));

  if (isTaxes) {
    const vat = grossOf('vat');
    const incomeTax = grossOf('income_tax');
    if (vat <= 0 || incomeTax <= 0 || vat + incomeTax !== paid || !transactionFits) return fall('open_split_amount_differs');
    return {
      kind: 'parts',
      payment: {
        kind: 'parts',
        parts: [{ part: 'vat', amount: vat }, { part: 'income_tax', amount: incomeTax }],
        sourceId: candidate.sourceId,
        year,
        date: only.date,
        amount: only.amount,
        transactionId: only.transactionId,
        checkAccountId: only.checkAccountId,
      },
    };
  }

  const receiptGross = grossOf('receipt');
  const privateGross = grossOf('private');
  if (receiptGross <= 0 || privateGross <= 0 || receiptGross + privateGross !== paid || only.amount >= 0 || !transactionFits) return fall('open_split_amount_differs');
  // the receipt part must be one that the run books itself
  const receiptLines = candidate.candidateLines.filter((line) => kindOf(line) === 'receipt');
  if (candidate.direction !== 'C' || candidate.foreign !== null || candidate.assetPositions > 0 || candidate.candidateLines.some((line) => line.asset) || context.before || receiptLines.some((line) => !mapping.targets.has(keyOf(line)))) {
    return fall('open_split_receipt_not_booked');
  }
  if (!answers(context.country, candidate.issueDate, candidate.issueDate)) return fall('open_year_outside_knowledge');
  const netTotal = receiptLines.reduce((sum, line) => sum + line.net, 0);
  const taxTotal = receiptLines.reduce((sum, line) => sum + line.tax, 0);
  const codes = context.codesAt(candidate.issueDate);
  const reinterpreted = reinterpretZeroRated(
    receiptLines.map((line) => ({ net: line.net, tax: line.tax, rateBp: line.rateBp, taxCodeKey: mapping.targets.get(keyOf(line))?.taxCodeKey ?? null })),
    { netTotal, taxTotal },
    (key) => codes.find((code) => code.key === key),
  );
  if (reinterpreted.changed) return fall('open_split_receipt_not_booked');
  const { excess: _excess, ...own } = payment;
  return {
    kind: 'private_share',
    lines: receiptLines,
    netTotal,
    taxTotal,
    payment: { ...own, amount: receiptGross },
    share: { kind: 'private', share: true, sourceId: candidate.sourceId, year, date: only.date, amount: -privateGross, transactionId: only.transactionId, checkAccountId: only.checkAccountId },
  };
}

/**
 * The plan with the account mapping applied: every expense voucher of an open year that MARIE can represent becomes a
 * planned receipt (`openReceipts`), the others stay left for later with the reason of today and one flagged reason that
 * says why. Pure; the entries, receipts and accounts of the closed years are not touched; the runner applies
 * `openReceipts` after the closed part. Apply the bank mapping first: a payment is usable only on a check account that is
 * mapped to a bank account or to the cash box. A voucher with a line whose combination the mapping marks as not an expense is
 * not planned at all (`open_receipt_not_an_expense`): its bank transaction is stored by the bank mapping and stays open.
 */
export function applyAccountMapping(plan: ImportPlan, mapping: AccountMapping, country: OpenYearCountry): ImportPlan {
  const inside = insideYears(plan, country);
  const problems = new Problems();
  // the plan counted the running templates as without a template (no mapping yet); with the targets of this mapping they are counted again below
  problems.merge(plan.problems.filter((problem) => problem.reason !== 'receipt_series_template_incomplete'));
  const mapped = new Set([...plan.bankAccounts.map((account) => account.checkAccountId), ...plan.cashAccounts]);
  const years = new Map<number, { unpaid: number; paid: number; notPlanned: Map<string, number> }>();
  for (const year of plan.openYears) {
    years.set(year, { unpaid: 0, paid: 0, notPlanned: new Map() });
    if (!inside.has(year)) problems.add('open_year_outside_knowledge', 'year');
  }
  const receipts: PlannedOpenReceipt[] = [];
  const taxOfficePayments: PlannedTaxOfficePayment[] = [];
  const bankOf = new Set(plan.bankAccounts.map((account) => account.checkAccountId));
  /** What became of every candidate, for the list of the documents that fall out (ADR-0024): planned (`null`) or the specific reason. */
  const outcomes = new Map<string, ReasonCode | null>();

  for (const candidate of plan.openCandidates) {
    const year = years.get(candidate.planYear) as { unpaid: number; paid: number; notPlanned: Map<string, number> };
    let reason: NotPlannedReason | null = null;
    let reasonOfYear = false;
    let bookedAsTaxOffice = false;
    /** ADR-0049: receipt lines and private lines on one payment: the receipt is made of the receipt lines only. */
    let privateShare: Extract<SplitVerdict, { kind: 'private_share' }> | null = null;
    const keyOf = (line: OpenCandidate['candidateLines'][number]): string => lineKeyOf(candidate, line);
    const income = directionOfCandidate(candidate) === 'income';
    const countLines = (set: ReadonlySet<string> | undefined): number => candidate.candidateLines.filter((line) => set?.has(keyOf(line)) === true).length;
    const taxOfficeLines = countLines(mapping.taxOfficeVat);
    const privateLines = countLines(mapping.privateTarget);
    const incomeTaxLines = countLines(mapping.incomeTax);
    const totalLines = candidate.candidateLines.length;
    // ADR-0045 (expense refund): a revenue voucher whose lines are all on income rows with the target `expense_refund` comes in as a credit note of a supplier
    const refundLines = income ? countLines(mapping.expenseRefund) : 0;
    const refund = income && totalLines > 0 && refundLines === totalLines;
    /** Which no-receipt target the whole voucher has (all lines on it); `null` when no line has one or the lines are mixed. */
    const wholeKind: 'vat' | 'private' | 'income_tax' | null = totalLines === 0 ? null : taxOfficeLines === totalLines ? 'vat' : privateLines === totalLines ? 'private' : incomeTaxLines === totalLines ? 'income_tax' : null;
    const before = beforeKnowledge(country, candidate.issueDate);
    const codesAt = (date: string | undefined): readonly OpenYearTaxCode[] => {
      try {
        return date === undefined ? [] : income && !refund ? incomeTaxCodesOf(country, date) : country.taxCodes(date);
      } catch {
        return [];
      }
    };
    const paymentDates = before ? paymentDatesInside(plan, country, candidate.payments) : null;
    const paidInside = paymentDates !== null && candidate.payments.reduce((sum, payment) => sum + payment.amount, 0) === candidate.grossTotal;
    if (!inside.has(candidate.planYear)) {
      reason = 'open_year_outside_knowledge';
      reasonOfYear = true;
    } else if (wholeKind === null && taxOfficeLines + privateLines + incomeTaxLines > 0) {
      // the lines do not all have the same no-receipt target (or some have none): only VAT lines among others keep the older code
      if (privateLines + incomeTaxLines === 0) reason = 'open_tax_office_mixed_lines';
      else {
        // ADR-0049: two shapes are planned, the rest falls out with a reason of its own
        const verdict = splitVerdict(candidate, mapping, keyOf, { country, bankOf, before, codesAt });
        if ('reason' in verdict) reason = verdict.reason;
        else if (verdict.kind === 'parts') {
          taxOfficePayments.push(verdict.payment);
          problems.add('open_receipt_tax_office_parts', 'voucher');
          bookedAsTaxOffice = true;
        } else {
          taxOfficePayments.push(verdict.share);
          problems.add('open_receipt_split_private', 'voucher');
          privateShare = verdict;
        }
      }
    } else if (wholeKind !== null) {
      // VAT paid to or refunded by the tax office: no receipt; the payment is booked as a tax office payment (kind tax_office, part vat)
      const only = candidate.bankPayments.length === 1 ? (candidate.bankPayments[0] as NonNullable<OpenCandidate['bankPayments'][number]>) : undefined;
      const usable =
        only !== undefined &&
        only.transactionId !== null &&
        only.checkAccountId !== null &&
        bankOf.has(only.checkAccountId) &&
        candidate.grossTotal !== 0 &&
        Math.abs(only.amount) === Math.abs(candidate.grossTotal) &&
        candidate.hold !== 'open_receipt_zero_total';
      if (usable) {
        taxOfficePayments.push({ kind: wholeKind, sourceId: candidate.sourceId, year: Number(only.date.slice(0, 4)), date: only.date, amount: only.amount, transactionId: only.transactionId as string, checkAccountId: only.checkAccountId as string });
        problems.add(wholeKind === 'vat' ? 'open_receipt_tax_office_vat' : wholeKind === 'private' ? 'open_receipt_private' : 'open_receipt_income_tax', 'voucher');
        bookedAsTaxOffice = true;
      } else reason = wholeKind === 'vat' ? 'open_tax_office_payment_unusable' : wholeKind === 'private' ? 'open_private_payment_unusable' : 'open_income_tax_payment_unusable';
    } else if (candidate.direction === 'D' && !income) {
      // a revenue voucher on a tax office, private or income tax account that the mapping does not call such a payment: it is no income receipt
      reason = 'open_receipt_revenue_voucher';
    } else if (refundLines > 0 && !refund) {
      // refund and income lines on one voucher: it is either, not both
      reason = 'open_receipt_refund_mixed_lines';
    } else if (candidate.hold !== null) {
      reason = candidate.hold;
    } else if (!answers(country, candidate.issueDate, candidate.issueDate) && !before) {
      reason = 'open_year_outside_knowledge';
    } else if (before && !paidInside) {
      // dated before the range: only a document paid in full in open years the country answers for can be planned (ADR-0022, section 3)
      reason = candidate.payments.length === 0 ? 'open_document_before_knowledge_unpaid' : 'open_document_before_knowledge_payment_unusable';
    } else if (candidate.candidateLines.some((line) => mapping.notAnExpense.has(keyOf(line)))) {
      // the whole voucher: a receipt has no part that is not an expense
      reason = 'open_receipt_not_an_expense';
    } else if (candidate.payments.length > 0 && !mapped.has(candidate.payments[0]?.checkAccountId ?? '')) {
      reason = 'open_receipt_payment_unresolved';
    } else if (before) {
      reason = beforeKnowledgeVerdict(
        paymentDates as string[],
        candidate.candidateLines.map((line) => ({ taxCodeKey: mapping.targets.get(keyOf(line))?.taxCodeKey, rateBp: line.rateBp, tax: line.tax })),
        income && !refund ? 'output' : 'input',
        country,
      );
    }
    outcomes.set(exceptionKey('voucher', candidate.sourceId), reason);
    // the payment goes through the tax office booking of the runner, no receipt is made
    if (bookedAsTaxOffice) continue;
    if (reason !== null) {
      year.notPlanned.set(reason, (year.notPlanned.get(reason) ?? 0) + 1);
      if (!reasonOfYear) problems.add(reason, 'voucher');
      continue;
    }
    const lines = (privateShare?.lines ?? candidate.candidateLines).map((line) => {
      const target = mapping.targets.get(keyOf(line));
      // an asset line needs no category: without a target it comes in empty and the person capitalises it
      if (target === undefined && !line.asset) throw new Error('A combination of a plannable voucher has no target: the mapping was not checked against this plan.');
      return { description: line.description, categoryKey: target?.category ?? null, taxCodeKey: target?.taxCodeKey ?? null, net: line.net, tax: line.tax, rateBp: line.rateBp, ...(line.asset && { asset: true }) };
    });
    const { planYear, relatesTo, fileName, fileProblem, truncated } = candidate;
    const payments = privateShare === null ? candidate.payments : [privateShare.payment];
    const taxDate = before ? (paymentDates as string[])[0] : candidate.issueDate;
    const taxCodes = codesAt(taxDate);
    // a voucher in a foreign currency (ADR-0041): the lines and totals are those of the document, nothing is reinterpreted at the rate of a code
    const foreign = candidate.foreign;
    const choice = plan.foreignCurrencyOpenYears;
    const reinterpreted =
      foreign !== null
        ? { lines: lines.map((line, index) => ({ ...line, net: (foreign.lines[index] as { net: number }).net, tax: (foreign.lines[index] as { tax: number }).tax })), netTotal: foreign.netTotal, taxTotal: foreign.taxTotal, changed: false }
        : income && !refund
          ? { lines, netTotal: candidate.netTotal, taxTotal: candidate.taxTotal, changed: false }
          : reinterpretZeroRated(lines, { netTotal: privateShare?.netTotal ?? candidate.netTotal, taxTotal: privateShare?.taxTotal ?? candidate.taxTotal }, (key) => taxCodes.find((code) => code.key === key));
    const header: ReceiptHeader = {
      sourceId: candidate.sourceId,
      kind: candidate.kind,
      supplierName: candidate.supplierName,
      supplierVatId: candidate.supplierVatId,
      documentNumber: candidate.documentNumber,
      issueDate: candidate.issueDate,
      dueDate: candidate.dueDate,
      currency: candidate.currency,
      netTotal: reinterpreted.netTotal,
      taxTotal: reinterpreted.taxTotal,
      grossTotal: privateShare !== null ? privateShare.netTotal + privateShare.taxTotal : foreign === null ? candidate.grossTotal : foreign.grossTotal,
      iban: candidate.iban,
    };
    const state = payments.length === 0 ? 'unpaid' : 'paid';
    year[state] += 1;
    receipts.push({ ...header, ...(refund && { kind: 'credit_note' as const }), ...(income && !refund && { direction: 'income' as const }), state, planYear, lines: reinterpreted.lines, fileName, relatesTo, payments, byDecision: false, ...(candidate.assetPositions > 0 && { hasAsset: true }), ...(reinterpreted.changed && { zeroRateReinterpreted: true }), ...(before && { rateFromSource: true }), ...(foreign !== null && choice !== null && { foreignConversion: { choice, rate: choice === 'as_booked' ? foreign.impliedRate : null, serviceDateFrom: foreign.serviceDateFrom, serviceDateTo: foreign.serviceDateTo } }) });
    if (foreign !== null && choice !== null) problems.add(choice === 'as_booked' ? 'currency_foreign_as_booked' : 'currency_foreign_marie', 'voucher');
    if (reinterpreted.changed) problems.add('open_receipt_zero_rate_reinterpreted', 'voucher');
    if (before) problems.add('open_document_before_knowledge', 'voucher');
    if (payments.some((payment) => payment.excess !== undefined)) problems.add('open_receipt_overpaid', 'voucher');
    if (fileProblem !== null) problems.add(fileProblem, 'file');
    if (truncated) problems.add('field_truncated', 'voucher');
    problems.add('position_asset_open_year', 'position', candidate.assetPositions);
  }

  const openYearPlans: OpenYearPlan[] = [...years.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, counts]) => ({ year, insideKnowledge: inside.has(year), unpaid: counts.unpaid, paid: counts.paid, notPlanned: Object.fromEntries([...counts.notPlanned.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) }));
  // ADR-0040, section 3: a closed year's booking account that the mapping calls private or income tax becomes an equity account below `private`
  const privateAccountIds = new Map<string, 'private' | 'income_tax'>();
  for (const [set, kind] of [[mapping.privateTarget, 'private'], [mapping.incomeTax, 'income_tax']] as const) {
    for (const key of set ?? []) privateAccountIds.set(String((JSON.parse(key) as unknown[])[0]), kind);
  }
  const accounts = plan.accounts.map((account) => {
    if (account.ref.kind !== 'booking_account' || account.privateKind !== undefined) return account;
    const kind = privateAccountIds.get(account.ref.id.split(':')[0] as string);
    if (kind === undefined) return account;
    problems.add(kind === 'income_tax' ? 'account_income_tax' : 'account_private', 'account');
    return { ...account, accountKind: 'equity' as const, privateKind: kind };
  });
  problems.add('receipt_series_template_incomplete', 'voucher', seriesRecurringCounts({ receiptSeries: plan.receiptSeries, accountTargets: Object.fromEntries(mapping.targets) }).incomplete);
  const withMapping = { ...plan, accounts, accountMapping: true, taxOfficePayments, openReceipts: receipts, accountTargets: Object.fromEntries(mapping.targets), accountRefunds: [...(mapping.expenseRefund ?? [])], openYearPlans, problems: problems.list() };
  return planSettlements({ ...withMapping, exceptions: refineExceptions(plan.exceptions, outcomes) });
}

/**
 * Whether a held voucher could be planned as a receipt by a person's decision with the account mapping that is applied: its year and its
 * date are inside what the country knows, and every combination of its lines has a target. Held vouchers are not among
 * `accountCombinations`, so the mapping may have no target for such a line. Before a mapping is applied: never.
 */
export function canBePlannedByDecision(plan: ImportPlan, candidate: OpenCandidate, country: OpenYearCountry): boolean {
  if (!plan.accountMapping) return false;
  if (!insideYears(plan, country).has(candidate.planYear) || !answers(country, candidate.issueDate, candidate.issueDate)) return false;
  return candidate.candidateLines.every(
    (line) => line.asset || plan.accountTargets[lineKeyOf(candidate, line)] !== undefined,
  );
}

/** The booking accounts that need a decision, as a count: what the console may say about the template. */
export const combinationCount = (file: AccountMappingFile): number => file.combinations.length;
