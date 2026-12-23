/**
 * The charges a bank names in the text of a movement ("E-COMM 138,00 ... SPESEN: 2,30"): a card payment abroad is debited as the
 * amount of the invoice plus the bank's own fee. Pure. The text is third-party data: only a labelled amount is read from it, and
 * nothing is booked by it alone.
 */

/** A label counts as a whole word only: "Mahngebühr", "Reisespesen" or "Spesenabrechnung" name something else. */
const LABEL = '(?<!\\p{L})(?:SPESEN|(?:(?:FREMDW(?:Ä|AE)HRUNGS|AUSLANDSEINSATZ|MANIPULATIONS|BEARBEITUNGS))?ENTGELT|GEB(?:Ü|UE)HR(?:EN)?|FEES?|CHARGES?)(?!\\p{L})';
/** "2,30", "2.30", "1.234,56", "1,234.56": exactly two decimals. */
const AMOUNT = '(\\d{1,3}(?:\\.\\d{3})+,\\d{2}|\\d{1,3}(?:,\\d{3})+\\.\\d{2}|\\d+[.,]\\d{2})(?![.,]?\\d)';
const CHARGE = new RegExp(`${LABEL}\\s*:?\\s*(€|[A-Z]{3}(?!\\p{L}))?\\s*${AMOUNT}(?:\\s*(€|[A-Z]{3}(?!\\p{L})))?`, 'giu');

// only a known code written in capitals is a currency after the amount: "2,30 und" or "2,30 VOM" is not
const CURRENCIES: ReadonlySet<string> = new Set(Intl.supportedValuesOf('currency'));

function currencyOf(written: string | undefined): string | undefined {
  if (written === '€') return 'EUR';
  return written !== undefined && CURRENCIES.has(written) ? written : undefined;
}

/**
 * The charges one of the texts names, positive minor units, else null. The first text with a labelled amount decides; two such amounts
 * in it are not told apart, an amount in another currency than the movement's is not converted, and zero is no charge.
 */
export function chargesInText(remittances: readonly string[], currency: string): number | null {
  for (const text of remittances) {
    const found = [...text.matchAll(CHARGE)];
    const [first] = found;
    if (first === undefined) continue;
    if (found.length > 1) return null;
    const [, before, amount, after] = first;
    if ([currencyOf(before), currencyOf(after)].some((written) => written !== undefined && written !== currency)) return null;
    const minor = Number((amount as string).replace(/[.,]/gu, ''));
    return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
  }
  return null;
}

/** What `chargesOf` reads of a bank transaction. */
export interface ChargedTransaction {
  readonly amount: number;
  readonly currency: string;
  readonly remittance: string | null;
  readonly details: ReadonlyArray<{ readonly remittance: string | null }>;
}

/**
 * The charges of a movement as a match can use them: only while nothing of it is linked yet (the text speaks of the whole movement),
 * and for a debit only when something is left for a document beside them.
 */
export function chargesOf(transaction: ChargedTransaction, openAmount: number): number | null {
  if (openAmount !== transaction.amount) return null;
  const texts = [transaction.remittance, ...transaction.details.map((detail) => detail.remittance)].filter((text): text is string => text !== null);
  const charges = chargesInText(texts, transaction.currency);
  return charges !== null && (transaction.amount > 0 || charges < -transaction.amount) ? charges : null;
}
