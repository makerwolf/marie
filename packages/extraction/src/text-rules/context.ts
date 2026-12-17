/**
 * What every rule reads from: the layout lines of a PDF, cut to a size the rules can search in a bounded
 * time, and the question "which labels govern the value at this place?".
 *
 * A PDF is hostile input (docs/spikes/0039): the lines and their length are capped here, so every later
 * step is linear in a bounded size.
 *
 * Which label governs a value follows the role check (ollama-vision/roles.ts), with these differences:
 *
 *  - a run of labels joined by a slash or "und" ("Rechnungsdatum / Lieferdatum") governs its value as a whole,
 *    so one date can be both the issue date and the supply date;
 *  - the same when such a label run is stacked over two lines: "Rechnungsdatum" above "/Lieferdatum", or
 *    "Rechnungsdatum /" above "Lieferdatum" (the label that starts with a joiner, or the one above that ends
 *    with one, joins the label of its column);
 *  - a value that stands between two lines, level with neither, takes the label to its left on the line above
 *    (and then the stacked partner), because the value was printed halfway between the two label lines.
 */
import { fold, type LabelId, type LabelMatch } from '../ollama-vision/labels.js';
import type { LayoutLine } from '../ollama-vision/layout.js';
import { ABOVE_MAX_LINES, hasForeignNumber, LabelCache, LEFT_MAX_GAP, overlap } from '../ollama-vision/roles.js';
import type { Span } from '../ollama-vision/spans.js';

/** Lines beyond these limits are not read (an invoice has a few hundred lines; 20 pages are read at most). */
export const MAX_LINES = 3000;
export const MAX_LINE_CHARS = 2000;
/** Fewer letters and digits than this: no text layer worth reading (the same limit as the check of the model path). */
export const MIN_TEXT_CHARS = 20;
/** How far apart two stacked label lines may be, in line heights. */
const STACK_MAX_LINES = 2;

/** A label that governs a value, with the words as printed (folded: lower case, no accents, single spaces). */
export interface Governing {
  readonly id: LabelId;
  readonly text: string;
}

export interface TextContext {
  readonly lines: readonly LayoutLine[];
  /** All lines, one per row. */
  readonly text: string;
  /** Lower case, letters and digits only. */
  readonly compact: string;
  /** The labels of a line, found once. */
  labelsOf(index: number): readonly LabelMatch[];
  /** The labels that govern the value at `span` in line `index`; empty when none does. Remembered per place. */
  governing(index: number, span: Span): readonly LabelId[];
  /** The same with the printed words of each label, so that a rule can tell "Rechnungsdatum" from "Datum". */
  governingDetail(index: number, span: Span): readonly Governing[];
}

/** Words that join two labels into one ("Rechnungsdatum und Lieferdatum"). */
const JOINERS = new Set(['', 'und', 'and', 'oder', 'or']);
/** Text that is nothing but a joiner. */
const JOINER_ONLY = /^\s*(?:[/&,]|und|and|oder|or)\s*$/i;

function overlapOf(line: LayoutLine, label: LabelMatch, x0: number, x1: number): number {
  return overlap(line.xs[label.start] ?? 0, line.xs[label.end] ?? 0, x0, x1);
}

/** A label with the line it stands on. */
interface Placed {
  readonly line: number;
  readonly label: LabelMatch;
}

/** The text run (items separated by two spaces) that holds a label: where it starts and ends. */
function runOf(line: LayoutLine, label: LabelMatch): { start: number; end: number } {
  const before = line.text.lastIndexOf('  ', label.start);
  const after = line.text.indexOf('  ', label.end);
  return { start: before < 0 ? 0 : before + 2, end: after < 0 ? line.text.length : after };
}

/** Whether a layout holds text the rules can read (the test of `createContext`): the one question "does this PDF have a text layer?" of the job. */
export function hasUsableText(layout: readonly LayoutLine[]): boolean {
  return createContext(layout) !== null;
}

