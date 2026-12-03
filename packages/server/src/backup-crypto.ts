/**
 * Streaming authenticated backup encryption (AES-256-GCM, chunked frames).
 *
 * Format (`MARIEBK1`):
 *   Header (20 bytes):
 *     [0..7]   ASCII magic "MARIEBK1"
 *     [8..11]  uint32BE chunkSize (max plaintext bytes per frame)
 *     [12..19] 8-byte random archive nonce prefix
 *   Frames (repeated until final frame, flags = 1):
 *     [0]      flags (0 = continuation, 1 = final)
 *     [1..4]   uint32BE cipherLength (<= chunkSize)
 *     [5..5+cipherLength-1] ciphertext
 *     [5+cipherLength..5+cipherLength+15] 16-byte GCM authentication tag
 *
 * Every frame binds the header, chunk index, and final-frame flag in AAD and uses a
 * unique IV (`noncePrefix || uint32BE(chunkIndex)`), preventing truncation, reordering,
 * and byte tampering without buffering the archive in RAM.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

export const BACKUP_MAGIC = Buffer.from('MARIEBK1', 'ascii');
export const DEFAULT_CHUNK_BYTES = 1024 * 1024;
const HEADER_BYTES = 20;
const TAG_BYTES = 16;
const NONCE_PREFIX_BYTES = 8;
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;

export class BackupCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupCryptoError';
  }
}

export function decodeBackupKey(raw: string, label = 'MARIE_BACKUP_KEY'): Buffer {
  const bytes = Buffer.from(raw.trim(), 'base64');
  if (bytes.length !== 32) {
    throw new BackupCryptoError(`${label} must decode to 32 bytes (256-bit base64).`);
  }
  return bytes;
}

export function parseBackupKeys(env: Readonly<Record<string, string | undefined>>, mode: 'encrypt' | 'decrypt'): Buffer[] {
  const primaryRaw = env['MARIE_BACKUP_KEY']?.trim() ?? '';
  const prevRaw = env['MARIE_BACKUP_KEY_PREVIOUS']?.trim() ?? '';
  if (mode === 'encrypt') {
    if (primaryRaw === '') throw new BackupCryptoError('MARIE_BACKUP_KEY is not set.');
    return [decodeBackupKey(primaryRaw, 'MARIE_BACKUP_KEY')];
  }
  const keys: Buffer[] = [];
  if (primaryRaw !== '') keys.push(decodeBackupKey(primaryRaw, 'MARIE_BACKUP_KEY'));
  if (prevRaw !== '') {
    for (const part of prevRaw.split(',')) {
      if (part.trim() !== '') keys.push(decodeBackupKey(part, 'MARIE_BACKUP_KEY_PREVIOUS'));
    }
  }
  if (keys.length === 0) throw new BackupCryptoError('MARIE_BACKUP_KEY (or MARIE_BACKUP_KEY_PREVIOUS) is not set.');
  return keys;
}

function buildIv(noncePrefix: Buffer, chunkIndex: number): Buffer {
  const iv = Buffer.allocUnsafe(12);
  noncePrefix.copy(iv, 0, 0, NONCE_PREFIX_BYTES);
  iv.writeUInt32BE(chunkIndex, NONCE_PREFIX_BYTES);
  return iv;
}

function buildAad(header: Buffer, chunkIndex: number, isFinal: boolean): Buffer {
  const aad = Buffer.allocUnsafe(HEADER_BYTES + 5);
  header.copy(aad, 0, 0, HEADER_BYTES);
  aad.writeUInt32BE(chunkIndex, HEADER_BYTES);
  aad[HEADER_BYTES + 4] = isFinal ? 1 : 0;
  return aad;
}

async function writeChunk(output: Writable, chunk: Buffer): Promise<void> {
  if (!output.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        output.off('drain', onDrain);
        output.off('error', onError);
      };
      output.once('drain', onDrain);
      output.once('error', onError);
    });
  }
}

export async function encryptBackupStream(
  input: Readable,
  output: Writable,
  key: Buffer,
  options: { readonly chunkSize?: number } = {},
): Promise<void> {
  if (key.length !== 32) throw new BackupCryptoError('Encryption key must be 32 bytes.');
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_BYTES;
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > MAX_CHUNK_BYTES) {
    throw new BackupCryptoError(`Invalid chunk size: ${chunkSize}.`);
  }

  const header = Buffer.allocUnsafe(HEADER_BYTES);
  BACKUP_MAGIC.copy(header, 0);
  header.writeUInt32BE(chunkSize, BACKUP_MAGIC.length);
  const noncePrefix = randomBytes(NONCE_PREFIX_BYTES);
  noncePrefix.copy(header, BACKUP_MAGIC.length + 4);
  await writeChunk(output, header);

  let chunkIndex = 0;
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  const emitFrame = async (plaintext: Buffer<ArrayBufferLike>, isFinal: boolean): Promise<void> => {
    if (chunkIndex > 0xffffffff) throw new BackupCryptoError('Archive exceeds maximum supported chunk count.');
    const iv = buildIv(noncePrefix, chunkIndex);
    const aad = buildAad(header, chunkIndex, isFinal);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const frameHeader = Buffer.allocUnsafe(5);
    frameHeader[0] = isFinal ? 1 : 0;
    frameHeader.writeUInt32BE(ciphertext.length, 1);
    await writeChunk(output, Buffer.concat([frameHeader, ciphertext, tag]));
    chunkIndex += 1;
  };

  for await (const raw of input) {
    const piece = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    pending = pending.length === 0 ? piece : Buffer.concat([pending, piece]);
    while (pending.length > chunkSize) {
      await emitFrame(pending.subarray(0, chunkSize), false);
      pending = pending.subarray(chunkSize);
    }
  }
  await emitFrame(pending, true);
}

class ByteReader {
  readonly #iter: AsyncIterator<Buffer<ArrayBufferLike>>;
  #buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  #eof = false;

  constructor(input: Readable) {
    this.#iter = (async function* (): AsyncGenerator<Buffer<ArrayBufferLike>> {
      for await (const chunk of input) {
        yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      }
    })();
  }

  async readExact(n: number): Promise<Buffer<ArrayBufferLike> | null> {
    while (this.#buf.length < n && !this.#eof) {
      const next = await this.#iter.next();
      if (next.done) {
        this.#eof = true;
      } else if (next.value.length > 0) {
        this.#buf = this.#buf.length === 0 ? next.value : Buffer.concat([this.#buf, next.value]);
      }
    }
    if (this.#buf.length === 0 && this.#eof) return null;
    if (this.#buf.length < n) throw new BackupCryptoError('Truncated encrypted backup stream.');
    const out = this.#buf.subarray(0, n);
    this.#buf = this.#buf.subarray(n);
    return out;
  }

  async hasRemaining(): Promise<boolean> {
    if (this.#buf.length > 0) return true;
    while (!this.#eof) {
      const next = await this.#iter.next();
      if (next.done) {
        this.#eof = true;
        return false;
      }
      if (next.value.length > 0) {
        this.#buf = next.value;
        return true;
      }
    }
    return false;
  }
}

export async function decryptBackupStream(input: Readable, output: Writable, keys: readonly Buffer[]): Promise<void> {
  if (keys.length === 0) throw new BackupCryptoError('No decryption key provided.');
  for (const key of keys) {
    if (key.length !== 32) throw new BackupCryptoError('Decryption key must be 32 bytes.');
  }

  const reader = new ByteReader(input);
  const header = await reader.readExact(HEADER_BYTES);
  if (header === null || !header.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
    throw new BackupCryptoError('Not a valid MARIE encrypted backup archive.');
  }
  const chunkSize = header.readUInt32BE(BACKUP_MAGIC.length);
  if (chunkSize <= 0 || chunkSize > MAX_CHUNK_BYTES) {
    throw new BackupCryptoError('Invalid encrypted backup chunk size.');
  }
  const noncePrefix = header.subarray(BACKUP_MAGIC.length + 4, HEADER_BYTES);

  let chosenKey: Buffer | undefined;
  let chunkIndex = 0;
  let sawFinal = false;

  while (!sawFinal) {
    const frameHeader = await reader.readExact(5);
    if (frameHeader === null) throw new BackupCryptoError('Truncated encrypted backup stream (missing final chunk).');
    const flags = frameHeader[0];
    if (flags !== 0 && flags !== 1) throw new BackupCryptoError('Invalid encrypted backup frame flags.');
    const isFinal = flags === 1;
    const cipherLen = frameHeader.readUInt32BE(1);
    if (cipherLen > chunkSize) throw new BackupCryptoError('Encrypted backup frame exceeds declared chunk size.');
    const bodyAndTag = await reader.readExact(cipherLen + TAG_BYTES);
    if (bodyAndTag === null) throw new BackupCryptoError('Truncated encrypted backup frame.');
    const ciphertext = bodyAndTag.subarray(0, cipherLen);
    const tag = bodyAndTag.subarray(cipherLen);

    const iv = buildIv(noncePrefix, chunkIndex);
    const aad = buildAad(header, chunkIndex, isFinal);
    const candidates = chosenKey !== undefined ? [chosenKey] : keys;

    let plaintext: Buffer | undefined;
    for (const key of candidates) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        chosenKey = key;
        break;
      } catch {
        // Try next key when trying multiple keys on frame 0
      }
    }
    if (plaintext === undefined) {
      throw new BackupCryptoError('Encrypted backup authentication failed (wrong key or tampered archive).');
    }
    if (plaintext.length > 0) await writeChunk(output, plaintext);
    chunkIndex += 1;
    sawFinal = isFinal;
  }

  if (await reader.hasRemaining()) {
    throw new BackupCryptoError('Unexpected trailing bytes after final encrypted backup chunk.');
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== 'encrypt' && mode !== 'decrypt') {
    console.error('Usage: node backup-crypto.js <encrypt|decrypt>');
    process.exit(2);
  }
  const keys = parseBackupKeys(process.env, mode);
  if (mode === 'encrypt') {
    await encryptBackupStream(process.stdin, process.stdout, keys[0] as Buffer);
  } else {
    await decryptBackupStream(process.stdin, process.stdout, keys);
  }
  await new Promise<void>((resolve, reject) => {
    process.stdout.on('error', reject);
    process.stdout.end(() => resolve());
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
