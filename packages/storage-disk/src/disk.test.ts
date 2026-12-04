import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex, storageKeyFor } from '@marie/files';
import { samplePdf, samplePng } from '@marie/files/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskFileStore } from './index.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const OTHER_ORG = '00000000-0000-7000-8000-000000000002';

describe('local disk file store', () => {
  let dir: string;
  let store: DiskFileStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'marie-disk-'));
    store = new DiskFileStore({ root: join(dir, 'files') });
    await store.ensureRoot();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const walk = async (root: string): Promise<string[]> => {
    const out: string[] = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) out.push(path, ...(await walk(path)));
      else out.push(path);
    }
    return out;
  };

  it('stores the bytes under <root>/<organization>/<2 hex>/<sha256>, owner-only, and reads them back', async () => {
    const bytes = samplePdf('disk');
    const blob = await store.put(ORG, bytes);
    const sha = sha256Hex(bytes);
    expect(blob).toEqual({ sha256: sha, size: bytes.length, storageKey: `${sha.slice(0, 2)}/${sha}` });
    const path = join(dir, 'files', ORG, sha.slice(0, 2), sha);
    expect(new Uint8Array(await readFile(path))).toEqual(bytes);
    expect((await lstat(path)).mode & 0o777).toBe(0o400);
    expect((await lstat(join(dir, 'files', ORG))).mode & 0o777).toBe(0o700);
    expect((await lstat(join(dir, 'files', ORG, sha.slice(0, 2)))).mode & 0o777).toBe(0o700);
    expect(await store.exists(ORG, blob.storageKey)).toBe(true);
    expect(await store.read(ORG, blob.storageKey)).toEqual(bytes);
    // nothing but the blob is left behind: no temporary files
    expect((await walk(join(dir, 'files', ORG))).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('keeps organizations apart', async () => {
    const blob = await store.put(ORG, samplePng(1));
    expect(await store.exists(OTHER_ORG, blob.storageKey)).toBe(false);
    await expect(store.read(OTHER_ORG, blob.storageKey)).rejects.toMatchObject({ code: 'blob_missing' });
  });

  it('is idempotent: the same bytes again change nothing, and an existing file is never rewritten', async () => {
    const bytes = samplePdf('twice');
    const first = await store.put(ORG, bytes);
    const path = join(dir, 'files', ORG, first.storageKey);
    const before = await lstat(path);
    expect(await store.put(ORG, bytes)).toEqual(first);
    const after = await lstat(path);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // concurrent uploads of the same bytes: all succeed, one file
    const results = await Promise.all(Array.from({ length: 8 }, () => store.put(ORG, samplePdf('race'))));
    expect(new Set(results.map((result) => result.storageKey)).size).toBe(1);
    expect((await walk(join(dir, 'files', ORG))).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
  });

  it('never overwrites different bytes under a key: damage is reported, not repaired', async () => {
    const bytes = samplePdf('keep');
    const blob = await store.put(ORG, bytes);
    const path = join(dir, 'files', ORG, blob.storageKey);
    await chmod(path, 0o600);
    await writeFile(path, 'damaged on the medium');
    await expect(store.put(ORG, bytes)).rejects.toMatchObject({ code: 'blob_conflict' });
    expect(await readFile(path, 'utf8')).toBe('damaged on the medium');
    await expect(store.read(ORG, blob.storageKey)).rejects.toMatchObject({ code: 'blob_corrupt' });
  });

  it('reports a missing file', async () => {
    await expect(store.read(ORG, storageKeyFor('a'.repeat(64)))).rejects.toMatchObject({ code: 'blob_missing' });
    expect(await store.exists(ORG, storageKeyFor('a'.repeat(64)))).toBe(false);
  });

  it('builds paths from validated pieces only: no traversal through key or organization', async () => {
    const outside = join(dir, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'secret'), 'secret');
    const hostile = ['../outside/secret', '../../outside', 'ab/../../../outside/secret', `ab/${'a'.repeat(64)}/../x`, '/etc/passwd', 'ab\\' + 'a'.repeat(64), `ab/${'a'.repeat(64)}\u0000`];
    for (const key of hostile) {
      await expect(store.read(ORG, key), key).rejects.toMatchObject({ code: 'invalid_storage_key' });
      await expect(store.exists(ORG, key), key).rejects.toMatchObject({ code: 'invalid_storage_key' });
    }
    for (const organization of ['..', '../outside', `${ORG}/..`, '', '/']) {
      await expect(store.put(organization, samplePdf()), organization).rejects.toMatchObject({ code: 'invalid_storage_key' });
      await expect(store.read(organization, storageKeyFor('a'.repeat(64))), organization).rejects.toMatchObject({ code: 'invalid_storage_key' });
    }
    expect(await readdir(outside)).toEqual(['secret']);
  });

  it('does not follow a symbolic link planted where a blob should be', async () => {
    const bytes = samplePdf('link');
    const sha = sha256Hex(bytes);
    const directory = join(dir, 'files', ORG, sha.slice(0, 2));
    await mkdir(directory, { recursive: true });
    await writeFile(join(dir, 'target'), 'other content');
    await symlink(join(dir, 'target'), join(directory, sha));
    await expect(store.put(ORG, bytes)).rejects.toMatchObject({ code: 'blob_conflict' });
    await expect(store.read(ORG, storageKeyFor(sha))).rejects.toMatchObject({ code: 'blob_corrupt' });
    await expect(store.openRead(ORG, storageKeyFor(sha))).rejects.toMatchObject({ code: 'blob_corrupt' });
    expect(await readFile(join(dir, 'target'), 'utf8')).toBe('other content');
  });

  it('streams large blobs in verified chunks via openRead and rejects corruption', async () => {
    const base = samplePdf('stream');
    const bytes = new Uint8Array(150 * 1024);
    bytes.set(base);
    bytes.fill(0x20, base.length);
    const blob = await store.put(ORG, bytes);
    const opened = await store.openRead(ORG, blob.storageKey, 64);
    expect(opened.sha256).toBe(blob.sha256);
    expect(opened.size).toBe(bytes.length);
    expect(opened.head).toEqual(bytes.subarray(0, 64));
    const chunks: Uint8Array[] = [];
    for await (const chunk of opened.openStream()) chunks.push(chunk);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  });

  it('refuses a root that is relative, a link, or open to group and others', async () => {
    expect(() => new DiskFileStore({ root: 'relative/path' })).toThrow(/absolute/);
    const open = join(dir, 'open');
    await mkdir(open, { mode: 0o755 });
    await chmod(open, 0o755);
    await expect(new DiskFileStore({ root: open }).ensureRoot()).rejects.toThrow(/chmod 700/);
    await symlink(join(dir, 'files'), join(dir, 'link'));
    await expect(new DiskFileStore({ root: join(dir, 'link') }).ensureRoot()).rejects.toThrow(/not a directory/);
    // a fresh root is created owner-only, with parents
    const fresh = new DiskFileStore({ root: join(dir, 'a', 'b', 'c') });
    await fresh.ensureRoot();
    expect((await lstat(join(dir, 'a', 'b', 'c'))).mode & 0o777).toBe(0o700);
  });
});
