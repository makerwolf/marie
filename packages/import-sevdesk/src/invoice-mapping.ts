/**
 * The invoice mapping (ADR-0022, section 3; spike notes 0017, "Open years: issued invoices" and "Invoice mapping"): which income
 * category and which output tax code of the country a combination of tax type and tax rate of the issued invoices becomes in an
 * open year. It is built like the account mapping (account-mapping.ts) and its file is a file of its own: the person fills in one
 * without the other.
 *
 *  - `buildInvoiceMappingTemplate` lists every combination that the issued invoices of open years use, with a help block (the
 *    output tax codes and income categories the country knows) and the two fields to fill in;
 *  - `parseInvoiceMapping` checks a filled file against the combinations and the country;
 *  - `applyInvoiceMapping` turns the candidates of a plan into the planned invoices (`openInvoices`) and their contacts
 *    (planned apart, `plan.contacts`), with the counts per open year and the highest invoice numbers per number format.
 *
 * Nothing here writes anything: the runner applies the planned invoices (`runner-invoices.ts`). This package knows no country; what it needs comes
 * through the port `OpenYearCountry`. The file holds tax types and dates of the real account, no names: a refusal is a list of
 * codes with counts.
 *
 * Nothing here is a legal or tax statement. The choice of category and tax code is the person's; MARIE checks only that the
 * category is an income category of the template, that the tax code is one the country lists as valid for output tax on the
 * dates the combination is used on, and that its rate equals the rate of the source. None of this was reviewed by a tax advisor.
 */
