import { hashKey } from '@tanstack/react-query';

/**
 * The sort of a list that has a sort button per column: the column and the direction, kept in the address as `sort` and
 * `order`. A list names its keys, which of them start ascending, and its default.
 */
export type SortDirection = 'asc' | 'desc';
export interface ListSort<K extends string> {
  readonly key: K;
  readonly dir: SortDirection;
}

export function listSort<K extends string>({ keys, ascendingFirst, defaultKey }: { keys: readonly K[]; ascendingFirst: readonly K[]; defaultKey: K }) {
  /** The direction a column starts with when it is chosen. */
  const firstDirection = (key: K): SortDirection => (ascendingFirst.includes(key) ? 'asc' : 'desc');
  return {
    firstDirection,
    defaultSort: { key: defaultKey, dir: firstDirection(defaultKey) } as ListSort<K>,
    /** What the address says (`sort`, `order`); anything else is the default, and a direction left out is the column's first. */
    parse(search: Record<string, unknown>): ListSort<K> {
      const key = keys.find((candidate) => candidate === search['sort']) ?? defaultKey;
      const dir = search['order'] === 'asc' || search['order'] === 'desc' ? search['order'] : firstDirection(key);
      return { key, dir };
    },
    /** The address keys of a sort; the default writes nothing. */
    toSearch(sort: ListSort<K>): { sort?: K; order?: SortDirection } {
      return {
        ...(sort.key !== defaultKey && { sort: sort.key }),
        ...(sort.dir !== firstDirection(sort.key) && { order: sort.dir }),
      };
    },
    /** The sort after a click on a column: the active one turns, another starts with its first direction. */
    click(current: ListSort<K>, key: K): ListSort<K> {
      if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
      return { key, dir: firstDirection(key) };
    },
    /** The inputs of the list command: `newest` is descending (for a date the newest first). */
    params(sort: ListSort<K>) {
      return { sort: sort.key, order: sort.dir === 'desc' ? ('newest' as const) : ('oldest' as const) };
    },
  };
}

/**
 * For `placeholderData` of a list whose query key ends with the sort: while only the sort changes, the rows of before stay (and with them the
 * clicked button and the focus); any other change shows "loading". `changing` counts the last parts of the key that keep the rows (a search text
 * before the sort).
 */
export function keepWhileSorting(queryKey: readonly unknown[], changing = 1) {
  return <T>(previous: T | undefined, previousQuery: { readonly queryKey: readonly unknown[] } | undefined): T | undefined =>
    previousQuery !== undefined && hashKey(previousQuery.queryKey.slice(0, -changing)) === hashKey(queryKey.slice(0, -changing)) ? previous : undefined;
}
