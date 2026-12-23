/**
 * What the dialog "Beleg buchen" decides about how a receipt was paid: pure, so that the rules are tested without a screen.
 *
 * One radio group, one value per option:
 *   `mov:<transactionId>`   a bank movement (a suggestion, or one found by the search)
 *   `col:<transactionId>`   a payment of several documents
 *   `search`                "Andere Kontobewegung suchen", nothing chosen yet
 *   `acct:<bankAccountId>`  a bank account, without a movement
 *   `bank` | `cash` | `private`   the generic bank (no right to read the accounts), the till, a private payment
 */
import type { CommandOutput } from '../../api/client';
import type { BankAccount } from '../bank/bankModel';
import { paidOf } from './paymentDifferenceModel';

/** What a movement has to hold of a receipt: its gross total plus a payment difference. */
export type Payable = Parameters<typeof paidOf>[0];

export type SuggestAnswer = CommandOutput<'bank_transaction.suggest_for_receipt'>;
export type Movement = SuggestAnswer['suggestions'][number]['transaction'];
export type MovementSuggestion = SuggestAnswer['suggestions'][number];
export type CollectiveSuggestion = SuggestAnswer['collective'][number];
export type PaymentAccount = 'bank' | 'cash' | 'private';

export const choiceOf = {
  movement: (id: string): string => `mov:${id}`,
  collective: (id: string): string => `col:${id}`,
  account: (id: string): string => `acct:${id}`,
  search: 'search',
} as const;

/** What the person has chosen, resolved against what is on offer. */
export type Selected =
  | { readonly kind: 'movement'; readonly movement: Movement; readonly strong: boolean }
  | { readonly kind: 'collective'; readonly entry: CollectiveSuggestion }
  | { readonly kind: 'search' }
  | { readonly kind: 'account'; readonly account: PaymentAccount; readonly bankAccountId: string | undefined };

export interface Offer {
  readonly answer: SuggestAnswer | undefined;
  /** The active bank accounts, oldest first; empty without the right to read them. */
  readonly accounts: readonly BankAccount[];
  /** A movement found by the search and picked. */
  readonly picked: Movement | undefined;
}

/** A movement that does not name the receipt's number is chosen beforehand only when its date lies at most this many days away. */
export const CLEAR_BEST_MAX_DAYS = 60;

/**
 * A till receipt may have been paid in cash, so an equal amount weeks away says little: its movement is chosen beforehand only when the
 * date lies at most this many days away (a card payment is booked within days; the date in the movement's text counts as the day itself).
 */
export const CLEAR_BEST_TILL_MAX_DAYS = 7;

/** How far the dates lie apart, from the reasons: 0 when the movement's text names the date of the receipt; very far without a date. */
const dateKeyOf = (suggestion: MovementSuggestion): number => {
  let days = Number.MAX_SAFE_INTEGER;
  for (const reason of suggestion.reasons as ReadonlyArray<{ readonly code: string; readonly days?: number }>) {
    if (reason.code === 'date_in_remittance') return 0;
    if (reason.code === 'date_distance' && typeof reason.days === 'number') days = Math.abs(reason.days);
  }
  return days;
};

/**
 * The first suggestion, when it is clearly the best one: its amount is equal (for a foreign-currency receipt: named in the movement's text), no payment of several documents is on offer, and the next
 * suggestion is of a later step or, at the same step, further away in its date (a tie is not clear). Without the receipt's number in
 * its text the date must also lie within `CLEAR_BEST_MAX_DAYS`; for a till receipt always within `CLEAR_BEST_TILL_MAX_DAYS`. Weaker than
 * "very likely": it is only chosen beforehand, the person still sees the draft before anything is booked.
 */
export function clearBest(answer: SuggestAnswer | undefined, tillReceipt = false): MovementSuggestion | undefined {
  const [first, second] = answer?.suggestions ?? [];
  if (first === undefined || answer === undefined || answer.collective.length > 0) return undefined;
  if (!(first.reasons as ReadonlyArray<{ readonly code: string }>).some((reason) => reason.code === 'amount_equal' || reason.code === 'amount_equal_with_charges' || reason.code === 'foreign_amount_in_remittance')) return undefined;
  const key = dateKeyOf(first);
  if (tillReceipt ? key > CLEAR_BEST_TILL_MAX_DAYS : first.step !== 1 && key > CLEAR_BEST_MAX_DAYS) return undefined;
  if (second !== undefined && second.step === first.step && dateKeyOf(second) <= key) return undefined;
  return first;
}

/**
 * The choice when the person has made none: a very likely movement (a strong collective payment first), else the clearly best movement
 * (`clearBest`), else the bank account of the best suggestion, else the first active account, else the generic bank. A till receipt
 * without a strong or clearly best movement keeps the plain bank choice (the first account): it does not follow the account of a
 * weaker suggestion.
 */
export function defaultChoice(offer: Offer, tillReceipt: boolean): string {
  const answer = offer.answer;
  const strongGroup = answer?.collective.find((entry) => entry.strong);
  if (strongGroup !== undefined) return choiceOf.collective(strongGroup.transaction.id);
  const strong = answer?.suggestions.find((suggestion) => suggestion.strong);
  if (strong !== undefined) return choiceOf.movement(strong.transaction.id);
  const clear = clearBest(answer, tillReceipt);
  if (clear !== undefined) return choiceOf.movement(clear.transaction.id);
  const best = tillReceipt ? undefined : answer?.suggestions[0];
  if (best !== undefined && offer.accounts.some((account) => account.id === best.transaction.bankAccountId)) return choiceOf.account(best.transaction.bankAccountId);
  const first = offer.accounts[0];
  return first === undefined ? 'bank' : choiceOf.account(first.id);
}

