/** The backup key of the installation (ADR-0034): plain routes, not commands. The answer of the second one is never cached. */
import { apiRequest, notifyUnauthenticated } from './client';
import { ApiError, NetworkError, parseErrorBody } from './errors';

export interface BackupStatus {
  readonly isInstallationOwner: boolean;
  readonly keySet: boolean;
  readonly keySetAt: string | null;
  readonly keyFingerprint: string | null;
  readonly keyCount: number;
  readonly lastBackup: { readonly finishedAt: string; readonly encrypted: boolean } | null;
  /** The nightly backup of a server set up with the Proxmox files takes the exports of the old system along; only the installation owner is told, missing on a server from before it. */
  readonly nightlyIncludeImport?: boolean;
  /** After how many days old backups are removed: null (or missing) while nobody chose, 0 = never; only the installation owner is told. */
  readonly keepDays?: number | null;
  /** True: the installation holds a restored database whose backup key and sheet no longer fit; missing on a server from before it. */
  readonly sheetOutdated?: boolean;
  /** The newest restore from an archive that this database remembers; missing on a server from before it. */
  readonly lastRestore?: { readonly finishedAt: string; readonly archiveName: string } | null;
  /** `null` (or missing): this installation has no backup service, the page shows the old card only. */
  readonly server?: BackupServer | null;
}

export type ArchiveKind = 'backup' | 'before_restore' | 'upload';

export interface Archive {
  readonly name: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly kind: ArchiveKind;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  readonly id: string;
  readonly kind: 'backup' | 'restore';
  readonly status: JobStatus;
  readonly step: string | null;
  readonly archiveName: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly error: { readonly code: string; readonly changed: boolean } | null;
}

export interface BackupServer {
  readonly archives: readonly Archive[];
  readonly job: Job | null;
  /** The server has an import folder: a backup can take the exports of the old system along. Missing on a server from before it. */
  readonly importFolder?: boolean;
}

/** How the storage is used (sizes only). A part that is null does not exist on this server or could not be measured. */
export interface StorageUse {
  readonly measuredAt: string;
  readonly disk: { readonly totalBytes: number; readonly freeBytes: number } | null;
  readonly parts: { readonly backups: number | null; readonly files: number | null; readonly database: number | null; readonly imports: number | null; readonly diagnostics: number | null };
  /** The folder of the nightly backups, as the host last reported it; null if it never did. */
  readonly nightly: {
    readonly measuredAt: string;
    readonly archives: number;
    readonly bytes: number;
    readonly newestAt: string | null;
    readonly oldestAt: string | null;
    readonly disk: { readonly totalBytes: number; readonly freeBytes: number } | null;
    /** Whether it lies on the disk of MARIE's data; null = the host does not know. */
    readonly sameDisk: boolean | null;
    readonly keepDays: number;
  } | null;
}

export interface BackupKeyEntry {
  readonly key: string;
  readonly fingerprint: string;
  readonly createdAt: string;
  readonly current: boolean;
}

/** The recovery sheet: held in component state only. */
export interface RecoverySheet {
  readonly createdAt: string;
  readonly origin: string | null;
  readonly secretKey: string;
  readonly backupKeys: readonly BackupKeyEntry[];
}

export const BACKUP_STATUS_KEY = ['installation', 'backup'] as const;
/** Below the key of the status: what makes that one stale (a deleted archive, an upload) makes this one stale too. */
export const STORAGE_KEY = [...BACKUP_STATUS_KEY, 'storage'] as const;

/** The code of a refusal: the `code` field if the server sets one, else its `reason`. */
export function errorCodeOf(error: unknown): string | undefined {
  return error instanceof ApiError ? (error.code ?? error.reason) : undefined;
}

/**
 * A request whose success is a 202 (the job was accepted): `apiRequest` treats a 202 as "waits for a confirmation", which is
 * the agents' protocol and not this one.
 */
async function acceptedJob(path: string, body?: unknown): Promise<Job> {
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Marie-Request': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(path, { method: 'POST', headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...(body !== undefined && { body: JSON.stringify(body) }) });
  } catch (error) {
    throw new NetworkError({ cause: error });
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const error = new ApiError(response.status, parseErrorBody(parsed, response.status, response.headers.get('Retry-After')));
    if (response.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
    throw error;
  }
  return (parsed as { job: Job }).job;
}

/** The archive as a raw body, the way the other uploads send a file; the file name travels percent-encoded in a header. */
async function postArchive(path: string, file: File, extraHeaders: Record<string, string> = {}): Promise<Archive> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Marie-Request': '1', 'X-Marie-File-Name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream', Accept: 'application/json', ...extraHeaders },
      body: file,
    });
  } catch (error) {
    throw new NetworkError({ cause: error });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const error = new ApiError(response.status, parseErrorBody(body, response.status, response.headers.get('Retry-After')));
    if (response.status === 401 && error.reason === 'unauthenticated') notifyUnauthenticated();
    throw error;
  }
  return (body as { archive: Archive }).archive;
}

const uploadArchive = (file: File): Promise<Archive> => postArchive('/api/installation/backups/upload', file);

export const backupApi = {
  status: (signal?: AbortSignal) => apiRequest<BackupStatus>('GET', '/api/installation/backup', undefined, signal !== undefined ? { signal } : {}),
  /** `includeImport`: also the exports of the old system; left out, the request has no body (as before the option existed). */
  startBackup: (options?: { includeImport: boolean }) => acceptedJob('/api/installation/backups', options),
  deleteArchive: (name: string) => apiRequest<void>('DELETE', `/api/installation/backups/${encodeURIComponent(name)}`),
  uploadArchive,
  startRestore: (body: { archiveName: string; currentPassword: string; code: string }) => acceptedJob('/api/installation/restore', body),
  /** Answers without a session and keeps answering during the swap; the caller treats a failure as "not yet". */
  restoreJob: (id: string, signal?: AbortSignal) =>
    apiRequest<{ job: Job }>('GET', `/api/installation/restore/${encodeURIComponent(id)}`, undefined, { redirectOnUnauthenticated: false, ...(signal !== undefined && { signal }) }).then((answer) => answer.job),
  downloadUrl: (name: string) => `/api/installation/backups/${encodeURIComponent(name)}`,
  setNightlyIncludeImport: (nightlyIncludeImport: boolean) => apiRequest<{ nightlyIncludeImport: boolean }>('PUT', '/api/installation/backup-settings', { nightlyIncludeImport }),
  setKeepDays: (keepDays: number) => apiRequest<{ keepDays: number }>('PUT', '/api/installation/backup-settings', { keepDays }),
  storage: (signal?: AbortSignal) => apiRequest<StorageUse>('GET', '/api/installation/storage', undefined, signal !== undefined ? { signal } : {}),
  createKey: (body: { currentPassword: string; code: string }) => apiRequest<RecoverySheet>('POST', '/api/installation/backup-key', body),
};

/** Restore during the first-run setup (no session; the setup token takes its place). The keys are sent once and held nowhere. */
export const setupRestoreApi = {
  archives: (setupToken: string) => apiRequest<{ archives: readonly Archive[] }>('POST', '/api/setup/restore/archives', { setupToken }, { redirectOnUnauthenticated: false }).then((answer) => answer.archives),
  upload: (file: File, setupToken: string) => postArchive('/api/setup/restore/upload', file, { 'X-Marie-Setup-Token': setupToken }),
  start: (body: { setupToken: string; archiveName: string; backupKey: string; secretKey: string }) => acceptedJob('/api/setup/restore', body),
};
