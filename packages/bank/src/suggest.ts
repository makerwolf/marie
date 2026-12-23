import { foreignAmountInText } from './foreign-amount.js';

/**
 * The ranking of `bank_transaction.suggest` (ADR-0020, section 5): fixed rules, no model. Pure: transaction and candidates come
 * in, the ranked candidates with the reasons come out. The texts of the transaction are third-party data and are only
 * compared, never interpreted.
 *
 *   1  the number is found and the amount is equal
 *   2  the number is found, the amount differs (a part payment; also a document in a foreign currency whose amount the text does not name)
 *   3  the amount is equal and the IBAN is known
 *   4  the amount is equal and the name is close
 *   5  the amount is equal
 *   6  the amount is nearly equal (an expense receipt only) and something else speaks for it; never strong
 *
 * "Equal" also when the document and the charges the bank names in its text add up to the movement (`charges.ts`): on a debit the
 * movement is the document plus the charges, on a credit the document less them.
 *
 * A document in a foreign currency is not compared with the movement's amount. It counts as equal (steps 1 and 3 to 5) only when the text
 * names its amount with its currency code, "50,00 USD" (`foreign-amount.ts`); the country code of a merchant ("138,00 US") is no currency.
 *
 * Within a step the candidate whose date lies closest to the booking date comes first. A card payment is booked a day or more
 * after the purchase and names the day of the purchase in its text ("POS 3,00 AT K2 21.01. 13:46"): a candidate whose date
 * stands there counts as dated on the day itself (`dateInRemittance`).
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
  /** The charges the bank names in the text (`chargesOf`), positive; absent or null: none. */
  readonly charges?: number | null | undefined;
  /** Money received: the charges were taken off the document's amount rather than added to it. */
  readonly credit?: boolean | undefined;
  /** The currency of the movement; only read to convert a foreign amount its text names. */
  readonly currency?: string | undefined;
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
  /** A receipt: the period of the service (parking, a rental) when it is known; the date counts as far as it is nearer than the issue date. */
  readonly servicePeriod?: { readonly from: string; readonly to: string } | undefined;
  /** An expense receipt that is no credit note: it can take a payment-difference line, so a nearly equal amount proposes it (step 6). */
  readonly differenceAllowed?: boolean | undefined;
  /** A receipt: its direction (ADR-0045). */
  readonly receiptDirection?: 'expense' | 'income' | undefined;
  /** What to look for in the remittance (invoice number; receipt document number and payment reference). */
  readonly numbers: readonly string[];
  /** The IBAN the receipt names for payment. */
  readonly ibans: readonly string[];
  /**
   * The amount of `openAmount` is in a foreign currency, so it cannot be compared with the transaction: the candidate is found by its
   * number (step 2), and counts as equal only when the text names its amount with `currency` (ADR-0026).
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
  /** Instead of `amount_equal`: `amount` (the document) with `charges` is `remaining` (the movement). */
  | { readonly code: 'amount_equal_with_charges'; readonly amount: number; readonly charges: number; readonly remaining: number }
  /** Instead of an amount reason, for a foreign document: the text names `amount` in `currency`; at `rate` that is `converted` of the movement. */
  | { readonly code: 'foreign_amount_in_remittance'; readonly amount: number; readonly currency: string; readonly rate?: string; readonly converted?: number }
  | { readonly code: 'amount_differs'; readonly open: number; readonly remaining: number }
  /** Step 6, instead of `amount_differs`; `difference` is remaining minus open (positive: more was paid than the receipt states). */
  | { readonly code: 'amount_near'; readonly open: number; readonly remaining: number; readonly difference: number }
  | { readonly code: 'iban_known'; readonly iban: string; readonly source: 'receipt_hint' | 'earlier_payment' }
  | { readonly code: 'name_close'; readonly transactionName: string; readonly candidateName: string; readonly how: 'equal' | 'contains' | 'overlap' }
  | { readonly code: 'date_distance'; readonly days: number; readonly basis?: 'service' }
  /** The date of the candidate stands in the text of the transaction: for the order it counts as no distance. `date_distance` follows it and still says how far the booking date lies away. */
  | { readonly code: 'date_in_remittance'; readonly date: string };

/** Step 6: the largest difference, in minor units, between what is paid and what a receipt states that is still proposed. */
export const NEAR_AMOUNT_MAX_DIFFERENCE = 10;
/** Step 6 by the date alone: the largest number of days between the booking date and the receipt. */
export const NEAR_AMOUNT_MAX_DAYS = 3;

