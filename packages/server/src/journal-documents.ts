/**
 * `journal.documents`: what one journal entry is made of, document by document, as one read command (a settlement, ADR-0025, has several
 * documents and movements without a document in one entry). It lives in the composition root because the answer comes from areas that do not
 * know each other (ledger, invoices, receipts, bank). Read-only.
 *
 * The rules:
 * - A document of the entry is an invoice or a receipt that one of its lines carries (`documentId`, `receiptId`), or that is the source of the
 *   entry (source type `document` or `receipt`); an invoice is listed with its payments on this entry, a receipt when it points at this entry.
 * - A movement is a line that carries no document and lies on no bank ledger account of a bank transaction linked to the entry, added up
 *   per account (so the fee, its expense line and its tax lines of a settlement are movements; the bank line never is).
 * - `settlement` is true when the entry has more than one document, or one document and at least one movement: more than one thing was
 *   explained by it. A plain payment, a booked receipt, a plain booking (no document) and a transfer are not settlements.
 */
import { BANK_STATEMENT_STORE } from '@marie/bank';
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { ARCHIVED_INVOICE_STORE, CONTACT_STORE, DOCUMENT_STORE } from '@marie/invoicing';
import { BANK_ACCOUNT_STORE, LEDGER_STORE, LedgerError } from '@marie/ledger';
import { RECEIPT_STORE } from '@marie/receipts';
import { z } from 'zod';

const id = z.uuid();
const minor = z.int();

const documentsOutput = z.object({
  entryId: id,
  /** More than one document, or one document and a movement without a document (see the command description). */
  settlement: z.boolean(),
  /** The invoices with a payment or refund on this entry; null without invoices:read. */
  invoices: z
    .array(z.object({ id, number: z.string().nullable(), contactName: z.string().nullable(), kind: z.enum(['payment', 'refund']), amount: minor }))
    .nullable(),
  /** The invoices of the invoice archive (ADR-0067) this entry is a payment of; null without invoices:read. `invoices` does not name them. */
  archivedInvoices: z.array(z.object({ id, number: z.string().nullable(), customerName: z.string().nullable(), grossTotal: minor.nullable(), currency: z.string().nullable() })).nullable(),
  /** The receipts that point at this entry; null without receipts:read. */
  receipts: z.array(z.object({ id, documentNumber: z.string().nullable(), supplierName: z.string().nullable(), grossTotal: minor.nullable(), direction: z.enum(['expense', 'income']) })).nullable(),
  /** The bank transactions linked to the entry; null without bank:read. `linkedAmount` is what the link covers (signed like the transaction). */
  bankTransactions: z.array(z.object({ id, bankAccountId: id, bookingDate: z.iso.date(), amount: minor, currency: z.string(), linkedAmount: minor })).nullable(),
  /** What the entry moves without a document, per account (signed: debit positive), apart from the bank accounts of its linked transactions. */
  movements: z.array(z.object({ accountId: id, amount: minor })),
});