import { answers, beforeKnowledge, beforeKnowledgeVerdict, insideYears, paymentDatesInside, taxCodeFits, yearSpan, type CombinationObserver, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { invoiceCombinationKey } from './combination-key.js';
import { estimateCombinationKey, plannableEstimates, planEstimates } from './estimates.js';
import { exceptionKey, invoiceFallbackIds, refineExceptions } from './exceptions.js';
import { withPlannedNumbers, type OpenInvoiceCandidate } from './open-invoices.js';
import type { EstimateLink, ImportPlan, OpenInvoiceYearPlan, PlannedOpenInvoice } from './plan.js';
import { MAPPING_VERSION, MAPPING_VERSIONS_READ, PERSON_DECISION, PROVENANCE_KEYS, hasValue, readProvenance, type RowProposal, type RowProvenance } from './provenance.js';
import { planSettlements } from './settlements.js';
import { Problems, type ReasonCode } from './reasons.js';

/** The version of the file that is written (2: origin, reason and confirmed per row, ADR-0038); version 1 is still read, every value in it is a decision of the person. */
export const INVOICE_MAPPING_VERSION = MAPPING_VERSION;

/** What a refusal of an invoice mapping says: a code and how many places it was found in. Never a value of the file or the export. */
export const INVOICE_MAPPING_PROBLEMS = {
  invoice_mapping_unreadable: 'The file is not JSON of the expected shape (an object with "version" 1 or 2, "until", "closedThrough" and the list "combinations"; every combination with taxType, taxSetId, ratePercent).',
  invoice_mapping_wrong_until: 'The "until" of the file is not the --until of this run: the template was made for another cut-over date.',
  invoice_mapping_wrong_closed_through: 'The "closedThrough" of the file is not the --closed-through of this run.',
  invoice_mapping_unknown_field: 'A field the mapping does not have (a typo would otherwise be ignored).',
  invoice_mapping_duplicate_combination: 'A combination is listed twice.',
  invoice_mapping_unknown_combination: 'A combination is listed that the issued invoices of the open years do not use.',
  invoice_mapping_target_invalid: 'A category or tax code key is neither a text nor null.',
  invoice_mapping_undecided: 'A combination in use has no category or no tax code key (null), or is missing from the file.',
  invoice_mapping_proposal_open: 'A combination still holds a proposal (a row with "confirmed": false that has a value): a person has not confirmed it yet.',
  invoice_mapping_category_unknown: 'A category key is not an income category of the country template. (The real chart of the organization is checked when the plan is applied.)',
  invoice_mapping_tax_code_invalid: 'A tax code key is not one the country lists as valid for output tax on a date the combination is used on.',
  invoice_mapping_tax_code_rate_mismatch: 'The rate of the tax code differs from the rate of the source (a code without a rate needs a source whose tax is 0; a reverse-charge code also fits a source with rate 0 and tax 0).',
} as const;
export type InvoiceMappingProblemCode = keyof typeof INVOICE_MAPPING_PROBLEMS;

export interface InvoiceMappingProblem {
  readonly code: InvoiceMappingProblemCode;
  readonly count: number;
}

export class InvoiceMappingError extends Error {
  constructor(readonly problems: readonly InvoiceMappingProblem[]) {
    super('The invoice mapping was refused.');
    this.name = 'InvoiceMappingError';
  }
}

export const formatInvoiceMappingProblems = (problems: readonly InvoiceMappingProblem[]): string => problems.map((problem) => `${problem.code}: ${problem.count}`).join(', ');

/**
 * One combination of the issued invoices of open years: what the person decides on. What decides the tax treatment of an invoice
 * line in the export is the tax type of the invoice, its tax set (only for tax type `custom`, as for vouchers), the small-settlement
 * flag of the invoice (the small-business scheme: no tax is shown) and the tax rate of the position. The free text on an invoice
 * about the tax is not part of the key.
 */
export interface InvoiceCombination {
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly smallSettlement: boolean;
  readonly rateBp: number;
  readonly positions: number;
  readonly firstDate: string;
  readonly lastDate: string;
  /** Every position of the combination has a tax of zero. */
  readonly taxAllZero: boolean;
}

export { invoiceCombinationKey };
const keyOfCandidate = (candidate: OpenInvoiceCandidate, rateBp: number): string => invoiceCombinationKey(candidate.taxType, candidate.taxType === 'custom' ? candidate.taxSetId : null, candidate.smallSettlement, rateBp);

/**
 * Why an invoice is not planned, whatever the mapping says; `ofYear`: the reason is the year's (it is flagged once, on the year).
 * `role`: a plain invoice; an invoice that a planned cancellation cancels (`cancelled`, planned in that state); or a cancellation
 * invoice that is planned together with its invoice (`cancellation`: no planned invoice of its own, `partner` is the invoice). A
 * cancellation invoice that is not planned keeps its reason of today (`open_invoice_cancellation`) and says why in `extra`.
 */
interface Classified {
  readonly candidate: OpenInvoiceCandidate;
  readonly reason: ReasonCode | null;
  readonly ofYear: boolean;
  readonly extra: ReasonCode | null;
  readonly role: 'plain' | 'cancelled' | 'cancellation';
  readonly partner: OpenInvoiceCandidate | null;
}

type Reasoner = (candidate: OpenInvoiceCandidate, hold: ReasonCode | null) => { readonly reason: ReasonCode | null; readonly ofYear: boolean };
type Verdict = { readonly invoice: OpenInvoiceCandidate } | { readonly reason: ReasonCode };

/**
 * The invoice a cancellation invoice cancels, or the flagged reason why the pair is not planned. Checked in this order: the date
 * (a closed year: nothing to carry over), the number, the invoice it names (named, in the export, a regular invoice, among the
 * candidates), payments on either, the invoice held for another reason, the date inside what the country knows, and whether the
 * two belong together (one cancellation for the invoice, not dated before it, the sums exactly negated).
 */
function cancellationVerdict(candidate: OpenInvoiceCandidate, byId: ReadonlyMap<string, OpenInvoiceCandidate>, plan: ImportPlan, country: OpenYearCountry, reasonOf: Reasoner): Verdict {
  if (plan.closedThroughYear !== null && Number(candidate.invoiceDate.slice(0, 4)) <= plan.closedThroughYear) return { reason: 'open_invoice_cancellation_in_closed_year' };
  if (candidate.number === null) return { reason: 'open_invoice_number_missing' };
  const origin = candidate.origin;
  const invoice = origin === null ? undefined : byId.get(origin.sourceId);
  if (origin === null || !origin.inExport || origin.type !== 'RE' || invoice === undefined) return { reason: 'open_invoice_cancellation_origin_unusable' };
  if (candidate.paymentMarked || invoice.paymentMarked) return { reason: 'open_invoice_cancellation_with_payments' };
  if (reasonOf(invoice, invoice.holdIfNotCancelled).reason !== null) return { reason: 'open_invoice_cancellation_origin_unusable' };
  if (!answers(country, candidate.invoiceDate, candidate.invoiceDate)) return { reason: 'open_year_outside_knowledge' };
  if (invoice.cancelledByCount !== 1 || candidate.invoiceDate < invoice.invoiceDate) return { reason: 'open_invoice_cancellation_differs' };
  if (candidate.netTotal !== -invoice.netTotal || candidate.taxTotal !== -invoice.taxTotal || candidate.grossTotal !== -invoice.grossTotal) return { reason: 'open_invoice_cancellation_differs' };
  return { invoice };
}

/**
 * Every candidate with the reason it is not planned, or `null`: its year is outside what the country knows, a reason of its own
 * (type, number, total, payments), its date outside what the country knows, or a number that another invoice that would be
 * planned has too. Whether its payments are on mapped bank accounts is not asked here, so the combinations do not change with the
 * bank mapping.
 *
 * Cancellation pairs (rules 73 to 79 of the spike notes): a cancellation invoice (`SR`) and the regular invoice it names are
 * planned together when every condition holds (`cancellationVerdict`); the invoice is then planned in the state `cancelled`.
 * Otherwise both keep their reasons of today and the cancellation invoice gets one more that says why.
 */
function classify(plan: ImportPlan, country: OpenYearCountry): Classified[] {
  const inside = insideYears(plan, country);
  const byId = new Map(plan.openInvoiceCandidates.map((candidate) => [candidate.sourceId, candidate]));
  const paidInside = (candidate: OpenInvoiceCandidate): boolean => paymentDatesInside(plan, country, candidate.payments) !== null && candidate.payments.reduce((sum, payment) => sum + payment.amount, 0) >= candidate.grossTotal;
  const reasonOf: Reasoner = (candidate, hold) => {
    if (!inside.has(candidate.planYear)) return { reason: 'open_year_outside_knowledge', ofYear: true };
    if (hold !== null) return { reason: hold, ofYear: false };
    if (!answers(country, candidate.invoiceDate, candidate.invoiceDate)) {
      // dated before the range (ADR-0022, section 3): planned when it is paid in full in open years the country answers for, an advance invoice is not
      if (!beforeKnowledge(country, candidate.invoiceDate) || candidate.invoiceType === 'AR') return { reason: 'open_year_outside_knowledge', ofYear: false };
      return paidInside(candidate) ? { reason: null, ofYear: false } : { reason: candidate.payments.length === 0 ? 'open_document_before_knowledge_unpaid' : 'open_document_before_knowledge_payment_unusable', ofYear: false };
    }
    return { reason: null, ofYear: false };
  };
  const found = plan.openInvoiceCandidates.map((candidate): Classified => ({ candidate, ...reasonOf(candidate, candidate.hold), extra: null, role: 'plain', partner: null }));

  // 1. the cancellation invoices: the invoice each one would cancel, or why not
  const verdicts = new Map<string, Verdict>();
  for (const { candidate, reason } of found) if (candidate.invoiceType === 'SR' && reason === 'open_invoice_cancellation') verdicts.set(candidate.sourceId, cancellationVerdict(candidate, byId, plan, country, reasonOf));
  // 2. cancellation numbers that two cancellations share: none of those pairs is planned
  const perCancellation = new Map<string, number>();
  for (const [id, verdict] of verdicts) if ('invoice' in verdict) perCancellation.set(byId.get(id)?.number as string, (perCancellation.get(byId.get(id)?.number as string) ?? 0) + 1);
  for (const [id, verdict] of [...verdicts]) if ('invoice' in verdict && (perCancellation.get(byId.get(id)?.number as string) ?? 0) > 1) verdicts.set(id, { reason: 'open_invoice_cancellation_number_duplicate' });
  // 3. the invoices of the remaining pairs count as planned for the numbers they share with other invoices
  const pairedWith = new Map<string, string>();
  for (const [id, verdict] of verdicts) if ('invoice' in verdict) pairedWith.set(verdict.invoice.sourceId, id);
  const planned = (item: Classified): boolean => item.reason === null || pairedWith.has(item.candidate.sourceId);
  const perNumber = new Map<string, number>();
  for (const item of found) if (planned(item)) perNumber.set(item.candidate.number as string, (perNumber.get(item.candidate.number as string) ?? 0) + 1);
  const twin = (item: Classified): boolean => planned(item) && (perNumber.get(item.candidate.number as string) ?? 0) > 1;
  const broken = new Set<string>();
  for (const item of found) {
    const cancellation = pairedWith.get(item.candidate.sourceId);
    if (cancellation !== undefined && twin(item)) broken.add(cancellation);
  }

  return found.map((item): Classified => {
    const { candidate } = item;
    if (candidate.invoiceType === 'SR') {
      const verdict = verdicts.get(candidate.sourceId);
      if (verdict === undefined) return item;
      if (broken.has(candidate.sourceId)) return { ...item, extra: 'open_invoice_cancellation_origin_unusable' };
      if ('reason' in verdict) return { ...item, extra: verdict.reason };
      return { ...item, reason: null, role: 'cancellation', partner: verdict.invoice };
    }
    const cancellation = pairedWith.get(candidate.sourceId);
    if (cancellation !== undefined) {
      if (broken.has(cancellation)) return { ...item, reason: 'open_invoice_number_duplicate' };
      return { ...item, reason: null, role: 'cancelled', partner: byId.get(cancellation) ?? null };
    }
    return item.reason === null && twin(item) ? { ...item, reason: 'open_invoice_number_duplicate' } : item;
  });
}

/** Every combination (tax type, tax set, small settlement, rate) that the invoices which can be planned use. */
export function invoiceCombinations(plan: ImportPlan, country: OpenYearCountry, observe?: CombinationObserver): InvoiceCombination[] {
  const found = new Map<string, InvoiceCombination>();
  const names = observe === undefined ? undefined : new Map(plan.contacts.map((contact) => [contact.sourceId, contact.name]));
  const nameOfContact = (sourceId: string | null): string | null => (sourceId === null ? null : (names?.get(sourceId) ?? null));
  for (const { candidate, reason, role } of classify(plan, country)) {
    // a cancellation invoice that is planned with its invoice has no lines of its own in the plan
    if (reason !== null || role === 'cancellation') continue;
    // a document dated before the range is looked at on the dates of its payments, never on its own
    const dates = beforeKnowledge(country, candidate.invoiceDate) ? candidate.payments.map((payment) => payment.date).sort() : [candidate.invoiceDate];
    const first = dates[0] as string;
    const last = dates.at(-1) as string;
    for (const line of candidate.lines) {
      const key = keyOfCandidate(candidate, line.rateBp);
      const earlier = found.get(key);
      observe?.(key, nameOfContact(candidate.contactSourceId), line.name);
      found.set(key, {
        taxType: candidate.taxType,
        taxSetId: candidate.taxType === 'custom' ? candidate.taxSetId : null,
        smallSettlement: candidate.smallSettlement,
        rateBp: line.rateBp,
        positions: (earlier?.positions ?? 0) + 1,
        firstDate: earlier === undefined || first < earlier.firstDate ? first : earlier.firstDate,
        lastDate: earlier === undefined || last > earlier.lastDate ? last : earlier.lastDate,
        taxAllZero: (earlier?.taxAllZero ?? true) && line.tax === 0,
      });
    }
  }
  // The estimates that can be planned use the same mapping. Their tax codes are checked on the cut-over date (old estimates lie before what the country knows),
  // so the range of a combination they use takes in the cut-over date, too.
  for (const candidate of plannableEstimates(plan.estimateCandidates, plan.cutover, country).plannable) {
    for (const line of candidate.lines) {
      const key = estimateCombinationKey(candidate, line.rateBp);
      const earlier = found.get(key);
      observe?.(key, nameOfContact(candidate.contactSourceId), line.name);
      found.set(key, {
        taxType: candidate.taxType,
        taxSetId: candidate.taxType === 'custom' ? candidate.taxSetId : null,
        smallSettlement: candidate.smallSettlement,
        rateBp: line.rateBp,
        positions: (earlier?.positions ?? 0) + 1,
        firstDate: earlier === undefined || plan.cutover < earlier.firstDate ? plan.cutover : earlier.firstDate,
        lastDate: earlier === undefined || plan.cutover > earlier.lastDate ? plan.cutover : earlier.lastDate,
        taxAllZero: (earlier?.taxAllZero ?? true) && line.tax === 0,
      });
    }
  }
  const compare = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a.length !== b.length ? a.length - b.length : a < b ? -1 : 1);
  return [...found.values()].sort((a, b) => compare(a.taxType, b.taxType) || compare(a.taxSetId, b.taxSetId) || Number(a.smallSettlement) - Number(b.smallSettlement) || a.rateBp - b.rateBp);
}

