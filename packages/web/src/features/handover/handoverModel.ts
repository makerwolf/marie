/** The handover package (ADR-0048 section 7): the choice of the period and the address of the download. */
import { parseDateText } from '../../lib/dateInput';

export interface Period {
  readonly from: string;
  readonly to: string;
}

/** The calendar years the select offers, newest first: this year and the four before. */
export function yearChoices(today: string): number[] {
  const year = Number(today.slice(0, 4));
  return [0, 1, 2, 3, 4].map((back) => year - back);
}

/** The default is the last complete year. */
export function defaultYear(today: string): number {
  return Number(today.slice(0, 4)) - 1;
}

export function yearPeriod(year: number): Period {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export type OwnPeriod = { readonly ok: true; readonly period: Period } | { readonly ok: false; readonly problem: 'incomplete' | 'order' };

/** Two typed dates as a period; `incomplete` while one of them cannot be read yet, `order` when the end lies before the start. */
export function ownPeriod(fromText: string, toText: string): OwnPeriod {
  const from = parseDateText(fromText);
  const to = parseDateText(toText);
  if (!from.ok || !to.ok) return { ok: false, problem: 'incomplete' };
  if (from.iso > to.iso) return { ok: false, problem: 'order' };
  return { ok: true, period: { from: from.iso, to: to.iso } };
}

/** The route that sends the ZIP. The browser follows it as a download, so the file goes to disk without passing through the page. */
export function downloadHref(period: Period): string {
  return `/api/handover-package?from=${period.from}&to=${period.to}`;
}

export const samePeriod = (a: Period | undefined, b: Period | undefined): boolean => a !== undefined && b !== undefined && a.from === b.from && a.to === b.to;

/** Megabytes with one decimal, at least 0.1 for a file that is not empty. */
export function megabytes(bytes: number): number {
  return bytes === 0 ? 0 : Math.max(0.1, Math.round(bytes / 100_000) / 10);
}

export const NOTE_CODES = ['receipts_needs_review', 'receipts_ready_not_booked', 'draft_entries', 'vat_periods_not_submitted', 'inquiries_not_done', 'depreciation_not_posted', 'asset_register_unavailable'] as const;
export type NoteCode = (typeof NOTE_CODES)[number];
export const isNoteCode = (code: string): code is NoteCode => (NOTE_CODES as readonly string[]).includes(code);
