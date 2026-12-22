/**
 * The title of a document of the old system (ADR-0068, section 4). Its heading (`header`) is by default "Rechnung Nr. <number>", often continued with what
 * the document is about: that continuation is the title. A heading of another shape is the title as a whole.
 */
import { cleanText } from './decimal.js';

const TITLE_MAX = 200;

/** The words a standard heading starts with; the longer of two that begin alike comes first. */
const KIND = '(?:Proforma-Rechnung|Stornorechnung|Teilrechnung|Abschlagsrechnung|Anzahlungsrechnung|Schlussrechnung|Rechnung|Angebot|Gutschrift|Kostenvoranschlag|Auftragsbestätigung|Lieferschein|Invoice|Offer|Estimate)';
const SEPARATORS = '[\\s,;:–—|\\-]';
/** A kind word as a whole word, with "zu/zur <kind word>" behind it. */
const LEADING = new RegExp(`^${KIND}(?=$|${SEPARATORS})(?:\\s+(?:zu|zur)\\s+${KIND}(?=$|${SEPARATORS}))?`, 'iu');
const NUMBER_WORD = /^(?:(?:Nr|No)(?:\.|(?![\p{L}]))\s*)?/iu;
const ONLY_KIND = new RegExp(`^${KIND}(?:\\s+(?:Nr|No)\\.?)?$`, 'iu');

const clip = (text: string): string | null => {
  const cut = text.length <= TITLE_MAX ? text : text.slice(0, TITLE_MAX).replace(/[\uD800-\uDBFF]$/u, '');
  return cut.trim() === '' ? null : cut.trim();
};

/** What follows the number of the document at the start of `text`, or null when the number does not stand there as a whole. */
function afterNumber(text: string, number: string): string | null {
  if (!text.startsWith(number)) return null;
  const rest = text.slice(number.length);
  // a hyphen with a digit behind it continues the number
  if (rest !== '' && !/^(?:[\s,;:–—|]|-(?!\d))/u.test(rest)) return null;
  return rest.replace(new RegExp(`^${SEPARATORS}+`, 'u'), '');
}

export function titleOf(header: unknown, number: string | null): string | null {
  const whole = cleanText(header);
  if (whole === null) return null;
  const wanted = cleanText(number);
  if (ONLY_KIND.test(whole) || whole === wanted) return null;
  const kind = LEADING.exec(whole);
  if (kind !== null && wanted !== null) {
    const afterKind = whole.slice(kind[0].length).replace(/^[\s:]+/u, '');
    const rest = afterNumber(afterKind.replace(NUMBER_WORD, ''), wanted) ?? afterNumber(afterKind, wanted);
    if (rest !== null) return rest === '' || ONLY_KIND.test(rest) ? null : clip(rest);
  }
  return clip(whole);
}