/** Null when the layout holds no usable text. */
export function createContext(layout: readonly LayoutLine[]): TextContext | null {
  const lines = layout.filter((line) => line.text.length <= MAX_LINE_CHARS).slice(0, MAX_LINES);
  const text = lines.map((line) => line.text).join('\n');
  const compact = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (compact.length < MIN_TEXT_CHARS) return null;
  const cache = new LabelCache();
  const remembered = new Map<string, readonly Governing[]>();
  const lineAt = (index: number): LayoutLine => lines[index] as LayoutLine;

  /** The nearest label to the left of a position and the labels joined to it. */
  const leftChain = (lineIndex: number, x: number, limitText: number | null): Placed[] | null => {
    const line = lineAt(lineIndex);
    const labels = cache.of(line);
    let nearest = -1;
    labels.forEach((label, i) => {
      const fits = limitText === null ? (line.xs[label.end] ?? 0) <= x : label.end <= limitText;
      if (fits && (nearest < 0 || label.end > (labels[nearest] as LabelMatch).end)) nearest = i;
    });
    if (nearest < 0) return null;
    const label = labels[nearest] as LabelMatch;
    if (x - (line.xs[label.end] ?? 0) > LEFT_MAX_GAP * line.height) return null;
    const chain: Placed[] = [{ line: lineIndex, label }];
    // labels to the left that are joined to this one by nothing but a slash, a comma or "und"
    let start = label.start;
    for (let i = nearest - 1; i >= 0; i--) {
      const previous = labels[i] as LabelMatch;
      if (!JOINERS.has(fold(line.text.slice(previous.end, start)).trim())) break;
      chain.push({ line: lineIndex, label: previous });
      start = previous.start;
    }
    return chain;
  };

  const sameLine = (index: number, span: Span): Placed[] | null => {
    const line = lineAt(index);
    const chain = leftChain(index, line.xs[span.start] ?? 0, span.start);
    if (chain === null) return null;
    const nearest = chain[0] as Placed;
    return hasForeignNumber(line.text.slice(nearest.label.end, span.start)) ? null : chain;
  };

  /** A label heads a column when nothing but other labels and punctuation follows it in its text run. */
  const headsRun = (line: LayoutLine, label: LabelMatch): boolean => {
    const { end: runEnd } = runOf(line, label);
    let rest = '';
    let at = label.end;
    for (const other of cache.of(line)) {
      if (other.start < label.end || other.end > runEnd) continue;
      rest += line.text.slice(at, other.start);
      at = other.end;
    }
    rest += line.text.slice(at, runEnd);
    return JOINERS.has(fold(rest).trim());
  };

  const above = (index: number, span: Span): Placed[] => {
    const line = lineAt(index);
    const x0 = line.xs[span.start] ?? 0;
    const x1 = line.xs[span.end] ?? x0;
    for (let j = index - 1; j >= 0; j--) {
      const upper = lineAt(j);
      if (upper.page !== line.page || upper.y - line.y > ABOVE_MAX_LINES * line.height) break;
      if (upper.y <= line.y) continue;
      const headers = cache.of(upper).filter((label) => headsRun(upper, label));
      const touching = headers.filter((label) => overlapOf(upper, label, x0, x1) > 0);
      if (touching.length > 0) {
        // the label with the widest overlap, and every label that heads the same text run ("Rechnungsdatum / Lieferdatum")
        const best = [...touching].sort((a, b) => overlapOf(upper, b, x0, x1) - overlapOf(upper, a, x0, x1))[0] as LabelMatch;
        const run = upper.text.lastIndexOf('  ', best.start);
        return headers.filter((label) => upper.text.lastIndexOf('  ', label.start) === run).map((label) => ({ line: j, label }));
      }
      for (let c = 0; c < upper.text.length; c++) {
        if (upper.text[c] !== ' ' && overlap(upper.xs[c] ?? 0, upper.xs[c + 1] ?? 0, x0, x1) > 0) return [];
      }
    }
    return [];
  };

  /** A value on a line of its own, halfway between two lines: the label to its left on the line above, else below. */
  const between = (index: number, span: Span): Placed[] => {
    const line = lineAt(index);
    const x = line.xs[span.start] ?? 0;
    for (const k of [index - 1, index + 1]) {
      const near = lines[k];
      if (near === undefined || near.page !== line.page || Math.abs(near.y - line.y) > line.height) continue;
      const chain = leftChain(k, x, null);
      if (chain === null) continue;
      // a label with a value of its own further right is used up: the value in between is not its (as on one line)
      const nearest = chain[0] as Placed;
      let reach = near.text.length;
      for (let c = nearest.label.end; c < near.text.length; c++) {
        if ((near.xs[c] ?? 0) >= x) {
          reach = c;
          break;
        }
      }
      if (hasForeignNumber(near.text.slice(nearest.label.end, reach))) continue;
      return chain;
    }
    return [];
  };

  const joinerBefore = (line: LayoutLine, label: LabelMatch): boolean => JOINER_ONLY.test(line.text.slice(runOf(line, label).start, label.start));
  const joinerAfter = (line: LayoutLine, label: LabelMatch): boolean => JOINER_ONLY.test(line.text.slice(label.end, runOf(line, label).end));

  /** Labels of a stacked label run: the neighbour in the label's column that is joined to it by a joiner. */
  const stacked = (placed: Placed): Placed[] => {
    const line = lineAt(placed.line);
    const x0 = line.xs[placed.label.start] ?? 0;
    const x1 = line.xs[placed.label.end] ?? x0;
    const found: Placed[] = [];
    for (const step of [-1, 1]) {
      for (let k = placed.line + step; k >= 0 && k < lines.length; k += step) {
        const other = lineAt(k);
        if (other.page !== line.page || Math.abs(other.y - line.y) > STACK_MAX_LINES * line.height) break;
        if (Math.abs(other.y - line.y) < 0.3 * line.height) continue;
        const column = cache.of(other).filter((label) => overlapOf(other, label, x0, x1) > 0);
        if (column.length === 0) continue;
        for (const label of column) {
          const joined = step < 0 ? joinerBefore(line, placed.label) || joinerAfter(other, label) : joinerAfter(line, placed.label) || joinerBefore(other, label);
          if (joined && headsRun(other, label)) found.push({ line: k, label });
        }
        break;
      }
    }
    return found;
  };

  const detail = (index: number, span: Span): Governing[] => {
    const own = sameLine(index, span);
    let placed: Placed[] = own ?? above(index, span);
    if (own === null && placed.length === 0) placed = between(index, span);
    const all = [...placed, ...placed.flatMap(stacked)];
    return all.map(({ line, label }) => ({ id: label.id, text: fold(lineAt(line).text.slice(label.start, label.end)).replace(/\s+/g, ' ').trim() }));
  };

  const governingDetail = (index: number, span: Span): readonly Governing[] => {
    const key = `${index}:${span.start}:${span.end}`;
    let found = remembered.get(key);
    if (found === undefined) {
      found = detail(index, span);
      remembered.set(key, found);
    }
    return found;
  };

  return {
    lines,
    text,
    compact,
    labelsOf: (index) => cache.of(lineAt(index)),
    governing: (index, span) => [...new Set(governingDetail(index, span).map((g) => g.id))],
    governingDetail,
  };
}
