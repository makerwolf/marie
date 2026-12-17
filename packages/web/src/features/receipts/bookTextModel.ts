/**
 * The booking text of the entry that `receipt.book` makes (the field "Buchungstext" of the dialog "Beleg buchen"): pure, so that the rules
 * are tested without a screen. The default is the one the server makes without a text: supplier and document number as on the document,
 * else the name of the first file.
 */
import type { ReceiptDetail } from './receiptModel';

/** The longest booking text the server takes. */
export const BOOKING_TEXT_MAX = 500;

export function defaultBookingText(receipt: Pick<ReceiptDetail, 'id' | 'supplierName' | 'documentNumber' | 'files'>): string {
  const named = [receipt.supplierName, receipt.documentNumber].filter((part): part is string => part !== null && part !== '').join(' ');
  return (named !== '' ? named : (receipt.files[0]?.originalName ?? receipt.id)).slice(0, BOOKING_TEXT_MAX);
}

/**
 * What goes to the server: the text the person left, trimmed, when it is not blank and differs from the default; otherwise nothing, and the server
 * makes the default itself (a blank field means the default).
 */
export function bookingTextToSend(typed: string | undefined, fallback: string): string | undefined {
  if (typed === undefined) return undefined;
  const text = typed.trim();
  return text === '' || text === fallback.trim() ? undefined : text;
}
