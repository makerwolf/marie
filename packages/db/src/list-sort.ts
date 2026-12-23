/** A list sorted by one column, in SQL; the same order as `sortedPage` of @marie/core. */
import { sql, type RawBuilder } from 'kysely';

/** A text to sort by: folded (lower case, without accents, ß as ss), compared bytewise; empty is missing. */
export const textSortSql = (text: RawBuilder<unknown>): RawBuilder<string | null> => sql<string | null>`(replace(lower(unaccent(NULLIF(btrim(${text}), ''))), 'ß', 'ss') COLLATE "C")`;

/** A document number to sort by: every run of digits gets at least 20 places (zeros put in front, then all but 20 taken away again, never a digit of the number). */
export const naturalSortSql = (text: RawBuilder<unknown>): RawBuilder<string | null> =>
  sql<string | null>`(regexp_replace(regexp_replace(${textSortSql(text)}, '([0-9]+)', '00000000000000000000\\1', 'g'), '0*([0-9]{20,})', '\\1', 'g') COLLATE "C")`;

export type SortKeyType = 'text' | 'bigint' | 'date';

/** The rows after the cursor row, whose key was read as text (null: it has none). Missing values stand last in both directions, ties go by id. */
export function sortedAfter(key: RawBuilder<unknown>, type: SortKeyType, idColumn: RawBuilder<unknown>, cursor: { readonly key: string | null; readonly id: string }, descending: boolean): RawBuilder<boolean> {
  const beyond = descending ? sql`<` : sql`>`;
  if (cursor.key === null) return sql<boolean>`(${key} IS NULL AND ${idColumn} ${beyond} ${cursor.id}::uuid)`;
  const value = type === 'bigint' ? sql`${cursor.key}::bigint` : type === 'date' ? sql`${cursor.key}::date` : sql`${cursor.key}::text COLLATE "C"`;
  return sql<boolean>`(${key} ${beyond} ${value} OR (${key} = ${value} AND ${idColumn} ${beyond} ${cursor.id}::uuid) OR ${key} IS NULL)`;
}

export const sortedOrder = (key: RawBuilder<unknown>, idColumn: RawBuilder<unknown>, descending: boolean): RawBuilder<unknown> =>
  sql`${key} ${descending ? sql`DESC` : sql`ASC`} NULLS LAST, ${idColumn} ${descending ? sql`DESC` : sql`ASC`}`;
