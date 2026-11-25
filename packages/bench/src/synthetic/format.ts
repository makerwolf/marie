import type { DateStyle, Language } from './spec.js';

export function formatDate(iso: string, style: DateStyle): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  if (style === 'iso') return iso;
  return style === 'dot' ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
}

const SYMBOLS: Readonly<Record<string, string>> = { EUR: '€', USD: '$' };

/** Digits only, with grouping: de "1.234,56", en "1,234.56". */
export function formatNumber(minor: number, language: Language): string {
  const abs = Math.abs(minor);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, language === 'de' ? '.' : ',');
  const cents = String(abs % 100).padStart(2, '0');
  return `${minor < 0 ? '-' : ''}${whole}${language === 'de' ? ',' : '.'}${cents}`;
}

/** de: "1.234,56 €"; en: "€1,234.56" (a minus sign goes in front of everything). */
export function formatMoney(minor: number, language: Language, currency: string): string {
  const symbol = SYMBOLS[currency] ?? currency;
  const number = formatNumber(Math.abs(minor), language);
  const sign = minor < 0 ? '-' : '';
  return language === 'de' ? `${sign}${number} ${symbol}` : `${sign}${symbol}${number}`;
}

export function formatRate(rateBp: number, language: Language): string {
  const percent = rateBp / 100;
  const text = Number.isInteger(percent) ? String(percent) : percent.toFixed(1).replace('.', language === 'de' ? ',' : '.');
  return `${text} %`;
}

/** ISO date n days after the given one. Works on calendar days only; no clock involved. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function lastDayOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}