export interface InvoiceMappingRow {
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly smallSettlement: boolean;
  /** In percent (20, 10, 19.5). */
  readonly ratePercent: number;
  /** The next three are information from the export and are not read back. */
  readonly positions: number;
  readonly firstDate: string;
  readonly lastDate: string;
  /** The key of an income category of the country template; `null`: not decided. */
  readonly category: string | null;
  /** The key of an output tax code of the country; `null`: not decided. */
  readonly taxCodeKey: string | null;
  /** Where the values came from; a row that is not `confirmed` and has a value is a proposal (ADR-0038). */
  readonly origin: RowProvenance['origin'];
  readonly reason: string | null;
  readonly confirmed: boolean;
}

export interface InvoiceMappingHelp {
  readonly note: string;
  readonly knowledge: { readonly from: string; readonly until: string };
  readonly openYears: readonly { readonly year: number; readonly inside: boolean }[];
  readonly taxCodes: readonly { readonly key: string; readonly direction: string; readonly ratePercent: number | null; readonly reverseCharge: boolean; readonly validFrom: string; readonly validUntil: string | null; readonly label: string | null }[];
  readonly incomeCategories: readonly { readonly key: string; readonly label: string | null }[];
}

export interface InvoiceMappingFile {
  readonly version: typeof INVOICE_MAPPING_VERSION;
  readonly until: string;
  readonly closedThrough: number | null;
  readonly help: InvoiceMappingHelp;
  readonly combinations: readonly InvoiceMappingRow[];
}

