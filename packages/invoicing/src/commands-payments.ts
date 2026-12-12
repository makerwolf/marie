/**
 * Recording a payment on an issued invoice. Under cash-basis accounting the income and the VAT arise when the money
 * arrives, so this is the only way an invoice reaches the books:
 *
 *   invoice.record_payment  -> a DRAFT journal entry (posting policy `income_received`, source `document`, lines carry the
 *                              document id), and a payment row that remembers which part of which line it covers
 *   journal.post            -> the payment counts: the database moves the invoice to partly_paid / paid
 *   journal.draft.discard / journal.reverse -> the payment no longer counts; the status goes back
 *
 * A partial payment takes its share of every line in proportion to what is still open of it, with a deterministic
 * remainder (`takePayment`, shared with the sevdesk import), so the payments of an invoice add up to its lines exactly.
 */
import { defineCommand, takePayment, type Amounts, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FILING_STORE, LEDGER_STORE, entryOutput, organizationOf, planBooking, type BookingLine, type BookingPlan } from '@marie/ledger';
import { z } from 'zod';
import { leftByRate, lineDeductions, receivedBelow, receivedByRate } from './deductions.js';
import { requireDocument, toDocumentOutput } from './engine.js';
import { InvoicingError } from './errors.js';
import { DOCUMENT_STORE, type DocumentDetail, type PaymentAllocationLine } from './repository.js';
import { documentOutput, id, isoDate, paymentOutput } from './schemas.js';

/** Refuses a payment whose tax point lies in a VAT period that was submitted, in words a person can act on. */
export async function assertPaymentPeriodOpen(context: HandlerContext, countries: CountryRegistry, taxPoints: readonly string[]): Promise<void> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const filings = context.tx.get(FILING_STORE);
  for (const date of new Set(taxPoints)) {
    const form = module.forms.versions(date).find((version) => version.purpose === 'periodic_vat_return');
    if (form === undefined) continue;
    const hit = (await filings.overlapping(form.formKey, date, date)).find((filing) => filing.status === 'submitted');
    if (hit !== undefined && hit.origin === 'external') {
      throw new InvoicingError(
        'period_filed',
        `The VAT tax point of this payment is ${date}, which lies in the period ${hit.periodStart} to ${hit.periodEnd}. That return was filed in another system` +
          `${hit.submittedOn === null ? '' : ` on ${hit.submittedOn}`}, and nothing can be booked into that period unless the record of it is withdrawn (vat_return.withdraw_external) ` +
          'or the payment is recorded with the date it actually reached you, if that is later.',
      );
    }
    if (hit !== undefined) {
      throw new InvoicingError(
        'period_filed',
        `The VAT tax point of this payment is ${date}, which lies in the period ${hit.periodStart} to ${hit.periodEnd}. That return was already submitted` +
          `${hit.submittedOn === null ? '' : ` on ${hit.submittedOn}`}, and nothing can be booked into a submitted period. Start a correction of that return (vat_return.start_correction), ` +
          'or record the payment with the date it actually reached you if that is later.',
      );
    }
  }
}

/** The rows that count against what is open: posted ones (refunds included) and draft payments, which reserve their share. A draft refund makes no room. */
const countsAsPaid = (payment: Pick<DocumentDetail['payments'][number], 'state' | 'amount'>): boolean => payment.state === 'posted' || (payment.state === 'draft' && payment.amount > 0);

/** The rows a refund can take back: posted ones, less the draft refunds that reserve their share. A draft payment is not paid yet. */
const countsAsRefundable = (payment: Pick<DocumentDetail['payments'][number], 'state' | 'amount'>): boolean => payment.state === 'posted' || (payment.state === 'draft' && payment.amount < 0);

/**
 * What is still open on an invoice: the total less what a final invoice has taken off (ADR-0023) less what is paid net of refunds (draft payments reserve their
 * share). 0 unless issued or partly paid.
 */
export function openAmountOf(document: Pick<DocumentDetail, 'status' | 'grossTotal' | 'payments' | 'deductions'>): number {
  if (document.status !== 'issued' && document.status !== 'partly_paid') return 0;
  const deducted = document.deductions.reduce((sum, row) => sum + row.net + row.tax, 0);
  return document.grossTotal - deducted - document.payments.filter(countsAsPaid).reduce((sum, payment) => sum + payment.amount, 0);
}

