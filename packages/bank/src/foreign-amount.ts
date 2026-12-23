/**
 * The amount of a document in a foreign currency as a bank writes it into the text of a movement ("E-COMM 50,00 USD ... KURS: 1,25000"):
 * a card payment abroad names what was bought in the currency of the merchant. Pure. The text is third-party data: it is only compared
 * with the amount of a document that exists, and nothing is booked by it alone.
 */

/** A labelled exchange rate. The label counts as a whole word only, the rate has decimals: "Rate 3" is an instalment, not a rate. */
const RATE = /(?<!\p{L})(?:KURS|WECHSELKURS|UMRECHNUNGSKURS|DEVISENKURS|EXCHANGE RATE|FX RATE|RATE)(?!\p{L})\s*:?\s*(\d+[.,]\d+)(?![.,]?\d)/giu;

/** The decimals of a currency (2 for EUR and USD, 0 for JPY, 3 for KWD). */
function digitsOf(currency: string): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** An amount with exactly the decimals of the currency, thousands separated or not: "1.234,56", "1,234.56", "1234.56". */
function amountPattern(digits: number): string {
  if (digits === 0) return '(?:\\d{1,3}(?:\\.\\d{3})+|\\d{1,3}(?:,\\d{3})+|\\d+)';
  const decimals = `\\d{${digits}}`;
  return `(?:\\d{1,3}(?:\\.\\d{3})+,${decimals}|\\d{1,3}(?:,\\d{3})+\\.${decimals}|\\d+[.,]${decimals})`;
}

/** Whether the text names the amount with the currency code directly before or after it. */
function namesAmount(text: string, amount: number, currency: string): boolean {
  const code = `(?<!\\p{L})${currency}(?!\\p{L})`;
  // The amount starts and ends at a number boundary, so it is not a part of a longer number.
  const number = `(?<![\\d'])(?<!\\d[.,])(${amountPattern(digitsOf(currency))})(?![.,']?\\d)`;
  for (const pattern of [`${number}\\s*${code}`, `${code}\\s*${number}`]) {
    for (const match of text.matchAll(new RegExp(pattern, 'gu'))) {
      if (Number((match[1] as string).replace(/[.,]/gu, '')) === amount) return true;
    }
  }
  return false;
}

/** `amount` (minor units) divided or multiplied by the rate, in the minor units of the movement, half up. */
function converted(amount: number, fromDigits: number, rate: string, toDigits: number): bigint[] {
  const [whole = '', fraction = ''] = rate.split('.');
  const scaled = BigInt(`${whole}${fraction}`);
  if (scaled === 0n) return [];
  const scale = 10n ** BigInt(fraction.length);
  const from = 10n ** BigInt(fromDigits);
  const to = 10n ** BigInt(toDigits);
  const round = (numerator: bigint, denominator: bigint): bigint => (2n * numerator + denominator) / (2n * denominator);
  return [round(BigInt(amount) * scale * to, scaled * from), round(BigInt(amount) * scaled * to, scale * from)];
}

export interface ForeignAmount {
  /** The rate the text names, a dot as decimal separator, when it explains the movement. */
  readonly rate?: string;
  /** The document's part of the movement, in its minor units: what the amount comes to at that rate, give or take one. */
  readonly converted?: number;
}

/** What of a movement the foreign amount is compared with. */
export interface ForeignMovement {
  /** What is still open of it, positive. */
  readonly remaining: number;
  /** The charges the bank names in the text (`chargesOf`), else null. */
  readonly charges: number | null;
  /** Money received: the charges were taken off the document's amount rather than added to it. */
  readonly credit: boolean;
  /** The currency of the movement; absent: one with two decimals. */
  readonly currency?: string | undefined;
}

/**
 * Null unless one of the texts names exactly the wanted amount with its currency code. `rate` and `converted` are added when that same
 * text names one labelled rate, and the amount divided or multiplied by it is the document's part of the movement within one minor unit.
 */
export function foreignAmountInText(remittances: readonly string[], wanted: { readonly amount: number; readonly currency: string }, movement: ForeignMovement): ForeignAmount | null {
  if (!/^[A-Z]{3}$/u.test(wanted.currency) || !Number.isSafeInteger(wanted.amount) || wanted.amount <= 0) return null;
  const text = remittances.find((candidate) => namesAmount(candidate, wanted.amount, wanted.currency));
  if (text === undefined) return null;
  const rates = [...text.matchAll(RATE)];
  if (rates.length !== 1) return {};
  const rate = (rates[0]?.[1] as string).replace(',', '.');
  const charges = movement.charges ?? 0;
  const part = movement.credit ? movement.remaining + charges : movement.remaining - charges;
  if (part <= 0) return {};
  const explains = converted(wanted.amount, digitsOf(wanted.currency), rate, movement.currency === undefined ? 2 : digitsOf(movement.currency)).some((value) => {
    const off = value - BigInt(part);
    return off >= -1n && off <= 1n;
  });
  return explains ? { rate, converted: part } : {};
}
