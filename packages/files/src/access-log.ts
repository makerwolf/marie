/**
 * The access log of file content: every read of the bytes of a stored file (a human downloading it, an agent
 * calling `receipt.get_file`) is recorded as part of the unit of work that authorised the read, so a read that
 * rolls back leaves no entry and an entry never exists without the authorisation behind it. Reads are not part of the
 * bookkeeping audit chain (docs/spikes/0016-receipts-files-notes.md); this log is where they go.
 */
import { storeKey, type ActorType, type Channel } from '@marie/core';

export interface FileAccessEntry {
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly onBehalfOfUserId?: string | undefined;
  readonly grantId?: string | undefined;
  readonly channel: Channel;
  readonly fileId: string;
  /** The record the file belongs to: exactly one of the two is set. */
  readonly receiptId?: string | undefined;
  readonly documentId?: string | undefined;
}

export interface FileAccessRecord extends FileAccessEntry {
  readonly id: string;
  readonly organizationId: string;
  readonly occurredAt: string;
}

export interface FileAccessLog {
  /** Appends an entry for the organization of the unit of work. */
  record(entry: FileAccessEntry): Promise<void>;
  /** Newest first, keyset-paged by `beforeId`. */
  list(options: { readonly limit: number; readonly beforeId?: string | undefined }): Promise<readonly FileAccessRecord[]>;
}

export const FILE_ACCESS_LOG = storeKey<FileAccessLog>('file-access-log');

/** In memory, for tests of packages that have no database. One log per instance (so per test organization). */
export class InMemoryFileAccessLog implements FileAccessLog {
  readonly #records: FileAccessRecord[] = [];
  readonly #organizationId: string;
  readonly #clock: () => Date;

  constructor(organizationId = '00000000-0000-7000-8000-000000000000', clock: () => Date = () => new Date()) {
    this.#organizationId = organizationId;
    this.#clock = clock;
  }

  async record(entry: FileAccessEntry): Promise<void> {
    const id = `00000000-0000-7000-8000-${String(this.#records.length + 1).padStart(12, '0')}`;
    this.#records.push({ ...entry, id, organizationId: this.#organizationId, occurredAt: this.#clock().toISOString() });
  }

  async list(options: { readonly limit: number; readonly beforeId?: string | undefined }): Promise<readonly FileAccessRecord[]> {
    return [...this.#records]
      .reverse()
      .filter((record) => options.beforeId === undefined || record.id < options.beforeId)
      .slice(0, options.limit);
  }

  get entries(): readonly FileAccessRecord[] {
    return this.#records;
  }
}
