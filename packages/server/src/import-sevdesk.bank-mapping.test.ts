/**
 * The bank mapping on the command line of the sevdesk import, without a database (ADR-0022, section 5): the template
 * (names and IBANs of the account: only to a git-ignored place, mode 0600, never overwritten, never on the console or in
 * the report), the strict reading of the filled-in file, and what the dry run says about it.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BANK_IBAN, FIXTURE_SECRETS, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArguments, runImportCli, USAGE, UsageError } from './import-sevdesk.js';

const SECRETS = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'Mapping Secret Name'];

describe('the bank mapping on the command line', () => {
  let work: string;
  let exportDir: string;
  let repo: string;

  const cli = async (extra: string[], options: { dryRun?: boolean } = {}) => {
    let out = '';
    let err = '';
    const args = ['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', ...(options.dryRun === false ? [] : ['--dry-run']), ...extra];
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-26' });
    return { code, out, err };
  };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  /** The template as the person gets it, filled in: the bank account (201) is mapped, the cash desk (202) is not. */
  const fillIn = async (template: string, target: string, change: (accounts: Array<Record<string, any>>) => void = () => undefined): Promise<string> => {
    const file = JSON.parse(await readFile(template, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
    for (const account of file.checkAccounts) {
      account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
      if (account['id'] === '201') account['bankAccount'] = { name: 'Mapping Secret Name', iban: BANK_IBAN };
    }
    change(file.checkAccounts);
    await writeFile(target, JSON.stringify(file));
    return target;
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-bankmap-'));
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

  describe('--write-bank-mapping', () => {
    it('writes the template with owner-only mode, prints only how many check accounts there are, and holds the names in the file only', async () => {
      const target = join(work, 'out', 'mapping.json'); // outside any git repository
      const report = join(work, 'report-template.json');
      const result = await cli(['--write-bank-mapping', target, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^Bank mapping template written: 2 check accounts to decide\.$/m);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      const file = JSON.parse(await readFile(target, 'utf8'));
      expect(file.checkAccounts).toHaveLength(2);
      expect(file.checkAccounts[0]).toMatchObject({ id: '201', name: 'Fixture Bank Alpha', iban: BANK_IBAN, target: null, seamDate: '2025-09-10', bankAccount: { name: 'Fixture Bank Alpha', iban: BANK_IBAN } });
      // the names and IBANs of the file are nowhere else
      const visible = result.out + result.err + (await readFile(report, 'utf8'));
      for (const secret of SECRETS) expect(visible, secret).not.toContain(secret);
      // the dry run says the mapping is missing, as a flagged reason
      expect(result.out).toContain('bank_mapping_missing [flagged] resource: 1');
    });

    it('does not overwrite a file that is there', async () => {
      const target = join(work, 'out2', 'mapping.json');
      await mkdir(join(work, 'out2'));
      await writeFile(target, 'the person is working on this');
      const result = await cli(['--write-bank-mapping', target]);
      expect(result.code).toBe(2);
      expect(result.err).toContain('not overwritten');
      expect(result.out).toBe('');
      expect(await readFile(target, 'utf8')).toBe('the person is working on this');
    });

    it('refuses a path that git would commit, and writes to one that git ignores', async () => {
      const refused = await cli(['--write-bank-mapping', join(repo, 'mapping.json')]);
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('git-ignored');
      expect(refused.out).toBe('');
      await expect(stat(join(repo, 'mapping.json'))).rejects.toThrow();
      // a tracked file is not ignored, whatever the rules say
      await writeFile(join(repo, 'secret', 'tracked.json'), '{}');
      git('add', '-f', 'secret/tracked.json');
      expect((await cli(['--write-bank-mapping', join(repo, 'secret', 'tracked.json')])).code).toBe(2);
      expect(await cli(['--write-bank-mapping', join(repo, 'secret', 'ok.json')])).toMatchObject({ code: 0 });
      expect((await stat(join(repo, 'secret', 'ok.json'))).mode & 0o777).toBe(0o600);
    });

    it('needs --dry-run, and is not combined with --bank-mapping', async () => {
      const target = join(work, 'never.json');
      const result = await cli(['--write-bank-mapping', target], { dryRun: false });
      expect(result.code).toBe(2);
      expect(result.err).toContain('--dry-run');
      await expect(stat(target)).rejects.toThrow();
      expect(() => parseArguments(['--export-dir', exportDir, '--until', '2026-01-01', '--closed-through', '2025', '--dry-run', '--write-bank-mapping', 'a', '--bank-mapping', 'b'], {})).toThrow(UsageError);
    });
  });

  describe('--bank-mapping', () => {
    let template: string;
    beforeAll(async () => {
      template = join(work, 'template.json');
      expect((await cli(['--write-bank-mapping', template])).code).toBe(0);
    });

    it('applies a filled-in mapping to the plan: the dry run shows the bank account and the entries on it, without a missing-mapping flag', async () => {
      const file = await fillIn(template, join(work, 'filled.json'));
      const report = join(work, 'report-filled.json');
      const result = await cli(['--bank-mapping', file, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toContain('accounts: 4 booking, 1 check, 3 technical');
      expect(result.out).toContain('bank accounts: 1 (12 entries move their ledger accounts)');
      expect(result.out).not.toContain('bank_mapping_missing');
      const parsed = JSON.parse(await readFile(report, 'utf8'));
      expect(parsed.planned.bank).toEqual({ accounts: 1, entries: 12 });
      expect(parsed.problems.some((problem: { reason: string }) => problem.reason === 'bank_mapping_missing')).toBe(false);
      for (const secret of SECRETS) {
        expect(result.out + (await readFile(report, 'utf8')), secret).not.toContain(secret);
      }
    });

    it('takes the target "cash" for a check account: no bank account is made for it, its entries are counted as moving the cash account; name, IBAN and seam date are not needed', async () => {
      const file = await fillIn(template, join(work, 'cash.json'), (accounts) => Object.assign(accounts[1] as object, { target: 'cash', bankAccount: null, seamDate: null }));
      const report = join(work, 'report-cash.json');
      const result = await cli(['--bank-mapping', file, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toContain('accounts: 4 booking, 0 check, 3 technical');
      expect(result.out).toContain('bank accounts: 1 (12 entries move their ledger accounts)');
      expect(result.out).toContain('cash box: 1 check accounts (1 entries move the cash account)');
      expect(JSON.parse(await readFile(report, 'utf8')).planned.bank).toEqual({ accounts: 1, entries: 12, cash: { accounts: 1, entries: 1 } });
      // both check accounts may be the cash box
      const both = await fillIn(template, join(work, 'cash-both.json'), (accounts) => accounts.forEach((account) => Object.assign(account, { target: 'cash' })));
      const twice = await cli(['--bank-mapping', both]);
      expect(twice).toMatchObject({ code: 0, err: '' });
      expect(twice.out).toContain('cash box: 2 check accounts');
      for (const secret of SECRETS) expect(result.out + twice.out, secret).not.toContain(secret);
    });

    it('says in the help that "cash" is a target', () => {
      expect(USAGE).toContain('"bank_account", "cash", "none"');
      expect(USAGE).toContain('not_an_expense');
    });

    it('says "bank_mapping_missing" in the report of a run without it, and nothing about bank accounts', async () => {
      const report = join(work, 'report-none.json');
      const result = await cli(['--report', report]);
      expect(result.code).toBe(0);
      expect(result.out).toContain('accounts: 4 booking, 2 check, 3 technical');
      expect(result.out).not.toContain('bank accounts:');
      const parsed = JSON.parse(await readFile(report, 'utf8'));
      expect(parsed.problems).toContainEqual({ reason: 'bank_mapping_missing', kind: 'resource', count: 1, disposition: 'flagged' });
      expect(parsed.planned.bank).toBeUndefined();
    });

    const refusals: Array<[string, string, (accounts: Array<Record<string, any>>) => void]> = [
      ['an undecided check account', 'bank_mapping_undecided: 1', (accounts) => Object.assign(accounts[1] as object, { target: null })],
      ['an unknown id', 'bank_mapping_unknown_account: 1', (accounts) => accounts.push({ ...accounts[0], id: '999' })],
      ['a missing seam', 'bank_mapping_seam_missing: 1', (accounts) => Object.assign(accounts[0] as object, { seamDate: null })],
      ['a seam that is not before --until', 'bank_mapping_seam_not_before_until: 1', (accounts) => Object.assign(accounts[0] as object, { seamDate: '2026-01-01' })],
      [
        'a seam later than the last transaction',
        'bank_mapping_seam_after_last_transaction: 1',
        (accounts) => Object.assign(accounts[1] as object, { target: 'bank_account', bankAccount: { name: 'Mapping Secret Name', iban: null }, seamDate: '2025-12-01' }),
      ],
    ];
    it.each(refusals)('refuses %s with exit code 1, codes and counts only, and imports nothing', async (_name, expected, change) => {
      const file = await fillIn(template, join(work, 'bad.json'), change);
      const result = await cli(['--bank-mapping', file]);
      expect(result.code).toBe(1);
      expect(result.err).toContain(expected);
      expect(result.out).not.toContain('Import from');
      for (const secret of SECRETS) expect(result.out + result.err, secret).not.toContain(secret);
    });

    it('refuses a file that cannot be read, without saying why or what is in it', async () => {
      await writeFile(join(work, 'broken.json'), '{ "Mapping Secret Name": ');
      const broken = await cli(['--bank-mapping', join(work, 'broken.json')]);
      expect(broken.code).toBe(1);
      expect(broken.err).toContain('bank_mapping_unreadable: 1');
      expect(broken.err + broken.out).not.toContain('Mapping Secret Name');
      expect((await cli(['--bank-mapping', join(work, 'not-there.json')])).code).toBe(1);
      await writeFile(join(work, 'shape.json'), JSON.stringify({ version: 1, until: '2026-01-01', checkAccounts: 'Mapping Secret Name' }));
      const shape = await cli(['--bank-mapping', join(work, 'shape.json')]);
      expect(shape.code).toBe(1);
      expect(shape.err).toContain('bank_mapping_unreadable: 1');
      expect(shape.err).not.toContain('Mapping Secret Name');
    });

    it('is refused for a template made for another cut-over date', async () => {
      const file = await fillIn(template, join(work, 'other-date.json'));
      const result = await runImportCli(['--export-dir', exportDir, '--until', '2026-06-01', '--closed-through', '2025', '--dry-run', '--bank-mapping', file], { env: {}, out: () => undefined, err: () => undefined, today: () => '2026-11-26' });
      expect(result).toBe(1);
    });
  });
});