const percent = (rateBp: number): number => rateBp / 100;

/** The file the person edits: every combination in use, nothing decided, and what the country offers. */
export function buildInvoiceMappingTemplate(plan: ImportPlan, country: OpenYearCountry): InvoiceMappingFile {
  const combinations = invoiceCombinations(plan, country);
  const inside = insideYears(plan, country);
  const dates = new Set<string>();
  for (const combination of combinations) [combination.firstDate, combination.lastDate].forEach((date) => dates.add(date));
  for (const year of inside) [yearSpan(plan, year).from, yearSpan(plan, year).to].forEach((date) => dates.add(date));
  const codes = new Map<string, InvoiceMappingHelp['taxCodes'][number]>();
  const categories = new Map<string, { key: string; label: string | null }>();
  for (const date of [...dates].filter((day) => answers(country, day, day)).sort()) {
    for (const code of country.taxCodes(date)) {
      if (code.direction === 'input' || codes.has(code.key)) continue;
      codes.set(code.key, { key: code.key, direction: code.direction, ratePercent: code.rateBp === null ? null : percent(code.rateBp), reverseCharge: code.reverseCharge, validFrom: code.validFrom, validUntil: code.validUntil, label: code.label });
    }
    for (const category of country.incomeCategories(date)) if (!categories.has(category.key)) categories.set(category.key, { key: category.key, label: category.label });
  }
  const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return {
    version: INVOICE_MAPPING_VERSION,
    until: plan.cutover,
    closedThrough: plan.closedThroughYear,
    help: {
      note: 'Choose for every combination a category key and a tax code key from the lists below, and write them into "category" and "taxCodeKey". MARIE checks only that the category is an income category of the country template, that the tax code is valid for output tax on the dates the combination is used on, and that its rate equals the source rate (a code marked reverseCharge also fits a source with rate 0 and tax 0: the document shows no tax and the booking computes it). The combination is the tax type of the invoice, its tax set (tax type custom only), its small-settlement flag and the tax rate of the position. Every row also has "origin", "reason" and "confirmed" (version 2): a value you write is your decision (origin "person", confirmed true); a row that holds a proposal has "confirmed": false and the import refuses while one is open - set "confirmed" to true to accept it. The choice is yours; nothing here was reviewed by a tax advisor. This block is not read back.',
      knowledge: { from: country.knowledgeFrom, until: country.knowledgeUntil },
      openYears: plan.openYears.map((year) => ({ year, inside: inside.has(year) })),
      taxCodes: [...codes.values()].sort(byKey),
      incomeCategories: [...categories.values()].sort(byKey),
    },
    combinations: combinations.map((combination) => ({
      taxType: combination.taxType,
      taxSetId: combination.taxSetId,
      smallSettlement: combination.smallSettlement,
      ratePercent: percent(combination.rateBp),
      positions: combination.positions,
      firstDate: combination.firstDate,
      lastDate: combination.lastDate,
      category: null,
      taxCodeKey: null,
      ...PERSON_DECISION,
    })),
  };
}

