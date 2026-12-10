/**
 * `--fill-account-mapping` on the command line of the sevdesk import, without a database: the usage rules, the refusal without a
 * terminal (the names of booking accounts are shown, so never into a log or a pipe), and a run with a scripted terminal against
 * the Austrian module. The dialogue itself is tested in `@marie/import-sevdesk`.
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArguments, runImportCli, UsageError } from './import-sevdesk.js';
import type { Terminal } from './import-fill-account-mapping.js';

const BASE = ['--export-dir', '/x', '--until', '2026-11-30', '--closed-through', '2025'];

describe('--fill-account-mapping', () => {
  let work: string;
  let exportDir: string;
  let file: string;

  const cli = async (extra: string[], terminal?: () => Terminal | null) => {
    let out = '';
    let err = '';
    const code = await runImportCli(['--export-dir', exportDir, '--until', '2026-11-30', '--closed-through', '2025', ...extra], {
      env: {},
      out: (text) => (out += text),
      err: (text) => (err += text),
      today: () => '2026-11-29',
      ...(terminal === undefined ? {} : { terminal }),
    });
    return { code, out, err };
  };
  /** A terminal that answers from a script and keeps what was shown to the person. */
  const scripted = (answers: string[]): { terminal: () => Terminal; shown: string[] } => {
    const shown: string[] = [];
    return {
      shown,
      terminal: () => ({ ask: async () => answers.shift() ?? null, print: (line) => void shown.push(line), close: () => undefined }),
    };
  };
  const writeTemplate = async (): Promise<void> => {
    await rm(file, { force: true });
    expect(await cli(['--dry-run', '--write-account-mapping', file])).toMatchObject({ code: 0 });
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-fill-'));
    exportDir = join(work, 'export');
    // the expense vouchers only: the tests count the rows; the revenue voucher has its own test at the end
    await writeExport(exportDir, openYearExport(undefined, { revenue: false }));
    await mkdir(join(work, 'out'), { recursive: true });
    file = join(work, 'out', 'accounts.json');
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  it('is a valued option that needs --dry-run and cannot be combined with the template or the reading of the mapping', () => {
    expect(parseArguments([...BASE, '--dry-run', '--fill-account-mapping', 'f.json'], {}).fillAccountMapping).toBe('f.json');
    expect(() => parseArguments([...BASE, '--fill-account-mapping', 'f.json'], {})).toThrow(UsageError);
    expect(() => parseArguments([...BASE, '--dry-run', '--fill-account-mapping', 'f.json', '--write-account-mapping', 'g.json'], {})).toThrow(/cannot be combined/);
    expect(() => parseArguments([...BASE, '--dry-run', '--fill-account-mapping', 'f.json', '--account-mapping', 'g.json'], {})).toThrow(/cannot be combined/);
    expect(() => parseArguments([...BASE, '--dry-run', '--fill-account-mapping'], {})).toThrow(/needs a value/);
  });

  it('refuses with exit code 2 unless stdin and stdout are a terminal, and shows nothing of the file', async () => {
    await writeTemplate();
    const before = await readFile(file, 'utf8');
    for (const result of [await cli(['--dry-run', '--fill-account-mapping', file]), await cli(['--dry-run', '--fill-account-mapping', file], () => null)]) {
      expect(result.code).toBe(2);
      expect(result.err).toMatch(/must both be a terminal/);
      expect(result.out + result.err).not.toContain('Zzyzx');
    }
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('refuses a file that does not exist, with exit code 2', async () => {
    const result = await cli(['--dry-run', '--fill-account-mapping', join(work, 'out', 'missing.json')], scripted([]).terminal);
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/does not exist/);
  });

  it('refuses a template made for another --until, with the code and the count', async () => {
    await writeTemplate();
    const content = JSON.parse(await readFile(file, 'utf8'));
    content.until = '2026-12-31';
    await writeFile(file, JSON.stringify(content));
    const result = await cli(['--dry-run', '--fill-account-mapping', file], scripted(['1']).terminal);
    expect(result.code).toBe(1);
    expect(result.err).toContain('account_mapping_wrong_until: 1');
  });

  it('fills in a template through the terminal: counts only on the console, the names only in the terminal, mode 0600, and the file passes --account-mapping', async () => {
    await writeTemplate();
    const { terminal, shown } = scripted(['AT:ea.office_supplies', 'AT:vat.input.none', '', 'AT:vat.standard', 'AT:ea.office_supplies', 'AT:vat.reduced_10']);
    const result = await cli(['--dry-run', '--fill-account-mapping', file], terminal);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out.trim().split('\n')).toEqual([expect.stringMatching(/^Manifest: ok/), 'Account mapping: 3 of 3 decided, 0 undecided; the file passes the check.']);
    expect(shown.join('\n')).toContain('Zzyzx Papier');
    expect(result.out).not.toContain('Zzyzx');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // the file is the template with the answers in it
    const filled = JSON.parse(await readFile(file, 'utf8'));
    expect(filled.help.taxCodes.length).toBeGreaterThan(0);
    expect(filled.combinations.map((row: Record<string, unknown>) => [row['category'], row['taxCodeKey']])).toEqual([
      ['AT:ea.office_supplies', 'AT:vat.input.none'],
      ['AT:ea.office_supplies', 'AT:vat.standard'],
      ['AT:ea.office_supplies', 'AT:vat.reduced_10'],
    ]);
    const check = await cli(['--dry-run', '--account-mapping', file]);
    expect(check).toMatchObject({ code: 0, err: '' });
  });

  it('takes the command n: the row is written as not an expense, the console says only counts, and the file passes --account-mapping', async () => {
    await writeTemplate();
    // row 1: n; row 2: the category and tax code of the account (Enter takes "not an expense" for the same account, so name them); row 3: n
    const { terminal, shown } = scripted(['n', 'AT:ea.office_supplies', 'AT:vat.standard', 'n']);
    const result = await cli(['--dry-run', '--fill-account-mapping', file], terminal);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out.trim().split('\n').pop()).toBe('Account mapping: 3 of 3 decided, 0 undecided; the file passes the check.');
    expect(shown.join('\n')).toContain('Saved: not an expense (no receipt is made).');
    expect(result.out).not.toContain('Zzyzx');
    const filled = JSON.parse(await readFile(file, 'utf8'));
    expect(filled.combinations.map((row: Record<string, unknown>) => [row['target'], row['category'], row['taxCodeKey']])).toEqual([
      ['not_an_expense', null, null],
      ['receipt', 'AT:ea.office_supplies', 'AT:vat.standard'],
      ['not_an_expense', null, null],
    ]);
    expect(await cli(['--dry-run', '--account-mapping', file])).toMatchObject({ code: 0, err: '' });
  });

  it('exits with 3 when rows are left, and keeps what was decided', async () => {
    await writeTemplate();
    const { terminal } = scripted(['AT:ea.office_supplies', 'AT:vat.input.none', 'q']);
    const result = await cli(['--dry-run', '--fill-account-mapping', file], terminal);
    expect(result.code).toBe(3);
    expect(result.out.trim().split('\n').pop()).toMatch(/^Account mapping: 1 of 3 decided, 2 undecided; the file does not pass the check yet \(account_mapping_undecided: 2\)\.$/);
    expect(JSON.parse(await readFile(file, 'utf8')).combinations[0]).toMatchObject({ category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.input.none' });
  });

  it('asks for the row of a revenue voucher with the income categories, refuses an expense answer there, and writes the direction into the row', async () => {
    const withRevenue = join(work, 'export-revenue');
    await writeExport(withRevenue, openYearExport());
    const revenueFile = join(work, 'out', 'accounts-revenue.json');
    const run = async (extra: string[], terminal?: () => Terminal | null) => {
      let out = '';
      let err = '';
      const code = await runImportCli(['--export-dir', withRevenue, '--until', '2026-11-30', '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29', ...(terminal === undefined ? {} : { terminal }) });
      return { code, out, err };
    };
    expect(await run(['--write-account-mapping', revenueFile])).toMatchObject({ code: 0 });
    // the fourth row is the income row: an expense category is not offered there (asked again), an income category is taken
    const { terminal, shown } = scripted(['AT:ea.office_supplies', 'AT:vat.input.none', 'AT:ea.office_supplies', 'AT:vat.standard', 'AT:ea.office_supplies', 'AT:vat.reduced_10', 'AT:ea.office_supplies', 'AT:ea.revenue_services', 'AT:vat.standard']);
    const result = await run(['--fill-account-mapping', revenueFile], terminal);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out.trim().split('\n').pop()).toBe('Account mapping: 4 of 4 decided, 0 undecided; the file passes the check.');
    expect(shown.join('\n')).toMatch(/revenue voucher/);
    const filled = JSON.parse(await readFile(revenueFile, 'utf8'));
    expect(filled.combinations[3]).toMatchObject({ direction: 'income', category: 'AT:ea.revenue_services', taxCodeKey: 'AT:vat.standard' });
    expect(await run(['--account-mapping', revenueFile])).toMatchObject({ code: 0, err: '' });
  });

  it('takes the answer r on the row of a revenue voucher: the refund of an expense, with an expense category and an input tax code', async () => {
    const withRevenue = join(work, 'export-refund');
    await writeExport(withRevenue, openYearExport());
    const revenueFile = join(work, 'out', 'accounts-refund.json');
    const run = async (extra: string[], terminal?: () => Terminal | null) => {
      let out = '';
      let err = '';
      const code = await runImportCli(['--export-dir', withRevenue, '--until', '2026-11-30', '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29', ...(terminal === undefined ? {} : { terminal }) });
      return { code, out, err };
    };
    expect(await run(['--write-account-mapping', revenueFile])).toMatchObject({ code: 0 });
    const { terminal, shown } = scripted(['AT:ea.office_supplies', 'AT:vat.input.none', 'AT:ea.office_supplies', 'AT:vat.standard', 'AT:ea.office_supplies', 'AT:vat.reduced_10', 'r', 'AT:ea.office_supplies', 'AT:vat.standard']);
    const result = await run(['--fill-account-mapping', revenueFile], terminal);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out.trim().split('\n').pop()).toBe('Account mapping: 4 of 4 decided, 0 undecided; the file passes the check.');
    expect(shown.join('\n')).toMatch(/Saved: refund of an expense/);
    const filled = JSON.parse(await readFile(revenueFile, 'utf8'));
    expect(filled.combinations[3]).toMatchObject({ direction: 'income', target: 'expense_refund', category: 'AT:ea.office_supplies', taxCodeKey: 'AT:vat.standard' });
    // an expense row does not take the answer r (it is no choice there)
    expect(await run(['--account-mapping', revenueFile])).toMatchObject({ code: 0, err: '' });
  });
});
