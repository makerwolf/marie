/**
 * The same document in another file. A scan, a photo or a newly downloaded PDF of a document that is already a receipt has other bytes, so the
 * exact file match in `receipt.capture` (SHA-256) does not see it. This module compares the values of two receipts (read by rules, model or OCR, or
 * typed by a person). Pure: no I/O. Computed when a receipt is shown, stored nowhere.
 */
import type { ReceiptDirection, ReceiptKind, ReceiptStatus } from './repository.js';
import { normalizeSupplierName, normalizeVatId } from './supplier-history.js';
import { namesUnrelated } from './supplier-name.js';

/**
 * Why two receipts may be one document. The list is meant to grow (for example a picture fingerprint of scans); the exact file match stays in
 * `receipt.capture` and is not a reason here.
 */
export const DUPLICATE_REASONS = ['same_number', 'same_values'] as const;
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];

/** What the comparison reads of a receipt. */
export interface DuplicateSubject {
  readonly id: string;
  readonly direction: ReceiptDirection;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
  /** The receipt series of the receipt (a recurring bill) and the period it was made or assigned for; both optional, a receipt of no series has none. */
  readonly series?: { readonly id: string } | null;
  readonly seriesPeriod?: string | null;
}

/** A light row of another receipt that may be the same document (the repository's answer). */
export interface DuplicateCandidate extends DuplicateSubject {
  readonly status: ReceiptStatus;
  readonly kind: ReceiptKind;
}

export interface DuplicateMatch {
  readonly receiptId: string;
  readonly reason: DuplicateReason;
  readonly status: ReceiptStatus;
  readonly supplierName: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
}

/** The most candidates the repository returns. */
export const DUPLICATE_CANDIDATE_LIMIT = 20;

/** A document number for comparison: upper case, no white space; null when empty. */
export function normalizeDocumentNumber(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value.replace(/\s+/gu, '').toUpperCase();
  return cleaned === '' ? null : cleaned;
}

/** Only letters and digits, upper case; null when nothing is left. */
function vatIdKey(value: string | null): string | null {
  const key = normalizeVatId(value)?.replace(/[^\p{L}\p{N}]/gu, '') ?? '';
  return key === '' ? null : key;
}

export type SupplierComparison = 'same' | 'different' | 'unknown';

/** Both VAT ids set: they decide. Else the names: the same name core is `same`, names that share no word are `different`; anything else is `unknown`. */
export function compareSuppliers(
  a: { readonly supplierName: string | null; readonly supplierVatId: string | null },
  b: { readonly supplierName: string | null; readonly supplierVatId: string | null },
): SupplierComparison {
  const vatA = vatIdKey(a.supplierVatId);
  const vatB = vatIdKey(b.supplierVatId);
  if (vatA !== null && vatB !== null) return vatA === vatB ? 'same' : 'different';
  const nameA = a.supplierName?.trim() ?? '';
  const nameB = b.supplierName?.trim() ?? '';
  if (nameA === '' || nameB === '') return 'unknown';
  const coreA = normalizeSupplierName(nameA) ?? nameA.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const coreB = normalizeSupplierName(nameB) ?? nameB.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (coreA === coreB) return 'same';
  return namesUnrelated(nameA, nameB) ? 'different' : 'unknown';
}

/** Why `candidate` may be the same document as `receipt`; null when it is not. The same number counts only when the issue dates are equal or one is missing; two receipts of one series for different periods are never one document. */
export function duplicateReason(receipt: DuplicateSubject, candidate: DuplicateSubject): DuplicateReason | null {
  if (receipt.id === candidate.id || receipt.direction !== candidate.direction) return null;
  const supplier = compareSuppliers(receipt, candidate);
  const numberA = normalizeDocumentNumber(receipt.documentNumber);
  const numberB = normalizeDocumentNumber(candidate.documentNumber);
  // Two receipts of one series for different periods are the bills of two months, never one document (they often share amount, date and number).
  if (receipt.series != null && candidate.series != null && receipt.series.id === candidate.series.id && receipt.seriesPeriod != null && candidate.seriesPeriod != null && receipt.seriesPeriod !== candidate.seriesPeriod) return null;
  // The bills of a contract often carry the same number every month: with two different issue dates they are two documents (a second file of one document has the same date).
  const datesDiffer = receipt.issueDate !== null && candidate.issueDate !== null && receipt.issueDate !== candidate.issueDate;
  if (supplier === 'same' && numberA !== null && numberA === numberB && !datesDiffer) return 'same_number';
  const valuesSet =
    receipt.issueDate !== null && receipt.grossTotal !== null && receipt.currency !== null && candidate.issueDate !== null && candidate.grossTotal !== null && candidate.currency !== null;
  if (!valuesSet) return null;
  if (receipt.issueDate !== candidate.issueDate || receipt.grossTotal !== candidate.grossTotal || receipt.currency !== candidate.currency) return null;
  if (supplier === 'different') return null;
  if (numberA !== null && numberB !== null && numberA !== numberB) return null;
  return 'same_values';
}

/** The candidates that are probably the same document, in the order given, each with its reason. */
export function findDuplicates(receipt: DuplicateSubject, candidates: readonly DuplicateCandidate[]): DuplicateMatch[] {
  const matches: DuplicateMatch[] = [];
  for (const candidate of candidates) {
    const reason = duplicateReason(receipt, candidate);
    if (reason === null) continue;
    matches.push({
      receiptId: candidate.id,
      reason,
      status: candidate.status,
      supplierName: candidate.supplierName,
      documentNumber: candidate.documentNumber,
      issueDate: candidate.issueDate,
      grossTotal: candidate.grossTotal,
      currency: candidate.currency,
    });
  }
  return matches;
}
