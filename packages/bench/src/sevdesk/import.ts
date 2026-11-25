/**
 * Reads a local sevdesk export and writes the private benchmark set. Nothing
 * here prints or returns record values; the report holds ids and aggregates.
 */
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractTextLines } from '../extractors/pdf-text-baseline.js';
import type { Manifest } from '../dataset.js';
import { FIELD_NAMES, type FieldName } from '../schema.js';
import { assertOutputIgnored, insideDirectory } from './guard.js';
import { EXCLUSION_REASONS, planImport, SUSPICIOUS_REASONS, type ExclusionReason, type SuspiciousReason } from './plan.js';

export const MIN_TEXT_CHARACTERS = 100;

export interface ImportOptions {
  readonly exportDir: string;
  readonly outDir: string;
  /** Asks whether a probe path is git-ignored (see guard.ts). */
  readonly isIgnored: (probePath: string) => boolean;
  /** `YYYY-MM-DD`; injectable for tests. */
  readonly today?: string;
  /** Number of non-whitespace characters in the text layer of a PDF; null if the PDF cannot be read. Injectable for tests. */
  readonly textLayerLength?: (bytes: Uint8Array) => Promise<number | null>;
}

export interface ImportReport {
  readonly generatedAt: string;
  readonly vouchersSeen: number;
  readonly mergedDuplicateRows: number;
  readonly sharedDocumentGroups: number;
  readonly filesOnDisk: number;
  readonly filesWithoutVoucherRow: number;
  readonly included: number;
  readonly excluded: Readonly<Record<ExclusionReason, number>>;
  readonly tags: Readonly<Record<string, number>>;
  readonly splits: Readonly<Record<string, number>>;
  /** Share of included documents with a label, per field. */
  readonly labelCoverage: Readonly<Record<FieldName, number>>;
  /** Included documents whose file content is byte-identical to another included document. */
  readonly documentsWithIdenticalContent: number;
  readonly unreadablePdfs: number;
  /** For the owner's hand check; ids only. `voucherId` is the sevdesk id. */
  readonly suspicious: readonly { readonly id: string; readonly voucherId: string; readonly reasons: readonly SuspiciousReason[] }[];
  readonly suspiciousByReason: Readonly<Record<SuspiciousReason, number>>;
}

async function readObjects(path: string): Promise<unknown[]> {
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
  const objects = Array.isArray(parsed) ? parsed : (parsed as { objects?: unknown }).objects;
  if (!Array.isArray(objects)) throw new Error(`unexpected structure in ${path}: expected a list or {objects: [...]}`);
  return objects;
}

export async function defaultTextLayerLength(bytes: Uint8Array): Promise<number | null> {
  try {
    const lines = await extractTextLines(bytes);
    return lines.join('').replace(/\s+/g, '').length;
  } catch {
    return null;
  }
}

async function linkOrCopy(source: string, target: string): Promise<void> {
  try {
    await link(source, target);
  } catch {
    await copyFile(source, target);
  }
}

