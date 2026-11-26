/**
 * Reviews of the hand check: one JSON file per document in `<dataset>/reviews/`.
 * The original truth files are never touched. Saving a document again keeps the
 * previous review in `reviews/history/<id>.<n>.json`. Writes are atomic
 * (temporary file in the same folder, then rename).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { FIELD_NAMES, TruthFileSchema } from '../schema.js';

export const EXCLUDE_REASONS = ['duplicate', 'not_a_receipt', 'unreadable', 'several_documents', 'other'] as const;
export type ExcludeReason = (typeof EXCLUDE_REASONS)[number];

/** A value that was calculated, not read from the document: a total or one value of a tax breakdown row. */
export const DERIVED_FIELD_PATTERN = /^(?:net|tax|gross|taxBreakdown\[\d{1,4}\]\.(?:rateBp|base|tax))$/;

export const ReviewSchema = z
  .strictObject({
    documentId: z.string().min(1),
    status: z.enum(['verified', 'excluded']),
    excludeReason: z.enum(EXCLUDE_REASONS).optional(),
    reviewer: z.string().min(1),
    reviewedAt: z.iso.datetime({ offset: true }),
    /** The full corrected truth, including its `unlabelled` list. For an excluded document: the original truth. */
    truth: TruthFileSchema,
    /** Fields whose label or labelled state differs from the original truth. */
    changedFields: z.array(z.enum(FIELD_NAMES)),
    note: z.string().max(5000).optional(),
    /**
     * Values of `truth` that the review tool calculated (for example `net`, `taxBreakdown[0].rateBp`)
     * instead of the reviewer reading them off the document. Absent in older files and when nothing was calculated.
     */
    derivedFields: z.array(z.string().regex(DERIVED_FIELD_PATTERN)).max(2000).optional(),
  })
  .refine((r) => (r.status === 'excluded') === (r.excludeReason !== undefined), 'excludeReason is required for, and only allowed on, excluded reviews');
export type Review = z.infer<typeof ReviewSchema>;

export class ReviewStoreError extends Error {
  override readonly name = 'ReviewStoreError';
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function reviewsDirectory(datasetDirectory: string): string {
  return join(datasetDirectory, 'reviews');
}

function assertId(id: string): void {
  if (!ID.test(id)) throw new ReviewStoreError('invalid document id');
}

export async function readReview(datasetDirectory: string, id: string): Promise<Review | null> {
  assertId(id);
  let text: string;
  try {
    text = await readFile(join(reviewsDirectory(datasetDirectory), `${id}.json`), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return parseReview(text, id);
}

function parseReview(text: string, id: string): Review {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ReviewStoreError(`review ${id} is not valid JSON`);
  }
  const parsed = ReviewSchema.safeParse(json);
  if (!parsed.success) throw new ReviewStoreError(`review ${id} is invalid: ${z.prettifyError(parsed.error)}`);
  if (parsed.data.documentId !== id) throw new ReviewStoreError(`review file ${id}.json names another document`);
  return parsed.data;
}

/** All reviews of a data set, by document id. A missing `reviews/` folder means none. */
export async function readAllReviews(datasetDirectory: string): Promise<Map<string, Review>> {
  const directory = reviewsDirectory(datasetDirectory);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  const reviews = new Map<string, Review>();
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    const id = name.slice(0, -'.json'.length);
    if (!ID.test(id)) continue;
    reviews.set(id, parseReview(await readFile(join(directory, name), 'utf8'), id));
  }
  return reviews;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, content, { flag: 'wx' });
  await rename(temporary, path);
}

async function nextHistoryNumber(historyDirectory: string, id: string): Promise<number> {
  let names: string[] = [];
  try {
    names = await readdir(historyDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let highest = 0;
  const prefix = `${id}.`;
  for (const name of names) {
    const match = name.startsWith(prefix) ? /^(\d+)\.json$/.exec(name.slice(prefix.length)) : null;
    if (match?.[1] !== undefined) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

/** Writes the review; an existing review moves to `reviews/history/<id>.<n>.json` first. */
export async function writeReview(datasetDirectory: string, review: Review): Promise<void> {
  const valid = ReviewSchema.parse(review);
  assertId(valid.documentId);
  const directory = reviewsDirectory(datasetDirectory);
  const historyDirectory = join(directory, 'history');
  await mkdir(historyDirectory, { recursive: true });
  const target = join(directory, `${valid.documentId}.json`);
  let previous: string | null = null;
  try {
    previous = await readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (previous !== null) {
    const n = await nextHistoryNumber(historyDirectory, valid.documentId);
    await writeAtomic(join(historyDirectory, `${valid.documentId}.${n}.json`), previous);
  }
  await writeAtomic(target, JSON.stringify(valid, null, 2) + '\n');
}
