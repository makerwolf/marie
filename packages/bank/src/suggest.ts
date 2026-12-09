/**
 * The ranking of `bank_transaction.suggest` (ADR-0020, section 5): fixed rules, no model. Pure: transaction and candidates come
 * in, the ranked candidates with the reasons come out. The texts of the transaction are third-party data and are only
 * compared, never interpreted.
 *
 *   1  the number is found and the amount is equal
 *   2  the number is found, the amount differs (a part payment; also a document in a foreign currency, whose amount is not compared)
 *   3  the amount is equal and the IBAN is known
 *   4  the amount is equal and the name is close
 *   5  the amount is equal
 *
 * Within a step the candidate whose date lies closest to the booking date comes first.
 */

/** What a candidate is compared with: the remaining part of one transaction. */
export interface SuggestTransaction {
  readonly bookingDate: string;
  /** What is still open of it, as a positive number (the direction is the caller's choice of candidates). */
  readonly remaining: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  /** The remittance of the entry and of each of its details. */
  readonly remittances: readonly string[];
}

export interface SuggestCandidate {
  readonly kind: 'invoice' | 'receipt';
  readonly id: string;
  /** The number shown to people: the invoice number, the receipt's document number. */
  readonly number: string | null;
  /** Contact name or supplier name. */
  readonly name: string | null;
  /** Positive: what an entry for it would move on the bank account. */
  readonly openAmount: number;
  /** Invoice: due date, else issue date. Receipt: issue date. */
  readonly date: string | null;
  /** A receipt: its direction (ADR-0045). */
  readonly receiptDirection?: 'expense' | 'income' | undefined;
  /** What to look for in the remittance (invoice number; receipt document number and payment reference). */
  readonly numbers: readonly string[];
  /** The IBAN the receipt names for payment. */
  readonly ibans: readonly string[];
  /**
   * The amount of `openAmount` is in a foreign currency, so it cannot be compared with the transaction: the candidate is found only by
   * its number (step 2), never by an equal amount (ADR-0026).
   */
  readonly foreign?: boolean | undefined;
  /** The currency of `openAmount`; the currency of the transaction when absent. */
  readonly currency?: string | undefined;
  /** The contact of an invoice; matched against the contacts known from earlier payments of the counterparty IBAN. */
  readonly contactId?: string | undefined;
}

export type SuggestReason =
  | { readonly code: 'number_in_remittance'; readonly number: string }
  | { readonly code: 'amount_equal'; readonly amount: number }
  | { readonly code: 'amount_differs'; readonly open: number; readonly remaining: number }
  | { readonly code: 'iban_known'; readonly iban: string; readonly source: 'receipt_hint' | 'earlier_payment' }
  | { readonly code: 'name_close'; readonly transactionName: string; readonly candidateName: string; readonly how: 'equal' | 'contains' | 'overlap' }
  | { readonly code: 'date_distance'; readonly days: number };

export interface RankedCandidate {
  readonly candidate: SuggestCandidate;
  readonly step: 1 | 2 | 3 | 4 | 5;
  readonly reasons: readonly SuggestReason[];
}

/** Contacts that an earlier posted payment from the counterparty IBAN of the transaction was matched to. */
export interface SuggestKnowledge {
  readonly contactsPaidFromIban: ReadonlySet<string>;
}

/** Letters and digits only, upper case: "RE 2026-0001" and "re20260001" are the same number. */
export function normalizeForNumber(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
}

const MIN_NUMBER_LENGTH = 4;

/** The first of the candidate's numbers that appears in one of the remittances; numbers shorter than 4 characters are not used. */
export function findNumber(numbers: readonly string[], remittances: readonly string[]): string | undefined {
  const texts = remittances.map(normalizeForNumber).filter((text) => text !== '');
  for (const number of numbers) {
    const wanted = normalizeForNumber(number);
    if (wanted.length < MIN_NUMBER_LENGTH) continue;
    if (texts.some((text) => text.includes(wanted))) return number;
  }
  return undefined;
}