/** A mapping that was checked: the target of every combination in use. */
export interface InvoiceMapping {
  readonly targets: ReadonlyMap<string, { readonly category: string; readonly taxCodeKey: string }>;
}

const FILE_KEYS = new Set(['version', 'until', 'closedThrough', 'help', 'combinations']);
const ROW_KEYS_V1 = new Set(['taxType', 'taxSetId', 'smallSettlement', 'ratePercent', 'positions', 'firstDate', 'lastDate', 'category', 'taxCodeKey']);
const ROW_KEYS_V2 = new Set([...ROW_KEYS_V1, ...PROVENANCE_KEYS]);

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface ParseInvoiceMappingOptions {
  readonly until: string;
  readonly closedThroughYear: number | null;
}

/** The problems of one decided row that are about its target: the person can answer them again. */
export type InvoiceMappingRowProblem = Extract<InvoiceMappingProblemCode, 'invoice_mapping_category_unknown' | 'invoice_mapping_tax_code_invalid' | 'invoice_mapping_tax_code_rate_mismatch'>;

/** The category and the tax code of a combination, checked against the country on the dates the combination is used on. Codes only. */
export function invoiceMappingRowProblems(combination: InvoiceCombination, category: string, taxCodeKey: string, country: OpenYearCountry): InvoiceMappingRowProblem[] {
  const problems: InvoiceMappingRowProblem[] = [];
  const dates = [combination.firstDate, combination.lastDate];
  const categoriesAt = (date: string): ReadonlySet<string> => {
    try {
      return new Set(country.incomeCategories(date).map((category) => category.key));
    } catch {
      return new Set();
    }
  };
  const codeAt = (date: string): OpenYearTaxCode | undefined => {
    try {
      return country.taxCodes(date).find((code) => code.key === taxCodeKey);
    } catch {
      return undefined;
    }
  };
  if (!dates.every((date) => categoriesAt(date).has(category))) problems.push('invoice_mapping_category_unknown');
  const codes = dates.map(codeAt);
  if (codes.some((code) => code === undefined || code.direction === 'input')) {
    problems.push('invoice_mapping_tax_code_invalid');
  } else if (codes.some((code) => !taxCodeFits(code as OpenYearTaxCode, { rateBp: combination.rateBp, taxZero: combination.taxAllZero }))) {
    problems.push('invoice_mapping_tax_code_rate_mismatch');
  }
  return problems;
}

/**
 * Checks a mapping file against the combinations in use and the country. Returns the targets, or throws `InvoiceMappingError`
 * with every problem found (codes and counts). Nothing of the file is in the error.
 */
