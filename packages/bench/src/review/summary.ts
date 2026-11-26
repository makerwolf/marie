/**
 * The summary page: how far the hand check is, and how often the original
 * labels had to be corrected, which is the measured label error rate.
 */
import type { Dataset } from '../dataset.js';
import { FIELD_NAMES, type FieldName } from '../schema.js';
import { EXCLUDE_REASONS, type ExcludeReason, type Review } from './store.js';

export interface Share {
  readonly total: number;
  readonly verified: number;
  readonly excluded: number;
}

export interface FieldCorrections {
  /** Verified documents whose original label for this field existed. */
  readonly checked: number;
  /** Of those, how many the reviewer changed (value or "not on the document"/"not checked"). */
  readonly corrected: number;
  /** `corrected / checked`; null if nothing was checked. */
  readonly errorRate: number | null;
  /** Verified documents where an unlabelled field was filled in. */
  readonly filledIn: number;
}

export interface ReviewSummary {
  readonly total: number;
  readonly verified: number;
  readonly excluded: number;
  readonly verifiedShare: number;
  readonly byTag: Readonly<Record<string, Share>>;
  readonly bySplit: Readonly<Record<string, Share>>;
  readonly corrections: Readonly<Record<FieldName, FieldCorrections>>;
  readonly exclusions: Readonly<Record<ExcludeReason, number>>;
}

function bump(map: Record<string, { total: number; verified: number; excluded: number }>, key: string, review: Review | undefined): void {
  const share = (map[key] ??= { total: 0, verified: 0, excluded: 0 });
  share.total += 1;
  if (review?.status === 'verified') share.verified += 1;
  if (review?.status === 'excluded') share.excluded += 1;
}

/** `dataset` must be loaded with the original labels. */
export function summarise(dataset: Dataset, reviews: ReadonlyMap<string, Review>): ReviewSummary {
  const byTag: Record<string, { total: number; verified: number; excluded: number }> = {};
  const bySplit: Record<string, { total: number; verified: number; excluded: number }> = {};
  const checked = Object.fromEntries(FIELD_NAMES.map((n) => [n, 0])) as Record<FieldName, number>;
  const corrected = { ...checked };
  const filledIn = { ...checked };
  const exclusions = Object.fromEntries(EXCLUDE_REASONS.map((r) => [r, 0])) as Record<ExcludeReason, number>;
  let verified = 0;
  let excluded = 0;
  for (const doc of dataset.documents) {
    const review = reviews.get(doc.entry.id);
    for (const tag of doc.entry.tags) bump(byTag, tag, review);
    bump(bySplit, doc.entry.split, review);
    if (review?.status === 'excluded' && review.excludeReason !== undefined) {
      excluded += 1;
      exclusions[review.excludeReason] += 1;
    }
    if (review?.status !== 'verified') continue;
    verified += 1;
    const originallyUnlabelled = new Set(doc.unlabelled);
    const changed = new Set(review.changedFields);
    for (const name of FIELD_NAMES) {
      if (originallyUnlabelled.has(name)) {
        if (changed.has(name)) filledIn[name] += 1;
      } else {
        checked[name] += 1;
        if (changed.has(name)) corrected[name] += 1;
      }
    }
  }
  const corrections = Object.fromEntries(
    FIELD_NAMES.map((n) => [n, { checked: checked[n], corrected: corrected[n], errorRate: checked[n] === 0 ? null : corrected[n] / checked[n], filledIn: filledIn[n] }]),
  ) as Record<FieldName, FieldCorrections>;
  const total = dataset.documents.length;
  const sorted = (m: Record<string, Share>): Record<string, Share> => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { total, verified, excluded, verifiedShare: total === 0 ? 0 : verified / total, byTag: sorted(byTag), bySplit: sorted(bySplit), corrections, exclusions };
}
