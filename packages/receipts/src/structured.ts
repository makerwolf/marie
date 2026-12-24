/**
 * From a structured e-invoice to the values of a receipt (ADR-0029, section 2). A pure function over a plain shape: the package
 * has no parser and no PDF library; the server passes a reader that answers in this shape (`@marie/einvoice` `ReadInvoice` fits it).
 */
import { kindFitsDirection, type NewReceiptLine, type PaymentHints, type ReceiptDirection, type ReceiptKind, type ReceiptPatch } from './repository.js';

export interface StructuredProblem {
  readonly code: string;
  readonly message: string;
}

/** The part of a read e-invoice the receipts package needs. Amounts are integer minor units, rates basis points. */
export interface StructuredInvoice {
  readonly syntax: 'cii' | 'ubl' | 'ebinterface';
  readonly specification: string | null;
  readonly container: 'xml' | 'pdf';
  readonly creditNote: boolean;
  /** The type of the document as the file names it (UNTDID 1001, or the document type of ebInterface); absent in a reader that does not give it. */
  readonly typeCode?: string | null | undefined;
  readonly number: string | null;
  readonly issueDate: string | null;
  readonly currency: string | null;
  readonly seller: { readonly name: string | null; readonly vatId: string | null };
  /** The buyer the file names; absent in a reader that does not give it. */
  readonly buyer?: { readonly name: string | null; readonly vatId: string | null } | undefined;
  readonly deliveryDate: string | null;
  readonly servicePeriod: { readonly from: string; readonly to: string } | null;
  readonly dueDate: string | null;
  readonly payment: { readonly iban: string | null; readonly reference: string | null };
  readonly lines: readonly {
    readonly name: string | null;
    readonly vatCategory: string | null;
    readonly vatRateBp: number | null;
  }[];
  readonly vatBreakdown: readonly {
    readonly category: string | null;
    readonly rateBp: number | null;
    readonly basis: number | null;
    readonly tax: number | null;
  }[];
  readonly totals: {
    readonly net: number | null;
    readonly tax: number | null;
    readonly gross: number | null;
    readonly payable: number | null;
  };
  readonly problems: readonly StructuredProblem[];
}

export interface StructuredProposal {
  readonly patch: ReceiptPatch;
  readonly lines: readonly NewReceiptLine[];
  readonly kind: ReceiptKind;
  /** Problems this step adds to those of the reader (`lines_not_taken`). */
  readonly extraProblems: readonly StructuredProblem[];
}

/** The code of the problem (and of the check) when the file names another buyer VAT id than the organization has. */
export const BUYER_NOT_ORGANIZATION = 'buyer_not_organization';

const normaliseVatId = (value: string): string => value.replace(/\s+/gu, '').toUpperCase();

/**
 * Whether the file names a buyer VAT id that differs from the organization's own (compared without spaces, upper case). With a
 * VAT id missing on either side nothing is compared: a name is no basis for a guess.
 */
export function buyerIsNotOrganization(invoice: StructuredInvoice, ownVatId: string | null): boolean {
  const buyer = invoice.buyer?.vatId;
  if (buyer === undefined || buyer === null || ownVatId === null) return false;
  const theirs = normaliseVatId(buyer);
  const ours = normaliseVatId(ownVatId);
  return theirs !== '' && ours !== '' && theirs !== ours;
}

const DESCRIPTION_MAX = 300;

const cut = (value: string | null, max: number): string | undefined => {
  if (value === null) return undefined;
  const text = value.trim();
  return text === '' ? undefined : text.slice(0, max);
};

const turn = (value: number, sign: 1 | -1): number => (value === 0 ? 0 : value * sign);

/** Self-billed invoice and self-billed credit note (UNTDID 1001), and the document type of ebInterface. */
const SELF_BILLED_TYPES: ReadonlySet<string> = new Set(['389', '261', 'SelfBilling']);

/**
 * The values of a structured e-invoice as a proposal. The direction of the receipt never changes by it (ADR-0045): a kind the direction does
 * not offer becomes `other`. A credit note on an income receipt, and a file that calls itself self-billed, is the kind `self_billing` (section 4).
 */