export function parseInvoiceMapping(raw: unknown, combinations: readonly InvoiceCombination[], country: OpenYearCountry, options: ParseInvoiceMappingOptions): InvoiceMapping {
  const found = new Map<InvoiceMappingProblemCode, number>();
  const problem = (code: InvoiceMappingProblemCode, count = 1): void => {
    found.set(code, (found.get(code) ?? 0) + count);
  };
  const fail = (): never => {
    throw new InvoiceMappingError([...found.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));
  };

  const version = isRow(raw) && typeof raw['version'] === 'number' && MAPPING_VERSIONS_READ.includes(raw['version']) ? raw['version'] : null;
  if (!isRow(raw) || version === null || typeof raw['until'] !== 'string' || !Array.isArray(raw['combinations'])) {
    problem('invoice_mapping_unreadable');
    return fail();
  }
  if (raw['until'] !== options.until) problem('invoice_mapping_wrong_until');
  if (raw['closedThrough'] !== options.closedThroughYear) problem('invoice_mapping_wrong_closed_through');
  for (const key of Object.keys(raw)) if (!FILE_KEYS.has(key)) problem('invoice_mapping_unknown_field');

  const known = new Map(combinations.map((combination) => [invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp), combination]));
  const seen = new Set<string>();
  const targets = new Map<string, { category: string; taxCodeKey: string }>();
  for (const entry of raw['combinations'] as unknown[]) {
    if (!isRow(entry)) {
      problem('invoice_mapping_unreadable');
      continue;
    }
    for (const key of Object.keys(entry)) if (!(version >= 2 ? ROW_KEYS_V2 : ROW_KEYS_V1).has(key)) problem('invoice_mapping_unknown_field');
    const taxType = entry['taxType'];
    const taxSetRaw = entry['taxSetId'];
    const smallRaw = entry['smallSettlement'];
    const ratePercent = entry['ratePercent'];
    const rateBp = typeof ratePercent === 'number' && Number.isFinite(ratePercent) ? Math.round(ratePercent * 100) : null;
    if (
      typeof taxType !== 'string' ||
      taxType === '' ||
      !(taxSetRaw === null || taxSetRaw === undefined || typeof taxSetRaw === 'string') ||
      !(smallRaw === undefined || typeof smallRaw === 'boolean') ||
      rateBp === null ||
      Math.abs((ratePercent as number) * 100 - rateBp) > 1e-6
    ) {
      problem('invoice_mapping_unreadable');
      continue;
    }
    const key = invoiceCombinationKey(taxType, taxSetRaw === undefined ? null : taxSetRaw, smallRaw === true, rateBp);
    if (seen.has(key)) {
      problem('invoice_mapping_duplicate_combination');
      continue;
    }
    seen.add(key);
    const combination = known.get(key);
    if (combination === undefined) {
      problem('invoice_mapping_unknown_combination');
      continue;
    }
    const category = entry['category'];
    const taxCodeKey = entry['taxCodeKey'];
    const provenance = readProvenance(entry, version);
    if ((category !== null && typeof category !== 'string') || (taxCodeKey !== null && typeof taxCodeKey !== 'string') || provenance === null) {
      problem('invoice_mapping_target_invalid');
      continue;
    }
    // an unconfirmed row with a value is a proposal: the run is refused while one is open
    if (!provenance.confirmed && (hasValue(category) || hasValue(taxCodeKey))) {
      problem('invoice_mapping_proposal_open');
      continue;
    }
    if (category === null || taxCodeKey === null || category.trim() === '' || taxCodeKey.trim() === '') {
      problem('invoice_mapping_undecided');
      continue;
    }
    for (const code of invoiceMappingRowProblems(combination, category, taxCodeKey, country)) problem(code);
    targets.set(key, { category, taxCodeKey });
  }
  // a combination in use that the file does not list at all is undecided, too
  for (const key of known.keys()) if (!seen.has(key)) problem('invoice_mapping_undecided');
  if (found.size > 0) return fail();
  return { targets };
}

/**
 * The plan with the invoice mapping applied: every issued invoice of an open year that MARIE can represent becomes a planned
 * invoice (`openInvoices`) (their contacts are `plan.contacts`, planned apart from the invoices); the others stay left for later with the reason of today and
 * one flagged reason that says why. Pure; nothing of the closed years, the receipts or the account mapping is touched. Apply the
 * bank mapping and the account mapping first (a payment is usable only on a check account that is mapped to a bank account, and
 * a year the country does not know is flagged once, by the receipts if there are any).
 */
