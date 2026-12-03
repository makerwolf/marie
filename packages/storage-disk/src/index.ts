/**
 * Local-disk adapter of the `FileStore` port.
 *
 * Layout: `<root>/<organization id>/<first two hex of the hash>/<sha256>`.
 *
 *  - Every path component is built from a validated UUID or a validated hex
 *    string. No file name, no claimed type and no user-supplied text ever
 *    becomes part of a path; a storage key read back from the database is
 *    checked against the same format before it is used.
 *  - Writing is atomic and never replaces anything: the bytes go to a temporary
 *    file in the target directory (created exclusively, owner-only), are flushed
 *    to disk (fsync), and are published with a hard link, which fails when
 *    the name exists, unlike a rename. The directory is flushed as well.
 *    A reader sees either nothing or the complete file.
 *  - Stored files are mode 0400, directories 0700.
 *  - An existing file under the key is never overwritten. If it differs from
 *    the bytes offered (damage on the medium), `put` refuses with `blob_conflict`.
 *  - `read` hashes what it read and refuses bytes that do not match their key.
 *
 * Limits: one host, one disk. Hard links need a file system that supports them
 * (every common Linux and macOS file system does; some network and FAT file
 * systems do not). No quota, no encryption at rest (use an encrypted volume),
 * no replication: backups are the operator's job and must cover this directory
 * together with the database.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, stat, unlink, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  FileError,
  assertOrganizationId,
  parseStorageKey,
  sha256Hex,
  storageKeyFor,
  type FileStore,
  type OpenedBlob,
  type StoredBlob,
} from '@marie/files';

const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o400;
const TEMP_MODE = 0o600;
const STREAM_CHUNK_BYTES = 64 * 1024;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

export interface DiskFileStoreOptions {
  /** Absolute path of the directory that holds all files. */
  readonly root: string;
}

export class DiskFileStore implements FileStore {
  readonly #root: string;

  constructor(options: DiskFileStoreOptions) {
    if (!isAbsolute(options.root)) throw new Error('The file store root must be an absolute path.');
    this.#root = options.root;
  }

  get root(): string {
    return this.#root;
  }