export type SuggestStep = 1 | 2 | 3 | 4 | 5 | 6;

export interface RankedCandidate {
  readonly candidate: SuggestCandidate;
  readonly step: SuggestStep;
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

/** What kind of character it is: letter, digit or other; a change between letter and digit counts as a boundary. */
function charClass(char: string | undefined): 'letter' | 'digit' | 'other' {
  if (char === undefined) return 'other';
  if (/\p{N}/u.test(char)) return 'digit';
  return /\p{L}/u.test(char) ? 'letter' : 'other';
}

/**
 * Whether `wanted` (normalized) stands in `text` between two boundaries of the original text: its start and end, a character that is no
 * letter or digit, or a change between letter and digit. "1234" is in "Rechnung 1234", "RE1234" and "INV-1234/x", not in "551234" or "12345".
 */
function hasNumberAtBoundaries(text: string, wanted: string): boolean {
  const original = [...text];
  // The normalized characters and the index in `original` each came from.
  const chars: string[] = [];
  const source: number[] = [];
  original.forEach((char, index) => {
    for (const part of normalizeForNumber(char)) {
      chars.push(part);
      source.push(index);
    }
  });
  const normalizedText = chars.join('');
  for (let at = normalizedText.indexOf(wanted); at !== -1; at = normalizedText.indexOf(wanted, at + 1)) {
    const first = source[at] as number;
    const last = source[at + wanted.length - 1] as number;
    const startsOk = charClass(original[first - 1]) === 'other' || charClass(original[first - 1]) !== charClass(original[first]);
    const endsOk = charClass(original[last + 1]) === 'other' || charClass(original[last + 1]) !== charClass(original[last]);
    if (startsOk && endsOk) return true;
  }
  return false;
}

/**
 * The first of the candidate's numbers that appears in one of the remittances; numbers shorter than 4 characters are not used. Spaces and
 * dashes do not matter ("RE 2026-0001" is "RE20260001"), but the number must start and end at a boundary of the original text, so it is
 * not found inside a longer number such as a card number or a transaction id.
 */
export function findNumber(numbers: readonly string[], remittances: readonly string[]): string | undefined {
  for (const number of numbers) {
    const wanted = normalizeForNumber(number);
    if (wanted.length < MIN_NUMBER_LENGTH) continue;
    if (remittances.some((text) => hasNumberAtBoundaries(text, wanted))) return number;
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

/**
 * Days between the booking date and a candidate, the shorter of the distance to its date and the distance to its service period (0
 * inside it). A bill fetched weeks later has a late issue date, but its service lies at the debit. `basis` says what gave the number.
 */
export function candidateDayDistance(bookingDate: string, candidate: Pick<SuggestCandidate, 'date' | 'servicePeriod'>): { readonly days: number; readonly basis: 'document' | 'service' } {
  const document = dayDistance(bookingDate, candidate.date);
  const period = candidate.servicePeriod;
  if (period === undefined) return { days: document, basis: 'document' };
  const service = bookingDate >= period.from && bookingDate <= period.to ? 0 : Math.min(dayDistance(bookingDate, period.from), dayDistance(bookingDate, period.to));
  return service < document ? { days: service, basis: 'service' } : { days: document, basis: 'document' };
}

/** A candidate's date is looked for in the text only when it lies at most this many days before the booking date. */
export const DATE_IN_REMITTANCE_MAX_DAYS = 31;

/**
 * Day and month as a text of a bank writes them: "21.01." (the closing dot keeps an amount such as "21.01" out), "21.01.25",
 * "21.01.2025", "21.01 13:46" (a time follows), or the ISO date. A year, where written, must be the candidate's.
 */
const WRITTEN_DATE = /(?<![\d.,])(\d{2})\.(\d{2})(?:\.(\d{4}|\d{2})(?![\d.])|\.(?!\d)|(?=\s+\d{1,2}:\d{2}))/gu;

/**
 * Whether the date of the candidate stands in one of the remittances. Only a date on or shortly before the booking date is looked for:
 * a text without a year then means one day only.
 */
export function dateInRemittance(bookingDate: string, date: string | null, remittances: readonly string[]): boolean {
  if (date === null || date > bookingDate || dayDistance(bookingDate, date) > DATE_IN_REMITTANCE_MAX_DAYS) return false;
  const [year, month, day] = date.split('-') as [string, string, string];
  return remittances.some((text) => {
    if (text.includes(date)) return true;
    for (const match of text.matchAll(WRITTEN_DATE)) {
      if (match[1] !== day || match[2] !== month) continue;
      const written = match[3];
      if (written === undefined || written === year || written === year.slice(2)) return true;
    }
    return false;
  });
}

/** Days between the booking date and the candidate's date, 0 when that date stands in the text of the transaction. */
export function dateDistanceOf(transaction: Pick<SuggestTransaction, 'bookingDate' | 'remittances'>, candidate: Pick<SuggestCandidate, 'date' | 'servicePeriod'>): number {
  return dateInRemittance(transaction.bookingDate, candidate.date, transaction.remittances) ? 0 : candidateDayDistance(transaction.bookingDate, candidate).days;
}

/**
 * Order group: step 1 first; then an equal amount (step 3 to 5) whose date stands in the text of the transaction; then the rest. So a
 * movement that names the date of the document with the same amount beats one that only holds the number with another amount (step 2).
 */
export function orderGroup(entry: { readonly step: number; readonly reasons: readonly SuggestReason[] }): 0 | 1 | 2 {
  if (entry.step === 1) return 0;
  return entry.step >= 3 && entry.step <= 5 && entry.reasons.some((reason) => reason.code === 'date_in_remittance') ? 1 : 2;
}

/** Ranks the candidates for one transaction; those that fit no step are left out. Ties keep the order the caller gave. */
export function rankCandidates(transaction: SuggestTransaction, candidates: readonly SuggestCandidate[], knowledge: SuggestKnowledge): RankedCandidate[] {
  const ranked: Array<RankedCandidate & { readonly distance: number; readonly index: number }> = [];
  candidates.forEach((candidate, index) => {
    const reasons: SuggestReason[] = [];
    const found = findNumber(candidate.numbers, transaction.remittances);
    const foreign = candidate.foreign === true;
    const exact = !foreign && candidate.openAmount === transaction.remaining;
    const charges = transaction.charges ?? null;
    const withCharges = !foreign && !exact && charges !== null && candidate.openAmount + (transaction.credit === true ? -charges : charges) === transaction.remaining;
    const named =
      foreign && candidate.currency !== undefined
        ? foreignAmountInText(transaction.remittances, { amount: candidate.openAmount, currency: candidate.currency }, { remaining: transaction.remaining, charges, credit: transaction.credit === true, currency: transaction.currency })
        : null;
    const equal = exact || withCharges || named !== null;
    const difference = transaction.remaining - candidate.openAmount;
    const near =
      !foreign && !equal && found === undefined && candidate.kind === 'receipt' && candidate.differenceAllowed === true && Math.abs(difference) <= NEAR_AMOUNT_MAX_DIFFERENCE;
    if (found !== undefined) reasons.push({ code: 'number_in_remittance', number: found });
    // Amounts in two currencies are not compared: a foreign-currency candidate carries an amount reason only when the text names its amount.
    if (named !== null) reasons.push({ code: 'foreign_amount_in_remittance', amount: candidate.openAmount, currency: candidate.currency as string, ...named });
    if (!foreign) {
      reasons.push(
        withCharges
          ? { code: 'amount_equal_with_charges', amount: candidate.openAmount, charges: charges as number, remaining: transaction.remaining }
          : equal
          ? { code: 'amount_equal', amount: candidate.openAmount }
          : near
            ? { code: 'amount_near', open: candidate.openAmount, remaining: transaction.remaining, difference }
            : { code: 'amount_differs', open: candidate.openAmount, remaining: transaction.remaining },
      );
    }

    const written = dateInRemittance(transaction.bookingDate, candidate.date, transaction.remittances);
    const { days, basis } = candidateDayDistance(transaction.bookingDate, candidate);

    let step: SuggestStep | undefined;
    if (found !== undefined) step = equal ? 1 : 2;
    if (equal || near) {
      const iban = transaction.counterpartyIban;
      let known: Extract<SuggestReason, { code: 'iban_known' }> | undefined;
      if (iban !== null) {
        if (candidate.ibans.includes(iban)) known = { code: 'iban_known', iban, source: 'receipt_hint' };
        else if (candidate.contactId !== undefined && knowledge.contactsPaidFromIban.has(candidate.contactId)) known = { code: 'iban_known', iban, source: 'earlier_payment' };
      }
      const how = transaction.counterpartyName !== null && candidate.name !== null ? nameCloseness(transaction.counterpartyName, candidate.name) : null;
      if (known !== undefined) reasons.push(known);
      if (how !== null) reasons.push({ code: 'name_close', transactionName: transaction.counterpartyName as string, candidateName: candidate.name as string, how });
      // a nearly equal amount says little: one more sign is needed
      if (near) {
        if (known !== undefined || how !== null || written || days <= NEAR_AMOUNT_MAX_DAYS) step = 6;
      } else if (step === undefined) step = known !== undefined ? 3 : how !== null ? 4 : 5;
    }
    if (step === undefined) return;
    const distance = written ? 0 : days;
    if (written) reasons.push({ code: 'date_in_remittance', date: candidate.date as string });
    if (days !== Number.MAX_SAFE_INTEGER) reasons.push(basis === 'service' ? { code: 'date_distance', days, basis } : { code: 'date_distance', days });
    ranked.push({ candidate, step, reasons, distance, index });
  });
  ranked.sort((a, b) => orderGroup(a) - orderGroup(b) || a.step - b.step || a.distance - b.distance || a.index - b.index);
  return ranked.map(({ candidate, step, reasons }) => ({ candidate, step, reasons }));
}

/** A step 3 or 4 candidate is strong only when its date lies at most this many days from the booking date. */
export const STRONG_MATCH_MAX_DAYS = 60;

/**
 * Which ranked candidate, if any, is a very likely match (ADR-0020, "As built (2026-12-16)"). A hint for the person, nothing is
 * booked by it. Computed on the full ranking: only the first candidate can be strong, and only when the amount is equal.
 *
 *   step 1  strong unless the second candidate is step 1 too
 *   step 3, or step 4 with a name that is equal or contained (not an overlap): strong when the date lies at most
 *           `STRONG_MATCH_MAX_DAYS` days from the booking date (no date: not strong) and no other candidate of step 3 or 4 has the same
 *           date distance; not strong when the transaction has a tax-office or private proposal
 *   step 4 with an overlapping name, or step 5: strong only when the candidate's date stands in the text of the transaction (a card
 *           payment names the day of the purchase) and no other candidate of step 3 to 5 has the date distance 0; not strong when the
 *           transaction has a tax-office or private proposal
 *   step 2  never
 *   step 6  never (and it is no rival of another candidate)
 *
 * A foreign-currency document follows the same rules; it reaches steps 1 and 3 to 5 only when the text names its amount.
 *
 * Returns the index in `ranked` (0 or none).
 */
export function strongMatchIndex(ranked: readonly RankedCandidate[], options: { readonly hasOtherProposal: boolean }): 0 | null {
  const first = ranked[0];
  if (first === undefined) return null;
  const { step } = first;
  if (step === 6) return null;
  if (step === 1) return ranked[1]?.step === 1 ? null : 0;
  const distanceOf = (entry: RankedCandidate): number | null => {
    if (entry.reasons.some((item) => item.code === 'date_in_remittance')) return 0;
    const reason = entry.reasons.find((item): item is Extract<SuggestReason, { code: 'date_distance' }> => item.code === 'date_distance');
    return reason === undefined ? null : reason.days;
  };
  if (step === 2 || options.hasOtherProposal) return null;
  const name = first.reasons.find((item): item is Extract<SuggestReason, { code: 'name_close' }> => item.code === 'name_close');
  const known = step === 3 || (step === 4 && name !== undefined && name.how !== 'overlap');
  if (!known) {
    if (!first.reasons.some((item) => item.code === 'date_in_remittance')) return null;
    // Step 2 is no rival (another amount); a step 3 or 4 candidate (known IBAN or name) is, wherever its date lies.
    return ranked.slice(1).some((other) => other.step >= 3 && other.step <= 5 && (other.step < 5 || distanceOf(other) === 0)) ? null : 0;
  }
  const distance = distanceOf(first);
  if (distance === null || distance > STRONG_MATCH_MAX_DAYS) return null;
  const clash = ranked.slice(1).some((other) => (other.step === 3 || other.step === 4) && distanceOf(other) === distance);
  return clash ? null : 0;
}
