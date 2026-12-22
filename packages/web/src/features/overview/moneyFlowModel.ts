/** The arithmetic of the money chart on the overview: the scale, the period of a column and the search keys of its filters. No React here. */
import type { CommandOutput } from '../../api/client';
import { PERIOD_THIS_YEAR, listFiltersToSearch, parseListFilters, type IsoDate, type ListFilterSearch, type Period } from '../filters';

export type MoneyFlow = CommandOutput<'overview.money_flow'>;
export type FlowBucket = MoneyFlow['buckets'][number];

export const MONEY_FLOW_FILTER_OPTIONS = { defaultPeriod: PERIOD_THIS_YEAR };

/** The filters in the address of the overview: the period as on the lists, `account` (a ledger account) and `private=no`. */
export type OverviewSearch = ListFilterSearch & { account?: string; private?: 'no' };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

export function parseOverviewSearch(search: Record<string, unknown>): OverviewSearch {
  const account = search['account'];
  return {
    ...listFiltersToSearch(parseListFilters(search, MONEY_FLOW_FILTER_OPTIONS), MONEY_FLOW_FILTER_OPTIONS),
    ...(typeof account === 'string' && UUID.test(account) && { account }),
    ...(search['private'] === 'no' && { private: 'no' as const }),
  };
}

/** The address of another period with the other filters as they are. */
export const searchWithPeriod = (search: OverviewSearch, period: Period): OverviewSearch => ({
  ...(search.account !== undefined && { account: search.account }),
  ...(search.private !== undefined && { private: search.private }),
  ...listFiltersToSearch({ period }, MONEY_FLOW_FILTER_OPTIONS),
});

const lastDayOfMonth = (iso: IsoDate): number => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();

/** The days of a column as a period: a whole month and this or last year by name, anything else as own days. */
export function periodOfDays(from: IsoDate, to: IsoDate, today: IsoDate): Period {
  const year = Number(from.slice(0, 4));
  if (from === `${year}-01-01` && to === `${year}-12-31`) {
    const now = Number(today.slice(0, 4));
    if (year === now) return PERIOD_THIS_YEAR;
    if (year === now - 1) return { kind: 'preset', preset: 'lastYear' };
  }
  if (from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && Number(to.slice(8)) === lastDayOfMonth(to)) return { kind: 'month', year, month: Number(from.slice(5, 7)) };
  return { kind: 'custom', from, to };
}

export interface Scale {
  /** The ticks, highest first, minor units; 0 is one of them. */
  readonly ticks: readonly number[];
  /** How far below the top of the plot a value lies, in percent. */
  readonly y: (value: number) => number;
}

/** One scale for both directions: money in above the line, money out below it, rounded to clean steps. */
export function scaleOf(buckets: readonly FlowBucket[]): Scale {
  const up = Math.max(0, ...buckets.map((bucket) => bucket.moneyIn), ...buckets.map((bucket) => -bucket.moneyOut));
  const down = Math.max(0, ...buckets.map((bucket) => bucket.moneyOut), ...buckets.map((bucket) => -bucket.moneyIn));
  const raw = Math.max((up + down) / 4, 100);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((factor) => factor * power >= raw) ?? 10) * power;
  const top = Math.ceil(up / step);
  const bottom = Math.ceil(down / step);
  const steps = Math.max(top + bottom, 1);
  const highest = Math.max(top, bottom === 0 ? 1 : 0) * step;
  return {
    ticks: Array.from({ length: steps + 1 }, (_, index) => highest - index * step),
    y: (value) => ((highest - value) / (steps * step)) * 100,
  };
}

/** Which columns carry a label below the plot, so that labels never touch, on a phone either. */
export function isLabelled(flow: Pick<MoneyFlow, 'interval' | 'buckets'>, index: number): boolean {
  const { interval, buckets } = flow;
  if (interval === 'day') return buckets.length <= 7 || index % 5 === 0;
  if (interval === 'week') return buckets.length <= 6 || index % 3 === 0;
  if (interval === 'year') return index % Math.ceil(buckets.length / 8) === 0;
  // Over a year: January (as the year) and July only.
  return buckets.length <= 12 || ['01', '07'].includes((buckets[index] as FlowBucket).from.slice(5, 7));
}

/** The change against the year before in percent; undefined when it would say nothing (no base, or more than tenfold). */
export function changeOf(now: number, before: number): number | undefined {
  if (before <= 0) return undefined;
  const change = (now - before) / before;
  return Math.abs(change) >= 10 ? undefined : change;
}
