/**
 * The rule of the proposal that may be booked by itself (ADR-0020, amendment of 2026-12-20). One pure function; everything it looks at is
 * handed in. A proposal is clear only when ALL of these hold: it is a single document (never a collective payment, never an entry that
 * exists), the document's own number (not only its payment reference) stands in the text of the movement and the amount equals what is open (step 1), it is the strong one
 * and the winner, no other candidate at all was found for the movement (any step) and no entry of the books that is very likely it, the movement and the document are in the currency of the
 * books, and the movement was never linked (a reversed booking is not booked again by the rule). A proposal that fits only with the bank's
 * charges is never clear: how much the bank kept is read from a free text, so a person confirms it.
 */
import type { StrongWinner } from './strong-winner.js';

export interface ClearInput {
  /** `strongWinner` of the movement. */
  readonly winner: StrongWinner | null;
  /** The step of the strong candidate (1: number in the text and equal amount). */
  readonly step: number | null;
  /**
   * The document's own number stands in the text. Step 1 also counts the payment reference of a receipt, which is often the same every month (a
   * customer or contract number), so alone it may name the payment of another month.
   */
  readonly documentNumberInText: boolean;
  /** How many candidates the list of suggestions of the movement holds, the strong one included. */
  readonly candidateCount: number;
  readonly transactionCurrency: string;
  /** The currency of the document's amount; absent: that of the movement. */
  readonly documentCurrency?: string | undefined;
  readonly baseCurrency: string;
  /** Links of the movement of any kind, a reversed one included. */
  readonly linkCount: number;
  /** An entry that is booked already fits the movement as well: it may be this very payment, booked by hand. */
  readonly hasStrongEntry: boolean;
  /** The amounts fit only together with the charges the text names. */
  readonly needsCharges: boolean;
}

export function isClearProposal(input: ClearInput): boolean {
  if (input.winner !== 'document' || input.step !== 1 || input.candidateCount !== 1) return false;
  if (!input.documentNumberInText || input.linkCount !== 0 || input.hasStrongEntry || input.needsCharges) return false;
  return input.transactionCurrency === input.baseCurrency && (input.documentCurrency ?? input.transactionCurrency) === input.baseCurrency;
}
