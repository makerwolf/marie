import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dirs, hostFolderFromArguments, readHostFolder, writeHostFolder } from '../backup-files.js';
import type { SignedInContext } from './auth-service.js';
import { StorageService, directoryBytes } from './storage-service.js';

const NOW = new Date('2026-12-30T03:00:00.000Z');
const as = (userId: string): SignedInContext => ({ userId }) as SignedInContext;

describe('the storage view', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'marie-storage-'));
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it('adds up the files of a folder with its folders, without following a link', async () => {
    await mkdir(join(root, 'a', 'b'), { recursive: true });
    await writeFile(join(root, 'one'), '12345');
    await writeFile(join(root, 'a', 'b', 'two'), '1234567');
    await symlink('/usr', join(root, 'link'));
    expect(await directoryBytes(root)).toBe(12);
    await expect(directoryBytes(join(root, 'missing'))).rejects.toThrow();
  });

  it('measures the parts, leaves out what is missing and passes on what the host reported; for the owner only', async () => {
    const backups = join(root, 'backups');
    const files = join(root, 'files');
    await mkdir(files);
    await writeFile(join(files, 'receipt'), '123');
    const report = hostFolderFromArguments(['2', '2000', '1798599600', '1798000000', '1000', '400', 'yes'], 30, NOW);
    expect(report).toEqual({
      measuredAt: NOW.toISOString(),
      archives: 2,
      bytes: 2000,
      newestAt: new Date(1_798_599_600_000).toISOString(),
      oldestAt: new Date(1_798_000_000_000).toISOString(),
      disk: { totalBytes: 1_024_000, freeBytes: 409_600 },
      sameDisk: true,
      keepDays: 30,
    });
    await writeHostFolder(backups, report!);
    const service = new StorageService({
      store: { owner: async () => 'owner' },
      databaseBytes: async () => {
        throw new Error('down');
      },
      clock: () => NOW,
      filesDirectory: files,
      backupDirectory: backups,
      importDirectory: join(root, 'missing'),
    });
    const view = await service.view(as('owner'));
    expect(view).toMatchObject({ measuredAt: NOW.toISOString(), parts: { files: 3, database: null, imports: null, diagnostics: null }, nightly: report });
    expect(view.parts.backups).toBeGreaterThan(0);
    expect(view.disk?.totalBytes).toBeGreaterThan(0);
    await expect(service.view(as('somebody'))).rejects.toMatchObject({ status: 403 });
  });

  it('takes no report that is not one', async () => {
    expect(hostFolderFromArguments(['0', '0', '0', '0', '0', '0', 'unknown'], 0, NOW)).toMatchObject({ newestAt: null, oldestAt: null, disk: null, sameDisk: null });
    for (const bad of [[], ['1', '2', '3'], ['x', '0', '0', '0', '0', '0', 'yes'], ['0', '0', '0', '0', '0', '0', 'maybe'], ['-1', '0', '0', '0', '0', '0', 'no']]) {
      expect(hostFolderFromArguments(bad, 30, NOW)).toBeUndefined();
    }
    expect(await readHostFolder(root)).toBeUndefined();
    for (const bad of ['{', '[]', '{"archives":-1}', '{"measuredAt":"x","archives":1,"bytes":1,"keepDays":1}']) {
      await writeFile(dirs(root).host, bad);
      expect(await readHostFolder(root), bad).toBeUndefined();
    }
  });
});
