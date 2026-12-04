import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MANIFEST_FILE_NAME, formatManifestProblems, parseManifest, verifyManifest } from './manifest.js';
import { syntheticExport, writeExport, writeManifestFor } from './testing.js';

type Json = Record<string, unknown>;
const firstFile = (manifest: Json): Json => (manifest['files'] as Json[])[0] as Json;

describe('verifying the manifest of an export', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'marie-manifest-'));
    await writeExport(directory, syntheticExport());
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const rewriteManifest = async (change: (manifest: Json) => void): Promise<void> => {
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE_NAME), 'utf8')) as Json;
    change(manifest);
    await writeFile(join(directory, MANIFEST_FILE_NAME), JSON.stringify(manifest));
  };

  it('accepts an unchanged export and returns the hash of the manifest file', async () => {
    const result = await verifyManifest(directory);
    const bytes = await readFile(join(directory, MANIFEST_FILE_NAME));
    expect(result).toEqual({
      status: 'ok',
      manifestSha256: createHash('sha256').update(bytes).digest('hex'),
      fileCount: (JSON.parse(bytes.toString()) as { files: unknown[] }).files.length,
    });
    expect(result.status === 'ok' && result.fileCount).toBeGreaterThan(8);
  });

  it('says missing when there is no manifest', async () => {
    await rm(join(directory, MANIFEST_FILE_NAME));
    expect(await verifyManifest(directory)).toEqual({ status: 'missing' });
  });

  it('finds one changed byte, in a resource file and in a voucher file of the same size', async () => {
    const path = join(directory, 'vouchers.json');
    await writeFile(path, `${await readFile(path, 'utf8')} `);
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { file_changed: 1 } });
    await writeManifestFor(directory);
    expect((await verifyManifest(directory)).status).toBe('ok');
    const file = join(directory, 'files', 'voucher-5001.pdf');
    const bytes = await readFile(file);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 1;
    await writeFile(file, bytes);
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { file_changed: 1 } });
  });

  it('finds a missing file and extra files, also below files/', async () => {
    await rm(join(directory, 'invoices.json'));
    await writeFile(join(directory, 'extra.json'), '{}');
    await writeFile(join(directory, 'files', 'voucher-9.pdf'), 'x');
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { file_missing: 1, file_unlisted: 2 } });
  });

  it('ignores the .DS_Store of the macOS file manager, also below files/', async () => {
    await writeFile(join(directory, '.DS_Store'), 'x');
    await writeFile(join(directory, 'files', '.DS_Store'), 'x');
    expect((await verifyManifest(directory)).status).toBe('ok');
  });

  it('counts a symbolic link as an unlisted file', async () => {
    await symlink(join(directory, 'vouchers.json'), join(directory, 'link.json'));
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { file_unlisted: 1 } });
  });

  it('refuses manifest.json when it is a symbolic link', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'marie-manifest-outside-'));
    try {
      const outsideManifest = join(outsideDir, MANIFEST_FILE_NAME);
      const manifestPath = join(directory, MANIFEST_FILE_NAME);
      await writeFile(outsideManifest, await readFile(manifestPath));
      await rm(manifestPath);
      await symlink(outsideManifest, manifestPath);
      expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { manifest_unreadable: 1 } });

      // A dangling symlink at manifest.json must also fail as unreadable rather than missing.
      await rm(outsideManifest);
      expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { manifest_unreadable: 1 } });
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('refuses a manifest that is not valid JSON', async () => {
    await writeFile(join(directory, MANIFEST_FILE_NAME), '{ not json');
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { manifest_unreadable: 1 } });
  });

  it.each([
    ['a path with ..', (m: Json) => (firstFile(m)['path'] = '../outside.json')],
    ['an absolute path', (m: Json) => (firstFile(m)['path'] = '/etc/passwd')],
    ['a path with .. in the middle', (m: Json) => (firstFile(m)['path'] = 'files/../vouchers.json')],
    ['a backslash path', (m: Json) => (firstFile(m)['path'] = 'files\\x.pdf')],
    ['an unknown key', (m: Json) => (m['extra'] = 1)],
    ['another version', (m: Json) => (m['manifestVersion'] = 2)],
    ['a bad hash', (m: Json) => (firstFile(m)['sha256'] = 'ABC')],
    ['a request path with a query string', (m: Json) => (firstFile(m)['requestPath'] = '/Invoice?token=x')],
    ['a request path with a host', (m: Json) => (firstFile(m)['requestPath'] = 'https://my.sevdesk.de/api/v1/Invoice')],
    ['files out of order', (m: Json) => (m['files'] as unknown[]).reverse()],
    ['a repeated path', (m: Json) => (m['files'] as unknown[]).push(firstFile(m))],
    ['the manifest listing itself', (m: Json) => (firstFile(m)['path'] = MANIFEST_FILE_NAME)],
  ])('treats %s as an unreadable manifest', async (_label, change) => {
    await rewriteManifest(change);
    expect(await verifyManifest(directory)).toEqual({ status: 'mismatch', problems: { manifest_unreadable: 1 } });
  });

  it('reports codes and counts only', async () => {
    await rm(join(directory, 'invoices.json'));
    const result = await verifyManifest(directory);
    const text = `${JSON.stringify(result)} ${result.status === 'mismatch' ? formatManifestProblems(result.problems) : ''}`;
    for (const needle of ['invoices', 'voucher', '.json', '.pdf', 'Zzyzx']) expect(text).not.toContain(needle);
    expect(formatManifestProblems({ file_missing: 1, file_unlisted: 2 })).toBe('file_missing=1, file_unlisted=2');
  });
});