const LEGAL_FORMS: ReadonlySet<string> = new Set(['gmbh', 'kg', 'og', 'ag', 'eu', 'ug', 'ltd', 'inc', 'co']);

/** The words of a name without punctuation and legal forms, lower case. */
export function nameWords(name: string): string[] {
  const lowered = name.toLowerCase().replace(/\be\.\s?u\b\.?/gu, ' eu ');
  return lowered
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((word) => word !== '' && !LEGAL_FORMS.has(word));
}

/** Whether two names are close: equal, one contains the other, or their word sets overlap by at least half (Jaccard). */
export function nameCloseness(a: string, b: string): 'equal' | 'contains' | 'overlap' | null {
  const left = nameWords(a);
  const right = nameWords(b);
  if (left.length === 0 || right.length === 0) return null;
  const leftText = left.join(' ');
  const rightText = right.join(' ');
  if (leftText === rightText) return 'equal';
  if (leftText.includes(rightText) || rightText.includes(leftText)) return 'contains';
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  const shared = [...leftSet].filter((word) => rightSet.has(word)).length;
  const union = new Set([...leftSet, ...rightSet]).size;
  return shared / union >= 0.5 ? 'overlap' : null;
}

const DAY = 86_400_000;

/** Days between two ISO dates, always positive; a candidate without a date is far away. */
export function dayDistance(a: string, b: string | null): number {
  if (b === null) return Number.MAX_SAFE_INTEGER;
  return Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY));
}

/** Ranks the candidates for one transaction; those that fit no step are left out. Ties keep the order the caller gave. */
export function rankCandidates(transaction: SuggestTransaction, candidates: readonly SuggestCandidate[], knowledge: SuggestKnowledge): RankedCandidate[] {
  const ranked: Array<RankedCandidate & { readonly distance: number; readonly index: number }> = [];
  candidates.forEach((candidate, index) => {
    const reasons: SuggestReason[] = [];
    const found = findNumber(candidate.numbers, transaction.remittances);
    const foreign = candidate.foreign === true;
    const equal = !foreign && candidate.openAmount === transaction.remaining;
    if (found !== undefined) reasons.push({ code: 'number_in_remittance', number: found });
    // Amounts in two currencies are not compared: a foreign-currency candidate carries no amount reason.
    if (!foreign) reasons.push(equal ? { code: 'amount_equal', amount: candidate.openAmount } : { code: 'amount_differs', open: candidate.openAmount, remaining: transaction.remaining });

    let step: 1 | 2 | 3 | 4 | 5 | undefined;
    if (found !== undefined) step = equal ? 1 : 2;
    if (equal) {
      const iban = transaction.counterpartyIban;
      let known: Extract<SuggestReason, { code: 'iban_known' }> | undefined;
      if (iban !== null) {
        if (candidate.ibans.includes(iban)) known = { code: 'iban_known', iban, source: 'receipt_hint' };
        else if (candidate.contactId !== undefined && knowledge.contactsPaidFromIban.has(candidate.contactId)) known = { code: 'iban_known', iban, source: 'earlier_payment' };
      }
      const how = transaction.counterpartyName !== null && candidate.name !== null ? nameCloseness(transaction.counterpartyName, candidate.name) : null;
      if (known !== undefined) reasons.push(known);
      if (how !== null) reasons.push({ code: 'name_close', transactionName: transaction.counterpartyName as string, candidateName: candidate.name as string, how });
      if (step === undefined) step = known !== undefined ? 3 : how !== null ? 4 : 5;
    }
    if (step === undefined) return;
    const distance = dayDistance(transaction.bookingDate, candidate.date);
    if (distance !== Number.MAX_SAFE_INTEGER) reasons.push({ code: 'date_distance', days: distance });
    ranked.push({ candidate, step, reasons, distance, index });
  });
  ranked.sort((a, b) => a.step - b.step || a.distance - b.distance || a.index - b.index);
  return ranked.map(({ candidate, step, reasons }) => ({ candidate, step, reasons }));
}
