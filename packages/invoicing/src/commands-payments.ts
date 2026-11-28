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
import { FILING_STORE, LEDGER_STORE, entryOutput, organizationOf, planBooking, type BookingLine } from '@marie/ledger';
import { z } from 'zod';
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

/** What is still open on an invoice: the total less the payments that are not reversed (drafts reserve their share). 0 unless issued or partly paid. */
export function openAmountOf(document: Pick<DocumentDetail, 'status' | 'grossTotal' | 'payments'>): number {
  if (document.status !== 'issued' && document.status !== 'partly_paid') return 0;
  return document.grossTotal - document.payments.filter((payment) => payment.state !== 'reversed').reduce((sum, payment) => sum + payment.amount, 0);
}

export interface RecordPaymentInput {
  readonly id: string;
  readonly paymentDate: string;
  readonly amount: number;
  readonly account: 'bank' | 'cash';
  readonly bankAccountId?: string | undefined;
}

/**
 * The logic of `invoice.record_payment`: checks the invoice, splits the amount over its lines, plans the booking, refuses a
 * submitted VAT period, stores the draft entry and the payment. Shared with commands that record a payment from elsewhere
 * (a bank transaction).
 */
export async function recordInvoicePayment(context: HandlerContext, countries: CountryRegistry, input: RecordPaymentInput) {
  const document = await requireDocument(context, input.id, { forUpdate: true });
  if (document.type !== 'invoice') throw new InvoicingError('wrong_status', 'Payments are recorded on invoices.');
  if (document.status === 'draft') throw new InvoicingError('wrong_status', 'Issue the invoice first; a draft cannot be paid.');
  if (document.status === 'cancelled') throw new InvoicingError('wrong_status', 'The invoice is cancelled.');
  if (document.status === 'reopened') throw new InvoicingError('wrong_status', 'The invoice is reopened: issue it again (invoice.issue) or restore it (invoice.reopen.cancel) first.');
  if (document.status === 'paid') throw new InvoicingError('overpayment', 'The invoice is paid in full.');
  const counted = document.payments.filter((payment) => payment.state !== 'reversed');
  const reserved = counted.reduce((sum, payment) => sum + payment.amount, 0);
  const open = document.grossTotal - reserved;
  if (input.amount > open) {
    throw new InvoicingError('overpayment', `Only ${open} minor units are open on this invoice (the total ${document.grossTotal} less payments recorded: ${reserved}); ${input.amount} is more.`);
  }
  const openLines: Amounts[] = document.lines.map((line) => {
    const taken = counted.flatMap((payment) => payment.allocation.filter((part) => part.position === line.position));
    const net = line.net - taken.reduce((sum, part) => sum + part.net, 0);
    const tax = line.tax - taken.reduce((sum, part) => sum + part.tax, 0);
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
      supplyDate: document.serviceTo,
      paymentRole: input.account,
      currency: organization.baseCurrency,
      description: description === '' ? document.id : description,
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
    paymentDate: input.paymentDate,
    amount: input.amount,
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
        'Post the entry with journal.post: the invoice becomes partly_paid or paid when the entry is posted, and goes back when the draft is discarded or the entry reversed.',
      input: z.object({ id, paymentDate: isoDate, amount: z.int().min(1).describe('Minor units, gross, as received.'), account: z.enum(['bank', 'cash']), bankAccountId: id.optional().describe('Which bank account received the money, when there is more than one; only with account "bank". Without it: the account with the system role bank.') }),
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
}
