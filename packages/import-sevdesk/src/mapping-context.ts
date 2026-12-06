/**
 * What an agent may read to propose the account mapping and the invoice mapping (ADR-0038, section 7): per combination the names of the
 * other party of the documents (suppliers, customers) and the texts of their positions that occur most often. Never an amount, a number or
 * a date. Third parties' personal data: the command that gives it is recorded in the file access log.
 */
import { accountCombinations, type CombinationObserver, type OpenYearCountry } from './account-mapping.js';
import { invoiceCombinations } from './invoice-mapping.js';
import type { ImportPlan } from './plan.js';

/** How many names and how many texts per combination. */
export const CONTEXT_TOP = 5;
/** A name or a text is cut to this length. */
export const CONTEXT_TEXT_LENGTH = 120;

export interface FrequentText {
  readonly text: string;
  /** In how many positions of the combination it occurs. */
  readonly count: number;
}

export interface CombinationContext {
  /** The names of the supplier (account mapping) or the customer (invoice mapping), most frequent first. */
  readonly names: readonly FrequentText[];
  readonly positionTexts: readonly FrequentText[];
}

const EMPTY: CombinationContext = { names: [], positionTexts: [] };

const clean = (text: string | null): string | null => {
  if (text === null) return null;
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed === '') return null;
  return collapsed.length > CONTEXT_TEXT_LENGTH ? `${collapsed.slice(0, CONTEXT_TEXT_LENGTH - 1)}…` : collapsed;
};

const top = (counts: ReadonlyMap<string, number>): FrequentText[] =>
  [...counts.entries()]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    .slice(0, CONTEXT_TOP);

function collector(): { readonly observe: CombinationObserver; readonly result: () => ReadonlyMap<string, CombinationContext> } {
  const names = new Map<string, Map<string, number>>();
  const texts = new Map<string, Map<string, number>>();
  const bump = (all: Map<string, Map<string, number>>, key: string, text: string | null): void => {
    const cleaned = clean(text);
    if (cleaned === null) return;
    const counts = all.get(key) ?? new Map<string, number>();
    counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
    all.set(key, counts);
  };
  return {
    observe: (key, partyName, positionText) => {
      bump(names, key, partyName);
      bump(texts, key, positionText);
    },
    result: () => new Map([...new Set([...names.keys(), ...texts.keys()])].map((key) => [key, { names: top(names.get(key) ?? new Map()), positionTexts: top(texts.get(key) ?? new Map()) }])),
  };
}

/** Per combination of the account mapping (key: `combinationKey`), what an agent may read. A combination without any text has none. */
export function accountMappingContext(plan: ImportPlan, country: OpenYearCountry): ReadonlyMap<string, CombinationContext> {
  const found = collector();
  accountCombinations(plan, country, found.observe);
  return found.result();
}

/** The same for the invoice mapping (key: `invoiceCombinationKey`). The names are those of the customers. */
export function invoiceMappingContext(plan: ImportPlan, country: OpenYearCountry): ReadonlyMap<string, CombinationContext> {
  const found = collector();
  invoiceCombinations(plan, country, found.observe);
  return found.result();
}

export const noContext = EMPTY;
