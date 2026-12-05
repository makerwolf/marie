/** The backup key of the installation (ADR-0034): plain routes, not commands. The answer of the second one is never cached. */
import { apiRequest } from './client';

export interface BackupStatus {
  readonly isInstallationOwner: boolean;
  readonly keySet: boolean;
  readonly keySetAt: string | null;
  readonly keyFingerprint: string | null;
  readonly keyCount: number;
  readonly lastBackup: { readonly finishedAt: string; readonly encrypted: boolean } | null;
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

export const backupApi = {
  status: (signal?: AbortSignal) => apiRequest<BackupStatus>('GET', '/api/installation/backup', undefined, signal !== undefined ? { signal } : {}),
  createKey: (body: { currentPassword: string; code: string }) => apiRequest<RecoverySheet>('POST', '/api/installation/backup-key', body),
};
