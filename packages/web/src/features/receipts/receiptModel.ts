import type { ListFilterOptions } from '../filters/listFilters';
import type { CommandOutput } from '../../api/client';

export type ReceiptListItem = CommandOutput<'receipt.list'>['receipts'][number];
export type ReceiptDetail = CommandOutput<'receipt.get'>;
export type ReceiptStatus = ReceiptDetail['status'];

/**
 * The tabs of the receipt list, in the order of the work: what arrived, what needs a look, what can be booked, what has a booking draft, what is done, what came
 * booked from an old system, what was refused; then every receipt, whatever its status (ADR-0067 section 5).
 */
export const RECEIPT_TABS = ['inbox', 'needs_review', 'ready', 'drafted', 'booked', 'imported', 'rejected', 'all'] as const;
export type ReceiptTab = (typeof RECEIPT_TABS)[number];

export function isReceiptTab(value: unknown): value is ReceiptTab {
  return typeof value === 'string' && (RECEIPT_TABS as readonly string[]).includes(value);
}

/** A booking is prepared and not posted: the receipt is still `ready`. */
export function hasBookingDraft(receipt: Pick<ReceiptDetail, 'status' | 'journalEntryId'>): boolean {
  return receipt.status === 'ready' && receipt.journalEntryId !== null;
}

/** The tab a receipt stands in: `drafted` with a booking draft, else that of its status; `all` for a status without a tab of its own. */
export function tabOfReceipt(receipt: Pick<ReceiptDetail, 'status' | 'journalEntryId'>): ReceiptTab {
  if (hasBookingDraft(receipt)) return 'drafted';
  return isReceiptTab(receipt.status) ? receipt.status : 'all';
}

/** What a tab asks `receipt.list` for. */
export function tabQuery(tab: ReceiptTab): { status?: ReceiptStatus; bookingDraft?: boolean } {
  if (tab === 'all') return {};
  if (tab === 'drafted') return { status: 'ready', bookingDraft: true };
  if (tab === 'ready') return { status: 'ready', bookingDraft: false };
  return { status: tab };
}

/** The longest search text `receipt.list` takes. */
export const SEARCH_MAX = 200;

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

/** A receipt whose data cannot be changed: it has a booking draft, is booked, was imported, or its owed tax is booked (ADR-0070; its payment can still be booked). The reason decides the sentence shown. */
export type FrozenReason = 'booked' | 'draft' | 'imported' | 'owedTax';

export function frozenReason(receipt: Pick<ReceiptDetail, 'status' | 'journalEntryId'> & Partial<Pick<ReceiptDetail, 'owedTaxEntryId'>>): FrozenReason | undefined {
  if (receipt.status === 'imported') return 'imported';
  if (receipt.status === 'booked') return 'booked';
  if (receipt.journalEntryId !== null) return 'draft';
  if ((receipt.owedTaxEntryId ?? null) !== null) return 'owedTax';
  return undefined;
}

/** The text the server stores on the empty receipt of a series that a captured receipt replaced (`receipt_series.assign_receipt`); the pages show their own words for it. */
export const REPLACED_BY_DOCUMENT_REASON = 'replaced by an uploaded document';
/** The start of the reason `receipt.merge` writes; the id of the other receipt follows. */
const MERGED_REASON = 'Merged into receipt ';

/** Why a receipt was rejected, for its row in the list: a message key for the two reasons the server writes itself, else the words of the person. */
export function rejectionOf(receipt: Pick<ReceiptListItem, 'status' | 'rejectedReason'>): { key: 'receipts.reason.replaced' | 'receipts.reason.merged' } | { text: string } | undefined {
  if (receipt.status !== 'rejected' || receipt.rejectedReason === null) return undefined;
  if (receipt.rejectedReason === REPLACED_BY_DOCUMENT_REASON) return { key: 'receipts.reason.replaced' };
  if (receipt.rejectedReason.startsWith(MERGED_REASON)) return { key: 'receipts.reason.merged' };
  return { text: receipt.rejectedReason };
}
