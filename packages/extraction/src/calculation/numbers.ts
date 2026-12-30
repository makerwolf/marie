/**
 * The numbers a few words hold, in German and English, as digits or as words ("fünf", "dreieinhalb", "14.500", "zwei Meter fünfzig", "three quarters").
 * The calculator accepts a number as told only if it stands in the words the model quotes (ADR-0079 section 3), so a reading that is unsure is left out:
 * the number is then shown as assumed, which is the safe side.
 */

const GERMAN_ONES: Readonly<Record<string, number>> = {
  ein: 1, eins: 1, eine: 1, einen: 1, einem: 1, einer: 1, eines: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
};
const GERMAN_TEENS: Readonly<Record<string, number>> = {
  zehn: 10, elf: 11, zwolf: 12, dreizehn: 13, vierzehn: 14, funfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19,
};
const GERMAN_TENS: Readonly<Record<string, number>> = {
  zwanzig: 20, dreissig: 30, vierzig: 40, funfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90,
};
const ENGLISH_ONES: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const ENGLISH_TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Words that are a number of their own. */
const SINGLE: Readonly<Record<string, number>> = { anderthalb: 1.5, doppelt: 2, doppelte: 2, beide: 2, beiden: 2, both: 2, once: 1, twice: 2 };
const SIGNS: Readonly<Record<string, number>> = { '½': 0.5, '¼': 0.25, '¾': 0.75 };
/** "zu zweit": how many people. Other ordinals ("dritter Stock") are no quantity and are not read. */
const TOGETHER: Readonly<Record<string, number>> = { zweit: 2, dritt: 3, viert: 4, funft: 5, sechst: 6 };

const ARTICLE = /^(?:ein(?:e[nmrs]?)?|an?|one|den|the)$/u;
const HALF = /^(?:halb(?:e[nmrs]?)?|half)$/u;
const WHOLE = /^(?:ganz(?:e[nmrs]?)?|full|whole)$/u;
const QUARTER = /^(?:viertel|quarters?)(?:stunden?)?$/u;
const BIG_UNIT = /^(?:meter[n]?|m|euro|eur|metres?|meters?|euros?)$/u;

/** Lower case, no accents, "ß" as "ss": "Fünfzig" becomes "funfzig". */
export function foldText(text: string): string {
  return text.toLowerCase().replaceAll('ß', 'ss').normalize('NFD').replace(/\p{M}/gu, '');
}

function germanBelowHundred(word: string): number | undefined {
  const direct = GERMAN_ONES[word] ?? GERMAN_TEENS[word] ?? GERMAN_TENS[word];
  if (direct !== undefined) return direct;
  for (const [tens, value] of Object.entries(GERMAN_TENS)) {
    if (!word.endsWith(`und${tens}`)) continue;
    const ones = GERMAN_ONES[word.slice(0, -(tens.length + 3))];
    if (ones !== undefined) return value + ones;
  }
  return undefined;
}

function germanBelowThousand(word: string): number | undefined {
  const at = word.indexOf('hundert');
  if (at < 0) return germanBelowHundred(word);
  const hundreds = at === 0 ? 1 : GERMAN_ONES[word.slice(0, at)];
  const rest = word.slice(at + 7).replace(/^und(?=.)/u, '');
  const below = rest === '' ? 0 : germanBelowHundred(rest);
  return hundreds === undefined || below === undefined ? undefined : hundreds * 100 + below;
}

function germanWhole(word: string): number | undefined {
  const at = word.indexOf('tausend');
  if (at < 0) return germanBelowThousand(word);
  const thousands = at === 0 ? 1 : germanBelowThousand(word.slice(0, at));
  const rest = word.slice(at + 7).replace(/^und(?=.)/u, '');
  const below = rest === '' ? 0 : germanBelowThousand(rest);
  return thousands === undefined || below === undefined ? undefined : thousands * 1000 + below;
}

/** One German word: "zweiundsechzig", "dreieinhalb", "eindreiviertel", "Dreiviertelstunde", "zweimal". */
function germanWord(word: string): number | undefined {
  const stem = word.replace(/(?:stunden?|mal|fach(?:e[nmrs]?)?|stundig(?:e[nmrs]?)?|tagig(?:e[nmrs]?)?)$/u, '');
  if (stem === '') return undefined;
  if (stem === 'dreiviertel') return 0.75;
  for (const [suffix, part] of [['einhalb', 0.5], ['dreiviertel', 0.75], ['einviertel', 0.25]] as const) {
    if (!stem.endsWith(suffix) || stem === suffix) continue;
    const whole = germanWhole(stem.slice(0, -suffix.length));
    if (whole !== undefined) return whole + part;
  }
  return germanWhole(stem);
}

