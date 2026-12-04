import { randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { decryptBackupStream, encryptBackupStream, parseBackupKeys } from './backup-crypto.js';

async function roundTrip(data: Buffer, key: Buffer, chunkSize?: number): Promise<Buffer> {
  const encrypted = new PassThrough();
  const decrypted = new PassThrough();
  const outChunks: Buffer[] = [];
  decrypted.on('data', (chunk: Buffer) => outChunks.push(chunk));
  await Promise.all([
    encryptBackupStream(Readable.from([data]), encrypted, key, chunkSize === undefined ? {} : { chunkSize }),
    encrypted.once('error', () => undefined),
  ]).then(() => encrypted.end());
  await decryptBackupStream(encrypted, decrypted, [key]);
  return Buffer.concat(outChunks);
}

describe('backup-crypto streaming AES-256-GCM', () => {
  const key = randomBytes(32);
  const oldKey = randomBytes(32);

  it('encrypts and decrypts empty, single-chunk, and multi-chunk streams', async () => {
    const cipherOnly = new PassThrough();
    const cipherChunks: Buffer[] = [];
    cipherOnly.on('data', (c: Buffer) => cipherChunks.push(c));

    for (const payload of [Buffer.alloc(0), Buffer.from('hello marie backup'), randomBytes(50 * 1024 + 17)]) {
      expect(await roundTrip(payload, key, 4096)).toEqual(payload);
    }

    const enc = new PassThrough();
    const encBufs: Buffer[] = [];
    enc.on('data', (c: Buffer) => encBufs.push(c));
    await encryptBackupStream(Readable.from([Buffer.from('top-secret-database-dump')]), enc, key, { chunkSize: 16 });
    enc.end();
    const rawEnc = Buffer.concat(encBufs);
    expect(rawEnc.subarray(0, 8).toString('ascii')).toBe('MARIEBK1');
    expect(rawEnc.includes('top-secret-database-dump')).toBe(false);
  });

  it('supports key rotation via MARIE_BACKUP_KEY_PREVIOUS on decrypt', async () => {
    const payload = randomBytes(10_000);
    const enc = new PassThrough();
    const encChunks: Buffer[] = [];
    enc.on('data', (c: Buffer) => encChunks.push(c));
    await encryptBackupStream(Readable.from([payload]), enc, oldKey, { chunkSize: 2048 });
    enc.end();

    const dec = new PassThrough();
    const decChunks: Buffer[] = [];
    dec.on('data', (c: Buffer) => decChunks.push(c));
    const keys = parseBackupKeys({ MARIE_BACKUP_KEY: key.toString('base64'), MARIE_BACKUP_KEY_PREVIOUS: oldKey.toString('base64') }, 'decrypt');
    await decryptBackupStream(Readable.from([Buffer.concat(encChunks)]), dec, keys);
    expect(Buffer.concat(decChunks)).toEqual(payload);
  });

  it('refuses wrong key, bit flips, truncated streams, and trailing bytes', async () => {
    const payload = randomBytes(9000);
    const enc = new PassThrough();
    const encChunks: Buffer[] = [];
    enc.on('data', (c: Buffer) => encChunks.push(c));
    await encryptBackupStream(Readable.from([payload]), enc, key, { chunkSize: 2048 });
    enc.end();
    const archive = Buffer.concat(encChunks);

    await expect(decryptBackupStream(Readable.from([archive]), new PassThrough(), [oldKey])).rejects.toThrow(/authentication failed/);

    const flipped = Buffer.from(archive);
    flipped[30] = (flipped[30] as number) ^ 0xff;
    await expect(decryptBackupStream(Readable.from([flipped]), new PassThrough(), [key])).rejects.toThrow(/authentication failed/);

    const truncated = archive.subarray(0, archive.length - 20);
    await expect(decryptBackupStream(Readable.from([truncated]), new PassThrough(), [key])).rejects.toThrow(/Truncated/);

    const trailing = Buffer.concat([archive, Buffer.from([0x01, 0x02])]);
    await expect(decryptBackupStream(Readable.from([trailing]), new PassThrough(), [key])).rejects.toThrow(/trailing/);
  });
});