export function applyInvoiceMapping(plan: ImportPlan, mapping: InvoiceMapping, country: OpenYearCountry): ImportPlan {
  const inside = insideYears(plan, country);
  const problems = new Problems();
  problems.merge(plan.problems);
  const mapped = new Set([...plan.bankAccounts.map((account) => account.checkAccountId), ...plan.cashAccounts]);
  interface YearCounts {
    unpaid: number;
    partlyPaid: number;
    paid: number;
    cancelled: number;
    advance: number;
    contacts: Set<string>;
    notPlanned: Map<string, number>;
  }
  const years = new Map<number, YearCounts>();
  for (const year of plan.openYears) {
    years.set(year, { unpaid: 0, partlyPaid: 0, paid: 0, cancelled: 0, advance: 0, contacts: new Set(), notPlanned: new Map() });
    // the year of an account mapping was flagged already (kind year, once per year)
    if (!inside.has(year) && !plan.accountMapping) problems.add('open_year_outside_knowledge', 'year');
  }
  const invoices: PlannedOpenInvoice[] = [];

  const cancellationNumbers: string[] = [];
  /** What became of every candidate, for the list of the documents that fall out (ADR-0024): planned (`null`) or the most specific reason. */
  const outcomes = new Map<string, ReasonCode | null>();
  for (const { candidate, reason: first, ofYear, extra, role, partner } of classify(plan, country)) {
    const year = years.get(candidate.planYear) as YearCounts;
    // a cancellation invoice that is planned with its invoice: the cancelled invoice carries it (and its PDF finding), it is not left for later
    if (role === 'cancellation') {
      outcomes.set(exceptionKey('invoice', candidate.sourceId), null);
      if (candidate.fileProblem !== null) problems.add(candidate.fileProblem, 'file');
      cancellationNumbers.push(candidate.number as string);
      continue;
    }
    const before = beforeKnowledge(country, candidate.invoiceDate);
    const reason: ReasonCode | null =
      first ??
      (candidate.payments.some((payment) => !mapped.has(payment.checkAccountId ?? ''))
        ? 'open_invoice_payment_unresolved'
        : before
          ? beforeKnowledgeVerdict(
              candidate.payments.map((payment) => payment.date),
              candidate.lines.map((line) => ({ taxCodeKey: mapping.targets.get(keyOfCandidate(candidate, line.rateBp))?.taxCodeKey, rateBp: line.rateBp, tax: line.tax })),
              'output',
              country,
            )
          : null);
    outcomes.set(exceptionKey('invoice', candidate.sourceId), reason === null ? null : (extra ?? reason));
    if (reason !== null) {
      // a cancellation invoice that is not planned counts under its reason of today and under the one that says why
      for (const code of extra === null ? [reason] : [reason, extra]) {
        year.notPlanned.set(code, (year.notPlanned.get(code) ?? 0) + 1);
        if (!ofYear) problems.add(code, 'invoice');
      }
      continue;
    }
    const lines = candidate.lines.map((line) => {
      const target = mapping.targets.get(keyOfCandidate(candidate, line.rateBp));
      if (target === undefined) throw new Error('A combination of a plannable invoice has no target: the mapping was not checked against this plan.');
      return { ...line, categoryKey: target.category, taxCodeKey: target.taxCodeKey };
    });
    const paidTotal = candidate.payments.reduce((sum, payment) => sum + payment.amount, 0);
    const state: PlannedOpenInvoice['state'] = partner !== null ? 'cancelled' : candidate.payments.length === 0 ? 'unpaid' : paidTotal >= candidate.grossTotal ? 'paid' : 'partly_paid';
    if (state === 'partly_paid') year.partlyPaid += 1;
    else year[state] += 1;
    const advance = candidate.invoiceType === 'AR';
    if (advance) {
      year.advance += 1;
      problems.add('open_invoice_advance', 'invoice');
    }
    invoices.push({
      sourceId: candidate.sourceId,
      number: candidate.number as string,
      invoiceDate: candidate.invoiceDate,
      deliveryDate: candidate.deliveryDate,
      deliveryDateUntil: candidate.deliveryDateUntil,
      dueDate: candidate.dueDate,
      contactSourceId: candidate.contactSourceId,
      addressBlock: candidate.addressBlock,
      headerText: candidate.headerText,
      footerText: candidate.footerText,
      title: candidate.title,
      currency: candidate.currency,
      state,
      sourceType: advance ? 'advance' : 'regular',
      cancellation: partner === null ? null : { sourceId: partner.sourceId, number: partner.number as string, date: partner.invoiceDate, fileName: partner.fileName },
      planYear: candidate.planYear,
      lines,
      netTotal: candidate.netTotal,
      taxTotal: candidate.taxTotal,
      grossTotal: candidate.grossTotal,
      discount: candidate.discount,
      fileName: candidate.fileName,
      relatesTo: partner !== null && partner.invoiceDate > candidate.relatesTo ? partner.invoiceDate : candidate.relatesTo,
      payments: candidate.payments,
      paidTotal,
      ...(before && { rateFromSource: true }),
    });
    if (before) problems.add('open_document_before_knowledge', 'invoice');
    if (candidate.payments.some((payment) => payment.excess !== undefined)) problems.add('open_invoice_overpaid', 'invoice');
    if (candidate.contactSourceId === null) problems.add('open_invoice_contact_missing', 'invoice');
    else year.contacts.add(candidate.contactSourceId);
    if (candidate.fileProblem !== null) problems.add(candidate.fileProblem, 'file');
    if (candidate.truncated) problems.add('field_truncated', 'invoice');
    problems.add('open_invoice_line_details_differ', 'position', candidate.detailsDiffer);
    problems.add('position_text_formatting_dropped', 'position', candidate.textDropped);
    if (candidate.unitAssumed) problems.add('open_invoice_unit_assumed', 'invoice');
  }

  const formats = withPlannedNumbers(
    plan.invoiceNumberFormats,
    invoices.map((invoice) => invoice.number),
  );
  // A planned number that no format has (no counter in it) is planned anyway, and said so.
  problems.add(
    'open_invoice_number_unparsable',
    'invoice',
    invoices.length - formats.reduce((sum, format) => sum + format.planned, 0),
  );
  const cancellationFormats = withPlannedNumbers(plan.cancellationNumberFormats, cancellationNumbers);
  problems.add(
    'open_invoice_number_unparsable',
    'invoice',
    cancellationNumbers.length - cancellationFormats.reduce((sum, format) => sum + format.planned, 0),
  );

  const yearPlans: OpenInvoiceYearPlan[] = [...years.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, counts]) => ({
      year,
      insideKnowledge: inside.has(year),
      unpaid: counts.unpaid,
      partlyPaid: counts.partlyPaid,
      paid: counts.paid,
      cancelled: counts.cancelled,
      advance: counts.advance,
      contacts: counts.contacts.size,
      notPlanned: Object.fromEntries([...counts.notPlanned.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    }));
  const estimatePlan = planEstimates(plan.estimateCandidates, plan.estimateCounts, plan.estimateNumberFormats, mapping, plan.cutover, country, problems);
  // The links from the planned estimates to the planned invoices made from them; an invoice that is no document of MARIE is only counted.
  const estimateIds = new Set(estimatePlan.estimates.map((estimate) => estimate.sourceId));
  const plannedInvoiceIds = new Set(invoices.map((invoice) => invoice.sourceId));
  const estimateLinks: EstimateLink[] = [];
  let estimateLinksInvoiceNotImported = 0;
  for (const origin of plan.estimateOrigins) {
    if (!estimateIds.has(origin.orderSourceId)) continue;
    if (plannedInvoiceIds.has(origin.invoiceSourceId)) estimateLinks.push({ invoiceSourceId: origin.invoiceSourceId, estimateSourceId: origin.orderSourceId });
    else estimateLinksInvoiceNotImported += 1;
  }
  problems.add('estimate_link_invoice_not_imported', 'invoice', estimateLinksInvoiceNotImported);
  return planSettlements({
    ...plan,
    invoiceMapping: true,
    estimates: estimatePlan.estimates,
    estimateLinks,
    estimateLinksInvoiceNotImported,
    estimateCounts: estimatePlan.counts,
    estimateNumberFormats: estimatePlan.numberFormats,
    exceptions: refineExceptions(plan.exceptions, outcomes, invoiceFallbackIds(plan)),
    // the confirmed targets, for the lines of an invoice that comes in as an income receipt for review (`runner-drafts.ts`)
    invoiceTargets: Object.fromEntries(mapping.targets),
    openInvoices: invoices,
    openInvoiceYearPlans: yearPlans,
    invoiceNumberFormats: formats,
    cancellationNumberFormats: cancellationFormats,
    problems: problems.list(),
  });
}

/** The category of an income category list that the usual mapping of a default tax type proposes (services; the key of the chart template ends with it). */
const REVENUE_SERVICES_SUFFIX = '.revenue_services';

/**
 * What a combination of the invoice mapping is proposed with (ADR-0038, section 4), or `null`: for tax type `default` the category for services and the single
 * output tax code that fits, origin `rule`. `categories` and `taxCodes` are the lists the combination may take. A proposal may be partial. Pure, computed when the
 * mapping is read and never stored. Not a tax statement, not reviewed by a tax advisor.
 */
export function proposeInvoiceRow(combination: Pick<InvoiceCombination, 'taxType'>, categories: readonly { readonly key: string }[], taxCodes: readonly { readonly key: string }[]): RowProposal | null {
  if (combination.taxType !== 'default') return null;
  const category = categories.find((candidate) => candidate.key.endsWith(REVENUE_SERVICES_SUFFIX))?.key ?? null;
  const taxCodeKey = taxCodes.length === 1 ? (taxCodes[0] as { key: string }).key : null;
  if (category === null && taxCodeKey === null) return null;
  return { origin: 'rule', reason: 'rule_default_services', category, taxCodeKey, groupable: true, complete: category !== null && taxCodeKey !== null };
}
