/**
 * The payment difference of a receipt as the review page holds it (the line with `paymentDifference`): what was really paid, its category
 * and its tax code. It is kept apart from the lines of the document; the net of the line is what was paid minus the document's gross.
 */
import { readStored, writeStored } from '../../lib/storage';
import type { TaxCodeInfo } from './taxCodes';

export interface DifferenceForm {
  /** What was really paid, as typed. */
  readonly paid: string;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  /** Empty is saved as the default name of the line. */
  readonly description: string;
  /** Opened on this page: category and tax code are still to be preselected. A stored line is shown as it is. */
  readonly preselect?: boolean | undefined;
}

export const newDifference = (paid: string): DifferenceForm => ({ paid, accountId: null, taxCodeKey: null, description: '', preselect: true });

/** Where a payment difference may be entered: an expense receipt that is no credit note, in the base currency. */
export function differenceAllowed(receipt: { readonly direction: string; readonly kind: string; readonly currency: string | null }, baseCurrency: string): boolean {
  return receipt.direction === 'expense' && receipt.kind !== 'credit_note' && (receipt.currency === null || receipt.currency === baseCurrency);
}

/** A code the line may take: it carries no tax and the recipient does not owe tax under it (the server refuses the others). */
export const carriesNoTax = (code: Pick<TaxCodeInfo, 'category' | 'rateBp'>): boolean =>
  code.category !== 'reverse_charge' && code.category !== 'intra_community' && !(code.category === 'taxable' && code.rateBp > 0);

/** The code to take for a category: its default when that carries no tax, else the first code that does. */
export function differenceCodeFor(codes: readonly TaxCodeInfo[], categoryDefault: string | null | undefined): string | null {
  const fitting = codes.filter(carriesNoTax);
  return (fitting.find((code) => code.key === categoryDefault) ?? fitting[0])?.key ?? null;
}

/** What a payment moves: the document's gross total plus its payment difference (older answers lack the field). */
export const paidOf = (receipt: { readonly grossTotal: number | null; readonly paidTotal?: number | null | undefined }): number | null => receipt.paidTotal ?? receipt.grossTotal;

const categoryKey = (organizationId: string): string => `marie.paymentDifference.category.${organizationId}`;
export const rememberedCategory = (organizationId: string): string | undefined => readStored(categoryKey(organizationId));
export const rememberCategory = (organizationId: string, accountId: string | null): void => {
  if (accountId !== null) writeStored(categoryKey(organizationId), accountId);
};