/** "14.500" and "1,234" are thousands, "2,60" and "2.60" decimals. Three digits after one separator are read as thousands only. */
function digits(token: string): number | undefined {
  const separators = [...token.matchAll(/[.,]/gu)].map((match) => match[0]);
  if (separators.length === 0) return Number(token);
  const last = separators.at(-1) as string;
  const cut = token.lastIndexOf(last);
  const tail = token.slice(cut + 1);
  const head = token.slice(0, cut);
  const groups = (part: string): boolean => /^\d{1,3}(?:[.,]\d{3})*$/u.test(part) || /^\d+$/u.test(part);
  if (tail.length === 3 && !/^0+$/u.test(head) && separators.every((separator) => separator === last) && groups(head)) return Number(token.replace(/[.,]/gu, ''));
  if (separators.length > 1 && separators.slice(0, -1).includes(last)) return undefined;
  return groups(head) ? Number(`${head.replace(/[.,]/gu, '')}.${tail}`) : undefined;
}

interface Read {
  readonly values: readonly number[];
  readonly length: number;
}

/** English numbers of several words: "two hundred and fifty", "twenty-five". */
function englishAt(tokens: readonly string[], start: number): Read | undefined {
  let total = 0;
  let group = 0;
  let at = start;
  let end = start;
  let last: 'none' | 'ones' | 'tens' | 'scale' = 'none';
  while (at < tokens.length) {
    const token = tokens[at] as string;
    if (token === 'and' && last === 'scale') {
      at += 1;
      continue;
    }
    const ones = ENGLISH_ONES[token];
    const tens = ENGLISH_TENS[token];
    if (ones !== undefined && (last === 'none' || last === 'scale' || (last === 'tens' && ones < 10))) {
      group += ones;
      last = 'ones';
    } else if (tens !== undefined && (last === 'none' || last === 'scale')) {
      group += tens;
      last = 'tens';
    } else if (token === 'hundred' && last !== 'scale') {
      group = (group === 0 ? 1 : group) * 100;
      last = 'scale';
    } else if (token === 'thousand' && total === 0) {
      total = (group === 0 ? 1 : group) * 1000;
      group = 0;
      last = 'scale';
    } else break;
    at += 1;
    end = at;
  }
  return end === start ? undefined : { values: [total + group], length: end - start };
}

function plainAt(tokens: readonly string[], at: number): Read | undefined {
  const token = tokens[at] as string;
  if (/^\d+\/\d+$/u.test(token)) {
    const [a, b] = token.split('/').map(Number) as [number, number];
    return a > 0 && a < b && b <= 4 ? { values: [a / b], length: 1 } : undefined;
  }
  if (/^\d/u.test(token)) {
    const value = digits(token);
    return value === undefined ? undefined : { values: [value], length: 1 };
  }
  const single = SIGNS[token] ?? SINGLE[token];
  if (single !== undefined) return { values: [single], length: 1 };
  const english = englishAt(tokens, at);
  if (english !== undefined) return english;
  const german = germanWord(token);
  if (german !== undefined) return { values: [german], length: 1 };
  return /^an?$/u.test(token) ? { values: [1], length: 1 } : undefined;
}

