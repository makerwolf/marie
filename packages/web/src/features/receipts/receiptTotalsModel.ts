/**
 * What the totals area under the lines of a receipt says: the sums of the lines next to the amounts the document itself states. Pure; the
 * only arithmetic is the comparison of the two and the difference that a new line would have to hold.
 */
import { rateFitsLine } from './taxCodes';

/** The amounts of a document as known independent of its lines; null where the document's value is not known. */
export interface DocumentTotals {
  readonly net: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
}

export interface Sums {
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export type TotalsKey = keyof Sums;
const KEYS = ['gross', 'tax', 'net'] as const;

export type Match = 'exact' | 'rounding';

export type TotalsView =
  /** The sums of the lines; `match` when the known amounts of the document fit them. */
  | { readonly kind: 'rows'; readonly sums: Sums | null; readonly match: Match | null }
  /** An amount of the document and the recorded one differ by more than rounding. */
  | { readonly kind: 'differs'; readonly sums: Sums; readonly field: TotalsKey; readonly title: 'missing' | 'excess' | 'other' | 'tax' | 'net'; readonly document: number; readonly recorded: number }
  /** No line holds anything yet, and the document states an amount. */
  | { readonly kind: 'empty'; readonly field: TotalsKey; readonly value: number }
  /** The document shows VAT that is not deducted here: it is part of what was spent, and no difference. */
  | { readonly kind: 'notDeducted'; readonly sums: Sums; readonly gross: number; readonly tax: number; readonly match: Match };

export interface TotalsInput {
  /** The sums of the lines as the server calculated them; null while no line is complete. */
  readonly sums: Sums | null;
  /** The lines that hold an amount, a rate or a tax. */
  readonly lineCount: number;
  readonly document: DocumentTotals | null;
  readonly expense: boolean;
  /** A complete line has a tax code that carries no tax and is not owed by the recipient. */
  readonly hasUntaxedLine: boolean;
}

/** One minor unit per line is rounding, as in the server's checks. */
export const toleranceOf = (lineCount: number): number => Math.max(lineCount, 1);

export function totalsView({ sums, lineCount, document, expense, hasUntaxedLine }: TotalsInput): TotalsView {
  if (document !== null && lineCount === 0) {
    const gross = document.gross ?? (document.net !== null && document.tax !== null ? document.net + document.tax : null);
    if (gross !== null) return { kind: 'empty', field: 'gross', value: gross };
    if (document.net !== null) return { kind: 'empty', field: 'net', value: document.net };
    if (document.tax !== null) return { kind: 'empty', field: 'tax', value: document.tax };
  }
  if (sums === null || document === null) return { kind: 'rows', sums, match: null };
  const tolerance = toleranceOf(lineCount);
  const known = KEYS.filter((key) => document[key] !== null);
  if (known.length === 0) return { kind: 'rows', sums, match: null };
  const off = known.filter((key) => Math.abs((document[key] as number) - sums[key]) > tolerance);
  const match: Match = known.every((key) => document[key] === sums[key]) ? 'exact' : 'rounding';
  if (
    expense &&
    hasUntaxedLine &&
    document.gross !== null &&
    !off.includes('gross') &&
    document.tax !== null &&
    Math.abs(document.tax) - Math.abs(sums.tax) > tolerance
  ) {
    return { kind: 'notDeducted', sums, gross: document.gross, tax: document.tax, match: document.gross === sums.gross ? 'exact' : 'rounding' };
  }
  const field = off[0];
  if (field === undefined) return { kind: 'rows', sums, match };
  const stated = document[field] as number;
  const recorded = sums[field];
  const title = field !== 'gross' ? field : stated > 0 && recorded > 0 ? (recorded < stated ? 'missing' : 'excess') : 'other';
  return { kind: 'differs', sums, field, title, document: stated, recorded };
}

/**
 * The line that would close a gap: its gross amount, and its tax only when the tax the document has more than the lines fits one of the
 * offered rates (else the person says it).
 */
export function missingLine(document: DocumentTotals, sums: Sums | null, gross: number, rates: readonly number[]): { readonly gross: number; readonly tax: number | null } {
  const rest = gross - (sums?.gross ?? 0);
  const tax = document.tax === null ? null : document.tax - (sums?.tax ?? 0);
  const fits = tax !== null && Math.sign(tax) === Math.sign(rest) && rates.some((rateBp) => rateFitsLine(rateBp, { net: rest - tax, tax }));
  return { gross: rest, tax: fits ? tax : null };
}
