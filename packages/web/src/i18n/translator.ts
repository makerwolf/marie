/** The translator: message keys with ICU formatting (FormatJS `intl-messageformat`), and the locale-bound formatters. No React in here. */
import { IntlMessageFormat } from 'intl-messageformat';
import { de } from './messages-de';
import { en } from './messages-en';
import {
  formatAmount,
  formatBasisPoints,
  formatDate,
  formatMonth,
  formatDateTime,
  formatMoney,
  formatNumber,
  type Locale,
} from './format';

export type MessageKey = keyof typeof de;
export type MessageValues = Readonly<Record<string, string | number | boolean | Date | null | undefined>>;
export type Messages = Readonly<Record<MessageKey, string>>;

export const MESSAGES: Readonly<Record<Locale, Messages>> = { 'de-AT': de, en };

export interface Translator {
  readonly locale: Locale;
  t(key: MessageKey, values?: MessageValues): string;
  /** True when a message with this key exists (keys built from server values, such as a scheme key, may not). */
  has(key: string): key is MessageKey;
  money(minor: number, currency: string): string;
  amount(minor: number, currency: string): string;
  number(value: number, options?: Intl.NumberFormatOptions): string;
  percentBp(bp: number): string;
  date(isoDate: string, style?: 'short' | 'medium' | 'long' | 'full'): string;
  dateTime(isoInstant: string): string;
  month(isoDate: string): string;
}

const formatCache = new Map<string, IntlMessageFormat>();

function compiled(locale: Locale, key: MessageKey): IntlMessageFormat {
  const cacheKey = `${locale}\u0000${key}`;
  let format = formatCache.get(cacheKey);
  if (format === undefined) {
    format = new IntlMessageFormat(MESSAGES[locale][key], locale === 'de-AT' ? 'de-AT' : 'en-GB');
    formatCache.set(cacheKey, format);
  }
  return format;
}

export function createTranslator(locale: Locale): Translator {
  return {
    locale,
    has: (key): key is MessageKey => key in MESSAGES[locale],
    t(key, values) {
      try {
        const result = compiled(locale, key).format(values as Record<string, string | number | boolean | Date | null | undefined> | undefined);
        return Array.isArray(result) ? result.join('') : String(result);
      } catch {
        // A missing value must not blank the screen: show the raw message.
        return MESSAGES[locale][key];
      }
    },
    money: (minor, currency) => formatMoney(minor, currency, locale),
    amount: (minor, currency) => formatAmount(minor, currency, locale),
    number: (value, options) => formatNumber(value, locale, options),
    percentBp: (bp) => formatBasisPoints(bp, locale),
    date: (isoDate, style) => formatDate(isoDate, locale, style),
    dateTime: (isoInstant) => formatDateTime(isoInstant, locale),
    month: (isoDate) => formatMonth(isoDate, locale),
  };
}
