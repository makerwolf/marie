import type { StatementUploadResult } from '../../api/files';
import type { Preview, Statement } from './bankModel';

/** Several files at once work for camt.053 (XML) only: every name must end in `.xml`. */
export function isBatchOfXml(files: readonly File[]): boolean {
  return files.length > 1 && files.every((file) => file.name.toLowerCase().endsWith('.xml'));
}

export type BalanceCheck = 'ok' | 'not_checked' | 'failed';

/** What a file shows in one line: the first statement's start to the last one's end, first opening, last closing, all entries, the worst check. */
export interface FileSummary {
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  readonly openingBalance: number | null;
  readonly closingBalance: number | null;
  readonly entryCount: number;
  readonly balanceCheck: BalanceCheck;
  readonly currency: string | null;
}

const CHECK_RANK: Record<BalanceCheck, number> = { ok: 0, not_checked: 1, failed: 2 };

export function summarizePreview(preview: Preview): FileSummary {
  const parts = preview.statements;
  const first = parts[0];
  const last = parts[parts.length - 1];
  let worst: BalanceCheck = 'ok';
  for (const part of parts) if (CHECK_RANK[part.balanceCheck] > CHECK_RANK[worst]) worst = part.balanceCheck;
  if (parts.length === 0) worst = 'not_checked';
  return {
    periodFrom: first?.periodFrom ?? null,
    periodTo: last?.periodTo ?? null,
    openingBalance: first?.openingBalance ?? null,
    closingBalance: last?.closingBalance ?? null,
    entryCount: parts.reduce((sum, part) => sum + part.entryCount, 0),
    balanceCheck: worst,
    currency: first?.currency ?? null,
  };
}

export type RowState = 'new' | 'seen' | 'imported' | 'failed' | 'single';

export type UploadOutcome =
  | { readonly kind: 'uploaded'; readonly statement: Statement; readonly preview: Preview; readonly created: boolean }
  | { readonly kind: 'failed'; readonly error: unknown };

export interface BatchRow {
  readonly id: number;
  readonly fileName: string;
  readonly upload: UploadOutcome;
}

export function uploaded(result: StatementUploadResult): UploadOutcome {
  return { kind: 'uploaded', statement: result.statement, preview: result.preview, created: result.created };
}

export function rowState(upload: UploadOutcome): RowState {
  if (upload.kind === 'failed') return 'failed';
  if (upload.preview.csv !== null) return 'single';
  if (upload.statement.status === 'imported') return 'imported';
  return upload.created ? 'new' : 'seen';
}

/** A row the "import all" button takes: new, or read before and not imported yet. */
export function isImportable(row: BatchRow): boolean {
  const state = rowState(row.upload);
  return state === 'new' || state === 'seen';
}

/** Oldest period start first; files without a period last, then by name. A failed file has no period. */
export function sortRows(rows: readonly BatchRow[]): BatchRow[] {
  const start = (row: BatchRow): string | null => (row.upload.kind === 'uploaded' ? (row.upload.preview.statements[0]?.periodFrom ?? null) : null);
  return [...rows].sort((a, b) => {
    const left = start(a);
    const right = start(b);
    if (left !== null && right !== null && left !== right) return left < right ? -1 : 1;
    if (left === null && right !== null) return 1;
    if (left !== null && right === null) return -1;
    return a.fileName.localeCompare(b.fileName, 'en', { numeric: true }) || a.id - b.id;
  });
}

/**
 * Runs the imports one after another, in the order given. A failure is reported for its row and the run goes on.
 * `onStart` fires before each call (for a progress line), `onSettled` after it. `shouldStop` is asked before each row (the screen was left).
 */
export async function runImports<R>(
  rows: readonly BatchRow[],
  importOne: (row: BatchRow) => Promise<R>,
  hooks: { onStart?: (row: BatchRow, index: number) => void; onSettled?: (row: BatchRow, outcome: { ok: true; result: R } | { ok: false; error: unknown }) => void; shouldStop?: () => boolean } = {},
): Promise<void> {
  for (const [index, row] of rows.entries()) {
    if (hooks.shouldStop?.() === true) return;
    hooks.onStart?.(row, index);
    try {
      const result = await importOne(row);
      hooks.onSettled?.(row, { ok: true, result });
    } catch (error) {
      hooks.onSettled?.(row, { ok: false, error });
    }
  }
}
