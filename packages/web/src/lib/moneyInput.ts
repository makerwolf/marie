/**
 * Amounts as people type them: reading a text into the integer minor units the server wants. It decides which number was
 * meant (`12,50`, `12.50`, `1.234,56`, `1,234.56`) and refuses what could mean two things (`1.234`: a thousand or one and a
 * bit?) so nothing is guessed; it does no calculation with money. Every amount of the invoice screens is read here.
 */
export type MoneyParse = { readonly ok: true; readonly minor: number } | { readonly ok: false; readonly code: 'empty' | 'invalid' | 'ambiguous' | 'tooMany' };

export function parseMoneyText(text: string): MoneyParse {
  const trimmed = text.replace(/\s|€|EUR/giu, '');
  if (trimmed === '') return { ok: false, code: 'empty' };
  if (!/^\d[\d.,]*$/u.test(trimmed)) return { ok: false, code: 'invalid' };
  const lastDot = trimmed.lastIndexOf('.');
  const lastComma = trimmed.lastIndexOf(',');
  const separator = Math.max(lastDot, lastComma);
  let whole = trimmed;
  let fraction = '';
  if (separator >= 0) {
    const after = trimmed.slice(separator + 1);
    const mark = trimmed[separator] as string;
    const marksOfThisKind = trimmed.split(mark).length - 1;
    const other = mark === ',' ? '.' : ',';
    const otherPresent = trimmed.includes(other);
    if (after.length === 3 && !otherPresent && marksOfThisKind === 1) return { ok: false, code: 'ambiguous' };
    if (marksOfThisKind > 1 && !otherPresent) {
      // 1.234.567: only thousands separators.
      if (!trimmed.split(mark).slice(1).every((group) => group.length === 3)) return { ok: false, code: 'invalid' };
      whole = trimmed.split(mark).join('');
    } else {
      if (after.length === 0 || after.length > 2) return { ok: false, code: after.length > 2 ? 'tooMany' : 'invalid' };
      whole = trimmed.slice(0, separator).split(other).join('');
      if (!/^\d+$/u.test(whole)) return { ok: false, code: 'invalid' };
      fraction = after;
    }
  }
  if (!/^\d+$/u.test(whole) || whole.length > 9) return { ok: false, code: 'invalid' };
  return { ok: true, minor: Number(whole) * 100 + Number(fraction.padEnd(2, '0')) };
}

export type PercentParse = { readonly ok: true; readonly basisPoints: number } | { readonly ok: false; readonly code: 'empty' | 'invalid' | 'range' };

/** `10`, `7,5`, `12.5 %` to basis points (1000 is 10 %), at most two decimals; between 0.01 % and 100 %. */
export function parsePercentText(text: string): PercentParse {
  const trimmed = text.replace(/\s|%/gu, '').replace(',', '.');
  if (trimmed === '') return { ok: false, code: 'empty' };
  if (!/^\d{1,3}(\.\d{1,2})?$/u.test(trimmed)) return { ok: false, code: 'invalid' };
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return basisPoints < 1 || basisPoints > 10_000 ? { ok: false, code: 'range' } : { ok: true, basisPoints };
}

/** A quantity as the server reads it: a positive decimal with up to three places; `,` or `.`. */
export function isQuantityText(text: string): boolean {
  return /^\d{1,9}([.,]\d{1,3})?$/u.test(text.trim()) && Number(text.trim().replace(',', '.')) > 0;
}

/** Minor units back into the text of an input (`12,50` / `12.50`), for editing a stored value. No grouping. */
export function minorToInput(minor: number, locale: string): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const separator = locale === 'en' ? '.' : ',';
  return `${sign}${Math.trunc(abs / 100)}${separator}${String(abs % 100).padStart(2, '0')}`;
}

/** Basis points back into the text of a percent input. */
export function basisPointsToInput(bp: number, locale: string): string {
  const separator = locale === 'en' ? '.' : ',';
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  return rest === 0 ? String(whole) : `${whole}${separator}${String(rest).padStart(2, '0').replace(/0$/u, '')}`;
}
