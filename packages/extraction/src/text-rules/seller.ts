/**
 * "Does this text stand under a seller label?" A marketplace or a payment service prints several companies and
 * several VAT ids on one invoice; the seller is the one under "Verkauft von", "Verkäufer", "Sold by", "Seller",
 * "Leistungserbringer" or "Supplier" (ADR-0060). Such a place wins over every other.
 */
import { ABOVE_MAX_LINES, overlap } from '../ollama-vision/roles.js';
import type { TextContext } from './context.js';
import { legalFormIn } from './legal-form.js';

const SELLER_LABEL = /(?<![\p{L}])(?:verkauft von|verk(?:ä|ae)ufer|sold by|seller|leistungserbringer|supplier)(?![\p{L}])/giu;
/** How many lines above a value its seller label may stand (a block of name, address and id). */
const BLOCK_LINES = 7;

/**
 * Whether the text at `[start, end)` of line `index` is under a seller label: the label stands before it on the
 * same line, or above it in the same column, with no label of the recipient in between.
 */
export function underSeller(ctx: TextContext, index: number, start: number, end: number): boolean {
  const line = ctx.lines[index];
  if (line === undefined) return false;
  const before = line.text.lastIndexOf('  ', start);
  const runStart = before < 0 ? 0 : before + 2;
  // the label stands in the text run of the value, or in the run right before it; a label in another column does not count
  for (const m of line.text.matchAll(SELLER_LABEL)) {
    const labelEnd = m.index + m[0].length;
    if (labelEnd <= start && (m.index >= runStart || line.text.slice(labelEnd, runStart).trim() === '')) return true;
  }
  // Between the seller label and a VAT id stands the seller's own name at most; a second company is another block.
  const allowed = legalFormIn(line.text.slice(runStart, end)) !== null ? 0 : 1;
  let companies = 0;
  const x0 = line.xs[runStart] ?? 0;
  const x1 = line.xs[end] ?? x0;
  for (let j = index - 1; j >= 0 && j >= index - BLOCK_LINES; j--) {
    const upper = ctx.lines[j];
    if (upper === undefined || upper.page !== line.page || upper.y - line.y > BLOCK_LINES * ABOVE_MAX_LINES * line.height) break;
    if (ctx.labelsOf(j).some((label) => label.id === 'recipient' && overlap(upper.xs[label.start] ?? 0, upper.xs[label.end] ?? 0, x0, x1) > 0)) return false;
    for (const m of upper.text.matchAll(SELLER_LABEL)) {
      if (overlap(upper.xs[m.index] ?? 0, upper.xs[m.index + m[0].length] ?? 0, x0, x1) > 0) return true;
    }
    // only a company in the column of the value counts, not one that stands beside it
    let at = 0;
    let company = false;
    for (const run of upper.text.split('  ')) {
      const from = at;
      at += run.length + 2;
      if (legalFormIn(run) !== null && overlap(upper.xs[from] ?? 0, upper.xs[from + run.length] ?? 0, x0, x1) > 0) company = true;
    }
    if (company) {
      if (companies >= allowed) return false;
      companies++;
    }
  }
  return false;
}

/** The horizontal extent of the text run that holds `[start, end)`: the column of a block. */
export function columnOf(ctx: TextContext, index: number, start: number, end: number): { x0: number; x1: number } {
  const line = ctx.lines[index];
  if (line === undefined) return { x0: 0, x1: 0 };
  const before = line.text.lastIndexOf('  ', start);
  const runStart = before < 0 ? 0 : before + 2;
  const x0 = line.xs[runStart] ?? 0;
  return { x0, x1: line.xs[end] ?? x0 };
}
