/**
 * Proposals for category and tax code of a receipt's lines from the supplier history (ADR-0057 sections 4 and 5): pure computation over
 * what the repository lists, no clock, no storage and no model.
 */

/** What identifies a supplier on a new receipt: the VAT id without spaces and case, and the name core without case, accents and legal form. */
export interface SupplierKey {
  readonly vatId: string | null;
  readonly name: string | null;
}

/** A line of an earlier receipt, as the history reads it. */
export interface HistoryLine {
  readonly position: number;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly tax: number;
  /** The description text of the line; null when the store has none. */
  readonly description: string | null;
}

/** An earlier receipt of the same supplier that counts (booked or imported, same direction). */
export interface SupplierHistoryReceipt {
  readonly id: string;
  readonly issueDate: string | null;
  readonly createdAt: string;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly lines: readonly HistoryLine[];
}

/** How many earlier receipts the history reads. */
export const HISTORY_RECEIPTS = 5;

/** Characters the accent folding of the database (`unaccent`) maps to letters but that do not decompose. */
const FOLD: Readonly<Record<string, string>> = { ß: 'ss', ø: 'o', ł: 'l', đ: 'd', æ: 'ae', œ: 'oe', ð: 'd', þ: 'th', ı: 'i' };

/** Legal forms at the end of a company name, as tokens of the normalised name (dots are gone: "e.U." is "eu"). Longer forms first is not needed: the longest match wins. */
const LEGAL_FORMS: readonly (readonly string[])[] = [
  ['gmbh', '&', 'co', 'kg'],
  ['gmbh', 'co', 'kg'],
  ['gmbh', '&', 'co', 'og'],
  ['gmbh', 'co', 'og'],
  ['gmbh', '&', 'co', 'kgaa'],
  ['gmbh', '&', 'co', 'ohg'],
  ['gmbh', '&', 'co'],
  ['ag', '&', 'co', 'kg'],
  ['gmbh'],
  ['gesmbh'],
  ['ges', 'mbh'],
  ['mbh'],
  ['ag'],
  ['kg'],
  ['kgaa'],
  ['og'],
  ['ohg'],
  ['gbr'],
  ['ug'],
  ['ek'],
  ['eu'],
  ['ev'],
  ['eg'],
  ['se'],
  ['sa'],
  ['sas'],
  ['sarl'],
  ['srl'],
  ['spa'],
  ['sl'],
  ['slu'],
  ['sro'],
  ['spol', 'sro'],
  ['as'],
  ['aps'],
  ['ab'],
  ['oy'],
  ['oyj'],
  ['bv'],
  ['nv'],
  ['bvba'],
  ['sprl'],
  ['kft'],
  ['zrt'],
  ['doo'],
  ['sp', 'z', 'oo'],
  ['spzoo'],
  ['ltd'],
  ['limited'],
  ['plc'],
  ['llp'],
  ['inc'],
  ['incorporated'],
  ['corp'],
  ['corporation'],
  ['llc'],
  ['co', 'ltd'],
  ['ltda'],
  ['pty', 'ltd'],
];

