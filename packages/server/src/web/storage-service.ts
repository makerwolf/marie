/**
 * How the storage of the installation is used, for the page "Backup" (ADR-0034, amendment of 2026-12-30): the disk the data lies on, what MARIE's folders
 * and its database take, and what the host last said about the folder of the nightly backups, which the server cannot see. Sizes only, no names.
 */
import { lstat, opendir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { PgBackupKeyStore } from '@marie/db';
import { readHostFolder, type HostFolder } from '../backup-files.js';
import type { SignedInContext } from './auth-service.js';
import { HttpError } from './http.js';

export interface StorageView {
  readonly measuredAt: string;
  /** The disk of the stored files (in Docker: the one that holds the volumes); null if the system does not say. `freeBytes` is what MARIE can still use. */
  readonly disk: { readonly totalBytes: number; readonly freeBytes: number } | null;
  /** Bytes; null: this server has no such folder, or it could not be read. */
  readonly parts: {
    readonly backups: number | null;
    readonly files: number | null;
    readonly database: number | null;
    readonly imports: number | null;
    readonly diagnostics: number | null;
  };
  /** The folder of the archives `deploy/marie backup` writes on the host, as the host last reported it; null if it never did. */
  readonly nightly: HostFolder | null;
}

export interface StorageServiceOptions {
  readonly store: Pick<PgBackupKeyStore, 'owner'>;
  readonly databaseBytes: () => Promise<number>;
  readonly clock: () => Date;
  readonly filesDirectory: string;
  readonly backupDirectory?: string | undefined;
  readonly importDirectory?: string | undefined;
  readonly diagnosticsDirectory?: string | undefined;
}

export class StorageService {
  readonly #o: StorageServiceOptions;
  /** One measurement at a time: a second request waits for the one that runs. */
  #running: Promise<StorageView> | undefined;

  constructor(options: StorageServiceOptions) {
    this.#o = options;
  }

  /** 403 `not_installation_owner` for anybody but the installation owner. */
  async view(context: SignedInContext): Promise<StorageView> {
    if ((await this.#o.store.owner()) !== context.userId) {
      throw new HttpError(403, 'not_installation_owner', 'Only the person who set up this installation may do this.');
    }
    this.#running ??= this.#measure().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #measure(): Promise<StorageView> {
    const o = this.#o;
    const size = async (directory: string | undefined): Promise<number | null> => (directory === undefined ? null : directoryBytes(directory).catch(() => null));
    const [disk, backups, files, database, imports, diagnostics, nightly] = await Promise.all([
      diskOf(o.filesDirectory),
      size(o.backupDirectory),
      size(o.filesDirectory),
      o.databaseBytes().catch(() => null),
      size(o.importDirectory),
      size(o.diagnosticsDirectory),
      o.backupDirectory === undefined ? undefined : readHostFolder(o.backupDirectory),
    ]);
    return { measuredAt: o.clock().toISOString(), disk, parts: { backups, files, database, imports, diagnostics }, nightly: nightly ?? null };
  }
}

async function diskOf(directory: string): Promise<StorageView['disk']> {
  try {
    const info = await statfs(directory);
    return { totalBytes: info.blocks * info.bsize, freeBytes: info.bavail * info.bsize };
  } catch {
    return null;
  }
}

/** The sizes of the regular files below a folder; links are not followed, what vanishes meanwhile is left out. Throws if the folder itself cannot be read. */
export async function directoryBytes(root: string): Promise<number> {
  let total = 0;
  const pending = [root];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    try {
      for await (const entry of await opendir(directory)) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) pending.push(path);
        else if (entry.isFile()) total += (await lstat(path).catch(() => undefined))?.size ?? 0;
      }
    } catch (error) {
      if (directory === root) throw error;
    }
  }
  return total;
}
