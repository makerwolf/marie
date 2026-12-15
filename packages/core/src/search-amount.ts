import type { MinorUnits } from '@marie/country-api';

/**
 * A search word read as an amount (ADR-0053 section 11): `49,90`, `49.90`, `1.234,56`, `1,234.56`, `1.234.567` and `120` are
 * amounts, in minor units of a currency with two decimals. A word that could mean two things (`1.234`: a thousand or one and a
 * bit?) or that is no number is no amount: `undefined`, and the search treats it as text only. The same reading as the amount
 * fields of the web app (`parseMoneyText`), without currency marks and without a sign.
 */
export function searchAmountOf(word: string): MinorUnits | undefined {
  if (!/^\d[\d.,]*$/u.test(word)) return undefined;
  const separator = Math.max(word.lastIndexOf('.'), word.lastIndexOf(','));
  let whole = word;
  let fraction = '';
  if (separator >= 0) {
    const after = word.slice(separator + 1);
    const mark = word[separator] as string;
    const other = mark === ',' ? '.' : ',';
    const marksOfThisKind = word.split(mark).length - 1;
    const otherPresent = word.includes(other);
    if (after.length === 3 && !otherPresent && marksOfThisKind === 1) return undefined;
    if (marksOfThisKind > 1 && !otherPresent) {
      if (!word.split(mark).slice(1).every((group) => group.length === 3)) return undefined;
      whole = word.split(mark).join('');
    } else {
      if (after.length === 0 || after.length > 2) return undefined;
      whole = word.slice(0, separator).split(other).join('');
      fraction = after;
    }
  }
  if (!/^\d+$/u.test(whole) || whole.length > 9) return undefined;
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