  /**
   * Creates the root (owner-only) or checks an existing one: it must be a
   * directory, not a symbolic link, and not accessible to group or others.
   * A directory that is too open is an operator mistake and is refused, not
   * silently changed: it may be a directory the operator shares on purpose.
   */
  async ensureRoot(): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: DIRECTORY_MODE });
    const info = await lstat(this.#root);
    if (!info.isDirectory()) throw new Error('The file store root is not a directory (or is a symbolic link).');
    if ((info.mode & 0o077) !== 0) {
      throw new Error(
        `The file store root is accessible to group or others (mode ${(info.mode & 0o777).toString(8)}). Run: chmod 700 <the directory>`,
      );
    }
  }

  #path(organizationId: string, storageKey: string): { readonly directory: string; readonly file: string; readonly sha256: string } {
    assertOrganizationId(organizationId);
    const { prefix, sha256 } = parseStorageKey(storageKey);
    const directory = join(this.#root, organizationId, prefix);
    return { directory, file: join(directory, sha256), sha256 };
  }

  async put(organizationId: string, bytes: Uint8Array): Promise<StoredBlob> {
    const sha256 = sha256Hex(bytes);
    const storageKey = storageKeyFor(sha256);
    const { directory, file } = this.#path(organizationId, storageKey);
    const blob: StoredBlob = { sha256, size: bytes.length, storageKey };

    if (await this.#sameBytesStored(file, sha256, bytes.length)) return blob;

    // Each level is created owner-only; `recursive` applies the mode to every directory it makes.
    await mkdir(directory, { recursive: true, mode: DIRECTORY_MODE });
    const temporary = join(directory, `.tmp-${randomBytes(12).toString('hex')}`);
    // 'wx': exclusive, fails if the name exists (also on a planted symbolic link).
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, TEMP_MODE);
    try {
      let written = 0;
      while (written < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, written, bytes.length - written);
        written += bytesWritten;
      }
      await handle.sync();
      await handle.close();
      await chmod(temporary, FILE_MODE);
      try {
        await link(temporary, file);
      } catch (error) {
        if (!isNodeError(error, 'EEXIST')) throw error;
        // Somebody (a concurrent upload of the same bytes) published first: fine if it is the same content.
        if (!(await this.#sameBytesStored(file, sha256, bytes.length))) {
          throw new FileError('blob_conflict', 'The store holds different bytes under the key of this file; it was not overwritten.');
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
    }
    await this.#syncDirectory(directory);
    return blob;
  }

  /** Opens an existing blob without following symlinks and asserts it is a regular file. */
  async #openRegularNoFollow(file: string): Promise<{ readonly handle: FileHandle; readonly size: number }> {
    let handle: FileHandle;
    try {
      handle = await open(file, constants.O_RDONLY | O_NOFOLLOW);
    } catch (error) {
      if (isNodeError(error, 'ENOENT')) throw new FileError('blob_missing', 'The stored file is missing.');
      if (isNodeError(error, 'ELOOP')) throw new FileError('blob_corrupt', 'The stored file is not a regular file.');
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new FileError('blob_corrupt', 'The stored file is not a regular file.');
      return { handle, size: info.size };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  /** True when the file exists and holds exactly these bytes. A file of the same name with other content is a conflict. */
  async #sameBytesStored(file: string, sha256: string, size: number): Promise<boolean> {
    let opened: { readonly handle: FileHandle; readonly size: number };
    try {
      opened = await this.#openRegularNoFollow(file);
    } catch (error) {
      if (error instanceof FileError && error.code === 'blob_missing') return false;
      if (error instanceof FileError && error.code === 'blob_corrupt') {
        throw new FileError('blob_conflict', 'The store holds different bytes under the key of this file; it was not overwritten.');
      }
      throw error;
    }
    try {
      if (opened.size !== size) {
        throw new FileError('blob_conflict', 'The store holds different bytes under the key of this file; it was not overwritten.');
      }
      const bytes = await opened.handle.readFile();
      if (sha256Hex(bytes) !== sha256) {
        throw new FileError('blob_conflict', 'The store holds different bytes under the key of this file; it was not overwritten.');
      }
      return true;
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }

  async #syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, constants.O_RDONLY);
    try {
      await handle.sync();
    } catch {
      // Some platforms do not allow fsync on a directory; the file itself is already flushed.
    } finally {
      await handle.close();
    }
  }

  async read(organizationId: string, storageKey: string): Promise<Uint8Array> {
    const { file, sha256 } = this.#path(organizationId, storageKey);
    const { handle } = await this.#openRegularNoFollow(file);
    let bytes: Buffer;
    try {
      bytes = await handle.readFile();
    } finally {
      await handle.close().catch(() => undefined);
    }
    if (sha256Hex(bytes) !== sha256) throw new FileError('blob_corrupt', 'The stored file does not match its hash.');
    return new Uint8Array(bytes);
  }

  async openRead(organizationId: string, storageKey: string, headBytes = STREAM_CHUNK_BYTES): Promise<OpenedBlob> {
    const { file, sha256 } = this.#path(organizationId, storageKey);
    const { handle } = await this.#openRegularNoFollow(file);
    const hash = createHash('sha256');
    const headParts: Buffer[] = [];
    let headCollected = 0;
    let totalSize = 0;
    const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    try {
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        const slice = buffer.subarray(0, bytesRead);
        hash.update(slice);
        totalSize += bytesRead;
        if (headCollected < headBytes) {
          const take = Math.min(bytesRead, headBytes - headCollected);
          headParts.push(Buffer.from(slice.subarray(0, take)));
          headCollected += take;
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
    if (hash.digest('hex') !== sha256) throw new FileError('blob_corrupt', 'The stored file does not match its hash.');
    const head = new Uint8Array(Buffer.concat(headParts));
    const openRegular = () => this.#openRegularNoFollow(file);
    return {
      sha256,
      size: totalSize,
      head,
      async *openStream() {
        const { handle: streamHandle } = await openRegular();
        const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
        try {
          for (;;) {
            const { bytesRead } = await streamHandle.read(chunk, 0, chunk.length, null);
            if (bytesRead === 0) break;
            yield new Uint8Array(chunk.subarray(0, bytesRead));
          }
        } finally {
          await streamHandle.close().catch(() => undefined);
        }
      },
    };
  }

  async exists(organizationId: string, storageKey: string): Promise<boolean> {
    const { file } = this.#path(organizationId, storageKey);
    try {
      return (await stat(file)).isFile();
    } catch (error) {
      if (isNodeError(error, 'ENOENT')) return false;
      throw error;
    }
  }
}
