/**
 * The number series of the old system as a proposal for the number series of MARIE (spike notes 0017, "Number series taken over").
 * Read from `undocumented_SevSequence.json`: records with the text fields `forObject`, `type`, `format` and `nextSequence`.
 * Pure: no country module (the limits of length and characters are checked by `number_sequence.set`) and no database.
 *
 * A format of the old system is literal characters plus tokens that start with `%`: `%NUMBER` (the counter), `%YY` and `%YYYY`
 * (the year). Anything else is not converted: the person sets the series by hand.
 */
import { scalarText } from './decimal.js';
import type { InvoiceNumberFormat } from './open-invoices.js';

/** The scopes of MARIE that a series of the old system can feed, with the record that feeds each. */
export const SERIES_SOURCES = {
  invoice: { forObject: 'Invoice', type: 'RE' },
  estimate: { forObject: 'Order', type: 'AN' },
} as const;
export type SeriesScope = keyof typeof SERIES_SOURCES;

/** Why a scope has no proposal. `sequence_missing`: the export has no such record (or no such file). */
export type SeriesNoProposal = 'sequence_missing' | 'sequence_ambiguous' | 'sequence_format_unknown' | 'sequence_next_unreadable' | 'sequence_counter_too_wide';

export type SeriesProposal =
  | { readonly status: 'none'; readonly reason: SeriesNoProposal }
  | {
      readonly status: 'proposal';
      /** A pattern of MARIE (`{YYYY}`, `{YY}`, one `{seq:N}`). */
      readonly pattern: string;
      readonly reset: 'never';
      readonly nextValue: number;
    };

export interface SeriesProposals {
  readonly invoice: SeriesProposal;
  readonly estimate: SeriesProposal;
}

interface ConvertedFormat {
  /** The pattern with the counter width not yet chosen: `{seq:#}`. */
  readonly template: string;
  /** What may stand before the counter, as printed (the year as digits). */
  readonly before: RegExp;
  readonly after: RegExp;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The old format as a template of MARIE and the patterns of what a printed number has before and after its counter; `null` when it cannot be converted. */
export function convertFormat(format: string): ConvertedFormat | null {
  const parts = format.split(/(%[A-Za-z]*)/u);
  let template = '';
  let before = '^';
  let after = '';
  let counters = 0;
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) {
      // literal characters: no brace (it would be read as a token of MARIE), no lone percent sign
      if (/[{}%]/u.test(part)) return null;
      template += part;
      if (counters === 0) before += escapeRegExp(part);
      else after += escapeRegExp(part);
      continue;
    }
    if (part === '%NUMBER') {
      counters += 1;
      template += '{seq:#}';
    } else if (part === '%YY' || part === '%YYYY') {
      template += part === '%YY' ? '{YY}' : '{YYYY}';
      const digits = part === '%YY' ? '(\\d{2})' : '(\\d{4})';
      if (counters === 0) before += digits;
      else after += digits;
    } else return null;
  }
  if (counters !== 1) return null;
  return { template, before: new RegExp(`${before}$`, 'u'), after: new RegExp(`^${after}$`, 'u') };
}

/** The pattern of MARIE with a counter of `width` digits. */
const withWidth = (template: string, width: number): string => template.replace('{seq:#}', `{seq:${width}}`);

interface OldSequence {
  readonly forObject: string | null;
  readonly type: string | null;
  readonly format: string | null;
  readonly nextSequence: string | null;
}

const readSequence = (row: unknown): OldSequence => {
  const record = (typeof row === 'object' && row !== null ? row : {}) as Record<string, unknown>;
  return { forObject: scalarText(record['forObject']), type: scalarText(record['type']), format: scalarText(record['format']), nextSequence: scalarText(record['nextSequence']) };
};

/**
 * The proposal for one scope. `formats`: the number formats of the issued old numbers that belong to the scope (the invoices for `invoice`;
 * `null` or empty for a scope whose numbers the export does not have: the digits of `nextSequence` give the width and the next value is `nextSequence`).
 * `year`: the year MARIE's next document is dated in (the year of the cut-over day).
 */
export function proposeSeries(rows: readonly unknown[], scope: SeriesScope, formats: readonly InvoiceNumberFormat[] | null, year: number): SeriesProposal {
  const source = SERIES_SOURCES[scope];
  const records = rows.map(readSequence).filter((row) => row.forObject === source.forObject && row.type === source.type);
  if (records.length === 0) return { status: 'none', reason: 'sequence_missing' };
  const first = records[0] as OldSequence;
  if (records.some((record) => record.format !== first.format || record.nextSequence !== first.nextSequence)) return { status: 'none', reason: 'sequence_ambiguous' };
  const converted = first.format === null ? null : convertFormat(first.format);
  if (converted === null) return { status: 'none', reason: 'sequence_format_unknown' };
  const digits = first.nextSequence;
  if (digits === null || !/^\d{1,15}$/u.test(digits)) return { status: 'none', reason: 'sequence_next_unreadable' };
  const next = Number(digits);
  if (!Number.isSafeInteger(next) || next < 1) return { status: 'none', reason: 'sequence_next_unreadable' };

  // The issued numbers that fit the format, the year being any year (for the width of the counter).
  const fitting = (formats ?? []).flatMap((format) => {
    const before = converted.before.exec(format.prefix);
    if (before === null || !converted.after.test(format.suffix)) return [];
    return [{ format, year: before[1] === undefined ? null : Number(before[1]) }];
  });
  const yearDigits = converted.template.includes('{YYYY}') ? 4 : 2;
  const newest = fitting.reduce<(typeof fitting)[number] | undefined>((best, candidate) => (best === undefined || (candidate.year ?? 0) > (best.year ?? 0) ? candidate : best), undefined);
  const width = newest === undefined ? digits.length : newest.format.width;
  if (width > 9) return { status: 'none', reason: 'sequence_counter_too_wide' };
  // The next value is the old system's own counter. The issued numbers only guard against a collision, and a number with a year in it can
  // only collide with the numbers of the same year: a counter that the person set back at the turn of a year is taken as it is.
  const collides = (candidate: (typeof fitting)[number]): boolean => candidate.year === null || candidate.year === (yearDigits === 2 ? year % 100 : year);
  const highest = fitting.filter(collides).reduce((most, candidate) => Math.max(most, candidate.format.highestAllCounter), 0);
  return { status: 'proposal', pattern: withWidth(converted.template, width), reset: 'never', nextValue: Math.max(next, highest + 1) };
}

/**
 * The proposals for the scopes `invoice` (counter width from the old invoice numbers) and `estimate` (counter width from the old estimate numbers, the digits
 * of `nextSequence` when the export has none). The next value of both is never at or below the highest old number of the year of the cut-over.
 */
export function proposeSeriesAll(rows: readonly unknown[], invoiceFormats: readonly InvoiceNumberFormat[], estimateFormats: readonly InvoiceNumberFormat[], year: number): SeriesProposals {
  return { invoice: proposeSeries(rows, 'invoice', invoiceFormats, year), estimate: proposeSeries(rows, 'estimate', estimateFormats, year) };
}

/** The pattern of a number series as the sample it prints: `{YYYY}`, `{YY}` and `{seq:N}` are the only tokens. The package knows no country. */
export function sampleOf(pattern: string, counter: number, year: number): string {
  return pattern.replace(/\{(YYYY|YY|seq:[1-9])\}/g, (_whole, token: string) => {
    if (token === 'YYYY') return String(year).padStart(4, '0');
    if (token === 'YY') return String(year % 100).padStart(2, '0');
    return String(counter).padStart(Number(token.slice(4)), '0');
  });
}
