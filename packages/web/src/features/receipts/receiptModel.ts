import type { ListFilterOptions } from '../filters/listFilters';
import type { CommandOutput } from '../../api/client';

export type ReceiptListItem = CommandOutput<'receipt.list'>['receipts'][number];
export type ReceiptDetail = CommandOutput<'receipt.get'>;
export type ReceiptStatus = ReceiptDetail['status'];

/** The statuses of the inbox tabs, in the order of the work: what arrived, what needs a look, what can be booked, what is done, what was refused. Imported receipts are not part of the inbox. */
export const INBOX_STATUSES = ['inbox', 'needs_review', 'ready', 'booked', 'rejected'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export function isInboxStatus(value: unknown): value is InboxStatus {
  return typeof value === 'string' && (INBOX_STATUSES as readonly string[]).includes(value);
}

export type ReceiptDirection = ReceiptDetail['direction'];

/** The filter of the list by direction: everything, or one direction (kept in the address as `direction`). */
export type DirectionFilter = 'all' | ReceiptDirection;
export const DIRECTION_FILTERS: readonly DirectionFilter[] = ['all', 'expense', 'income'];

export function isDirectionFilter(value: unknown): value is DirectionFilter {
  return typeof value === 'string' && (DIRECTION_FILTERS as readonly string[]).includes(value);
}

/** What the receipt list's filters know (ADR-0053): the document date, both second dates, expense or income, amount, and the records that dropped out. */
export const RECEIPT_FILTER_OPTIONS: ListFilterOptions = { dateFields: ['payment', 'supply'], directions: ['expense', 'income'], amount: true, missing: true };

/** The kinds a receipt of a direction can have (ADR-0045 section 2); the server refuses any other pair. */
export const KINDS_BY_DIRECTION: Record<ReceiptDirection, readonly ReceiptDetail['kind'][]> = {
  expense: ['invoice', 'till_receipt', 'credit_note', 'other'],
  income: ['self_billing', 'other'],
};

export type Missing = 'supplier' | 'date' | 'amount';

/** What is not entered yet, for the list. Presentation only: whether the receipt can be booked is decided by the server's checks. */
export function missingOf(receipt: Pick<ReceiptListItem, 'supplierName' | 'issueDate' | 'grossTotal'>): Missing[] {
  const missing: Missing[] = [];
  if (receipt.supplierName === null || receipt.supplierName === '') missing.push('supplier');
  if (receipt.issueDate === null) missing.push('date');
  if (receipt.grossTotal === null) missing.push('amount');
  return missing;
}

export type FileMark = 'pdf' | 'png' | 'jpg' | 'xml' | 'file';

export function fileMarkOf(mimeType: string | null): FileMark {
  switch (mimeType) {
    case 'application/pdf':
      return 'pdf';
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'application/xml':
    case 'text/xml':
      return 'xml';
    default:
      return 'file';
  }
}

/** A receipt whose data cannot be changed: it has a booking draft, is booked, or was imported. The reason decides the sentence shown. */
export type FrozenReason = 'booked' | 'draft' | 'imported';

export function frozenReason(receipt: Pick<ReceiptDetail, 'status' | 'journalEntryId'>): FrozenReason | undefined {
  if (receipt.status === 'imported') return 'imported';
  if (receipt.status === 'booked') return 'booked';
  if (receipt.journalEntryId !== null) return 'draft';
  return undefined;
}
