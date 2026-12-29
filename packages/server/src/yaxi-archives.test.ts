import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { YaxiArchives } from './yaxi-archives.js';

const ORG = '0b0e8f5e-1111-4222-8333-444455556666';
const OTHER = '0b0e8f5e-9999-4222-8333-444455556666';
const NOW = Date.UTC(2026, 11, 28, 9, 30, 0);
let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), 'marie-yaxi-'))));
afterEach(async () => rm(root, { recursive: true, force: true }));

function setup(directory = join(root, 'diagnostics'), deadlineMs = 1000) {
  const lines: string[] = [];
  return { directory, lines, archives: new YaxiArchives({ directory, log: (line) => void lines.push(line), now: () => NOW, retryAfterMs: 1, deadlineMs }) };
}

describe('the diagnostic archives of failed YAXI calls (ADR-0032)', () => {
  it('writes the archive unchanged beside its ticket id, for the owner of the server only, and names the file in the log', async () => {
    const { archives, directory, lines } = setup();
    await archives.keep('t-1', ORG, async () => 'sealed-text');
    const name = `yaxi-20261228T093000Z-${ORG}-t-1.txt`;
    expect(await readFile(join(directory, name), 'utf8')).toBe('Trace for ticket t-1:\nsealed-text\n');
    expect((await stat(join(directory, name))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(lines).toEqual([`[bank-yaxi] ticket t-1: diagnostic archive kept as ${name}`]);
  });

  it('tries a second time, then logs the kind of the error and never its message', async () => {
    const { archives, directory, lines } = setup();
    let calls = 0;
    await archives.keep('t-1', ORG, async () => {
      calls += 1;
      if (calls === 1) throw new Error('not yet');
      return 'sealed';
    });
    expect(calls).toBe(2);
    expect(await readdir(directory)).toHaveLength(1);
    await archives.keep('t-2', ORG, async () => Promise.reject(new TypeError('secret AT611904300234573201')));
    expect(lines.at(-1)).toBe('[bank-yaxi] ticket t-2: no diagnostic archive, TypeError');
  });

  it('gives up on an empty answer, one that never comes, and a folder that cannot be written', async () => {
    const empty = setup();
    await empty.archives.keep('t-1', ORG, async () => ' ');
    expect(empty.lines).toEqual(['[bank-yaxi] ticket t-1: no diagnostic archive, ArchiveUnusable']);
    const slow = setup(undefined, 5);
    await slow.archives.keep('t-1', ORG, () => new Promise(() => undefined));
    expect(slow.lines).toEqual(['[bank-yaxi] ticket t-1: no diagnostic archive, ArchiveTimeout']);
    await writeFile(join(root, 'a-file'), '');
    const blocked = setup(join(root, 'a-file'));
    await blocked.archives.keep('t-1', ORG, async () => 'sealed');
    expect(blocked.lines[0]).toMatch(/no diagnostic archive, \w+ E\w+$/u);
  });

  it('fetches at most three at once', async () => {
    const { archives, directory } = setup();
    let calls = 0;
    const fetch = async (): Promise<string> => `sealed ${++calls}`;
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => archives.keep(id, ORG, fetch)));
    expect(calls).toBe(3);
    expect(await readdir(directory)).toHaveLength(3);
  });

  it('lists and reads the archives of one organization only, and nothing that is not an archive', async () => {
    const { archives, directory } = setup();
    expect(await archives.list(ORG)).toEqual([]); // no folder yet
    await archives.keep('t-1', ORG, async () => 'mine');
    await archives.keep('t-2', OTHER, async () => 'theirs');
    // the first version wrote no organization, also where the ticket id looks like one
    await writeFile(join(directory, `yaxi-20261227T093000Z-${ORG}.txt`), 'unknown');
    await writeFile(join(directory, 'notes.txt'), 'private');
    const mine = `yaxi-20261228T093000Z-${ORG}-t-1.txt`;
    expect(await archives.list(ORG)).toEqual([{ name: mine, keptAt: '2026-12-28T09:30:00.000Z', sizeBytes: 'Trace for ticket t-1:\nmine\n'.length }]);
    expect((await archives.read(ORG, mine))?.toString()).toBe('Trace for ticket t-1:\nmine\n');
    for (const name of [mine.replace(ORG, OTHER).replace('t-1', 't-2'), `yaxi-20261227T093000Z-${ORG}.txt`, 'notes.txt', `../${mine}`, mine.replace('t-1', 't-9')]) expect(await archives.read(ORG, name)).toBeUndefined();
  });

  it('counts the 20 for each organization, so that none pushes out the archives of another', async () => {
    const { archives, directory } = setup(root);
    await writeFile(join(root, `yaxi-20261201T093000Z-${OTHER}-x.txt`), '');
    for (let day = 2; day <= 24; day += 1) await writeFile(join(root, `yaxi-202612${String(day).padStart(2, '0')}T093000Z-${ORG}-x.txt`), '');
    await archives.prune();
    expect(await archives.list(ORG)).toHaveLength(20);
    expect(await archives.list(OTHER)).toHaveLength(1);
    expect(await readdir(directory)).toHaveLength(21);
  });

  it('keeps the newest 20 of the last 30 days and touches no other file', async () => {
    const { archives, directory, lines } = setup(root);
    await writeFile(join(root, 'yaxi-20261127T093000Z-old.txt'), '');
    await writeFile(join(root, 'notes.txt'), '');
    for (let day = 1; day <= 22; day += 1) await writeFile(join(root, `yaxi-202612${String(day).padStart(2, '0')}T093000Z-x.txt`), '');
    await archives.prune();
    const left = (await readdir(directory)).sort();
    expect(left).toHaveLength(21);
    expect(left[0]).toBe('notes.txt');
    expect(left[1]).toBe('yaxi-20261203T093000Z-x.txt');
    await setup(join(root, 'missing')).archives.prune();
    expect(lines).toEqual([]);
  });
});