async function documentsOf(entryId: string, context: HandlerContext): Promise<z.input<typeof documentsOutput>> {
  const scopes = context.actor.scopes;
  const entry = await context.tx.get(LEDGER_STORE).getEntry(entryId);
  if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${entryId}.`);

  const documentIds = new Set<string>();
  const receiptIds = new Set<string>();
  if (entry.sourceType === 'document' && entry.sourceId !== undefined) documentIds.add(entry.sourceId);
  if (entry.sourceType === 'receipt' && entry.sourceId !== undefined) receiptIds.add(entry.sourceId);
  for (const line of entry.lines) {
    if (line.documentId !== undefined) documentIds.add(line.documentId);
    if (line.receiptId !== undefined) receiptIds.add(line.receiptId);
  }

  const invoices: NonNullable<z.input<typeof documentsOutput>['invoices']> = [];
  for (const documentId of documentIds) {
    const document = await context.tx.get(DOCUMENT_STORE).get(documentId);
    if (document === undefined) continue;
    const payments = document.payments.filter((payment) => payment.journalEntryId === entry.id);
    if (payments.length === 0) continue;
    const contactName = document.contactSnapshot?.name ?? (document.contactId === null ? undefined : (await context.tx.get(CONTACT_STORE).get(document.contactId))?.name) ?? document.buyerAddress?.split('\n')[0] ?? null;
    // one row per document: the payments of this entry added up (a document appears once in an entry; its payment is one row)
    const total = payments.reduce((sum, payment) => sum + payment.amount, 0);
    invoices.push({ id: documentId, number: document.number, contactName, kind: total < 0 ? 'refund' : 'payment', amount: Math.abs(total) });
  }

  const archivedInvoices = (await context.tx.get(ARCHIVED_INVOICE_STORE).byEntry(entry.id)).map((row) => ({ id: row.id, number: row.number, customerName: row.contactName ?? row.customerName, grossTotal: row.grossTotal, currency: row.currency }));

  const receipts: NonNullable<z.input<typeof documentsOutput>['receipts']> = [];
  for (const receiptId of receiptIds) {
    const receipt = await context.tx.get(RECEIPT_STORE).get(receiptId);
    if (receipt === undefined || receipt.journalEntryId !== entry.id) continue;
    receipts.push({ id: receipt.id, documentNumber: receipt.documentNumber, supplierName: receipt.supplierName, grossTotal: receipt.grossTotal, direction: receipt.direction });
  }

  // The transactions are read whatever the scopes are: the bank accounts they name decide which lines are movements; they are shown only with bank:read.
  const links = await context.tx.get(BANK_STATEMENT_STORE).transactionsLinkedToEntry(entry.id);
  const bankLedgerAccounts = new Set<string>();
  for (const bankAccountId of new Set(links.map((link) => link.transaction.bankAccountId))) {
    const account = await context.tx.get(BANK_ACCOUNT_STORE).get(bankAccountId);
    if (account !== undefined) bankLedgerAccounts.add(account.ledgerAccountId);
  }

  const perAccount = new Map<string, number>();
  for (const line of entry.lines) {
    if (line.documentId !== undefined || line.receiptId !== undefined || bankLedgerAccounts.has(line.accountId)) continue;
    perAccount.set(line.accountId, (perAccount.get(line.accountId) ?? 0) + line.amount);
  }
  const movements = [...perAccount].map(([accountId, amount]) => ({ accountId, amount }));

  const count = invoices.length + receipts.length;
  return {
    entryId: entry.id,
    settlement: count > 1 || (count === 1 && movements.length > 0),
    invoices: scopes.has('invoices:read') ? invoices : null,
    archivedInvoices: scopes.has('invoices:read') ? archivedInvoices : null,
    receipts: scopes.has('receipts:read') ? receipts : null,
    bankTransactions: scopes.has('bank:read')
      ? links.map((link) => ({ id: link.transaction.id, bankAccountId: link.transaction.bankAccountId, bookingDate: link.transaction.bookingDate, amount: link.transaction.amount, currency: link.transaction.currency, linkedAmount: link.amount }))
      : null,
    movements,
  };
}

export function registerJournalDocumentsCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'journal.documents',
      description:
        'What one journal entry is made of, document by document: the invoices it pays or refunds, the receipts it books, the bank transactions linked to it and the movements without a document. Changes nothing. ' +
        'A document of the entry is an invoice or receipt that one of its lines carries; invoices lists those with a payment or refund on this entry ({id, number, contactName, kind: payment | refund, amount (positive minor units)}), ' +
        'receipts those that point at this entry ({id, documentNumber, supplierName, grossTotal, direction: expense | income}), bankTransactions the linked ones as journal.reverse_preview shows them ({id, bankAccountId, bookingDate, amount, currency, linkedAmount}). ' +
        'movements: the lines that carry no document and are not on the bank account of a linked transaction, added up per account ({accountId, amount}, signed, debit positive): the fee, its expense account and tax lines of a settlement (bank_transaction.settle, ADR-0025). ' +
        'settlement is true when the entry has more than one document, or one document and at least one movement; a plain payment, a booked receipt, a plain booking and a transfer are not. ' +
        'archivedInvoices: the invoices of the invoice archive (imported closed years) this entry is a payment of ({id, number, customerName, grossTotal, currency}). ' +
        'invoices, archivedInvoices, receipts and bankTransactions are null when the caller lacks invoices:read, receipts:read or bank:read; settlement and movements do not depend on those scopes.',
      input: z.object({ id }),
      output: documentsOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ id: entryId }, context) => documentsOutput.parse(await documentsOf(entryId, context)),
    }),
  );
}