export async function runImport(options: ImportOptions): Promise<ImportReport> {
  const exportDir = resolve(options.exportDir);
  const outDir = resolve(options.outDir);
  assertOutputIgnored(outDir, options.isIgnored);
  if (insideDirectory(exportDir, outDir) || insideDirectory(outDir, exportDir)) throw new Error('the output directory and the export directory must be separate');
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const textLayerLength = options.textLayerLength ?? defaultTextLayerLength;

  const vouchers = await readObjects(join(exportDir, 'vouchers.json'));
  const positions = await readObjects(join(exportDir, 'voucherPositions.json'));
  const filesDir = join(exportDir, 'files');
  const files = new Map<string, string>();
  let filesOnDisk = 0;
  for (const name of await readdir(filesDir)) {
    const match = /^voucher-(\d+)\.[A-Za-z0-9]+$/.exec(name);
    if (match === null) continue;
    filesOnDisk += 1;
    files.set(match[1] as string, name);
  }

  const plan = planImport({ vouchers, positions, files, today });
  const rowIds = new Set(
    vouchers.map((v) => (v as { id?: unknown }).id).filter((id): id is string | number => typeof id === 'string' || typeof id === 'number').map(String),
  );
  const filesWithoutVoucherRow = [...files.keys()].filter((id) => !rowIds.has(id)).length;

  // start from a clean slate; only our own sub-folders are touched
  await rm(join(outDir, 'documents'), { recursive: true, force: true });
  await rm(join(outDir, 'truth'), { recursive: true, force: true });
  await mkdir(join(outDir, 'documents'), { recursive: true });
  await mkdir(join(outDir, 'truth'), { recursive: true });

  const entries: Manifest['documents'] = [];
  const tagCounts: Record<string, number> = {};
  const splitCounts: Record<string, number> = {};
  const hashes = new Map<string, number>();
  let unreadablePdfs = 0;
  const idMap: Record<string, string> = {};
  for (const doc of plan.included) {
    const source = join(filesDir, doc.fileName);
    const ext = doc.fileName.slice(doc.fileName.lastIndexOf('.')).toLowerCase();
    const relFile = `documents/${doc.id}${ext}`;
    const relTruth = `truth/${doc.id}.json`;
    const bytes = await readFile(source);
    const hash = createHash('sha256').update(bytes).digest('hex');
    hashes.set(hash, (hashes.get(hash) ?? 0) + 1);

    const tags: string[] = [doc.fileKind];
    if (doc.fileKind === 'pdf') {
      const length = await textLayerLength(bytes);
      if (length === null) unreadablePdfs += 1;
      tags.push(length !== null && length >= MIN_TEXT_CHARACTERS ? 'digital_pdf' : 'scanned_pdf');
    }
    tags.push(...doc.dataTags);
    for (const tag of tags) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    splitCounts[doc.split] = (splitCounts[doc.split] ?? 0) + 1;

    await linkOrCopy(source, join(outDir, relFile));
    await writeFile(join(outDir, relTruth), JSON.stringify(doc.truth, null, 2) + '\n');
    entries.push({ id: doc.id, file: relFile, truth: relTruth, tags, split: doc.split });
    idMap[doc.id] = doc.voucherId;
  }

  if (entries.length > 0) {
    const manifest: Manifest = { name: 'sevdesk-private', version: '1', privacy: 'private', labelStatus: 'unverified', documents: entries };
    await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  await writeFile(join(outDir, 'id-map.json'), JSON.stringify(idMap, null, 2) + '\n');

  const labelCoverage = {} as Record<FieldName, number>;
  for (const name of FIELD_NAMES) {
    const labelled = plan.included.filter((d) => !(d.truth.unlabelled ?? []).includes(name)).length;
    labelCoverage[name] = plan.included.length === 0 ? 0 : labelled / plan.included.length;
  }
  const suspicious = plan.included.filter((d) => d.suspicious.length > 0).map((d) => ({ id: d.id, voucherId: d.voucherId, reasons: d.suspicious }));
  const suspiciousByReason = Object.fromEntries(SUSPICIOUS_REASONS.map((r) => [r, suspicious.filter((s) => s.reasons.includes(r)).length])) as Record<SuspiciousReason, number>;
  const report: ImportReport = {
    generatedAt: new Date().toISOString(),
    vouchersSeen: plan.vouchersSeen,
    mergedDuplicateRows: plan.mergedDuplicateRows,
    sharedDocumentGroups: plan.sharedDocumentGroups,
    filesOnDisk,
    filesWithoutVoucherRow,
    included: plan.included.length,
    excluded: plan.excluded,
    tags: Object.fromEntries(Object.entries(tagCounts).sort(([a], [b]) => (a < b ? -1 : 1))),
    splits: splitCounts,
    labelCoverage,
    documentsWithIdenticalContent: [...hashes.values()].filter((n) => n > 1).reduce((a, b) => a + b, 0),
    unreadablePdfs,
    suspicious,
    suspiciousByReason,
  };
  await writeFile(join(outDir, 'import-report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

/** Aggregated console summary: counts and shares only. */
export function formatSummary(report: ImportReport): string {
  const pct = (n: number, whole: number): string => (whole === 0 ? 'n/a' : `${((n / whole) * 100).toFixed(1)} %`);
  const out: string[] = [];
  const excludedTotal = EXCLUSION_REASONS.reduce((s, r) => s + report.excluded[r], 0);
  out.push(`vouchers read: ${report.vouchersSeen} (identical duplicate rows merged: ${report.mergedDuplicateRows}); files on disk: ${report.filesOnDisk}`);
  out.push(`included: ${report.included}; excluded: ${excludedTotal}`);
  for (const r of EXCLUSION_REASONS) if (report.excluded[r] > 0) out.push(`  excluded ${r}: ${report.excluded[r]} (${pct(report.excluded[r], report.vouchersSeen)} of vouchers)`);
  out.push(`splits: ${Object.entries(report.splits).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  out.push('tags:');
  for (const [tag, n] of Object.entries(report.tags)) out.push(`  ${tag}: ${n} (${pct(n, report.included)})`);
  out.push('label coverage:');
  for (const name of FIELD_NAMES) out.push(`  ${name}: ${(report.labelCoverage[name] * 100).toFixed(1)} %`);
  out.push(`suspicious labels for the hand check: ${report.suspicious.length} (${SUSPICIOUS_REASONS.map((r) => `${r} ${report.suspiciousByReason[r]}`).join(', ')})`);
  out.push(`documents with byte-identical content to another: ${report.documentsWithIdenticalContent}; unreadable PDFs: ${report.unreadablePdfs}`);
  return out.join('\n') + '\n';
}
