/**
 * Hints about the receipts of recurring bills (ADR-0044 point 6, slice 3): pure computation over what the repository lists, no clock and no storage.
 *
 *   1. `overdue`: a receipt of a series that is neither booked nor rejected and whose due date lies more than `OVERDUE_AFTER_DAYS` days back.
 *   2. `waiting_for_document`: a receipt of a series of the kind `per_period` that has no file and is neither booked nor rejected.
 *   3. `stalled`: a running series whose three newest receipts of a period are all in list 1 (a contract that ended unnoticed piles up receipts).
 *
 * A period can have two receipts (a rejected one that a captured receipt replaced, and the captured one): the one that is not rejected stands for
 * the period; a period with rejected receipts only is shown by one of them and never counts as overdue.
 */
import type { ReceiptStatus, SeriesKind, SeriesPeriodReceipt } from './repository.js';
import { addDays } from './series-periods.js';

/** A receipt is overdue once its due date lies more than this many days back (the tolerance of ADR-0044 point 6). */
export const OVERDUE_AFTER_DAYS = 7;
/** A running series is stalled when this many of its newest receipts are overdue. */
export const STALLED_AFTER_RECEIPTS = 3;
/** At most this many items per kind in the answer; the counts are complete. */
export const HINT_ITEMS_PER_KIND = 20;

export interface HintSeries {
  readonly id: string;
  readonly name: string;
  readonly kind: SeriesKind | null;
  /** Kind, first period and a template, and not ended on the day. */
  readonly running: boolean;
}

export interface HintItem {
  readonly receiptId: string;
  readonly seriesId: string;
  readonly seriesName: string;
  readonly period: string;
  readonly dueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
}

export interface HintList {
  readonly count: number;
  readonly items: readonly HintItem[];
}

export interface SeriesHints {
  readonly overdueAfterDays: number;
  readonly overdue: HintList;
  readonly waitingForDocument: HintList;
  readonly stalled: HintList;
}

/** Statuses of a receipt that still waits for someone: not booked, not rejected (an imported or duplicate receipt never waits). */
const WAITING: ReadonlySet<ReceiptStatus> = new Set<ReceiptStatus>(['inbox', 'needs_review', 'ready']);

const toItem = (receipt: SeriesPeriodReceipt, series: HintSeries): HintItem => ({
  receiptId: receipt.id,
  seriesId: series.id,
  seriesName: series.name,
  period: receipt.period,
  dueDate: receipt.dueDate,
  grossTotal: receipt.grossTotal,
  currency: receipt.currency,
});

const list = (items: HintItem[]): HintList => ({ count: items.length, items: items.slice(0, HINT_ITEMS_PER_KIND) });

export function computeSeriesHints(today: string, series: readonly HintSeries[], receipts: readonly SeriesPeriodReceipt[]): SeriesHints {
  const limit = addDays(today, -OVERDUE_AFTER_DAYS);
  const isOverdue = (receipt: SeriesPeriodReceipt): boolean => WAITING.has(receipt.status) && receipt.dueDate !== null && receipt.dueDate < limit;
  const byId = new Map(series.map((entry) => [entry.id, entry]));

  // the receipt that stands for each period of each series: one that is not rejected, else a rejected one
  const standing = new Map<string, Map<string, SeriesPeriodReceipt>>();
  for (const receipt of receipts) {
    if (!byId.has(receipt.seriesId)) continue;
    const periods = standing.get(receipt.seriesId) ?? new Map<string, SeriesPeriodReceipt>();
    standing.set(receipt.seriesId, periods);
    const known = periods.get(receipt.period);
    if (known === undefined || (known.status === 'rejected' && receipt.status !== 'rejected')) periods.set(receipt.period, receipt);
  }

  const overdue: HintItem[] = [];
  const waiting: HintItem[] = [];
  const stalled: HintItem[] = [];
  for (const entry of series) {
    const periods = [...(standing.get(entry.id)?.values() ?? [])].sort((a, b) => a.period.localeCompare(b.period));
    for (const receipt of periods) {
      if (isOverdue(receipt)) overdue.push(toItem(receipt, entry));
      if (entry.kind === 'per_period' && !receipt.hasFile && WAITING.has(receipt.status)) waiting.push(toItem(receipt, entry));
    }
    const newest = periods.slice(-STALLED_AFTER_RECEIPTS);
    if (entry.running && newest.length === STALLED_AFTER_RECEIPTS && newest.every(isOverdue)) {
      const last = newest[newest.length - 1];
      if (last !== undefined) stalled.push(toItem(last, entry));
    }
  }
  // the oldest due date first: what has waited longest
  overdue.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.period.localeCompare(b.period) || a.seriesName.localeCompare(b.seriesName));
  waiting.sort((a, b) => a.period.localeCompare(b.period) || a.seriesName.localeCompare(b.seriesName));
  stalled.sort((a, b) => a.seriesName.localeCompare(b.seriesName));
  return { overdueAfterDays: OVERDUE_AFTER_DAYS, overdue: list(overdue), waitingForDocument: list(waiting), stalled: list(stalled) };
}
