/**
 * The kind of document, by its keyword, as the confidence rules of the model path do it (ollama-vision/
 * confidence.ts, `KIND_WORDS`). A kind is stated only when its keyword is there.
 */
import type { DocumentKind } from '../schema.js';
import type { TextContext } from './context.js';
import { RULE_CONFIDENCE, scored, type Fields } from './util.js';

const INVOICE = /RECHNUNG|INVOICE/;
const TILL_RECEIPT = /KASSABON|KASSENBON|\bBON\b|BELEG|RECEIPT|QUITTUNG/;
/** The credit note words of the model path; "Stornobedingungen" in the terms of an invoice is no credit note. */
const CREDIT_NOTE = /GUTSCHRIFT|CREDIT NOTE|CREDIT MEMO|STORNO(?!BEDING|GEB|KOST|FRIST)/;
/** The title of a document is in its first lines; a credit note is named there. */
const TITLE_LINES = 12;

export function readKind(ctx: TextContext): DocumentKind | undefined {
  const upper = ctx.text.toUpperCase();
  const title = ctx.lines.slice(0, TITLE_LINES).map((line) => line.text).join('\n').toUpperCase();
  // a credit note word below the title counts only on a document that does not call itself an invoice
  if (CREDIT_NOTE.test(title) || (CREDIT_NOTE.test(upper) && !INVOICE.test(upper))) return 'credit_note';
  if (INVOICE.test(upper)) return 'invoice';
  if (TILL_RECEIPT.test(upper)) return 'till_receipt';
  return undefined;
}

export function setKind(kind: DocumentKind | undefined, fields: Fields): void {
  if (kind !== undefined) fields.documentKind = scored(kind, RULE_CONFIDENCE.kind);
}
