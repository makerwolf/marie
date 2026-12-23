/**
 * The order of a list sorted by one column (in memory; PostgreSQL does the same in packages/db/src/list-sort.ts): text folded and
 * compared bytewise, a missing value last in both directions, ties by id in the direction of the sort.
 */
export type SortKeyValue = string | number | null;

/** Lower case, without accents, ß as ss. */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');

/** A text to sort by; empty is missing. */
export function textSortKey(text: string | null | undefined): string | null {
  const trimmed = text?.replace(/^ +| +$/g, '');
  return trimmed ? fold(trimmed) : null;
}

/** A document number to sort by, naturally: every run of digits has at least 20 places (RE-2026-9 before RE-2026-10); a longer run is not cut. */
export function naturalSortKey(text: string | null | undefined): string | null {
  return textSortKey(text)?.replace(/[0-9]+/g, (run) => run.replace(/^0+/, '').padStart(20, '0')) ?? null;
}

export interface SortPosition {
  readonly id: string;
  readonly key: SortKeyValue;
}

export function compareSortPositions(a: SortPosition, b: SortPosition, descending: boolean): number {
  const direction = descending ? -1 : 1;
  if (a.key !== b.key) {
    if (a.key === null) return 1;
    if (b.key === null) return -1;
    return (a.key < b.key ? -1 : 1) * direction;
  }
  return (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) * direction;
}

/** One page of rows in that order, after the position of the cursor row (which need not be among the rows). */
export function sortedPage<T>(rows: readonly (SortPosition & { readonly row: T })[], page: { readonly descending: boolean; readonly after?: SortPosition | undefined; readonly limit: number }): T[] {
  const { after } = page;
  return [...rows]
    .sort((a, b) => compareSortPositions(a, b, page.descending))
    .filter((entry) => after === undefined || compareSortPositions(entry, after, page.descending) > 0)
    .slice(0, page.limit)
    .map((entry) => entry.row);
}