function refuseSettled(document: Pick<DocumentDetail, 'status' | 'settledBy'>): void {
  if (document.status === 'settled') {
    throw new InvoicingError(
      'settled_by_final_invoice',
      `This advance invoice is settled by a final invoice${document.settledBy?.number == null ? '' : ` (${document.settledBy.number})`}: nothing is paid or paid back on it any more. Correct the final invoice first (cancel it, or reopen it and change its list).`,
    );
  }
}

export interface RecordPaymentInput {
  readonly id: string;
  readonly paymentDate: string;
  readonly amount: number;
  readonly account: 'bank' | 'cash';
  readonly bankAccountId?: string | undefined;
  /**
   * The payment date alone selects the tax codes (the module's rate date without a supply date); the end of the service period is not used for it.
   * Only for an invoice of origin `import` (issued in another system, its supply before what the country module knows): any other invoice is refused.
   */
  readonly rateByPaymentDate?: boolean | undefined;
}

/** A payment worked out but not stored: what `invoice.record_payment` would make of its input. */
export interface InvoicePaymentPlan {
  readonly document: DocumentDetail;
  readonly input: RecordPaymentInput;
  readonly plan: BookingPlan;
  readonly allocation: PaymentAllocationLine[];
}

/**
 * The first half of `invoice.record_payment`: checks the invoice, splits the amount over its lines and plans the booking (posting policy,
 * nothing stored, no check of the VAT period). Commands that book a payment for a reason of their own (a settlement on a bank transaction)
 * look at the plan before they store it.
 */
export async function planInvoicePayment(context: HandlerContext, countries: CountryRegistry, input: RecordPaymentInput, options: { readonly forUpdate?: boolean } = {}): Promise<InvoicePaymentPlan> {
  // A preview reads only: it must not hold the invoice against a payment recorded meanwhile.
  const document = await requireDocument(context, input.id, { forUpdate: options.forUpdate ?? true });
  if (document.type !== 'invoice') throw new InvoicingError('wrong_status', 'Payments are recorded on invoices.');
  if (document.status === 'draft') throw new InvoicingError('wrong_status', 'Issue the invoice first; a draft cannot be paid.');
  if (input.rateByPaymentDate === true && document.origin !== 'import') {
    throw new InvoicingError('invalid_input', 'rateByPaymentDate is for an invoice that was imported from another system; the rate of any other invoice follows the end of its service period.');
  }
  refuseSettled(document);
  if (document.status === 'cancelled') throw new InvoicingError('wrong_status', 'The invoice is cancelled.');
  if (document.status === 'reopened') throw new InvoicingError('wrong_status', 'The invoice is reopened: issue it again (invoice.issue) or restore it (invoice.reopen.cancel) first.');
  if (document.status === 'paid') throw new InvoicingError('overpayment', 'The invoice is paid in full.');
  const counted = document.payments.filter(countsAsPaid);
  const reserved = counted.reduce((sum, payment) => sum + payment.amount, 0);
  const deducted = document.deductions.reduce((sum, row) => sum + row.net + row.tax, 0);
  const open = document.grossTotal - deducted - reserved;
  if (input.amount > open) {
    throw new InvoicingError('overpayment', `Only ${open} minor units are open on this invoice (the total ${document.grossTotal}${deducted === 0 ? '' : ` less deductions: ${deducted}`} less payments recorded: ${reserved}); ${input.amount} is more.`);
  }
  // What a payment takes is what is left of each line: the deductions of a final invoice took their share of the lines when it was issued, so income and tax
  // of the supply are booked once across the advance payments and the payments of the final invoice.
  const deductedLines = lineDeductions(document.deductions);
  const openLines: Amounts[] = document.lines.map((line) => {
    const taken = counted.flatMap((payment) => payment.allocation.filter((part) => part.position === line.position));
    const deduction = deductedLines.get(line.position) ?? { net: 0, tax: 0 };
    const net = line.net - deduction.net - taken.reduce((sum, part) => sum + part.net, 0);
    const tax = line.tax - deduction.tax - taken.reduce((sum, part) => sum + part.tax, 0);
    return { net, tax, gross: net + tax };
  });
  const parts = takePayment(openLines, input.amount);
  if (parts === null) throw new InvoicingError('invalid_payment', 'The payment cannot be split over the lines of the invoice.');

  const allocation: PaymentAllocationLine[] = [];
  const grouped = new Map<string, BookingLine>();
  document.lines.forEach((line, index) => {
    const part = parts[index] as Amounts;
    if (part.gross === 0) return;
    allocation.push({ position: line.position, net: part.net, tax: part.tax, gross: part.gross });
    const key = `${line.accountId}|${line.taxCodeKey}`;
    const existing = grouped.get(key);
    grouped.set(key, { accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: (existing?.net ?? 0) + part.net, tax: (existing?.tax ?? 0) + part.tax });
  });

  const organization = await organizationOf(context);
  const description = `${document.number ?? ''} ${document.contactSnapshot?.name ?? ''}`.trim().slice(0, 500);
  const plan = await planBooking(
    context,
    countries,
    {
      kind: 'income_received',
      paymentDate: input.paymentDate,
      supplyDate: input.rateByPaymentDate === true ? undefined : document.serviceTo,
      paymentRole: input.account,
      currency: organization.baseCurrency,
      description: description === '' ? document.id : description,
      lines: [...grouped.values()],
    },
    input.bankAccountId,
  );
  return { document, input, plan, allocation };
}

