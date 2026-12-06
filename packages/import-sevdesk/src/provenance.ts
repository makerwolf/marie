/**
 * Where a value of a combination of an import mapping came from (ADR-0038, section 2; terms in CONTEXT.md): its origin, a short reason
 * and whether the person confirmed it. Version 2 of the mapping files carries the three per row; version 1 has none of them and every
 * value in it is a decision of the person. A row that is not confirmed is a proposal: the import run refuses while one is open.
 */

export const MAPPING_ORIGINS = ['standard', 'rule', 'agent', 'person'] as const;
export type MappingOrigin = (typeof MAPPING_ORIGINS)[number];

export interface RowProvenance {
  readonly origin: MappingOrigin;
  /** A short reason: a code of MARIE's own proposals (`standard_checked`, `rule_single_tax_code`, ...) or a free text of an agent; `null`: none. */
  readonly reason: string | null;
  readonly confirmed: boolean;
}

/** What a value the person entered carries. */
export const PERSON_DECISION: RowProvenance = { origin: 'person', reason: null, confirmed: true };

/** The versions of the mapping files that are read; the files that are written have the last one. */
export const MAPPING_VERSIONS_READ: readonly number[] = [1, 2];
export const MAPPING_VERSION = 2;

/** The fields version 2 adds to a row. */
export const PROVENANCE_KEYS: readonly string[] = ['origin', 'reason', 'confirmed'];

/** The longest reason that is kept. */
export const MAX_REASON_LENGTH = 300;

const isOrigin = (value: unknown): value is MappingOrigin => typeof value === 'string' && (MAPPING_ORIGINS as readonly string[]).includes(value);

/**
 * The provenance of a row of a file. Version 1: none of the fields exists, the value is a decision of the person. Version 2: a missing
 * `origin` is `person`, a missing `reason` is `null`, a missing `confirmed` is `true` (a person who fills a file in by hand writes
 * nothing else). `null`: a field has a value it may not have.
 */
export function readProvenance(entry: Readonly<Record<string, unknown>>, version: number): RowProvenance | null {
  if (version < 2) return PERSON_DECISION;
  const origin = entry['origin'] === undefined ? 'person' : entry['origin'];
  const reason = entry['reason'] === undefined ? null : entry['reason'];
  const confirmed = entry['confirmed'] === undefined ? true : entry['confirmed'];
  if (!isOrigin(origin) || (reason !== null && typeof reason !== 'string') || typeof confirmed !== 'boolean') return null;
  return { origin, reason: reason === null ? null : reason.slice(0, MAX_REASON_LENGTH), confirmed };
}

/** A value in a field of a row (not null, not blank). */
export const hasValue = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * A proposal that MARIE computes when a mapping is read. `complete`: it can be confirmed as it is (a receipt row needs a category and a tax code; the
 * other targets need nothing). `groupable`: it may be confirmed together with others of the same kind (origin `rule`, or `standard` from a checked entry).
 */
export interface RowProposal {
  readonly origin: 'standard' | 'rule';
  readonly reason: string;
  readonly category: string | null;
  readonly taxCodeKey: string | null;
  readonly groupable: boolean;
  readonly complete: boolean;
}
