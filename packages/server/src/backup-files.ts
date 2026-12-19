/**
 * The files through which the web server and the backup worker talk (a named volume, `MARIE_BACKUP_DIR`): requests, states, the heartbeat and the
 * finished archives. The server writes `jobs/`, the worker writes `state/`, `archives/` and `heartbeat`. Nothing in a state file is a key, a password
 * or tool output. Slice 2 adds the job kind `restore`.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type JobKind = 'backup';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export type BackupStep = 'dump' | 'files' | 'encrypt' | 'verify';

export interface JobRequest {
  readonly id: string;
  readonly kind: JobKind;
  readonly requestedAt: string;
  readonly requestedBy: string;
}

export interface JobState {
  readonly id: string;
  readonly kind: JobKind;
  readonly status: JobStatus;
  readonly step: BackupStep | null;
  readonly archiveName: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly error: { readonly code: string; readonly changed: boolean } | null;
}

export type ArchiveKind = 'backup' | 'before_restore' | 'upload';

/** `marie-<backup|before-restore|upload>-<UTC time>-<8 hex>.tar.enc`; strict, so a name never holds a path. */
export const ARCHIVE_NAME = /^marie-(backup|before-restore|upload)-\d{8}T\d{6}Z-[0-9a-f]{8}\.tar\.enc$/u;
export const JOB_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/u;
export const HEARTBEAT_INTERVAL_MS = 5000;
export const HEARTBEAT_MAX_AGE_MS = 30_000;

export const archiveKindOf = (name: string): ArchiveKind | undefined => {
  const match = ARCHIVE_NAME.exec(name);
  if (match === null) return undefined;
  return match[1] === 'backup' ? 'backup' : match[1] === 'before-restore' ? 'before_restore' : 'upload';
};

export const compactUtc = (date: Date): string => date.toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z');

export const dirs = (root: string) => ({
  archives: join(root, 'archives'),
  jobs: join(root, 'jobs'),
  state: join(root, 'state'),
  heartbeat: join(root, 'heartbeat'),
});

export async function ensureDirs(root: string): Promise<void> {
  const d = dirs(root);
  for (const dir of [d.archives, d.jobs, d.state]) await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Temp file, then rename: a reader never sees half a file. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

export async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

const STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'done', 'failed']);

/** A state file read back; undefined if it is not one. */
export function asJobState(value: unknown): JobState | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v['id'] !== 'string' || v['kind'] !== 'backup' || typeof v['status'] !== 'string' || !STATUSES.has(v['status'])) return undefined;
  if (typeof v['startedAt'] !== 'string') return undefined;
  const error = v['error'];
  const parsedError =
    typeof error === 'object' && error !== null && typeof (error as Record<string, unknown>)['code'] === 'string'
      ? { code: (error as { code: string }).code, changed: (error as { changed?: unknown }).changed === true }
      : null;
  return {
    id: v['id'],
    kind: 'backup',
    status: v['status'] as JobStatus,
    step: typeof v['step'] === 'string' ? (v['step'] as BackupStep) : null,
    archiveName: typeof v['archiveName'] === 'string' ? v['archiveName'] : null,
    startedAt: v['startedAt'],
    finishedAt: typeof v['finishedAt'] === 'string' ? v['finishedAt'] : null,
    error: parsedError,
  };
}

export function asJobRequest(value: unknown): JobRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v['id'] !== 'string' || typeof v['kind'] !== 'string' || typeof v['requestedAt'] !== 'string' || typeof v['requestedBy'] !== 'string') return undefined;
  if (v['kind'] !== 'backup') return undefined;
  return { id: v['id'], kind: 'backup', requestedAt: v['requestedAt'], requestedBy: v['requestedBy'] };
}

/** What the server shows for a request the worker has not picked up yet. */
export const queuedState = (request: JobRequest): JobState => ({
  id: request.id,
  kind: request.kind,
  status: 'queued',
  step: null,
  archiveName: null,
  startedAt: request.requestedAt,
  finishedAt: null,
  error: null,
});
