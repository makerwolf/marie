/**
 * Data set format: a directory with `manifest.json`, the document files and
 * one truth JSON per document, all paths relative to the directory.
 */
import { access, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { readAllReviews, ReviewStoreError } from './review/store.js';
import { TruthFileSchema, type FieldName, type Receipt } from './schema.js';

export const PRIVACY_LEVELS = ['synthetic', 'private'] as const;
export type Privacy = (typeof PRIVACY_LEVELS)[number];
/** `verified`: labels were checked by a second person. `unverified`: e.g. booked values taken over from an accounting system. */
export const LABEL_STATUSES = ['verified', 'unverified'] as const;
export type LabelStatus = (typeof LABEL_STATUSES)[number];
/**
 * Which labels a run uses. `original`: the truth files as delivered.
 * `reviewed`: review truth where a review exists, excluded documents dropped.
 * `verified-only`: like `reviewed`, but only documents whose labels are verified.
 */
export const LABEL_MODES = ['original', 'reviewed', 'verified-only'] as const;
export type LabelMode = (typeof LABEL_MODES)[number];
export const SPLITS = ['dev', 'heldout'] as const;
export type Split = (typeof SPLITS)[number];

/** Tags in use so far. The manifest accepts any lower-case snake_case tag. */
export const KNOWN_TAGS = [
  'digital_pdf',
  'scan',
  'photo',
  'two_rates',
  'foreign_currency',
  'foreign_supplier',
  'reverse_charge',
  'multi_page',
  'credit_note',
  'till_receipt',
] as const;

const relativePath = z
  .string()
  .min(1)
  .refine((p) => !isAbsolute(p) && !p.split(/[\\/]/).includes('..'), 'must be a relative path inside the data set');

/** A host name: dot-separated labels of lower-case letters, digits and hyphens, at least two labels. */
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const ManifestEntrySchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'id may contain letters, digits, _ . -'),
  file: relativePath,
  truth: relativePath,
  tags: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)),
  split: z.enum(SPLITS),
});
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

export const ManifestSchema = z
  .strictObject({
    name: z.string().min(1),
    version: z.string().min(1),
    privacy: z.enum(PRIVACY_LEVELS),
    labelStatus: z.enum(LABEL_STATUSES).default('verified'),
    /**
     * Host names a non-local extractor may send the documents of a private set to: lower case, no scheme, path, port or wildcard.
     * Only the owner of the set writes it, in the manifest; there is no command-line switch.
     */
    allowedHosts: z.array(z.string().regex(HOST_NAME, 'a host name in lower case: no scheme, path, port or wildcard')).optional(),
    documents: z.array(ManifestEntrySchema).min(1),
  })
  .refine((m) => new Set(m.documents.map((d) => d.id)).size === m.documents.length, 'document ids must be unique');
export type Manifest = z.infer<typeof ManifestSchema>;
/** What a manifest file may contain: `labelStatus` can be left out. */
export type ManifestInput = z.input<typeof ManifestSchema>;

export interface DatasetDocument {
  readonly entry: ManifestEntry;
  /** Absolute path of the document file. */
  readonly filePath: string;
  readonly truth: Receipt;
  /** Fields without a label: skipped by the metrics. */
  readonly unlabelled: readonly FieldName[];
  /** The labels in use were checked by a person (manifest says `verified`, or a verified review was applied). */
  readonly verified: boolean;
}

export interface Dataset {
  readonly directory: string;
  readonly manifest: Manifest;
  readonly documents: readonly DatasetDocument[];
  readonly labels: LabelMode;
}

export class DatasetError extends Error {
  override readonly name = 'DatasetError';
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

export function mimeTypeOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return MIME_TYPES[dot < 0 ? '' : path.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function inside(directory: string, path: string): boolean {
  const rel = relative(directory, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(sep);
}

async function readJson(path: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new DatasetError(`${what} not found: ${path}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new DatasetError(`${what} is not valid JSON: ${path}`);
  }
}

export interface LoadOptions {
  /** Default `original`, so existing numbers do not change. */
  readonly labels?: LabelMode;
}

/** Loads and validates a data set: manifest, every truth file, and that every document file exists. */
export async function loadDataset(directory: string, options: LoadOptions = {}): Promise<Dataset> {
  const labels = options.labels ?? 'original';
  const root = resolve(directory);
  const manifestPath = join(root, 'manifest.json');
  const parsed = ManifestSchema.safeParse(await readJson(manifestPath, 'manifest.json'));
  if (!parsed.success) throw new DatasetError(`invalid manifest ${manifestPath}: ${z.prettifyError(parsed.error)}`);
  const manifest = parsed.data;
  const manifestVerified = manifest.labelStatus === 'verified';

  let reviews: Awaited<ReturnType<typeof readAllReviews>> = new Map();
  if (labels !== 'original') {
    try {
      reviews = await readAllReviews(root);
    } catch (error) {
      if (error instanceof ReviewStoreError) throw new DatasetError(error.message);
      throw error;
    }
    const known = new Set(manifest.documents.map((d) => d.id));
    for (const id of reviews.keys()) if (!known.has(id)) throw new DatasetError(`review for unknown document: ${id}`);
  }

  const documents: DatasetDocument[] = [];
  for (const entry of manifest.documents) {
    const filePath = resolve(root, entry.file);
    const truthPath = resolve(root, entry.truth);
    if (!inside(root, filePath) || !inside(root, truthPath)) throw new DatasetError(`${entry.id}: paths must stay inside the data set`);
    if (!(await exists(filePath))) throw new DatasetError(`${entry.id}: document file missing: ${entry.file}`);
    const truth = TruthFileSchema.safeParse(await readJson(truthPath, `${entry.id}: truth file`));
    if (!truth.success) throw new DatasetError(`${entry.id}: invalid truth file ${entry.truth}: ${z.prettifyError(truth.error)}`);
    let { unlabelled, ...receipt } = truth.data;
    let verified = manifestVerified;
    const review = reviews.get(entry.id);
    if (review !== undefined) {
      if (review.status === 'excluded') continue;
      ({ unlabelled, ...receipt } = review.truth);
      verified = true;
    }
    if (labels === 'verified-only' && !verified) continue;
    documents.push({ entry, filePath, truth: receipt, unlabelled: unlabelled ?? [], verified });
  }
  if (documents.length === 0) throw new DatasetError(`no documents left with ${labels} labels`);
  return { directory: root, manifest, documents, labels };
}

export function selectSplit(dataset: Dataset, split: Split | 'all'): readonly DatasetDocument[] {
  return split === 'all' ? dataset.documents : dataset.documents.filter((d) => d.entry.split === split);
}
