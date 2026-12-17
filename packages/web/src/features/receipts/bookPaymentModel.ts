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

/**
 * The choice when the person has made none: a very likely movement (a strong collective payment first), else the bank account of the best
 * suggestion, else the first active account, else the generic bank. A till receipt keeps the plain bank choice (the first account) and does
 * not follow a suggestion that is not strong.
 */
export function defaultChoice(offer: Offer, tillReceipt: boolean): string {
  const answer = offer.answer;
  const strongGroup = answer?.collective.find((entry) => entry.strong);
  if (strongGroup !== undefined) return choiceOf.collective(strongGroup.transaction.id);
  const strong = answer?.suggestions.find((suggestion) => suggestion.strong);
  if (strong !== undefined) return choiceOf.movement(strong.transaction.id);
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
export function movementFits(movement: Pick<Movement, 'openAmount'>, receipt: { readonly grossTotal: number | null }, foreign: boolean): boolean {
  return foreign || receipt.grossTotal === null || Math.abs(movement.openAmount) >= receipt.grossTotal;
}

/** What to tell the person about a bank account chosen without a movement, from what the statements hold. */
export function accountHint(lastBookingDate: string | null | undefined, paymentIso: string | undefined): 'imported_through' | 'not_imported' | undefined {
  if (paymentIso === undefined || lastBookingDate === undefined) return undefined;
  return lastBookingDate !== null && lastBookingDate >= paymentIso ? 'imported_through' : 'not_imported';
}
