/**
 * The command line of the sevdesk import without a database: the reconciliation totals file (amounts of the account,
 * so only to a git-ignored place, never to the console or the report).
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURE_SECRETS, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImportCli } from './import-sevdesk.js';
import { mayWriteSecrets } from './totals-guard.js';

describe('the totals file of the import', () => {
  let work: string;
  let exportDir: string;
  let repo: string;

  const cli = async (extra: string[]) => {
    let out = '';
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', '--dry-run', ...extra], {
      env: {},
      out: (text) => (out += text),
      err: (text) => (err += text),
      today: () => '2026-11-26',
      now: () => new Date('2026-11-26T10:00:00Z'),
    });
    return { code, out, err };
  };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-totals-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
    repo = join(work, 'repo');
    await mkdir(join(repo, 'secret'), { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    await writeFile(join(repo, '.gitignore'), 'secret/\n');
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  it('writes CSV and JSON with owner-only mode, and prints only that and how many years and rows', async () => {
    const target = join(work, 'outside', 'totals.csv'); // not in any git repository
    const result = await cli(['--totals', target, '--report', join(work, 'report.json')]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toMatch(/^Totals written \(CSV and JSON\): 3 years, \d+ rows\.$/m);
    for (const file of [target, `${target}.json`]) expect((await stat(file)).mode & 0o777, file).toBe(0o600);
    const csv = await readFile(target);
    expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const json = JSON.parse(await readFile(`${target}.json`, 'utf8'));
    expect(json.years).toHaveLength(3);
    expect(csv.toString('utf8')).toContain('2024;0,00;310,67;0,00;57,43;5');
    // the totals do not carry personal data of the documents
    for (const personal of ['ATU99887766', 'AT611904300234573201', 'RN-5001', 'Xyzzy Lieferant']) expect(csv.toString('utf8')).not.toContain(personal);
  });

  it('keeps every amount of the totals off the console and out of the report', async () => {
    const target = join(work, 'outside2', 'totals.csv');
    const reportFile = join(work, 'report2.json');
    const result = await cli(['--totals', target, '--report', reportFile]);
    const totals = JSON.parse(await readFile(`${target}.json`, 'utf8'));
    const amounts = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value === 'string' && /^-?\d+\.\d{2}$/.test(value)) amounts.add(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(totals);
    expect(amounts.size).toBeGreaterThan(10);
    const visible = result.out + result.err + (await readFile(reportFile, 'utf8'));
    for (const value of amounts) {
      expect(visible, value).not.toContain(value);
      expect(visible, value).not.toContain(value.replace('.', ','));
    }
    for (const secret of FIXTURE_SECRETS) expect(visible, secret).not.toContain(secret);
    // while the files do hold them
    const csv = await readFile(target, 'utf8');
    for (const value of ['310.67', '57.43']) expect(JSON.stringify(totals)).toContain(value);
    expect(csv).toContain('310,67');
  });

  it('refuses a path that git would commit, ignores one that git ignores, allows one outside any repository', async () => {
    expect(mayWriteSecrets(join(repo, 'secret', 'totals.csv'))).toBe(true);
    expect(mayWriteSecrets(join(repo, 'secret', 'not', 'yet', 'there', 'totals.csv'))).toBe(true);
    expect(mayWriteSecrets(join(repo, 'totals.csv'))).toBe(false);
    expect(mayWriteSecrets(join(repo, 'new-folder', 'totals.csv'))).toBe(false);
    // a file that is tracked is not ignored, whatever the rules say
    await writeFile(join(repo, 'secret', 'tracked.csv'), 'x');
    git('add', '-f', 'secret/tracked.csv');
    expect(mayWriteSecrets(join(repo, 'secret', 'tracked.csv'))).toBe(false);
    expect(mayWriteSecrets(join(work, 'elsewhere', 'totals.csv'))).toBe(true);
  });

  it('through the command line: exit code 2 and the rule, nothing written, nothing read', async () => {
    const refused = await cli(['--totals', join(repo, 'totals.csv')]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('git-ignored');
    expect(refused.out).toBe('');
    await expect(stat(join(repo, 'totals.csv'))).rejects.toThrow();
    // the second file of the pair counts too: .json of an ignored name that is not ignored is not the case here, so a tracked one
    await writeFile(join(repo, 'secret', 'pair.csv.json'), '{}');
    git('add', '-f', 'secret/pair.csv.json');
    expect((await cli(['--totals', join(repo, 'secret', 'pair.csv')])).code).toBe(2);
    expect(await cli(['--totals', join(repo, 'secret', 'ok.csv')])).toMatchObject({ code: 0 });
    expect((await stat(join(repo, 'secret', 'ok.csv.json'))).mode & 0o777).toBe(0o600);
  });

  it('works without --dry-run in the argument check as well: the guard comes before anything else', async () => {
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', '--totals', join(repo, 'x.csv')], { env: {}, out: () => undefined, err: (text) => (err += text) });
    expect(code).toBe(2);
    expect(err).toContain('git-ignored');
  });
});
