/**
 * The storage port: where the bytes of files live. Country-neutral and
 * independent of the database. Adapters (local disk now, S3-compatible later)
 * live in their own packages; only the composition root picks one.
 *
 * Contract every adapter keeps:
 *  - content-addressed per organization: the bytes decide the key, the same
 *    bytes in the same organization always give the same key;
 *  - write-once: `put` never replaces bytes that are stored; there is no
 *    update and no delete in this port (deleting after the retention period is
 *    a later, separate and logged operation);
 *  - nothing from a user (file name, claimed type) takes part in a key;
 *  - `read` checks that the bytes still hash to what the key promises.
 *
 * Bytes are written before the database transaction of the command commits.
 * A rolled-back command can leave a blob nobody refers to. That is harmless
 * (the blob is identified by its hash and a repeated upload reuses it) and is
 * cleaned up by a garbage collection that does not exist yet.
 */
import { createHash } from 'node:crypto';
import { storeKey } from '@marie/core';
import { FileError } from './errors.js';

export interface StoredBlob {
  /** Lower-case hex SHA-256 of the bytes. */
  readonly sha256: string;
  readonly size: number;
  /** Opaque to callers; recorded in the database and handed back to `read`. */
  readonly storageKey: string;
}

export interface OpenedBlob {
  readonly sha256: string;
  readonly size: number;
  /** First bytes of the verified blob (up to requested limit), for content sniffing before streaming. */
  readonly head: Uint8Array;
  readonly openStream: () => AsyncIterable<Uint8Array>;
}

export interface FileStore {
  /** Stores the bytes unless they are already there. Returns the same result either way. */
  put(organizationId: string, bytes: Uint8Array): Promise<StoredBlob>;
  /** The bytes under a key. Throws `FileError` `blob_missing`, `blob_corrupt` or `invalid_storage_key`. */
  read(organizationId: string, storageKey: string): Promise<Uint8Array>;
  /** Verifies integrity and returns head bytes + a lazy chunk stream, avoiding full-file buffering in RAM. */
  openRead?(organizationId: string, storageKey: string, headBytes?: number): Promise<OpenedBlob>;
  exists(organizationId: string, storageKey: string): Promise<boolean>;
}

export const FILE_STORE = storeKey<FileStore>('file-store');

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** `ab/abcdef...`: two hex characters of the hash as a directory, then the whole hash. */
export function storageKeyFor(sha256: string): string {
  return `${sha256.slice(0, 2)}/${sha256}`;
}

const STORAGE_KEY = /^([0-9a-f]{2})\/([0-9a-f]{64})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The SHA-256 a storage key promises. Throws `invalid_storage_key` for anything that is not exactly the format of `storageKeyFor`. */
export function parseStorageKey(storageKey: string): { readonly prefix: string; readonly sha256: string } {
  const match = STORAGE_KEY.exec(storageKey);
  if (match?.[1] === undefined || match[2] === undefined || !match[2].startsWith(match[1])) {
    throw new FileError('invalid_storage_key', 'The storage key is not valid.');
  }
  return { prefix: match[1], sha256: match[2] };
}

/** Organization ids become path components in adapters: only a UUID is accepted. */
export function assertOrganizationId(organizationId: string): void {
  if (!UUID.test(organizationId)) throw new FileError('invalid_storage_key', 'The organization id is not a UUID.');
}

/** A store in memory, for tests and demos. Same contract as the disk adapter, nothing persists. */
export class InMemoryFileStore implements FileStore {
  readonly #blobs = new Map<string, Uint8Array>();

  async put(organizationId: string, bytes: Uint8Array): Promise<StoredBlob> {
    assertOrganizationId(organizationId);
    const sha256 = sha256Hex(bytes);
    const key = `${organizationId}/${storageKeyFor(sha256)}`;
    if (!this.#blobs.has(key)) this.#blobs.set(key, new Uint8Array(bytes));
    return { sha256, size: bytes.length, storageKey: storageKeyFor(sha256) };
  }

  async read(organizationId: string, storageKey: string): Promise<Uint8Array> {
    assertOrganizationId(organizationId);
    const { sha256 } = parseStorageKey(storageKey);
    const bytes = this.#blobs.get(`${organizationId}/${storageKey}`);
    if (bytes === undefined) throw new FileError('blob_missing', 'The stored file is missing.');
    if (sha256Hex(bytes) !== sha256) throw new FileError('blob_corrupt', 'The stored file does not match its hash.');
    return new Uint8Array(bytes);
  }

  async openRead(organizationId: string, storageKey: string, headBytes = 64 * 1024): Promise<OpenedBlob> {
    const bytes = await this.read(organizationId, storageKey);
    return {
      sha256: sha256Hex(bytes),
      size: bytes.length,
      head: bytes.subarray(0, headBytes),
      openStream: async function* () {
        if (bytes.length > 0) yield bytes;
      },
    };
  }

  async exists(organizationId: string, storageKey: string): Promise<boolean> {
    assertOrganizationId(organizationId);
    parseStorageKey(storageKey);
    return this.#blobs.has(`${organizationId}/${storageKey}`);
  }

  /** Number of stored blobs (tests). */
  get size(): number {
    return this.#blobs.size;
  }

  /** Test hook: loses the bytes under a key, to simulate a store restored from an old backup. */
  forget(organizationId: string, storageKey: string): void {
    this.#blobs.delete(`${organizationId}/${storageKey}`);
  }

  /** Test hook: replaces the bytes under a key, to simulate damage on the medium. */
  tamper(organizationId: string, storageKey: string, bytes: Uint8Array): void {
    this.#blobs.set(`${organizationId}/${storageKey}`, bytes);
  }
}
