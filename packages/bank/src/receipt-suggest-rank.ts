/**
 * The ranking of `bank_transaction.suggest_for_receipt`: the mirror of `suggest.ts`. One receipt comes in with the open bank movements of
 * its direction; the movements it fits come out, best first. Pure. The rules of a single comparison are those of `rankCandidates`, so the
 * two directions never disagree about a step; only the question "very likely" needs both sides (see `isStrongForReceipt`).
 */
import { dateDistanceOf, orderGroup, rankCandidates, type SuggestCandidate, type SuggestReason, type SuggestStep } from './suggest.js';

/** What the ranking needs of an open bank movement. */
export interface MovementForRanking {
  readonly id: string;
  readonly bookingDate: string;
  /** What is still open of it, positive. */
  readonly remaining: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  /** The remittance of the movement and of each of its details. */
  readonly remittances: readonly string[];
  readonly currency: string;
  /** As in `SuggestTransaction`. */
  readonly charges?: number | null | undefined;
  readonly credit?: boolean | undefined;
}

export interface RankedMovement<M extends MovementForRanking> {
  readonly movement: M;
  readonly step: SuggestStep;
  readonly reasons: readonly SuggestReason[];
  /** Days between the booking date of the movement and the date of the receipt (0 when the movement's text names that date); very large without a receipt date. */
  readonly distance: number;
}

/**
 * The movements the receipt fits, ordered by step (a movement with an equal amount whose text names the receipt's date comes before step 2), then by how close the dates are, then the newer booking first. A receipt in another
 * currency than the movement is found by its number, or by its amount with the currency code in the movement's text (the candidate is
 * marked foreign), as in `bank_transaction.suggest`.
 */
export function rankMovementsForReceipt<M extends MovementForRanking>(receipt: SuggestCandidate, receiptCurrency: string, movements: readonly M[]): Array<RankedMovement<M>> {
  const ranked: Array<RankedMovement<M>> = [];
  for (const movement of movements) {
    const foreign = movement.currency !== receiptCurrency;
    const candidate: SuggestCandidate = foreign ? { ...receipt, foreign: true, currency: receiptCurrency } : receipt;
    // A receipt knows no contact, so what the bank knows from earlier payments plays no role here.
    const [first] = rankCandidates(movement, [candidate], { contactsPaidFromIban: new Set() });
    if (first === undefined) continue;
    ranked.push({ movement, step: first.step, reasons: first.reasons, distance: dateDistanceOf(movement, receipt) });
  }
  return ranked.sort((a, b) => orderGroup(a) - orderGroup(b) || a.step - b.step || a.distance - b.distance || b.movement.bookingDate.localeCompare(a.movement.bookingDate) || a.movement.id.localeCompare(b.movement.id));
}

/**
 * Whether the first of the ranked movements is a very likely payment of the receipt. Two conditions, both needed:
 *  - the forward direction agrees (`forwardAgrees`: the ranking of that movement over all its own candidates marks this receipt strong), and
 *  - no rival movement: for step 1 no second movement at step 1; for step 3 or 4 no other movement of step 3 or 4 at the same date distance;
 *    for step 5 (the movement's text names the date of the receipt, else the forward direction does not agree) no other movement of step 5
 *    at the same date distance; step 2 is never strong.
 */
export function isStrongForReceipt<M extends MovementForRanking>(ranked: ReadonlyArray<RankedMovement<M>>, forwardAgrees: boolean): boolean {
  const first = ranked[0];
  if (first === undefined || !forwardAgrees) return false;
  const others = ranked.slice(1);
  if (first.step === 1) return !others.some((other) => other.step === 1);
  if (first.step === 3 || first.step === 4) return !others.some((other) => (other.step === 3 || other.step === 4) && other.distance === first.distance);
  if (first.step === 5) return !others.some((other) => other.step === 3 || other.step === 4 || (other.step === 5 && other.distance === first.distance));
  return false;
}