/** The tax points of a plan: the dates its VAT period is checked for. */
export const taxPointsOf = (lines: ReadonlyArray<{ readonly tax?: { readonly pointDate?: string | undefined } | undefined }>): string[] =>
  lines.flatMap((line) => (line.tax?.pointDate === undefined ? [] : [line.tax.pointDate]));

/** The second half: stores the payment row of a planned payment, pointing at the draft entry that holds its lines (the lines carry the document id). */
export async function storeInvoicePayment(context: HandlerContext, planned: InvoicePaymentPlan, entryId: string) {
  const { document, input, plan, allocation } = planned;
  const payment = await context.tx.get(DOCUMENT_STORE).addPayment({
    documentId: document.id,
    journalEntryId: entryId,
    paymentDate: input.paymentDate,
    amount: input.amount,
    role: input.account,
    bankAccountId: input.bankAccountId ?? null,
    allocation,
  });
  return {
    document: await toDocumentOutput(context, await requireDocument(context, document.id)),
    payment: paymentOutput.parse(payment),
    warnings: plan.warnings.map(({ code, lineIndex, message }) => ({ code, lineIndex, message })),
  };
}

/**
 * The logic of `invoice.record_payment`: plans the payment, refuses a submitted VAT period, stores the draft entry and the payment. Shared with
 * commands that record a payment from elsewhere (a bank transaction).
 */
export async function recordInvoicePayment(context: HandlerContext, countries: CountryRegistry, input: RecordPaymentInput) {
  const planned = await planInvoicePayment(context, countries, input);
  const { document, plan } = planned;
  await assertPaymentPeriodOpen(context, countries, taxPointsOf(plan.result.lines));
  const entry = await context.tx.get(LEDGER_STORE).createDraft({
    entryDate: plan.result.entryDate,
    description: plan.result.description,
    sourceType: 'document',
    sourceId: document.id,
    lines: plan.result.lines.map((line) => ({ ...line, documentId: document.id })),
  });
  const stored = await storeInvoicePayment(context, planned, entry.id);
  return { ...stored, entry: entryOutput.parse(entry) };
}

export interface RecordRefundInput {
  readonly id: string;
  readonly refundDate: string;
  readonly amount: number;
  readonly account: 'bank' | 'cash';
  readonly bankAccountId?: string | undefined;
  readonly rateByPaymentDate?: boolean | undefined;
}

/**
 * The logic of `invoice.record_refund` (ADR-0021, section 4): money paid back to the customer of a paid or partly paid
 * invoice. The amount is split over the lines in proportion to what they were paid (as a payment does), and booked as a
 * DRAFT entry with negative income lines whose payment date, and so tax point, is the refund date: a change of the
 * consideration belongs to the period of the change (ADR-0021). The payment row carries a negative amount and allocation.
 */
