/**
 * The document number and the payment reference: the token right after the label of the field, or below
 * it in the same column. Another label's value (customer number, order number) is never taken, because
 * only the label of the field itself counts. More than one different token is none.
 */
import { fold, type LabelId, type LabelMatch } from '../ollama-vision/labels.js';
import type { LayoutLine } from '../ollama-vision/layout.js';
import { dateSpans } from '../ollama-vision/spans.js';
import { ABOVE_MAX_LINES, LEFT_MAX_GAP, overlap } from '../ollama-vision/roles.js';
import type { TextContext } from './context.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

/** Short labels ("Nr", "No", "Ref") stand in too many places to be a label of their own. */
const MIN_LABEL_CHARS = 5;
const MIN_TOKEN_CHARS = 3;
/** The value right after a label: separators, then a token of letters, digits and a few joiners. */
const TOKEN_AFTER_LABEL = /^[\s:.#-]*([A-Za-z0-9][A-Za-z0-9/_.-]*)/;
/** A payment card number after a label: masked ("****1234", "XXXX XXXX XXXX 1234") or in four groups of four digits. */
const CARD_NUMBER = /^[\s:.#-]*(?:[*xX•]{2,}[\s*xX•-]*\d{2,4}\b|\d{4}(?:[\s-]\d{4}){3}\b)/;
/** A long run of digits alone is a card number only after a label that names no document: an invoice number can be as long. */
const CARD_DIGITS = /^[\s:.#-]*\d{13,19}\b/;
/** A label that makes the value somebody else's ("Ihre Referenz" is the customer's reference). */
const OTHERS_REFERENCE = new Set(['ihre', 'ihr', 'your', 'customer', 'kunden']);

/** Labels that name no kind of document ("Nummer", "Belegnummer"): "Rechnungsnummer" wins over them. */
const BARE_NUMBER_LABELS = new Set(['belegnummer', 'beleg nr', 'belegnr', 'dokumentnummer', 'dokument nr', 'nummer', 'nr', 'number', 'no', 'document number', 'document no']);

interface Beside {
  readonly value: string;
  readonly bare: boolean;
}

const tidy = (token: string): string => token.replace(/[.,/_-]+$/, '');

/** A token is no number when it is a date as a whole ("15.03.2026"); "RE-2026-03-15" holds a date and is a number. */
function usable(token: string): boolean {
  if (token.length < MIN_TOKEN_CHARS || !/\d/.test(token)) return false;
  // an amount ("120,00") is no number
  if (/^\d{1,3}(?:[.,]\d{3})*[.,]\d{2}$|^\d+[.,]\d{2}$/.test(token)) return false;
  return !dateSpans(token).some((span) => span.start === 0 && span.end === token.length);
}

/** Tokens below a label: the words of the next line that stand in the label's column. */
function tokensBelow(lines: readonly LayoutLine[], index: number, label: LabelMatch): string[] {
  const line = lines[index] as LayoutLine;
  const next = lines[index + 1];
  if (next === undefined || next.page !== line.page || line.y - next.y > ABOVE_MAX_LINES * line.height) return [];
  const x0 = line.xs[label.start] ?? 0;
  const x1 = line.xs[label.end] ?? x0;
  const found: string[] = [];
  for (const word of next.text.matchAll(/\S+/g)) {
    const start = next.xs[word.index] ?? 0;
    const end = next.xs[word.index + word[0].length] ?? start;
    if (overlap(start, end, x0, x1) > 0) found.push(tidy(word[0]));
  }
  return found;
}

/** Every value that stands beside a label of `id`. */
function valuesBeside(ctx: TextContext, id: LabelId): Beside[] {
  const out: Beside[] = [];
  ctx.lines.forEach((line, index) => {
    const labels = ctx.labelsOf(index);
    labels.forEach((label, position) => {
      if (label.id !== id || label.end - label.start < MIN_LABEL_CHARS) return;
      if (id === 'paymentReference' && OTHERS_REFERENCE.has(fold(line.text.slice(0, label.start)).trim().split(/\s+/).at(-1) ?? '')) return;
      const after = line.text.slice(label.end);
      const bare = BARE_NUMBER_LABELS.has(fold(line.text.slice(label.start, label.end)).replace(/\s+/g, ' ').trim());
      if (CARD_NUMBER.test(after) || (bare && CARD_DIGITS.test(after))) return;
      const match = TOKEN_AFTER_LABEL.exec(after) ?? undefined;
      let token = match?.[1];
      if (match !== undefined && token !== undefined) {
        const tokenStart = label.end + match[0].length - token.length;
        // another column: too far from the label; or the front of an amount ("120,00" is no number "120")
        if ((line.xs[tokenStart] ?? 0) - (line.xs[label.end] ?? 0) > LEFT_MAX_GAP * line.height) token = undefined;
        else if (/^,\d/.test(line.text.slice(tokenStart + token.length))) return;
      }
      if (token !== undefined && /\d/.test(token)) {
        if (usable(tidy(token))) out.push({ value: tidy(token), bare });
      } else if (token === undefined || position + 1 < labels.length) {
        // nothing after the label, or only another label: the value stands below
        out.push(...tokensBelow(ctx.lines, index, label).filter(usable).map((value) => ({ value, bare })));
      }
    });
  });
  return out;
}

/** Specific before generic: values beside a label that names the document win; two different ones are none. */
function decided(found: readonly Beside[]): string | undefined {
  const specific = found.filter((f) => !f.bare);
  return onlyOne((specific.length > 0 ? specific : found).map((f) => f.value));
}

/** The document number a page states beside the label of the field (undefined: none, or two different ones). For the recognition of several documents in one file (ADR-0066). */
export function documentNumberOf(ctx: TextContext): string | undefined {
  return decided(valuesBeside(ctx, 'documentNumber'));
}

export function readNumbers(ctx: TextContext, fields: Fields, options: { readonly documentNumber?: boolean } = {}): void {
  const number = options.documentNumber === false ? undefined : decided(valuesBeside(ctx, 'documentNumber'));
  if (number !== undefined) fields.documentNumber = scored(number, RULE_CONFIDENCE.labelled);
  const reference = onlyOne(valuesBeside(ctx, 'paymentReference').map((f) => f.value));
  if (reference !== undefined) fields.paymentReference = scored(reference, RULE_CONFIDENCE.labelled);
}
