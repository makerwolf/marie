import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { YaxiArchives } from './yaxi-archives.js';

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
    await archives.keep('t-1', async () => 'sealed-text');
    const name = 'yaxi-20261228T093000Z-t-1.txt';
    expect(await readFile(join(directory, name), 'utf8')).toBe('Trace for ticket t-1:\nsealed-text\n');
    expect((await stat(join(directory, name))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(lines).toEqual([`[bank-yaxi] ticket t-1: diagnostic archive kept as ${name}`]);
  });

  it('tries a second time, then logs the kind of the error and never its message', async () => {
    const { archives, directory, lines } = setup();
    let calls = 0;
    await archives.keep('t-1', async () => {
      calls += 1;
      if (calls === 1) throw new Error('not yet');
      return 'sealed';
    });
    expect(calls).toBe(2);
    expect(await readdir(directory)).toHaveLength(1);
    await archives.keep('t-2', async () => Promise.reject(new TypeError('secret AT611904300234573201')));
    expect(lines.at(-1)).toBe('[bank-yaxi] ticket t-2: no diagnostic archive, TypeError');
  });

  it('gives up on an empty answer, one that never comes, and a folder that cannot be written', async () => {
    const empty = setup();
    await empty.archives.keep('t-1', async () => ' ');
    expect(empty.lines).toEqual(['[bank-yaxi] ticket t-1: no diagnostic archive, ArchiveUnusable']);
    const slow = setup(undefined, 5);
    await slow.archives.keep('t-1', () => new Promise(() => undefined));
    expect(slow.lines).toEqual(['[bank-yaxi] ticket t-1: no diagnostic archive, ArchiveTimeout']);
    await writeFile(join(root, 'a-file'), '');
    const blocked = setup(join(root, 'a-file'));
    await blocked.archives.keep('t-1', async () => 'sealed');
    expect(blocked.lines[0]).toMatch(/no diagnostic archive, \w+ E\w+$/u);
  });

  it('fetches at most three at once', async () => {
    const { archives, directory } = setup();
    let calls = 0;
    const fetch = async (): Promise<string> => `sealed ${++calls}`;
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => archives.keep(id, fetch)));
    expect(calls).toBe(3);
    expect(await readdir(directory)).toHaveLength(3);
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
