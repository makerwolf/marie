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
 *    (`openContacts`), with the counts per open year and the highest invoice numbers per number format.
 *
 * Nothing is applied: the runner ignores all of it (part 2 applies it). This package knows no country; what it needs comes
 * through the port `OpenYearCountry`. The file holds tax types and dates of the real account, no names: a refusal is a list of
 * codes with counts.
 *
 * Nothing here is a legal or tax statement. The choice of category and tax code is the person's; MARIE checks only that the
 * category is an income category of the template, that the tax code is one the country lists as valid for output tax on the
 * dates the combination is used on, and that its rate equals the rate of the source. None of this was reviewed by a tax advisor.
 */
import { answers, insideYears, taxCodeFits, yearSpan, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { withPlannedNumbers, type OpenContact, type OpenInvoiceCandidate } from './open-invoices.js';
import type { ImportPlan, OpenInvoiceYearPlan, PlannedOpenInvoice } from './plan.js';
import { compareIds } from './decimal.js';
import { Problems, type ReasonCode } from './reasons.js';

export const INVOICE_MAPPING_VERSION = 1;

/** What a refusal of an invoice mapping says: a code and how many places it was found in. Never a value of the file or the export. */
export const INVOICE_MAPPING_PROBLEMS = {
  invoice_mapping_unreadable: 'The file is not JSON of the expected shape (an object with "version" 1, "until", "closedThrough" and the list "combinations"; every combination with taxType, taxSetId, ratePercent).',
  invoice_mapping_wrong_until: 'The "until" of the file is not the --until of this run: the template was made for another cut-over date.',
  invoice_mapping_wrong_closed_through: 'The "closedThrough" of the file is not the --closed-through of this run.',
  invoice_mapping_unknown_field: 'A field the mapping does not have (a typo would otherwise be ignored).',
  invoice_mapping_duplicate_combination: 'A combination is listed twice.',
  invoice_mapping_unknown_combination: 'A combination is listed that the issued invoices of the open years do not use.',
  invoice_mapping_target_invalid: 'A category or tax code key is neither a text nor null.',
  invoice_mapping_undecided: 'A combination in use has no category or no tax code key (null), or is missing from the file.',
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

export const invoiceCombinationKey = (taxType: string, taxSetId: string | null, smallSettlement: boolean, rateBp: number): string => JSON.stringify([taxType, taxSetId, smallSettlement, rateBp]);
const keyOfCandidate = (candidate: OpenInvoiceCandidate, rateBp: number): string => invoiceCombinationKey(candidate.taxType, candidate.taxType === 'custom' ? candidate.taxSetId : null, candidate.smallSettlement, rateBp);

/** Why an invoice is not planned, whatever the mapping says; `ofYear`: the reason is the year's (it is flagged once, on the year). */
interface Classified {
  readonly candidate: OpenInvoiceCandidate;
  readonly reason: ReasonCode | null;
  readonly ofYear: boolean;
}

/**
 * Every candidate with the reason it is not planned, or `null`: its year is outside what the country knows, a reason of its own
 * (type, number, total, payments), its date outside what the country knows, or a number that another invoice that would be
 * planned has too. Whether its payments are on mapped bank accounts is not asked here, so the combinations do not change with the
 * bank mapping.
 */
function classify(plan: ImportPlan, country: OpenYearCountry): Classified[] {
  const inside = insideYears(plan, country);
  const found = plan.openInvoiceCandidates.map((candidate): Classified => {
    if (!inside.has(candidate.planYear)) return { candidate, reason: 'open_year_outside_knowledge', ofYear: true };
    if (candidate.hold !== null) return { candidate, reason: candidate.hold, ofYear: false };
    if (!answers(country, candidate.invoiceDate, candidate.invoiceDate)) return { candidate, reason: 'open_year_outside_knowledge', ofYear: false };
    return { candidate, reason: null, ofYear: false };
  });
  const perNumber = new Map<string, number>();
  for (const item of found) if (item.reason === null) perNumber.set(item.candidate.number as string, (perNumber.get(item.candidate.number as string) ?? 0) + 1);
  return found.map((item) => (item.reason === null && (perNumber.get(item.candidate.number as string) ?? 0) > 1 ? { ...item, reason: 'open_invoice_number_duplicate' } : item));
}

/** Every combination (tax type, tax set, small settlement, rate) that the invoices which can be planned use. */
export function invoiceCombinations(plan: ImportPlan, country: OpenYearCountry): InvoiceCombination[] {
  const found = new Map<string, InvoiceCombination>();
  for (const { candidate, reason } of classify(plan, country)) {
    if (reason !== null) continue;
    for (const line of candidate.lines) {
      const key = keyOfCandidate(candidate, line.rateBp);
      const earlier = found.get(key);
      found.set(key, {
        taxType: candidate.taxType,
        taxSetId: candidate.taxType === 'custom' ? candidate.taxSetId : null,
        smallSettlement: candidate.smallSettlement,
        rateBp: line.rateBp,
        positions: (earlier?.positions ?? 0) + 1,
        firstDate: earlier === undefined || candidate.invoiceDate < earlier.firstDate ? candidate.invoiceDate : earlier.firstDate,
        lastDate: earlier === undefined || candidate.invoiceDate > earlier.lastDate ? candidate.invoiceDate : earlier.lastDate,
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
      note: 'Choose for every combination a category key and a tax code key from the lists below, and write them into "category" and "taxCodeKey". MARIE checks only that the category is an income category of the country template, that the tax code is valid for output tax on the dates the combination is used on, and that its rate equals the source rate (a code marked reverseCharge also fits a source with rate 0 and tax 0: the document shows no tax and the booking computes it). The combination is the tax type of the invoice, its tax set (tax type custom only), its small-settlement flag and the tax rate of the position. The choice is yours; nothing here was reviewed by a tax advisor. This block is not read back.',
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
    })),
  };
}

/** A mapping that was checked: the target of every combination in use. */
export interface InvoiceMapping {
  readonly targets: ReadonlyMap<string, { readonly category: string; readonly taxCodeKey: string }>;
}

const FILE_KEYS = new Set(['version', 'until', 'closedThrough', 'help', 'combinations']);
const ROW_KEYS = new Set(['taxType', 'taxSetId', 'smallSettlement', 'ratePercent', 'positions', 'firstDate', 'lastDate', 'category', 'taxCodeKey']);

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface ParseInvoiceMappingOptions {
  readonly until: string;
  readonly closedThroughYear: number | null;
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

  if (!isRow(raw) || raw['version'] !== INVOICE_MAPPING_VERSION || typeof raw['until'] !== 'string' || !Array.isArray(raw['combinations'])) {
    problem('invoice_mapping_unreadable');
    return fail();
  }
  if (raw['until'] !== options.until) problem('invoice_mapping_wrong_until');
  if (raw['closedThrough'] !== options.closedThroughYear) problem('invoice_mapping_wrong_closed_through');
  for (const key of Object.keys(raw)) if (!FILE_KEYS.has(key)) problem('invoice_mapping_unknown_field');

  const known = new Map(combinations.map((combination) => [invoiceCombinationKey(combination.taxType, combination.taxSetId, combination.smallSettlement, combination.rateBp), combination]));
  const seen = new Set<string>();
  const targets = new Map<string, { category: string; taxCodeKey: string }>();
  const categoriesOn = new Map<string, ReadonlySet<string>>();
  const categoriesAt = (date: string): ReadonlySet<string> => {
    let set = categoriesOn.get(date);
    if (set === undefined) {
      try {
        set = new Set(country.incomeCategories(date).map((category) => category.key));
      } catch {
        set = new Set();
      }
      categoriesOn.set(date, set);
    }
    return set;
  };
  const codeAt = (date: string, key: string): OpenYearTaxCode | undefined => {
    try {
      return country.taxCodes(date).find((code) => code.key === key);
    } catch {
      return undefined;
    }
  };

  for (const entry of raw['combinations'] as unknown[]) {
    if (!isRow(entry)) {
      problem('invoice_mapping_unreadable');
      continue;
    }
    for (const key of Object.keys(entry)) if (!ROW_KEYS.has(key)) problem('invoice_mapping_unknown_field');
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
    if ((category !== null && typeof category !== 'string') || (taxCodeKey !== null && typeof taxCodeKey !== 'string')) {
      problem('invoice_mapping_target_invalid');
      continue;
    }
    if (category === null || taxCodeKey === null || category.trim() === '' || taxCodeKey.trim() === '') {
      problem('invoice_mapping_undecided');
      continue;
    }
    const dates = [combination.firstDate, combination.lastDate];
    if (!dates.every((date) => categoriesAt(date).has(category))) problem('invoice_mapping_category_unknown');
    const codes = dates.map((date) => codeAt(date, taxCodeKey));
    if (codes.some((code) => code === undefined || code.direction === 'input')) {
      problem('invoice_mapping_tax_code_invalid');
    } else if (codes.some((code) => !taxCodeFits(code as OpenYearTaxCode, { rateBp: combination.rateBp, taxZero: combination.taxAllZero }))) {
      problem('invoice_mapping_tax_code_rate_mismatch');
    }
    targets.set(key, { category, taxCodeKey });
  }
  // a combination in use that the file does not list at all is undecided, too
  for (const key of known.keys()) if (!seen.has(key)) problem('invoice_mapping_undecided');
  if (found.size > 0) return fail();
  return { targets };
}

/**
 * The plan with the invoice mapping applied: every issued invoice of an open year that MARIE can represent becomes a planned
 * invoice (`openInvoices`) and the contacts they use `openContacts`; the others stay left for later with the reason of today and
 * one flagged reason that says why. Pure; nothing of the closed years, the receipts or the account mapping is touched. Apply the
 * bank mapping and the account mapping first (a payment is usable only on a check account that is mapped to a bank account, and
 * a year the country does not know is flagged once, by the receipts if there are any).
 */
export function applyInvoiceMapping(plan: ImportPlan, mapping: InvoiceMapping, country: OpenYearCountry): ImportPlan {
  const inside = insideYears(plan, country);
  const problems = new Problems();
  problems.merge(plan.problems);
  const mapped = new Set(plan.bankAccounts.map((account) => account.checkAccountId));
  const years = new Map<number, { unpaid: number; partlyPaid: number; paid: number; contacts: Set<string>; notPlanned: Map<string, number> }>();
  for (const year of plan.openYears) {
    years.set(year, { unpaid: 0, partlyPaid: 0, paid: 0, contacts: new Set(), notPlanned: new Map() });
    // the year of an account mapping was flagged already (kind year, once per year)
    if (!inside.has(year) && !plan.accountMapping) problems.add('open_year_outside_knowledge', 'year');
  }
  const invoices: PlannedOpenInvoice[] = [];
  const contactById = new Map(plan.openContactCandidates.map((contact) => [contact.sourceId, contact]));
  const contacts = new Map<string, OpenContact>();

  for (const { candidate, reason: first, ofYear } of classify(plan, country)) {
    const year = years.get(candidate.planYear) as { unpaid: number; partlyPaid: number; paid: number; contacts: Set<string>; notPlanned: Map<string, number> };
    const reason: ReasonCode | null = first ?? (candidate.payments.some((payment) => !mapped.has(payment.checkAccountId ?? '')) ? 'open_invoice_payment_unresolved' : null);
    if (reason !== null) {
      year.notPlanned.set(reason, (year.notPlanned.get(reason) ?? 0) + 1);
      if (!ofYear) problems.add(reason, 'invoice');
      continue;
    }
    const lines = candidate.lines.map((line) => {
      const target = mapping.targets.get(keyOfCandidate(candidate, line.rateBp));
      if (target === undefined) throw new Error('A combination of a plannable invoice has no target: the mapping was not checked against this plan.');
      return { ...line, categoryKey: target.category, taxCodeKey: target.taxCodeKey };
    });
    const paidTotal = candidate.payments.reduce((sum, payment) => sum + payment.amount, 0);
    const state = candidate.payments.length === 0 ? 'unpaid' : paidTotal >= candidate.grossTotal ? 'paid' : 'partly_paid';
    if (state === 'partly_paid') year.partlyPaid += 1;
    else year[state] += 1;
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
      currency: candidate.currency,
      state,
      planYear: candidate.planYear,
      lines,
      netTotal: candidate.netTotal,
      taxTotal: candidate.taxTotal,
      grossTotal: candidate.grossTotal,
      fileName: candidate.fileName,
      relatesTo: candidate.relatesTo,
      payments: candidate.payments,
      paidTotal,
    });
    if (candidate.contactSourceId === null) problems.add('open_invoice_contact_missing', 'invoice');
    else {
      year.contacts.add(candidate.contactSourceId);
      const contact = contactById.get(candidate.contactSourceId);
      if (contact !== undefined) contacts.set(contact.sourceId, contact);
    }
    if (candidate.fileProblem !== null) problems.add(candidate.fileProblem, 'file');
    if (candidate.truncated) problems.add('field_truncated', 'invoice');
    problems.add('open_invoice_line_details_differ', 'position', candidate.detailsDiffer);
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

  const yearPlans: OpenInvoiceYearPlan[] = [...years.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, counts]) => ({
      year,
      insideKnowledge: inside.has(year),
      unpaid: counts.unpaid,
      partlyPaid: counts.partlyPaid,
      paid: counts.paid,
      contacts: counts.contacts.size,
      notPlanned: Object.fromEntries([...counts.notPlanned.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    }));
  return {
    ...plan,
    invoiceMapping: true,
    openInvoices: invoices,
    openContacts: [...contacts.values()].sort((a, b) => compareIds(a.sourceId, b.sourceId)),
    openInvoiceYearPlans: yearPlans,
    invoiceNumberFormats: formats,
    problems: problems.list(),
  };
}