export function proposeFromStructured(invoice: StructuredInvoice, defaultKind: ReceiptKind, direction: ReceiptDirection = 'expense'): StructuredProposal {
  const { totals, vatBreakdown } = invoice;
  const negative = !invoice.creditNote && totals.gross !== null && totals.gross < 0 && !vatBreakdown.some((row) => row.basis !== null && row.basis > 0);
  const read: ReceiptKind = invoice.creditNote || negative ? 'credit_note' : defaultKind;
  const selfBilled = direction === 'income' && (invoice.creditNote || SELF_BILLED_TYPES.has(invoice.typeCode ?? ''));
  const kind: ReceiptKind = selfBilled ? 'self_billing' : kindFitsDirection(direction, read) ? read : 'other';
  const sign: 1 | -1 = negative ? -1 : 1;
  const amount = (value: number | null): { readonly value: number } | undefined => (value === null ? undefined : { value: turn(value, sign) });

  const iban = cut(invoice.payment.iban, 34);
  const reference = cut(invoice.payment.reference, 140);
  const hints: PaymentHints = {
    ...(iban !== undefined && { iban }),
    ...(reference !== undefined && { reference }),
    ...(totals.payable === 0 && totals.gross !== null && totals.gross !== 0 && { alreadyPaid: true }),
  };
  const from = invoice.servicePeriod?.from ?? invoice.deliveryDate ?? undefined;
  const to = invoice.servicePeriod?.to ?? invoice.deliveryDate ?? undefined;
  const currency = invoice.currency !== null && /^[A-Z]{3}$/.test(invoice.currency) ? invoice.currency : undefined;
  const supplierName = cut(invoice.seller.name, 300);
  const supplierVatId = cut(invoice.seller.vatId, 50);
  const documentNumber = cut(invoice.number, 100);
  const net = amount(totals.net);
  const tax = amount(totals.tax);
  const gross = amount(totals.gross);
  const patch: ReceiptPatch = {
    kind,
    ...(supplierName !== undefined && { supplierName }),
    ...(supplierVatId !== undefined && { supplierVatId }),
    ...(documentNumber !== undefined && { documentNumber }),
    ...(invoice.issueDate !== null && { issueDate: invoice.issueDate }),
    ...(from !== undefined && to !== undefined && { serviceDateFrom: from, serviceDateTo: to }),
    ...(invoice.dueDate !== null && { dueDate: invoice.dueDate }),
    ...(currency !== undefined && { currency }),
    ...(net !== undefined && { netTotal: net.value }),
    ...(tax !== undefined && { taxTotal: tax.value }),
    ...(gross !== undefined && { grossTotal: gross.value }),
    ...(Object.keys(hints).length > 0 && { paymentHints: hints }),
  };

  const complete = vatBreakdown.length > 0 && vatBreakdown.every((row) => row.basis !== null && row.tax !== null);
  const agrees = !invoice.problems.some((problem) => problem.code === 'breakdown_differs_from_totals');
  if (!complete || !agrees) {
    return {
      patch,
      lines: [],
      kind,
      extraProblems: [{ code: 'lines_not_taken', message: 'The VAT breakdown is missing or does not agree with the totals; no lines were taken.' }],
    };
  }

  const fallback = documentNumber ?? invoice.syntax;
  const lines: NewReceiptLine[] = [];
  for (const row of vatBreakdown) {
    if (row.basis === null || row.tax === null || row.basis === 0) continue;
    // A syntax that carries no category on its items (null) matches on the rate alone.
    const names = invoice.lines
      .filter((line) => line.vatRateBp === row.rateBp && (line.vatCategory === null || row.category === null || line.vatCategory === row.category))
      .map((line) => cut(line.name, DESCRIPTION_MAX))
      .filter((name): name is string => name !== undefined);
    lines.push({
      description: names.length > 0 ? names.join(', ').slice(0, DESCRIPTION_MAX) : fallback,
      accountId: null,
      taxCodeKey: null,
      net: turn(row.basis, sign),
      tax: turn(row.tax, sign),
      asset: null,
    });
  }
  return { patch, lines, kind, extraProblems: [] };
}

const sameAmounts = (row: { readonly basis: number; readonly tax: number }, line: { readonly net: number; readonly tax: number }): boolean =>
  // a negative document is turned at capture, so the amounts match with both signs turned too
  (row.basis === line.net && row.tax === line.tax) || (-row.basis === line.net && -row.tax === line.tax);

/**
 * The VAT category (UNCL 5305, upper case) that a stored e-invoice names for a line of the receipt made from it: the category of the rows of
 * the VAT breakdown whose basis and tax are the line's net and tax. Null when no row matches, or the matching rows name different categories
 * or none. `invoiceResult` is the stored result of the extraction run, JSON from the database: anything of another shape gives null.
 */
export function vatCategoryOfLine(invoiceResult: unknown, line: { readonly net: number; readonly tax: number }): string | null {
  const breakdown = (invoiceResult as { vatBreakdown?: unknown } | null | undefined)?.vatBreakdown;
  if (!Array.isArray(breakdown)) return null;
  const found = new Set<string | null>();
  for (const row of breakdown as unknown[]) {
    const { category, basis, tax } = (row ?? {}) as { category?: unknown; basis?: unknown; tax?: unknown };
    if (typeof basis !== 'number' || typeof tax !== 'number' || !sameAmounts({ basis, tax }, line)) continue;
    const code = typeof category === 'string' ? category.trim().toUpperCase() : '';
    found.add(code === '' ? null : code);
  }
  const [only] = [...found];
  return found.size === 1 ? (only ?? null) : null;
}
