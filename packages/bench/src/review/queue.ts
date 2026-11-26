/**
 * Which documents the owner reviews, and in which order. Pure and deterministic:
 * the same data set, seed and options give the same queue, and reviewing a
 * document does not move any other (reviewed documents are skipped by the page,
 * not removed here, so progress survives a restart).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Dataset, Split } from '../dataset.js';

export const QUEUE_KINDS = ['flagged', 'sample', 'all'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

export const DEFAULT_PER_TAG = 15;
export const DEFAULT_SEED = 'marie-review-1';

/** Only the part of the converter's `import-report.json` that the queue needs (see sevdesk/import.ts, ImportReport). */
const ImportReportSchema = z.looseObject({
  suspicious: z.array(z.looseObject({ id: z.string() })),
});

/** Ids the converter marked as suspicious, in report order. No report file: none. */
export async function readFlaggedIds(datasetDirectory: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(join(datasetDirectory, 'import-report.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('import-report.json is not valid JSON');
  }
  const parsed = ImportReportSchema.safeParse(json);
  if (!parsed.success) throw new Error('import-report.json has an unexpected structure (no "suspicious" list)');
  return parsed.data.suspicious.map((s) => s.id);
}

export interface QueueOptions {
  /** Absent: flagged documents first, then the sample. */
  readonly kind?: QueueKind;
  readonly split?: Split | 'all';
  readonly perTag?: number;
  readonly seed?: string;
  /** Output of `readFlaggedIds`. */
  readonly flagged?: readonly string[];
}

function rank(seed: string, tag: string, id: string): string {
  return createHash('sha256').update(`${seed}\0${tag}\0${id}`).digest('hex');
}

/** N documents per tag, chosen by a seeded hash; a document with several tags is taken once. Tags in alphabetical order. */
export function stratifiedSample(documents: readonly { id: string; tags: readonly string[] }[], perTag: number, seed: string): string[] {
  const tags = [...new Set(documents.flatMap((d) => d.tags))].sort();
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const members = documents.filter((d) => d.tags.includes(tag)).map((d) => ({ id: d.id, key: rank(seed, tag, d.id) }));
    members.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const m of members.slice(0, perTag)) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        picked.push(m.id);
      }
    }
  }
  return picked;
}

/** The planned queue as document ids, reviewed ones included. */
export function buildQueue(dataset: Dataset, options: QueueOptions = {}): string[] {
  const split = options.split ?? 'all';
  const entries = dataset.manifest.documents.filter((d) => split === 'all' || d.split === split);
  const inScope = new Set(entries.map((d) => d.id));
  const flagged = [...new Set(options.flagged ?? [])].filter((id) => inScope.has(id));
  const sample = (): string[] => stratifiedSample(entries, options.perTag ?? DEFAULT_PER_TAG, options.seed ?? DEFAULT_SEED);
  switch (options.kind) {
    case 'flagged':
      return flagged;
    case 'sample':
      return sample();
    case 'all':
      return entries.map((d) => d.id);
    default: {
      const first = new Set(flagged);
      return [...flagged, ...sample().filter((id) => !first.has(id))];
    }
  }
}
