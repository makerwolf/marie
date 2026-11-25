/**
 * Builds the synthetic set deterministically from a seed: the plan (specs and
 * truths) needs no I/O, rendering and writing are separate steps.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ManifestInput } from '../dataset.js';
import type { Receipt } from '../schema.js';
import { creditNote, germanInvoice, longInvoice, plainInvoice, subscriptionInvoice, tillReceipt, twoRatesInvoice, type PlannedDocument } from './families.js';
import { Rng } from './prng.js';
import { renderSpec } from './render.js';
import { truthOfInvoice, truthOfTill } from './truth.js';

export const SYNTHETIC_SEED = 'marie-bench-seed-1';
export const SYNTHETIC_NAME = 'marie-bench-synthetic';
export const SYNTHETIC_VERSION = '0.1.0';
const HELDOUT_SHARE = 0.3;

export interface SyntheticDocument extends PlannedDocument {
  readonly truth: Receipt;
  readonly split: 'dev' | 'heldout';
}

export function planSyntheticSet(seed: string = SYNTHETIC_SEED): SyntheticDocument[] {
  const make = (id: string, build: (rng: Rng) => PlannedDocument): PlannedDocument => ({ ...build(new Rng(`${seed}/${id}`)) , id });
  const planned: PlannedDocument[] = [
    ...[1, 2, 3, 4].map((i) => make(`plain-${i}`, (rng) => plainInvoice(rng, i))),
    ...[1, 2, 3].map((i) => make(`two-rates-${i}`, (rng) => twoRatesInvoice(rng, i))),
    ...[1, 2, 3].map((i) => make(`subscription-${i}`, (rng) => subscriptionInvoice(rng, i, false))),
    make('subscription-usd-1', (rng) => subscriptionInvoice(rng, 1, true)),
    ...[1, 2, 3].map((i) => make(`till-${i}`, (rng) => tillReceipt(rng, i, i !== 1))),
    ...[1, 2].map((i) => make(`long-${i}`, (rng) => longInvoice(rng, i, i === 2))),
    ...[1, 2].map((i) => make(`credit-note-${i}`, (rng) => creditNote(rng, i, i === 2))),
    ...[1, 2].map((i) => make(`de-invoice-${i}`, (rng) => germanInvoice(rng, i, i === 2))),
  ];
  // Split: a seeded shuffle, the first 30 % (rounded) are held out.
  const heldoutCount = Math.round(planned.length * HELDOUT_SHARE);
  const heldout = new Set(new Rng(`${seed}/split`).shuffle(planned.map((p) => p.id)).slice(0, heldoutCount));
  return planned.map((p) => ({
    ...p,
    truth: p.spec.family === 'invoice' ? truthOfInvoice(p.spec) : truthOfTill(p.spec),
    split: heldout.has(p.id) ? 'heldout' : 'dev',
  }));
}

export function manifestOf(documents: readonly SyntheticDocument[]): ManifestInput {
  return {
    name: SYNTHETIC_NAME,
    version: SYNTHETIC_VERSION,
    privacy: 'synthetic',
    documents: documents.map((d) => ({ id: d.id, file: `documents/${d.id}.pdf`, truth: `truth/${d.id}.json`, tags: [...d.tags], split: d.split })),
  };
}

export function truthJson(truth: Receipt): string {
  return JSON.stringify(truth, null, 2) + '\n';
}

/** Renders and writes the whole set. Existing files with the same names are overwritten. */
export async function writeSyntheticSet(directory: string, seed: string = SYNTHETIC_SEED): Promise<SyntheticDocument[]> {
  const documents = planSyntheticSet(seed);
  await mkdir(join(directory, 'documents'), { recursive: true });
  await mkdir(join(directory, 'truth'), { recursive: true });
  for (const doc of documents) {
    await writeFile(join(directory, 'documents', `${doc.id}.pdf`), await renderSpec(doc.spec));
    await writeFile(join(directory, 'truth', `${doc.id}.json`), truthJson(doc.truth));
  }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifestOf(documents), null, 2) + '\n');
  return documents;
}