/** A number and what belongs to it, the longest reading first, so that "eine halbe Stunde" is a half and not also one. */
function readAt(tokens: readonly string[], at: number): Read | undefined {
  const token = tokens[at] as string;
  const next = tokens[at + 1] ?? '';
  if (token === 'zu' && TOGETHER[next] !== undefined) return { values: [TOGETHER[next]], length: 2 };
  if (ARTICLE.test(token)) {
    if (HALF.test(next)) return { values: [0.5], length: 2 };
    if (WHOLE.test(next)) return { values: [1], length: 2 };
    if (QUARTER.test(next)) return { values: [0.25, 25], length: 2 };
    if (germanWord(next) === 0.75) return { values: [0.75], length: 2 };
    if (next === 'dutzend' || next === 'dozen') return { values: [12], length: 2 };
  }
  if (HALF.test(token)) {
    if (/^an?$/u.test(next)) return { values: [0.5], length: 2 };
    // "halb acht" is a time of day
    const hour = token === 'halb' && next !== '' ? plainAt(tokens, at + 1) : undefined;
    if (hour !== undefined && (hour.values[0] as number) <= 24) return { values: [(hour.values[0] as number) - 0.5], length: 1 + hour.length };
    return { values: [0.5], length: 1 };
  }
  if (WHOLE.test(token)) return { values: [1], length: 1 };
  if (token === 'halfte') return { values: [0.5, 50], length: 1 };
  if (token === 'dutzend' || token === 'dozen') return { values: [12], length: 1 };
  const plain = plainAt(tokens, at);
  if (plain === undefined) return QUARTER.test(token) ? { values: [0.25, 25], length: 1 } : undefined;
  const value = plain.values[0] as number;
  const after = at + plain.length;
  if (QUARTER.test(tokens[after] ?? '') && value < 4) return { values: [value / 4], length: plain.length + 1 };
  // "one and a half", "1 1/2", "1 ½"
  if (tokens[after] === 'and' && ARTICLE.test(tokens[after + 1] ?? '') && tokens[after + 2] === 'half') return { values: [value + 0.5], length: plain.length + 3 };
  if (Number.isInteger(value) && /^(?:\d+\/\d+|[½¼¾])$/u.test(tokens[after] ?? '')) {
    const part = plainAt(tokens, after);
    if (part !== undefined) return { values: [value + (part.values[0] as number)], length: plain.length + 1 };
  }
  // "zwei Meter fünfzig", "3 Euro 80"
  if (Number.isInteger(value) && BIG_UNIT.test(tokens[after] ?? '') && after + 1 < tokens.length) {
    const cents = plainAt(tokens, after + 1);
    const small = cents?.values[0];
    if (cents !== undefined && small !== undefined && Number.isInteger(small) && small >= 10 && small < 100) return { values: [value + small / 100], length: plain.length + 1 + cents.length };
  }
  return plain;
}

/** Every number the words hold. Several readings of one word ("zur Hälfte": 0.5 or 50 %) are all in the list. */
export function numbersIn(words: string): readonly number[] {
  const found: number[] = [];
  // Nothing is read across a punctuation mark: "3 Meter, 20 Stück" is not 3,20 m. A mark inside a number ("1.234,56") has no space after it.
  for (const segment of foldText(words).split(/[.,;:!?()]+(?=\s|$)|\n|\s[-–—]\s/u)) {
    const tokens = segment.match(/\d+\/\d+|\d+(?:[.,]\d+)*|[½¼¾]|\p{L}+/gu) ?? [];
    for (let at = 0; at < tokens.length; ) {
      const read = readAt(tokens, at);
      if (read === undefined) at += 1;
      else {
        found.push(...read.values);
        at += read.length;
      }
    }
  }
  return [...new Set(found.map((value) => Math.round(value * 1e6) / 1e6))];
}

/** Whether the number stands in the words. Thirds are compared to three decimals. */
export function holdsNumber(words: string, value: number): boolean {
  return numbersIn(words).some((number) => Math.abs(number - value) < 0.0005);
}

const spaced = (text: string): string => foldText(text).replace(/[„“”"'‚‘’«»]/gu, '').replace(/\s+/gu, ' ').trim();

/** Whether the words stand in the text one after the other, as whole words; case, accents, quotation marks and spacing do not matter. */
export function standsIn(text: string, words: string): boolean {
  const needle = spaced(words).replace(/^[\s.,;:!?…]+|[\s.,;:!?…]+$/gu, '');
  if (needle === '') return false;
  const hay = spaced(text);
  const letter = /[\p{L}\d]/u;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = hay[at - 1] ?? ' ';
    const after = hay[at + needle.length] ?? ' ';
    // "5" must not be found in "2,5" or "5.800", nor "2" in "1/2"
    const cutNumber = (/\d/u.test(needle[0] as string) && /[.,/]/u.test(before) && /\d/u.test(hay[at - 2] ?? '')) || (/\d$/u.test(needle) && /[.,/]/u.test(after) && /\d/u.test(hay[at + needle.length + 1] ?? ''));
    if (!letter.test(before) && !letter.test(after) && !cutNumber) return true;
  }
  return false;
}
