/**
 * The kind of document, by its keyword (as the confidence rules of the model path do, ollama-vision/
 * confidence.ts `KIND_WORDS`), with one more care: a wrong credit note turns the sign of every amount.
 *
 *  - A credit note is a document whose title says so: a credit word BEGINS a text run among the first lines
 *    ("Gutschrift Nr. 5", "Stornorechnung", "Credit note", "Rechnungskorrektur") and no invoice word begins one.
 *  - Or a credit word stands anywhere and the total is printed with a minus sign.
 *  - An invoice word as the title and a credit word elsewhere, with a positive total: an invoice.
 *  - Both begin runs of the title: the document does not say which it is; neither kind nor amounts are stated.
 */
import type { DocumentKind } from '../schema.js';
import type { TextContext } from './context.js';
import { RULE_CONFIDENCE, scored, type Fields } from './util.js';

const INVOICE = /RECHNUNG|INVOICE/;
const TILL_RECEIPT = /KASSABON|KASSENBON|\bBON\b|BELEG|RECEIPT|QUITTUNG/;
/** The credit note words of the model path; "Stornobedingungen" in the terms of an invoice is no credit note. */
const CREDIT_NOTE = /GUTSCHRIFT|CREDIT NOTE|CREDIT MEMO|STORNO(?!BEDING|GEB|KOST|FRIST)|RECHNUNGSKORREKTUR|KORREKTURRECHNUNG/;
/** The words of a credit note that the recipient of a supply writes in place of an invoice; a cancellation or a correction is none. */
const SELF_BILLING = /GUTSCHRIFT|CREDIT NOTE|CREDIT MEMO|SELF[- ]?BILL/;
/** Such a word as a title: it begins a text run among the first lines, compounds too ("Honorargutschrift"). */
const SELF_BILLING_RUN = /^(?:\p{L}*gutschrift|credit\s+(?:note|memo)|self[- ]?bill)/iu;
/** The correction words hold "Rechnung" but name no invoice: they stand for a credit note, as in the title check. */
const CORRECTION = /RECHNUNGSKORREKTUR|KORREKTURRECHNUNG/g;
/** A text run that begins with a credit word, or with an invoice word ("Rechnung an" is the label of the recipient). */
const CREDIT_RUN = /^(?:gutschrift|credit\s+(?:note|memo)|storno(?!bedingung|gebühr|gebuehr|kosten|frist)|rechnungskorrektur|korrekturrechnung)/i;
const INVOICE_RUN = /^(?:rechnung(?!\s+an\b)|invoice(?!\s+to\b)|tax\s+invoice)\b/i;
/** The title of a document is in its first lines. */
const TITLE_LINES = 12;

export interface KindReading {
  /** By keyword; a credit note only when the title says so. */
  readonly kind: DocumentKind | undefined;
  /** A credit word stands somewhere and the title did not decide: a negative total makes it a credit note. */
  readonly creditWordElsewhere: boolean;
  /** Credit word and invoice word both begin runs of the title: nothing is stated. */
  readonly conflict: boolean;
}

/** The text runs of the first lines. */
const titleRuns = (ctx: TextContext): string[] => ctx.lines.slice(0, TITLE_LINES).flatMap((line) => line.text.split('  ').map((run) => run.trim()));

export function readKind(ctx: TextContext): KindReading {
  const upper = ctx.text.toUpperCase();
  const runs = titleRuns(ctx);
  const creditTitle = runs.some((run) => CREDIT_RUN.test(run));
  const invoiceTitle = runs.some((run) => INVOICE_RUN.test(run));
  const keyword: DocumentKind | undefined = INVOICE.test(upper.replace(CORRECTION, ' ')) ? 'invoice' : TILL_RECEIPT.test(upper) ? 'till_receipt' : undefined;
  if (creditTitle && invoiceTitle) return { kind: undefined, creditWordElsewhere: true, conflict: true };
  if (creditTitle) return { kind: 'credit_note', creditWordElsewhere: true, conflict: false };
  return { kind: keyword, creditWordElsewhere: CREDIT_NOTE.test(upper), conflict: false };
}

/** The kind once the sign of the total is known. */
export function finalKind(reading: KindReading, totalPrinted: 'negative' | 'positive' | 'none'): DocumentKind | undefined {
  if (reading.kind === undefined && !reading.creditWordElsewhere) return undefined;
  if (reading.kind !== 'credit_note' && reading.creditWordElsewhere && totalPrinted === 'negative') return 'credit_note';
  return reading.kind;
}

/** Whether the text names a credit note, as a title or somewhere (less sure): what an income receipt needs to know (the caller decides by the direction). */
export function setCreditWord(ctx: TextContext, fields: Fields): void {
  const title = titleRuns(ctx).some((run) => SELF_BILLING_RUN.test(run));
  if (title || SELF_BILLING.test(ctx.text.toUpperCase())) fields.creditWord = scored(true as const, title ? RULE_CONFIDENCE.kind : RULE_CONFIDENCE.creditWordInText);
}

export function setKind(kind: DocumentKind | undefined, fields: Fields): void {
  if (kind !== undefined) fields.documentKind = scored(kind, RULE_CONFIDENCE.kind);
}
