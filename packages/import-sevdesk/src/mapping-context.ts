/**
 * What an agent may read to propose the account mapping and the invoice mapping (ADR-0038, section 7): per combination the names of the
 * other party of the documents (suppliers, customers) and the texts of their positions that occur most often. Never an amount, a number or
 * a date. Third parties' personal data: the command that gives it is recorded in the file access log.
 */
import { accountCombinations, combinationKey, plannable, type CombinationObserver, type OpenYearCountry } from './account-mapping.js';
import type { VoucherTemplate } from './exceptions.js';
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

/** At most this many positions of one combination are given. */
export const POSITIONS_LIMIT = 500;

export interface CombinationPosition {
  /** Stable within the export: the voucher id and the index of the position. */
  readonly sourceId: string;
  /** The voucher id (the key of its original file). */
  readonly voucherId: string;
  readonly date: string;
  readonly supplierName: string | null;
  readonly documentNumber: string | null;
  readonly text: string;
  /** Minor units of `currency`: of the document's own currency for a voucher in a foreign currency, else as the export has them. */
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  readonly currency: string;
  /** From the payments in open years the export knows: all of the document, part of it, none. */
  readonly payment: 'paid' | 'partly' | 'none';
  /** The export has a usable original file for the voucher. */
  readonly hasFile: boolean;
  /** The template of recurring vouchers the voucher was made from (its file hangs on the template); `null`: made from nothing. */
  readonly template: VoucherTemplate | null;
}

export interface CombinationPositions {
  /** All positions of the combination, also those beyond the limit. */
  readonly total: number;
  /** Newest first (date, then voucher id, then position), at most `POSITIONS_LIMIT`. */
  readonly positions: readonly CombinationPosition[];
}

/**
 * The single positions behind one combination of the account mapping (key: `combinationKey`), walked as `accountCombinations` walks them, so the
 * count matches the `positions` of the row. A key no combination has gives none. Names and texts of third parties: the caller records the read.
 */
export function accountMappingPositions(plan: ImportPlan, country: OpenYearCountry, key: string, limit: number = POSITIONS_LIMIT): CombinationPositions {
  const found: CombinationPosition[] = [];
  for (const { candidate } of plannable(plan, country)) {
    const paid = candidate.payments.reduce((sum, payment) => sum + payment.amount, 0);
    candidate.candidateLines.forEach((line, index) => {
      if (combinationKey(line.accountingTypeId, candidate.taxType, candidate.taxType === 'custom' ? candidate.taxSetId : null, line.rateBp) !== key) return;
      const own = candidate.foreign?.lines[index] ?? line;
      found.push({
        sourceId: `${candidate.sourceId}:${index}`,
        voucherId: candidate.sourceId,
        date: candidate.issueDate,
        supplierName: candidate.supplierName,
        documentNumber: candidate.documentNumber,
        text: line.description,
        net: own.net,
        tax: own.tax,
        gross: own.net + own.tax,
        currency: candidate.currency,
        payment: paid <= 0 ? 'none' : paid >= candidate.grossTotal ? 'paid' : 'partly',
        hasFile: candidate.fileName !== null,
        template: plan.voucherTemplates[plan.voucherTemplateIds[candidate.sourceId] ?? ''] ?? null,
      });
    });
  }
  found.sort((a, b) => (a.date === b.date ? (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0) : a.date < b.date ? 1 : -1));
  return { total: found.length, positions: found.slice(0, limit) };
}