/** The option the choice names, or undefined when it is not on offer (any more): the caller falls back to the default. */
export function resolveChoice(choice: string, offer: Offer): Selected | undefined {
  const separator = choice.indexOf(':');
  const kind = separator < 0 ? choice : choice.slice(0, separator);
  const id = separator < 0 ? '' : choice.slice(separator + 1);
  if (kind === 'mov') {
    const suggestion = offer.answer?.suggestions.find((entry) => entry.transaction.id === id);
    if (suggestion !== undefined) return { kind: 'movement', movement: suggestion.transaction, strong: suggestion.strong };
    return offer.picked?.id === id ? { kind: 'movement', movement: offer.picked, strong: false } : undefined;
  }
  if (kind === 'col') {
    const entry = offer.answer?.collective.find((candidate) => candidate.transaction.id === id);
    return entry === undefined ? undefined : { kind: 'collective', entry };
  }
  if (kind === 'search') return { kind: 'search' };
  if (kind === 'acct') return offer.accounts.some((account) => account.id === id) ? { kind: 'account', account: 'bank', bankAccountId: id } : undefined;
  if (kind === 'bank' || kind === 'cash' || kind === 'private') return { kind: 'account', account: kind, bankAccountId: undefined };
  return undefined;
}

/** The choice that counts: the person's, while it is still on offer, else the default. */
export function effectiveChoice(userChoice: string | undefined, offer: Offer, tillReceipt: boolean): { readonly value: string; readonly selected: Selected } {
  if (userChoice !== undefined) {
    const selected = resolveChoice(userChoice, offer);
    if (selected !== undefined) return { value: userChoice, selected };
  }
  const value = defaultChoice(offer, tillReceipt);
  return { value, selected: resolveChoice(value, offer) ?? { kind: 'account', account: 'bank', bankAccountId: undefined } };
}

/**
 * Whether a movement can take the receipt: a receipt in the base currency is booked whole, so the open rest must hold it. A receipt in a
 * foreign currency takes the open rest of the movement as what was paid.
 */
export function movementFits(movement: Pick<Movement, 'openAmount'>, receipt: Payable, foreign: boolean): boolean {
  const paid = paidOf(receipt);
  return foreign || paid === null || Math.abs(movement.openAmount) >= paid;
}

type Charged = Pick<Movement, 'openAmount' | 'charges'>;

/**
 * Whether the receipt and the bank's charges go on the movement together: on a debit both must fit into what is open, on a credit the
 * receipt may be larger than what arrived by the charges at most.
 */
export function chargesFit(movement: Charged, receipt: Payable, foreign: boolean): boolean {
  if (typeof movement.charges !== 'number') return false;
  const open = Math.abs(movement.openAmount);
  const paid = paidOf(receipt);
  if (movement.openAmount > 0) return foreign || paid === null || paid <= open + movement.charges;
  return foreign || paid === null ? open > movement.charges : paid + movement.charges <= open;
}

/**
 * The charges a match of this movement sends, else undefined. `mayCharge`: the person may book them (ledger:write). `chosen` is the
 * checkbox of the person; without one the charges are booked whenever they fit, except on a credit that equals the receipt as it is.
 */
export function chargesToSend(movement: Charged, receipt: Payable, foreign: boolean, mayCharge: boolean, chosen?: boolean): number | undefined {
  if (!mayCharge || typeof movement.charges !== 'number' || !chargesFit(movement, receipt, foreign)) return undefined;
  const equalAsItIs = !foreign && movement.openAmount > 0 && paidOf(receipt) === movement.openAmount;
  return (chosen ?? !equalAsItIs) ? movement.charges : undefined;
}

/** `movementFits`, or with the bank's charges beside the receipt. */
export function movementTakes(movement: Charged, receipt: Payable, foreign: boolean, mayCharge: boolean): boolean {
  return movementFits(movement, receipt, foreign) || (mayCharge && chargesFit(movement, receipt, foreign));
}

/**
 * The one movement the rules choose beforehand for the receipt (a very likely one or the clearly best one) when the receipt fits it, else
 * undefined. The dialog (which then makes the draft by itself) and the line in the action bar of the review use this one decision.
 */
export function preselectedMovement(offer: Pick<Offer, 'answer' | 'accounts'>, receipt: Payable, foreign: boolean, tillReceipt: boolean, mayCharge = false): Movement | undefined {
  const { selected } = effectiveChoice(undefined, { ...offer, picked: undefined }, tillReceipt);
  return selected.kind === 'movement' && movementTakes(selected.movement, receipt, foreign, mayCharge) ? selected.movement : undefined;
}

/** What to tell the person about a bank account chosen without a movement, from what the statements hold. */
export function accountHint(lastBookingDate: string | null | undefined, paymentIso: string | undefined): 'imported_through' | 'not_imported' | undefined {
  if (paymentIso === undefined || lastBookingDate === undefined) return undefined;
  return lastBookingDate !== null && lastBookingDate >= paymentIso ? 'imported_through' : 'not_imported';
}
