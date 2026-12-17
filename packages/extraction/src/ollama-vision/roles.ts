/**
 * Role check: does a value that is in the document stand next to the label of
 * the field it was extracted for? Grounding (confidence.ts) only says that the
 * value occurs somewhere in the text.
 *
 * For every occurrence of a value in the layout lines (layout.ts) the label that
 * governs it is looked up:
 *
 *  1. Same line, to the left: the nearest label to the left of the value, if
 *     - the gap from the end of the label to the start of the value is at most
 *       `LEFT_MAX_GAP` line heights (30 x the height of the line, about 40 % of an A4 page at 10 pt), and
 *     - no other number or date lies between label and value (a percentage rate
 *       such as "20 %" and a currency code do not count). "Umsatzsteuer 20 % 20,00 EUR 120,00 EUR":
 *       the label governs 20,00, not 120,00.
 *  2. Otherwise above, in the same column: going up from the value line, at most
 *     `ABOVE_MAX_LINES` line heights (3) above, the first line that has a label whose
 *     horizontal extent overlaps the extent of the value and that heads its text run (nothing
 *     but punctuation follows the label in its run: "Rechnungsdatum:" yes, "Rechnung Nr. RE-1" no);
 *     if several, the one with the largest overlap. Another piece of text in the value's column between label and value
 *     ends the search (the label belongs to the rows above, not to this value).
 *  3. Otherwise no label: `role_unknown`.
 *
 * A label of the value's own field makes the occurrence `role_confirmed`, a label of
 * any other role `role_conflict` (for a field without own labels, only the labels
 * listed in `conflictsWith` count as conflict). Over all occurrences of the value the
 * best one counts: confirmed over unknown over conflict. Labels to the right of a value
 * and labels in a different column layout (several columns interleaved on one line,
 * text split over several items) are not understood and give `role_unknown`.
 */
import type { LayoutLine } from './layout.js';
import { findLabels, fold, type LabelId, type LabelMatch } from './labels.js';
import type { Span } from './spans.js';

export type Role = 'role_confirmed' | 'role_conflict' | 'role_unknown';

export const LEFT_MAX_GAP = 30;
export const ABOVE_MAX_LINES = 3;

export interface Occurrence {
  /** Position of the occurrence: page, line index, start character. Equal keys are the same literal text. */
  readonly key: string;
  readonly role: Role;
  /** The label that governs the occurrence, if any. */
  readonly label: LabelId | null;
}

export interface RoleResult {
  readonly role: Role;
  readonly occurrences: readonly Occurrence[];
  /** The occurrence that decided `role` (first of the best rank in reading order); null without any occurrence. */
  readonly chosen: Occurrence | null;
}

export interface RoleQuery {
  /** Labels of the field itself; null for a field that has none (supplier name). */
  readonly own: LabelId | null;
  /** For a field without own labels: the labels that count as conflict. Default: every label. */
  readonly conflictsWith?: ReadonlySet<LabelId>;
  /** Spans of the value in one line of text. */
  readonly find: (lineText: string) => readonly Span[];
}

const RANK: Record<Role, number> = { role_confirmed: 2, role_unknown: 1, role_conflict: 0 };

/** A number-like token that is not a percentage rate. */
export function hasForeignNumber(between: string): boolean {
  return between
    .replace(/\d+(?:[.,]\d+)?\s*%/g, ' ')
    .split(/\s+/)
    .some((token) => /\d/.test(token));
}

export class LabelCache {
  private readonly cache = new Map<LayoutLine, LabelMatch[]>();
  of(line: LayoutLine): LabelMatch[] {
    let found = this.cache.get(line);
    if (found === undefined) {
      found = findLabels(line.text);
      this.cache.set(line, found);
    }
    return found;
  }
}

function labelOnSameLine(line: LayoutLine, span: Span, labels: LabelCache): LabelId | null {
  let nearest: LabelMatch | undefined;
  for (const label of labels.of(line)) if (label.end <= span.start && (nearest === undefined || label.end > nearest.end)) nearest = label;
  if (nearest === undefined) return null;
  const gap = (line.xs[span.start] ?? 0) - (line.xs[nearest.end] ?? 0);
  if (gap > LEFT_MAX_GAP * line.height) return null;
  if (hasForeignNumber(line.text.slice(nearest.end, span.start))) return null;
  return nearest.id;
}

export function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

/** A label heads a column only if nothing but punctuation follows it in its text run ("Rechnungsdatum:"; not "Rechnung Nr. RE-2026-0001"). */
function isHeader(line: LayoutLine, label: LabelMatch): boolean {
  const next = line.text.indexOf('  ', label.end);
  return fold(line.text.slice(label.end, next < 0 ? undefined : next)).trim() === '';
}

function labelAbove(lines: readonly LayoutLine[], index: number, span: Span, labels: LabelCache): LabelId | null {
  const line = lines[index] as LayoutLine;
  const x0 = line.xs[span.start] ?? 0;
  const x1 = line.xs[span.end] ?? x0;
  for (let j = index - 1; j >= 0; j--) {
    const above = lines[j] as LayoutLine;
    if (above.page !== line.page) break;
    if (above.y - line.y > ABOVE_MAX_LINES * line.height) break;
    if (above.y <= line.y) continue; // same height (another column of the same row): not above
    let best: { id: LabelId; amount: number } | undefined;
    for (const label of labels.of(above)) {
      if (!isHeader(above, label)) continue;
      const amount = overlap(above.xs[label.start] ?? 0, above.xs[label.end] ?? 0, x0, x1);
      if (amount > 0 && (best === undefined || amount > best.amount)) best = { id: label.id, amount };
    }
    if (best !== undefined) return best.id;
    // other text in the same column ends the search
    for (let c = 0; c < above.text.length; c++) {
      if (above.text[c] === ' ') continue;
      if (overlap(above.xs[c] ?? 0, above.xs[c + 1] ?? 0, x0, x1) > 0) return null;
    }
  }
  return null;
}

/** Roles of every occurrence of a value in the layout and the aggregate. */
export function checkRole(lines: readonly LayoutLine[], query: RoleQuery): RoleResult {
  const labels = new LabelCache();
  const occurrences: Occurrence[] = [];
  lines.forEach((line, index) => {
    for (const span of query.find(line.text)) {
      const label = labelOnSameLine(line, span, labels) ?? labelAbove(lines, index, span, labels);
      let role: Role = 'role_unknown';
      if (label !== null) {
        if (label === query.own) role = 'role_confirmed';
        else if (query.conflictsWith === undefined || query.conflictsWith.has(label)) role = 'role_conflict';
      }
      occurrences.push({ key: `${line.page}:${index}:${span.start}`, role, label });
    }
  });
  let chosen: Occurrence | null = null;
  for (const occurrence of occurrences) if (chosen === null || RANK[occurrence.role] > RANK[chosen.role]) chosen = occurrence;
  return { role: chosen === null ? 'role_unknown' : chosen.role, occurrences, chosen };
}