export async function recordInvoiceRefund(context: HandlerContext, countries: CountryRegistry, input: RecordRefundInput) {
  const document = await requireDocument(context, input.id, { forUpdate: true });
  if (document.type !== 'invoice') throw new InvoicingError('wrong_status', 'Refunds are recorded on invoices.');
  if (input.rateByPaymentDate === true && document.origin !== 'import') {
    throw new InvoicingError('invalid_input', 'rateByPaymentDate is for an invoice that was imported from another system; the rate of any other invoice follows the end of its service period.');
  }
  refuseSettled(document);
  if (document.status !== 'paid' && document.status !== 'partly_paid') {
    throw new InvoicingError('wrong_status', `A refund is recorded on a paid or partly paid invoice; this one is ${document.status}.`);
  }
  const counted = document.payments.filter(countsAsRefundable);
  const refundable = counted.reduce((sum, payment) => sum + payment.amount, 0);
  if (input.amount > refundable) {
    throw new InvoicingError('overrefund', `Only ${refundable} minor units can be paid back on this invoice (paid and posted, less refunds recorded); ${input.amount} is more.`);
  }
  const paidLines: Amounts[] = document.lines.map((line) => {
    const taken = counted.flatMap((payment) => payment.allocation.filter((part) => part.position === line.position));
    const net = taken.reduce((sum, part) => sum + part.net, 0);
    const tax = taken.reduce((sum, part) => sum + part.tax, 0);
    return { net, tax, gross: net + tax };
  });
  const parts = takePayment(paidLines, input.amount);
  if (parts === null) throw new InvoicingError('invalid_payment', 'The refund cannot be split over the lines of the invoice.');

  const allocation: PaymentAllocationLine[] = [];
  const grouped = new Map<string, BookingLine>();
  document.lines.forEach((line, index) => {
    const part = parts[index] as Amounts;
    if (part.gross === 0) return;
    allocation.push({ position: line.position, net: -part.net, tax: -part.tax, gross: -part.gross });
    const key = `${line.accountId}|${line.taxCodeKey}`;
    const existing = grouped.get(key);
    grouped.set(key, { accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: (existing?.net ?? 0) - part.net, tax: (existing?.tax ?? 0) - part.tax });
  });

  if (document.kind === 'advance' && document.deductedBy.length > 0) {
    // while issued invoices deduct from it, a refund takes back only what is left of what was received (ADR-0047, section 6): the received amount may not fall below the deducted one at any tax code and rate
    const before = receivedByRate(document.lines, counted.map((payment) => ({ state: 'posted' as const, allocation: payment.allocation })));
    const after = receivedByRate(document.lines, [...counted.map((payment) => ({ state: 'posted' as const, allocation: payment.allocation })), { state: 'posted' as const, allocation }]);
    if (receivedBelow(after, document.deductedBy)) {
      const room = leftByRate(before, document.deductedBy).reduce((sum, row) => sum + row.net + row.tax, 0);
      throw new InvoicingError(
        'advance_credit_held',
        `Invoices deduct from this advance invoice (${[...new Set(document.deductedBy.map((row) => row.number ?? row.documentId))].join(', ')}): only what is left of it can be paid back (${room} minor units in total, and each tax rate on its own). Correct those invoices first.`,
      );
    }
  }

  const organization = await organizationOf(context);
  const description = `${document.number ?? ''} ${document.contactSnapshot?.name ?? ''}`.trim().slice(0, 480);
  const plan = await planBooking(
    context,
    countries,
    {
      kind: 'income_received',
      paymentDate: input.refundDate,
      supplyDate: input.rateByPaymentDate === true ? undefined : document.serviceTo,
      paymentRole: input.account,
      currency: organization.baseCurrency,
      description: `Refund ${description === '' ? document.id : description}`,
      lines: [...grouped.values()],
    },
    input.bankAccountId,
  );
  await assertPaymentPeriodOpen(context, countries, plan.result.lines.flatMap((line) => (line.tax?.pointDate === undefined ? [] : [line.tax.pointDate])));

  const entry = await context.tx.get(LEDGER_STORE).createDraft({
    entryDate: plan.result.entryDate,
    description: plan.result.description,
    sourceType: 'document',
    sourceId: document.id,
    lines: plan.result.lines.map((line) => ({ ...line, documentId: document.id })),
  });
  const payment = await context.tx.get(DOCUMENT_STORE).addPayment({
    documentId: document.id,
    journalEntryId: entry.id,
    paymentDate: input.refundDate,
    amount: -input.amount,
    role: input.account,
    bankAccountId: input.bankAccountId ?? null,
    allocation,
  });
  return {
    document: await toDocumentOutput(context, await requireDocument(context, document.id)),
    payment: paymentOutput.parse(payment),
    entry: entryOutput.parse(entry),
    warnings: plan.warnings.map(({ code, lineIndex, message }) => ({ code, lineIndex, message })),
  };
}