/** Lower case, accents folded, dots dropped (so "Ges.m.b.H." and "e.U." become one token), other punctuation a space; spaces collapsed. */
export function tokensOf(text: string): string[] {
  const folded = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßøłđæœðþı]/gu, (char) => FOLD[char] ?? char)
    .replace(/[.'’`´]/gu, '')
    .replace(/&/gu, ' & ')
    .replace(/[^\p{L}\p{N}&]+/gu, ' ')
    .trim();
  return folded === '' ? [] : folded.split(/\s+/u);
}

/**
 * The name of a supplier reduced to what stays the same between two documents of it: no case, no accents, no punctuation, and no legal form at
 * its end ("Muster Handels GmbH", "MUSTER HANDELS Ges.m.b.H." and "Muster Handels" are one). A name that would be nothing but a legal form keeps
 * it. Null when there is no name left. No fuzzy comparison: the result is compared for equality only.
 */
export function normalizeSupplierName(name: string | null | undefined): string | null {
  if (name === null || name === undefined) return null;
  let tokens = tokensOf(name);
  for (let again = true; again; ) {
    again = false;
    let best = 0;
    for (const form of LEGAL_FORMS) {
      if (form.length <= best || form.length >= tokens.length) continue;
      if (form.every((token, index) => tokens[tokens.length - form.length + index] === token)) best = form.length;
    }
    if (best > 0) {
      tokens = tokens.slice(0, tokens.length - best);
      again = true;
    }
    // a dangling "&" or "und" left by a form like "& Co"
    while (tokens.length > 1 && (tokens.at(-1) === '&' || tokens.at(-1) === 'und')) {
      tokens = tokens.slice(0, -1);
      again = true;
    }
  }
  const core = tokens.join(' ');
  return core === '' ? null : core;
}

/** The VAT id without spaces and separators, upper case; null when there is none. */
export function normalizeVatId(vatId: string | null | undefined): string | null {
  if (vatId === null || vatId === undefined) return null;
  const cleaned = vatId.replace(/[\s.\-/]+/gu, '').toUpperCase();
  return cleaned === '' ? null : cleaned;
}

/** The key of a supplier; null when neither the VAT id nor the name is known (then no history can be asked). */
export function supplierKeyOf(receipt: { readonly supplierName: string | null; readonly supplierVatId: string | null }): SupplierKey | null {
  const vatId = normalizeVatId(receipt.supplierVatId);
  const name = normalizeSupplierName(receipt.supplierName);
  return vatId === null && name === null ? null : { vatId, name };
}

/**
 * Is this the same supplier? With a VAT id on the new receipt: an earlier receipt with a VAT id must have the same one; one without a VAT id
 * counts when its name is the same. Without a VAT id on the new receipt, the name decides (whatever VAT id the earlier receipt has).
 */
export function sameSupplier(key: SupplierKey, candidate: { readonly supplierName: string | null; readonly supplierVatId: string | null }): boolean {
  const candidateVat = normalizeVatId(candidate.supplierVatId);
  if (key.vatId !== null && candidateVat !== null) return candidateVat === key.vatId;
  return key.name !== null && normalizeSupplierName(candidate.supplierName) === key.name;
}

/** The newest first: document date (a receipt without one last), then creation, then id. */
export function newestFirst(a: SupplierHistoryReceipt, b: SupplierHistoryReceipt): number {
  const dateA = a.issueDate ?? '';
  const dateB = b.issueDate ?? '';
  if (dateA !== dateB) return dateA < dateB ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** The receipts of the same supplier, newest first, at most `HISTORY_RECEIPTS`. */
export function pickHistory(key: SupplierKey, candidates: readonly SupplierHistoryReceipt[]): SupplierHistoryReceipt[] {
  return candidates.filter((candidate) => sameSupplier(key, candidate)).sort(newestFirst).slice(0, HISTORY_RECEIPTS);
}

/** A cent of tax is the tolerance of a rate read from amounts, in basis points of the net. */
const TOLERANCE_CENTS = 1;

/** The rates, in basis points, that a line's net and tax are compatible with (a rate read from rounded amounts is an interval); null without a net. */
export function rateInterval(line: { readonly net: number; readonly tax: number }): { readonly low: number; readonly high: number } | null {
  const net = Math.abs(line.net);
  if (net === 0) return null;
  const tax = Math.abs(line.tax);
  return { low: ((tax - TOLERANCE_CENTS) * 10000) / net, high: ((tax + TOLERANCE_CENTS) * 10000) / net };
}

/** Two lines have the same rate when the intervals of their rates overlap. A line without a net has no rate and matches none. */
export function sameRate(a: { readonly net: number; readonly tax: number }, b: { readonly net: number; readonly tax: number }): boolean {
  const first = rateInterval(a);
  const second = rateInterval(b);
  return first !== null && second !== null && first.low <= second.high && second.low <= first.high;
}

/** Does a rate of a tax code, in basis points, fit the line? */
export function rateFits(rateBp: number, line: { readonly net: number; readonly tax: number }): boolean {
  const interval = rateInterval(line);
  return interval !== null && interval.low <= rateBp && rateBp <= interval.high;
}

/** The line of an earlier receipt that stands for a line of the new one: the line with the same rate, else the largest line (by net). */
function standIn(earlier: SupplierHistoryReceipt, line: { readonly net: number; readonly tax: number }): HistoryLine | undefined {
  const same = earlier.lines.find((candidate) => sameRate(candidate, line));
  if (same !== undefined) return same;
  let largest: HistoryLine | undefined;
  for (const candidate of earlier.lines) if (largest === undefined || Math.abs(candidate.net) > Math.abs(largest.net)) largest = candidate;
  return largest;
}

/**
 * The agreement rule (ADR-0057 section 4): with three or more categories at least three are the same and the newest is among them; with one or
 * two, all are the same. The categories come newest first; a receipt without a category (null) agrees with nothing.
 */
export function agreedCategory(categories: readonly (string | null)[]): { readonly agreed: string | null; readonly disagree: boolean } {
  if (categories.length === 0) return { agreed: null, disagree: false };
  if (categories.every((category) => category === null)) return { agreed: null, disagree: false };
  const newest = categories[0] ?? null;
  const agreed = newest !== null && (categories.length >= 3 ? categories.filter((category) => category === newest).length >= 3 : categories.every((category) => category === newest));
  return agreed ? { agreed: newest, disagree: false } : { agreed: null, disagree: true };
}

export interface ProposalLineInput {
  readonly position: number;
  readonly net: number;
  readonly tax: number;
}

export interface ProposalLine {
  readonly position: number;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
}

export interface ProposalEnvironment {
  /** The category may be proposed today: active and of the receipt's direction. */
  readonly categoryUsable: (accountId: string) => boolean;
  /** The default tax code of a category, or null. */
  readonly defaultTaxCodeOf: (accountId: string) => string | null;
  /** A tax code valid for the receipt's direction and date: its rate in basis points; undefined for any other code. */
  readonly taxCodeRate: (taxCodeKey: string) => number | undefined;
  /** With this code the recipient owes the tax: the document shows none, so it is never proposed for a line with tax. */
  readonly taxCodeOwed?: ((taxCodeKey: string) => boolean) | undefined;
}

export interface HistoryProposals {
  /** Earlier receipts that counted. */
  readonly supplierReceipts: number;
  /** For some line there were earlier receipts but their categories did not agree. */
  readonly mixed: boolean;
  readonly lines: readonly ProposalLine[];
}

/** Category and tax code per line from the earlier receipts of the supplier (newest first, already chosen by `pickHistory`). */
export function proposeFromHistory(lines: readonly ProposalLineInput[], history: readonly SupplierHistoryReceipt[], environment: ProposalEnvironment): HistoryProposals {
  let mixed = false;
  const proposed = lines.map((line): ProposalLine => {
    // An earlier receipt whose category cannot be proposed today (archived, other direction) no longer votes; one without a category still does.
    const categories = history
      .map((earlier) => standIn(earlier, line)?.accountId ?? null)
      .filter((accountId) => accountId === null || environment.categoryUsable(accountId));
    const { agreed, disagree } = agreedCategory(categories);
    if (disagree) mixed = true;
    if (agreed === null || !environment.categoryUsable(agreed)) return { position: line.position, accountId: null, taxCodeKey: null };
    return { position: line.position, accountId: agreed, taxCodeKey: taxCodeFor(line, agreed, history, environment) };
  });
  return { supplierReceipts: history.length, mixed, lines: proposed };
}

/** Where a proposed tax code comes from: the code earlier lines of the supplier had, or the default code of the category. */
export type TaxCodeSource = 'history' | 'category_default';

/** The tax code of a line with a category and where it came from (ADR-0057 section 5); `null` and no source when nothing fits. Never at 0 %, so never an owed code. */
export function proposeTaxCode(
  line: ProposalLineInput,
  accountId: string,
  history: readonly SupplierHistoryReceipt[],
  environment: ProposalEnvironment,
): { readonly taxCodeKey: string | null; readonly source: TaxCodeSource | null } {
  // at 0 % a code cannot be told from the rate: reverse charge, a small business and an exempt supply look alike
  if (line.tax === 0 || rateInterval(line) === null) return { taxCodeKey: null, source: null };
  const codes = new Set<string>();
  for (const earlier of history) {
    for (const candidate of earlier.lines) {
      if (candidate.accountId === accountId && candidate.taxCodeKey !== null && environment.taxCodeOwed?.(candidate.taxCodeKey) !== true && sameRate(candidate, line)) codes.add(candidate.taxCodeKey);
    }
  }
  if (codes.size === 1) {
    const [code] = [...codes];
    if (code !== undefined && environment.taxCodeRate(code) !== undefined) return { taxCodeKey: code, source: 'history' };
  }
  const fallback = environment.defaultTaxCodeOf(accountId);
  if (fallback === null || environment.taxCodeOwed?.(fallback) === true) return { taxCodeKey: null, source: null };
  const rate = environment.taxCodeRate(fallback);
  return rate !== undefined && rate !== 0 && rateFits(rate, line) ? { taxCodeKey: fallback, source: 'category_default' } : { taxCodeKey: null, source: null };
}

function taxCodeFor(line: ProposalLineInput, accountId: string, history: readonly SupplierHistoryReceipt[], environment: ProposalEnvironment): string | null {
  return proposeTaxCode(line, accountId, history, environment).taxCodeKey;
}

/** A bare rate text ("20 %", "13,5 %", "13.5 %"), the dash of a line without a whole rate, or nothing: no real description. */
export function isRealDescription(text: string | null | undefined): text is string {
  if (text === null || text === undefined) return false;
  const trimmed = text.trim();
  return trimmed !== '' && !/^[–—-]$/u.test(trimmed) && !/^\d+(?:[.,]\d+)?\s*%$/u.test(trimmed);
}

/**
 * Descriptions for the proposed lines from the newest earlier receipt of the supplier that is the same document again: the same number of lines and,
 * position by position, the same net and tax. Each line takes the description of the earlier line at its position when that is a real text
 * (`isRealDescription`); an entry is null where it is not. Null when no earlier receipt fits. `history` is newest first.
 */
export function describeFromHistory(lines: readonly { readonly net: number; readonly tax: number }[], history: readonly SupplierHistoryReceipt[]): (string | null)[] | null {
  if (lines.length === 0) return null;
  for (const earlier of history) {
    if (earlier.lines.length !== lines.length) continue;
    const ordered = [...earlier.lines].sort((a, b) => a.position - b.position);
    if (!ordered.every((line, index) => line.net === lines[index]?.net && line.tax === lines[index]?.tax)) continue;
    return ordered.map((line) => (isRealDescription(line.description) ? line.description : null));
  }
  return null;
}
