/**
 * What every rule reads from: the layout lines of a PDF, cut to a size the rules can search in a bounded
 * time, and the question "which labels govern the value at this place?".
 *
 * A PDF is hostile input (docs/spikes/0039): the lines and their length are capped here, so every later
 * step is linear in a bounded size.
 *
 * Which label governs a value follows the role check (ollama-vision/roles.ts), with one difference: a run
 * of labels joined by a slash or "und" ("Rechnungsdatum / Lieferdatum") governs its value as a whole, so
 * one date can be both the issue date and the supply date.
 */
import { findLabels, fold, type LabelId, type LabelMatch } from '../ollama-vision/labels.js';
import type { LayoutLine } from '../ollama-vision/layout.js';
import { ABOVE_MAX_LINES, hasForeignNumber, LabelCache, LEFT_MAX_GAP, overlap } from '../ollama-vision/roles.js';
import type { Span } from '../ollama-vision/spans.js';

/** Lines beyond these limits are not read (an invoice has a few hundred lines; 20 pages are read at most). */
export const MAX_LINES = 3000;
export const MAX_LINE_CHARS = 2000;
/** Fewer letters and digits than this: no text layer worth reading (the same limit as the check of the model path). */
export const MIN_TEXT_CHARS = 20;

export interface TextContext {
  readonly lines: readonly LayoutLine[];
  /** All lines, one per row. */
  readonly text: string;
  /** Lower case, letters and digits only (the form `taxNoteOf` reads). */
  readonly compact: string;
  /** The labels of a line, found once. */
  labelsOf(index: number): readonly LabelMatch[];
  /** The labels that govern the value at `span` in line `index`; empty when none does. Remembered per place. */
  governing(index: number, span: Span): readonly LabelId[];
}

/** Words that join two labels into one ("Rechnungsdatum und Lieferdatum"). */
const JOINERS = new Set(['', 'und', 'and', 'oder', 'or']);

function overlapOf(line: LayoutLine, label: LabelMatch, x0: number, x1: number): number {
  return overlap(line.xs[label.start] ?? 0, line.xs[label.end] ?? 0, x0, x1);
}

/** Null when the layout holds no usable text. */
export function createContext(layout: readonly LayoutLine[]): TextContext | null {
  const lines = layout.filter((line) => line.text.length <= MAX_LINE_CHARS).slice(0, MAX_LINES);
  const text = lines.map((line) => line.text).join('\n');
  const compact = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (compact.length < MIN_TEXT_CHARS) return null;
  const cache = new LabelCache();
  const remembered = new Map<string, readonly LabelId[]>();

  const sameLine = (line: LayoutLine, span: Span): LabelId[] | null => {
    const labels = cache.of(line);
    let nearest = -1;
    labels.forEach((label, i) => {
      if (label.end <= span.start && (nearest < 0 || label.end > (labels[nearest] as LabelMatch).end)) nearest = i;
    });
    if (nearest < 0) return null;
    const label = labels[nearest] as LabelMatch;
    const gap = (line.xs[span.start] ?? 0) - (line.xs[label.end] ?? 0);
    if (gap > LEFT_MAX_GAP * line.height) return null;
    if (hasForeignNumber(line.text.slice(label.end, span.start))) return null;
    const ids = [label.id];
    // labels to the left that are joined to this one by nothing but a slash, a comma or "und"
    let start = label.start;
    for (let i = nearest - 1; i >= 0; i--) {
      const previous = labels[i] as LabelMatch;
      if (!JOINERS.has(fold(line.text.slice(previous.end, start)).trim())) break;
      ids.push(previous.id);
      start = previous.start;
    }
    return ids;
  };

  /** A label heads a column when nothing but other labels and punctuation follows it in its text run. */
  const headsRun = (line: LayoutLine, label: LabelMatch): boolean => {
    const next = line.text.indexOf('  ', label.end);
    const runEnd = next < 0 ? line.text.length : next;
    let rest = '';
    let at = label.end;
    for (const other of cache.of(line)) {
      if (other.start < label.end || other.end > runEnd) continue;
      rest += line.text.slice(at, other.start);
      at = other.end;
    }
    rest += line.text.slice(at, runEnd);
    return fold(rest).trim() === '';
  };

  const above = (index: number, span: Span): LabelId[] => {
    const line = lines[index] as LayoutLine;
    const x0 = line.xs[span.start] ?? 0;
    const x1 = line.xs[span.end] ?? x0;
    for (let j = index - 1; j >= 0; j--) {
      const upper = lines[j] as LayoutLine;
      if (upper.page !== line.page || upper.y - line.y > ABOVE_MAX_LINES * line.height) break;
      if (upper.y <= line.y) continue;
      const headers = cache.of(upper).filter((label) => headsRun(upper, label));
      const touching = headers.filter((label) => overlapOf(upper, label, x0, x1) > 0);
      if (touching.length > 0) {
        // the label with the widest overlap, and every label that heads the same text run ("Rechnungsdatum / Lieferdatum")
        const best = [...touching].sort((a, b) => overlapOf(upper, b, x0, x1) - overlapOf(upper, a, x0, x1))[0] as LabelMatch;
        const run = upper.text.lastIndexOf('  ', best.start);
        return [...new Set(headers.filter((label) => upper.text.lastIndexOf('  ', label.start) === run).map((label) => label.id))];
      }
      for (let c = 0; c < upper.text.length; c++) {
        if (upper.text[c] !== ' ' && overlap(upper.xs[c] ?? 0, upper.xs[c + 1] ?? 0, x0, x1) > 0) return [];
      }
    }
    return [];
  };

  return {
    lines,
    text,
    compact,
    labelsOf: (index) => cache.of(lines[index] as LayoutLine),
    governing(index, span) {
      const key = `${index}:${span.start}`;
      let found = remembered.get(key);
      if (found === undefined) {
        found = sameLine(lines[index] as LayoutLine, span) ?? above(index, span);
        remembered.set(key, found);
      }
      return found;
    },
  };
}
