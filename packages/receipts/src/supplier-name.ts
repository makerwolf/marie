/**
 * The name of a supplier from the books (ADR-0060 section 5): the rules that read a PDF never propose their own guess of the name as a value (31 % wrong on the
 * held-out split); they use it as a search key for a name the organization already has. Pure functions over what the repository and the contact list give.
 */
import { normalizeSupplierName, normalizeVatId, tokensOf } from './supplier-history.js';

/** A name the books hold: a contact, or a booked or imported receipt. */
export interface KnownSupplier {
  readonly name: string;
  readonly vatId: string | null;
}

export type NameSource = 'name_by_vat_id' | 'name_by_search';

export interface ResolvedName {
  readonly name: string;
  readonly source: NameSource;
  /** A rule value, not a probability. */
  readonly confidence: number;
}

/** The rule values of the two ways; the first is quiet on the page, the second asks for a look. */
export const NAME_CONFIDENCE = { vatId: 0.9, search: 0.6 } as const;

/** The distinct names (by the name core) among `names`, each with the first spelling in the list. */
function distinct(names: readonly string[]): { core: string | null; spelling: string }[] {
  const seen = new Map<string, string>();
  for (const name of names) {
    const core = normalizeSupplierName(name) ?? name.trim().toLowerCase();
    if (!seen.has(core)) seen.set(core, name.trim());
  }
  return [...seen.entries()].map(([core, spelling]) => ({ core, spelling }));
}

const hasLongWord = (words: readonly string[]): boolean => words.some((word) => /^\p{L}{4,}$/u.test(word));

/**
 * What name does the document's supplier have in the books?
 *
 * (a) By VAT id: the contacts, else the earlier receipts, with exactly this VAT id, when they agree on one name (a contact wins over receipts, the newest
 * spelling wins among receipts). (b) Else by the guess of the reader as a search key: exactly one known name (contact or earlier supplier) whose name core equals the
 * core of the guess, or whose words all occur as whole words in the guess (at least one word of four letters or more). (c) Else none.
 *
 * `contacts` are in any order; `receipts` are newest first.
 */
export function resolveSupplierName(input: {
  readonly vatId: string | null;
  readonly guess: string | null;
  readonly contacts: readonly KnownSupplier[];
  readonly receipts: readonly KnownSupplier[];
}): ResolvedName | null {
  const vatId = normalizeVatId(input.vatId);
  if (vatId !== null) {
    for (const group of [input.contacts, input.receipts]) {
      const named = distinct(group.filter((known) => normalizeVatId(known.vatId) === vatId && known.name.trim() !== '').map((known) => known.name));
      if (named.length === 1 && named[0] !== undefined) return { name: named[0].spelling, source: 'name_by_vat_id', confidence: NAME_CONFIDENCE.vatId };
      // contacts that disagree are no agreement; receipts are not asked then
      if (named.length > 1) break;
    }
  }
  const guess = input.guess?.trim() ?? '';
  if (guess === '') return null;
  const guessCore = normalizeSupplierName(guess);
  const guessWords = new Set(tokensOf(guess));
  const matches = [...input.contacts, ...input.receipts].filter((known) => {
    const core = normalizeSupplierName(known.name);
    if (core === null) return false;
    if (core === guessCore) return true;
    const words = core.split(' ');
    return hasLongWord(words) && words.every((word) => guessWords.has(word));
  });
  const names = distinct(matches.map((known) => known.name));
  const only = names.length === 1 ? names[0] : undefined;
  return only === undefined ? null : { name: only.spelling, source: 'name_by_search', confidence: NAME_CONFIDENCE.search };
}

/** The little words that join the parts of a name ("Zwirbel & Nimmer", "Zwirbel und Nimmer") and say nothing about which company it is. */
const CONNECTORS: ReadonlySet<string> = new Set(['&', 'und', 'and', 'et', 'en', 'y']);

/**
 * Do two names of one supplier have nothing to do with each other? True when the words of neither name (without its legal form, case and accents) are
 * contained in the other's. "Muster Handels GmbH" and "Muster" are related, "Muster Handels" and "Beispiel Bau" are not. A name that is empty is related to everything
 * (nothing to compare).
 */
export function namesUnrelated(a: string, b: string): boolean {
  const words = (name: string): Set<string> => new Set((normalizeSupplierName(name) ?? '').split(' ').filter((word) => word !== '' && !CONNECTORS.has(word)));
  const first = words(a);
  const second = words(b);
  if (first.size === 0 || second.size === 0) return false;
  const contains = (outer: ReadonlySet<string>, inner: ReadonlySet<string>): boolean => [...inner].every((word) => outer.has(word));
  return !contains(first, second) && !contains(second, first);
}
