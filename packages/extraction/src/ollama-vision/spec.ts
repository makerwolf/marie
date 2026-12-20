/**
 * What the model is asked and what it may answer: prompt, JSON schema for
 * Ollama's `format`, and the zod twin that validates the answer again (the
 * grammar is only a subset of JSON Schema and models can still be truncated;
 * docs/AI.md 4.2).
 *
 * The intermediate shape is deliberately flat and "printed": every amount and
 * date is a string exactly as it appears on the document, and "" means "not on
 * the document". Plain strings keep the schema inside the llama.cpp grammar
 * subset (no nullable unions, patterns or formats). All interpretation happens
 * in code (parse.ts, convert.ts).
 */
import { z } from 'zod';
import { DOCUMENT_KINDS } from '../schema.js';

/** Bump when the prompt text changes. Earlier versions stay selectable (`PROMPTS`) so that a change can be measured on its own. */
export const PROMPT_VERSION = '3';
/** Bump when the intermediate schema changes. 2: the subject of a tax row and of the document (ADR-0057 section 3). */
export const SCHEMA_VERSION = '2';
/** Bump when post-processing or the confidence rules change. 2: role check, rule table v2. 3: the tax note of the text layer. 4: more labels of the gross (ADR-0060). 5: the only date or amount, the largest total (ADR-0059). */
export const POSTPROCESS_VERSION = '6';

/** Extractor version string: every part that can change results. */
export const EXTRACTOR_VERSION = extractorVersion(PROMPT_VERSION);

export function extractorVersion(promptVersion: string): string {
  return `prompt${promptVersion}-schema${SCHEMA_VERSION}-post${POSTPROCESS_VERSION}`;
}

const text = { type: 'string' } as const;

export const INTERMEDIATE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    documentKind: { type: 'string', enum: [...DOCUMENT_KINDS] },
    supplierName: text,
    supplierAddress: text,
    supplierVatId: text,
    documentNumber: text,
    issueDate: text,
    dueDate: text,
    serviceDateFrom: text,
    serviceDateTo: text,
    currency: text,
    netTotal: text,
    taxTotal: text,
    grossTotal: text,
    taxLines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { rate: text, base: text, tax: text, subject: text },
        required: ['rate', 'base', 'tax', 'subject'],
      },
    },
    iban: text,
    paymentReference: text,
    subject: text,
  },
  required: [
    'documentKind',
    'supplierName',
    'supplierAddress',
    'supplierVatId',
    'documentNumber',
    'issueDate',
    'dueDate',
    'serviceDateFrom',
    'serviceDateTo',
    'currency',
    'netTotal',
    'taxTotal',
    'grossTotal',
    'taxLines',
    'iban',
    'paymentReference',
    'subject',
  ],
} as const;

export const IntermediateSchema = z.strictObject({
  documentKind: z.enum(DOCUMENT_KINDS),
  supplierName: z.string(),
  supplierAddress: z.string(),
  supplierVatId: z.string(),
  documentNumber: z.string(),
  issueDate: z.string(),
  dueDate: z.string(),
  serviceDateFrom: z.string(),
  serviceDateTo: z.string(),
  currency: z.string(),
  netTotal: z.string(),
  taxTotal: z.string(),
  grossTotal: z.string(),
  taxLines: z.array(z.strictObject({ rate: z.string(), base: z.string(), tax: z.string(), subject: z.string().optional() })),
  iban: z.string(),
  paymentReference: z.string(),
  subject: z.string().optional(),
});
export type Intermediate = z.infer<typeof IntermediateSchema>;

const SYSTEM_PROMPT_V1 = `You read scanned or digital receipts and invoices (images of the pages) and copy what is printed on them into JSON.

Rules:
- Copy values exactly as printed. Do not calculate, correct, convert or guess anything.
- Use an empty string "" for every field that is not printed on the document.
- supplierName, supplierAddress, supplierVatId: the party that ISSUED the document (the seller, usually in the letterhead or at the top of a till receipt). Never the recipient ("Rechnungsempfaenger", "Bill to", "Kunde").
- supplierVatId: the issuer's VAT number (UID, USt-IdNr., VAT ID), e.g. ATU12345678.
- documentNumber: the invoice, credit note or receipt number ("Rechnung Nr.", "Beleg-Nr.", "Invoice No.").
- issueDate: the document date. dueDate: the payment due date. serviceDateFrom and serviceDateTo: the delivery or service date or period; if there is a single date, put it in both. Write dates as printed.
- currency: the ISO code (EUR, USD, CHF ...) or the printed symbol.
- netTotal, taxTotal, grossTotal: the document totals (excluding VAT, VAT, and the amount to pay including VAT), as printed, with the sign as printed (credit notes often show minus signs).
- taxLines: one entry per tax rate in the tax summary of the document with rate (for example "20 %"), base (net amount for that rate) and tax (VAT amount for that rate), as printed. Use an empty list if the document has no tax summary. Do not invent a line from the item list.
- iban: the issuer's bank account number. paymentReference: the payment reference or purpose of payment.
- documentKind: "invoice", "till_receipt" (a cash register receipt or similar), "credit_note", or "other".
Answer with the JSON object only.`;