describe('the manifest the export script writes', () => {
  const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/sevdesk-export.mjs');
  const loadScript = async (): Promise<{ buildManifest(input: unknown): unknown; serializeManifest(manifest: unknown): string }> =>
    import(/* @vite-ignore */ pathToFileURL(scriptPath).href);

  it('has the format the verifier reads (and importing the script starts no export)', async () => {
    const script = await loadScript();
    const manifest = script.buildManifest({
      scriptVersion: '7',
      createdAt: '2026-11-29T10:00:00.000Z',
      files: [
        { path: 'summary.json', size: 2, sha256: 'b'.repeat(64), fetchedAt: '2026-11-29T10:00:02.000Z', requestPath: null },
        { path: 'files/voucher-1.pdf', size: 5, sha256: 'a'.repeat(64), fetchedAt: '2026-11-29T10:00:01.000Z', requestPath: '/api/v1/Document/9/download' },
        { path: 'invoices.json', size: 7, sha256: 'c'.repeat(64), fetchedAt: '2026-11-29T10:00:01.500Z', requestPath: '/api/v1/Invoice' },
      ],
    });
    expect(manifest).toEqual({
      manifestVersion: 1,
      sourceSystem: 'sevdesk',
      scriptVersion: '7',
      createdAt: '2026-11-29T10:00:00.000Z',
      files: [
        { path: 'files/voucher-1.pdf', size: 5, sha256: 'a'.repeat(64), fetchedAt: '2026-11-29T10:00:01.000Z', requestPath: '/api/v1/Document/9/download' },
        { path: 'invoices.json', size: 7, sha256: 'c'.repeat(64), fetchedAt: '2026-11-29T10:00:01.500Z', requestPath: '/api/v1/Invoice' },
        { path: 'summary.json', size: 2, sha256: 'b'.repeat(64), fetchedAt: '2026-11-29T10:00:02.000Z', requestPath: null },
      ],
    });
    const text = script.serializeManifest(manifest);
    expect(text.endsWith('\n')).toBe(true);
    expect(parseManifest(text)).toEqual(manifest);
  });

  it('seals a directory so that the verifier accepts it', async () => {
    const script = await loadScript();
    const directory = await mkdtemp(join(tmpdir(), 'marie-manifest-script-'));
    try {
      await mkdir(join(directory, 'files'));
      const entries = [];
      for (const [path, content] of [
        ['vouchers.json', '{"total":0,"objects":[]}'],
        ['files/voucher-1.pdf', '%PDF-1.4 x'],
      ] as const) {
        await writeFile(join(directory, path), content);
        entries.push({ path, size: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'), fetchedAt: '2026-11-29T10:00:00.000Z', requestPath: '/api/v1/Voucher' });
      }
      const manifest = script.buildManifest({ files: entries, scriptVersion: '1', createdAt: '2026-11-29T10:00:00.000Z' });
      await writeFile(join(directory, MANIFEST_FILE_NAME), script.serializeManifest(manifest));
      expect(await verifyManifest(directory)).toMatchObject({ status: 'ok', fileCount: 2 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