export function registerPaymentCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'invoice.record_payment',
      description:
        'Record a payment received for an issued invoice (cash-basis accounting): creates a DRAFT journal entry through the posting policy income_received (income on the lines\' accounts, VAT owed where ' +
        'the tax code charges it, the money on the bank or cash account, or on the bank account named by bankAccountId), with the invoice linked on every line. The tax point is set by the country module; the service period end is the supply date. ' +
        'A partial payment takes its proportional share of every line; the shares of all payments add up to the invoice exactly. More than is open is refused. ' +
        'Post the entry with journal.post: the invoice becomes partly_paid or paid when the entry is posted, and goes back when the draft is discarded or the entry reversed. ' +
        'On a final invoice (ADR-0023) what is open is the total less its deductions less its own payments, and a payment takes what is left of each line, so that income and tax are booked once across the advance payments and the final payments. ' +
        'An advance invoice that a final invoice settled takes no payment (settled_by_final_invoice).',
      input: z.object({ id, paymentDate: isoDate, amount: z.int().min(1).describe('Minor units, gross, as received.'), account: z.enum(['bank', 'cash']), bankAccountId: id.optional().describe('Which bank account received the money, when there is more than one; only with account "bank". Without it: the account with the system role bank.'), rateByPaymentDate: z.literal(true).optional().describe('Select the tax codes by the payment date alone (no supply date): for an invoice imported from another system whose own date lies before what the country module knows. Refused for any other invoice.') }),
      output: z.object({
        document: documentOutput,
        payment: paymentOutput,
        entry: entryOutput,
        warnings: z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() })),
      }),
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: (input, context) => recordInvoicePayment(context, countries, input),
    }),
  );

  registry.register(
    defineCommand({
      name: 'invoice.record_refund',
      description:
        'Record money paid back to the customer of a paid or partly paid invoice (ADR-0021): creates a DRAFT journal entry through the posting policy income_received with NEGATIVE income and VAT lines ' +
        '(each line takes its share in proportion to what was paid of it) and the money leaving the bank or cash account. The tax point is the refund date: a change of the consideration belongs to the VAT period of the refund ' +
        '(ADR-0021), so it is allowed even when the period of the original payment was submitted; a refund date in a submitted period is refused. The payment row carries a negative amount. ' +
        'Post the entry with journal.post: the invoice goes back to partly_paid or issued; an invoice whose payments net to zero can be cancelled. A payment recorded by mistake is reversed (journal.reverse), not refunded. ' +
        'More than what is paid net of refunds is refused.',
      input: z.object({
        id,
        refundDate: isoDate,
        amount: z.int().min(1).describe('Minor units, gross, as paid back (a positive number).'),
        account: z.enum(['bank', 'cash']),
        bankAccountId: id.optional().describe('Which bank account paid the money back, when there is more than one; only with account "bank". Without it: the account with the system role bank.'),
        rateByPaymentDate: z.boolean().optional().describe('For imported invoices only: take the tax rate on the refund date instead of the service date, when the country rules no longer know the service year.'),
      }),
      output: z.object({
        document: documentOutput,
        payment: paymentOutput,
        entry: entryOutput,
        warnings: z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() })),
      }),
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: (input, context) => recordInvoiceRefund(context, countries, input),
    }),
  );
}