const SYSTEM_PROMPT_V2 = `You read scanned or digital receipts and invoices (images of the pages) and copy what is printed on them into JSON.

Rules:
- Copy values exactly as printed. Do not calculate, correct, convert or guess anything.
- Use an empty string "" for every field that is not printed on the document.
- supplierName, supplierAddress, supplierVatId: the party that ISSUED the document (the seller, usually in the letterhead or at the top of a till receipt). Never the recipient ("Rechnungsempfaenger", "Bill to", "Kunde").
- supplierVatId: the issuer's VAT number (UID, USt-IdNr., VAT ID), e.g. ATU12345678.
- documentNumber: the invoice, credit note or receipt number ("Rechnung Nr.", "Beleg-Nr.", "Invoice No.").
- issueDate: the document date. dueDate: the payment due date. serviceDateFrom and serviceDateTo: the delivery or service date or period, only if the document prints a date for that purpose (for example next to "Leistungsdatum", "Lieferdatum", "Service date"); if there is a single date, put it in both. Never copy the issue date into them; if no date is printed for the service, leave both empty. Write dates as printed.
- currency: the ISO code (EUR, USD, CHF ...) or the printed symbol.
- netTotal, taxTotal, grossTotal: the document totals (excluding VAT, VAT, and the amount to pay including VAT), as printed, with the sign as printed (credit notes often show minus signs).
- taxLines: one entry per tax rate in the tax summary of the document with rate (for example "20 %"), base (net amount for that rate) and tax (VAT amount for that rate), as printed. Use an empty list if the document has no tax summary. Do not invent a line from the item list.
- iban: the issuer's bank account number. paymentReference: the payment reference or purpose of payment, an identifier printed for the payment (for example a reference number). Not a sentence, not a payment method ("card payment", "cash"), not a note; empty if there is none.
- documentKind: "invoice", "till_receipt" (a cash register receipt or similar), "credit_note", or "other".
Answer with the JSON object only.`;


const SYSTEM_PROMPT_V3 = `You read scanned or digital receipts and invoices (images of the pages) and copy what is printed on them into JSON.

Rules:
- Copy values exactly as printed. Do not calculate, correct, convert or guess anything.
- Use an empty string "" for every field that is not printed on the document.
- supplierName, supplierAddress, supplierVatId: the party that ISSUED the document (the seller, usually in the letterhead or at the top of a till receipt). Never the recipient ("Rechnungsempfaenger", "Bill to", "Kunde").
- supplierVatId: the issuer's VAT number (UID, USt-IdNr., VAT ID), e.g. ATU12345678.
- documentNumber: the invoice, credit note or receipt number ("Rechnung Nr.", "Beleg-Nr.", "Invoice No.").
- issueDate: the document date. dueDate: the payment due date. serviceDateFrom and serviceDateTo: the delivery or service date or period, only if the document prints a date for that purpose (for example next to "Leistungsdatum", "Lieferdatum", "Service date"); if there is a single date, put it in both. Never copy the issue date into them; if no date is printed for the service, leave both empty. Write dates as printed.
- currency: the ISO code (EUR, USD, CHF ...) or the printed symbol.
- netTotal, taxTotal, grossTotal: the document totals (excluding VAT, VAT, and the amount to pay including VAT), as printed, with the sign as printed (credit notes often show minus signs).
- taxLines: one entry per tax rate in the tax summary of the document with rate (for example "20 %"), base (net amount for that rate) and tax (VAT amount for that rate), as printed. Use an empty list if the document has no tax summary. Do not invent a line from the item list. subject (of a tax line): a few words, copied from the document, for what was bought at that rate, for example "Diesel", "Druckerpapier A4", "Hosting Dezember". Take the item text as printed (no item numbers, no prices, no quantities, at most 80 characters); if several items share the rate, name the one with the largest amount. Use "" if the document does not say what was bought.
- iban: the issuer's bank account number. paymentReference: the payment reference or purpose of payment, an identifier printed for the payment (for example a reference number). Not a sentence, not a payment method ("card payment", "cash"), not a note; empty if there is none.
- subject (top level): what was bought on the document as a whole, in a few words as the document says them, with the same rules; "" if it does not say.
- documentKind: "invoice", "till_receipt" (a cash register receipt or similar), "credit_note", or "other".
Answer with the JSON object only.`;



/** All prompt texts by version. */
export const PROMPTS: Readonly<Record<string, string>> = { '1': SYSTEM_PROMPT_V1, '2': SYSTEM_PROMPT_V2, '3': SYSTEM_PROMPT_V3 };

/** The current prompt. */
export const SYSTEM_PROMPT = SYSTEM_PROMPT_V3;

export function userPrompt(pageCount: number, pages?: { readonly totalPages: number; readonly pageNumbers: readonly number[] }): string {
  // Pages were left out (ADR-0065): say which of how many are shown. A document of up to three pages keeps the text it always had.
  if (pages !== undefined && pages.totalPages > pageCount && pageCount >= 1) {
    const shown = pages.pageNumbers.length === pageCount ? pages.pageNumbers.join(', ') : null;
    return `Extract the fields from this document. It has ${pages.totalPages} pages; ${pageCount === 1 ? 'only page' : 'only pages'} ${shown ?? `${pageCount} of them`} ${pageCount === 1 ? 'is' : 'are'} shown, in order. Totals are usually on the last page, which is shown.`;
  }
  return pageCount === 1
    ? 'Extract the fields from this document page.'
    : `Extract the fields from this document. It has ${pageCount} pages, shown in order. Totals are usually on the last page shown.`;
}
