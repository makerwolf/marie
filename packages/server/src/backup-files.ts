/**
 * The files through which the web server and the backup worker talk (a named volume, `MARIE_BACKUP_DIR`): requests, states, the heartbeat and the
 * finished archives. The server writes `jobs/`, the worker writes `state/`, `archives/` and `heartbeat`. Nothing in a state file is a key, a password
 * or tool output. A restore is a job of kind `restore`: the web server also writes `quiet/<job id>` when it has gone quiet for it (see `web/maintenance.ts`).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type JobKind = 'backup' | 'restore';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export type BackupStep = 'dump' | 'files' | 'import' | 'encrypt' | 'verify';
/** In this order; `waiting_for_server` and `swap` are the steps in which the web server is (or goes) out of service. */
export type RestoreStep = 'open' | 'safety_backup' | 'database' | 'migrate' | 'files' | 'waiting_for_server' | 'swap';
export type JobStep = BackupStep | RestoreStep;

export interface JobRequest {
  readonly id: string;
  readonly kind: JobKind;
  readonly requestedAt: string;
  /** The person who asked; null for a restore into a fresh installation (nobody has signed in yet). */
  readonly requestedBy: string | null;
  /** A backup: also put the import folder (`MARIE_IMPORT_DIR`, the exports of the old system) into the archive as `import.tar`. Absent: no. */
  readonly includeImport?: boolean;
  /** A restore names the archive it restores from. */
  readonly archiveName?: string;
  /**
   * A restore into a fresh installation (during its setup): the backup key and the old MARIE_SECRET_KEY, sealed with this installation's key
   * (`backup-restore-keys.ts`), base64. The worker removes the request file when it takes it. Never copied into a state.
   */
  readonly sealedKeys?: string;
}

export interface JobState {
  readonly id: string;
  readonly kind: JobKind;
  readonly status: JobStatus;
  readonly step: JobStep | null;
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
  quiet: join(root, 'quiet'),
  heartbeat: join(root, 'heartbeat'),
});

export async function ensureDirs(root: string): Promise<void> {
  const d = dirs(root);
  for (const dir of [d.archives, d.jobs, d.state, d.quiet]) await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Temp file, then rename: a reader never sees half a file. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

export const quietFile = (root: string, id: string): string => join(dirs(root).quiet, id);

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
  if (typeof v['id'] !== 'string' || (v['kind'] !== 'backup' && v['kind'] !== 'restore') || typeof v['status'] !== 'string' || !STATUSES.has(v['status'])) return undefined;
  if (typeof v['startedAt'] !== 'string') return undefined;
  const error = v['error'];
  const parsedError =
    typeof error === 'object' && error !== null && typeof (error as Record<string, unknown>)['code'] === 'string'
      ? { code: (error as { code: string }).code, changed: (error as { changed?: unknown }).changed === true }
      : null;
  return {
    id: v['id'],
    kind: v['kind'],
    status: v['status'] as JobStatus,
    step: typeof v['step'] === 'string' ? (v['step'] as JobStep) : null,
    archiveName: typeof v['archiveName'] === 'string' ? v['archiveName'] : null,
    startedAt: v['startedAt'],
    finishedAt: typeof v['finishedAt'] === 'string' ? v['finishedAt'] : null,
    error: parsedError,
  };
}

export function asJobRequest(value: unknown): JobRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v['id'] !== 'string' || typeof v['kind'] !== 'string' || typeof v['requestedAt'] !== 'string') return undefined;
  const by = v['requestedBy'];
  if (v['kind'] === 'backup') {
    if (typeof by !== 'string') return undefined;
    const include = v['includeImport'];
    // Strict: a value that is not a boolean makes the whole request unreadable (the worker drops it and says so).
    if (include !== undefined && typeof include !== 'boolean') return undefined;
    return { id: v['id'], kind: 'backup', requestedAt: v['requestedAt'], requestedBy: by, ...(include === true && { includeImport: true }) };
  }
  if (v['kind'] === 'restore' && typeof v['archiveName'] === 'string' && ARCHIVE_NAME.test(v['archiveName'])) {
    const base = { id: v['id'], kind: 'restore' as const, requestedAt: v['requestedAt'], archiveName: v['archiveName'] };
    const sealed = v['sealedKeys'];
    // Without keys a person asked; with them nobody did (the installation has no person yet).
    if (sealed === undefined && typeof by === 'string') return { ...base, requestedBy: by };
    if (typeof sealed === 'string' && sealed.length > 0 && sealed.length <= 4096 && by === null) return { ...base, requestedBy: null, sealedKeys: sealed };
  }
  return undefined;
}

/** What the server shows for a request the worker has not picked up yet. */
export const queuedState = (request: JobRequest): JobState => ({
  id: request.id,
  kind: request.kind,
  status: 'queued',
  step: null,
  archiveName: request.archiveName ?? null,
  startedAt: request.requestedAt,
  finishedAt: null,
  error: null,
});

/** The state file of a job by its id, read without anything else: what the maintenance of the web server and the public status route use. */
export async function readJobState(root: string, id: string): Promise<JobState | undefined> {
  if (!JOB_FILE.test(`${id}.json`)) return undefined;
  const state = asJobState(await readJsonFile(join(dirs(root).state, `${id}.json`)));
  return state?.id === id ? state : undefined;
}

/** The restore job that is `running` at a step in which the web server must be out of service, if any. */
export async function readActiveRestore(root: string): Promise<JobState | undefined> {
  let names: string[];
  try {
    names = await readdir(dirs(root).state);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (!JOB_FILE.test(name)) continue;
    const state = asJobState(await readJsonFile(join(dirs(root).state, name)));
    if (state?.kind === 'restore' && state.status === 'running' && (state.step === 'waiting_for_server' || state.step === 'swap')) return state;
  }
  return undefined;
}
