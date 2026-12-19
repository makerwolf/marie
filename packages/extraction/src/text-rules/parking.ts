/**
 * A parking ticket that shows no tax (ADR-0057 "A parking ticket without tax"): the fee for a short-stay zone is a charge of the
 * municipality, and the ticket prints one amount and no word of a tax. A pure function over the text; it says nothing as soon as the
 * text holds any sign of a tax (a word, a percent sign, a VAT id): then the document is read as any other, and a tax that was
 * recognised only in part is not explained away.
 */

/** The words of a parking ticket or fee. A garage ("Parkhaus", "Garage") is not among them: its operator normally charges tax. */
const PARKING_WORD = /(?<!\p{L})(?:parkschein|parkticket|parkgeb(?:ü|ue|u)hr(?:en)?|kurzparkzone|parkometerabgabe|parkabgabe|parkentgelt)(?!\p{L})/iu;

/** Signs of a tax that also stand inside a longer word or between dots ("M.w.St.", "Umsatzsteuer-ID"); on the folded letters and digits of one line. */
const TAX_STEM = /umsatzst|mehrwertst|mwst|steuer|netto|brutto|atu\d{8}/;
/** Short ones, as whole words only ("August" holds "ust"). */
const TAX_WORD = /(?<![\p{L}\p{N}])(?:u\.?\s?st|uid|vat|tax|tva|iva|btw|net|gross)(?![\p{L}])/iu;

/** Words of the ticket that stand for what was paid: "Parkgebühr 3,00", "Bezahlt: 3,00 EUR". */
const PAID_WORD = /(?:geb(?:ü|ue|u)hr|entgelt|abgabe|bezahlt|entrichtet|preis)/iu;
/** A price per time is the tariff, not what was paid: "1,50 EUR/Std", "pro Stunde", "je 30 Min". */
const TARIFF = /\/\s*(?:h|std|stunde|min)|(?<!\p{L})(?:pro|je|tarif|per)(?!\p{L})/iu;

const letters = (text: string): string => text.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/** The word of the document that names it as a parking ticket when no sign of a tax stands anywhere; else null. */
export function parkingWithoutTax(lines: readonly string[]): string | null {
  let word: string | null = null;
  for (const line of lines) {
    if (/%/.test(line) || TAX_WORD.test(line) || TAX_STEM.test(letters(line))) return null;
    word ??= PARKING_WORD.exec(line)?.[0] ?? null;
  }
  return word;
}

/** Whether a line of a parking ticket states, before the amount at `start`, what was paid. */
export function statesParkingFee(line: string, start: number): boolean {
  return PAID_WORD.test(line.slice(0, start)) && !TARIFF.test(line);
}
