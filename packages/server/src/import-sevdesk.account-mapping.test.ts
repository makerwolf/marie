/**
 * The account mapping for open years on the command line of the sevdesk import, without a database (ADR-0022, section 3,
 * part 1): the template (names of booking accounts: only to a git-ignored place, mode 0600, never overwritten, never on the
 * console or in the report), the strict reading of the filled-in file against the Austrian module, and the plan a dry run
 * prints. Nothing is applied.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BANK_IBAN, FIXTURE_SECRETS, openYearExport, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArguments, runImportCli, UsageError } from './import-sevdesk.js';

const SECRETS = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'Fixture Bank Alpha', 'AT:ea.office_supplies', 'AT:vat.standard', 'AT:vat.reduced_10'];

type Row = Record<string, any>;

describe('the account mapping on the command line', () => {
  let work: string;
  let open2026: string;
  let open2024: string;
  let repo: string;

  const cli = async (exportDir: string, until: string, closedThrough: string, extra: string[], options: { dryRun?: boolean } = {}) => {
    let out = '';
    let err = '';
    const args = ['--export-dir', exportDir, '--until', until, '--closed-through', closedThrough, ...(options.dryRun === false ? [] : ['--dry-run']), ...extra];
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' });
    return { code, out, err };
  };
  const run2026 = (extra: string[]) => cli(open2026, '2026-11-30', '2025', extra);
  const run2024 = (extra: string[]) => cli(open2024, '2025-01-01', '2023', extra);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  /** The template as the person gets it, decided with the codes of the Austrian module. */
  const fillIn = async (template: string, target: string, change: (rows: Row[]) => void = () => undefined): Promise<string> => {
    const file = JSON.parse(await readFile(template, 'utf8')) as { combinations: Row[] };
    for (const row of file.combinations) {
      const income = row['direction'] === 'income';
      row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
      row['taxCodeKey'] = income ? 'AT:vat.standard' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
    }
    change(file.combinations);
    await writeFile(target, JSON.stringify(file));
    return target;
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-accmap-'));
    open2026 = join(work, 'export-2026');
    open2024 = join(work, 'export-2024');
    await writeExport(open2026, openYearExport());
    await writeExport(open2024, syntheticExport());
    repo = join(work, 'repo');
    await mkdir(join(repo, 'secret'), { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    await writeFile(join(repo, '.gitignore'), 'secret/\n');
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  describe('--write-account-mapping', () => {
    it('writes the template with owner-only mode: one row per combination, the help block of the Austrian module, nothing decided; the console says only how many', async () => {
      const target = join(work, 'out', 'accounts.json'); // outside any git repository
      const report = join(work, 'report-template.json');
      const result = await run2026(['--write-account-mapping', target, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^Account mapping template written: 4 combinations to decide\.$/m);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      const file = JSON.parse(await readFile(target, 'utf8'));
      expect(file).toMatchObject({ version: 2, until: '2026-11-30', closedThrough: 2025 });
      expect(file.combinations).toEqual([
        { accountId: '101', accountNumber: '6000', accountName: 'Zzyzx Papier', taxType: 'custom', taxSetId: null, ratePercent: 0, positions: 1, firstDate: '2026-05-21', lastDate: '2026-05-21', target: 'receipt', category: null, taxCodeKey: null },
        { accountId: '101', accountNumber: '6000', accountName: 'Zzyzx Papier', taxType: 'custom', taxSetId: null, ratePercent: 20, positions: 6, firstDate: '2025-12-20', lastDate: '2026-07-20', target: 'receipt', category: null, taxCodeKey: null },
        { accountId: '103', accountNumber: '7000', accountName: 'Plugh Reisen', taxType: 'custom', taxSetId: '55', ratePercent: 10, positions: 1, firstDate: '2026-05-20', lastDate: '2026-05-20', target: 'receipt', category: null, taxCodeKey: null },
        // the revenue voucher: an income receipt, its own row after the expense rows
        { direction: 'income', accountId: '102', accountNumber: '4000', accountName: 'Quux Beratung', taxType: 'custom', taxSetId: null, ratePercent: 20, positions: 1, firstDate: '2026-06-25', lastDate: '2026-06-25', target: 'receipt', category: null, taxCodeKey: null },
      ].map((row) => ({ ...row, origin: 'person', reason: null, confirmed: true })));
      // the help block: the codes the module lists for input tax (no output-only code), the expense categories of its template (no income category, no system account)
      expect(file.help.knowledge).toEqual({ from: '2025-01-01', until: '2027-12-31' });
      expect(file.help.openYears).toEqual([{ year: 2026, inside: true }]);
      const codes = file.help.taxCodes.map((code: Row) => code.key);
      expect(codes).toEqual(expect.arrayContaining(['AT:vat.standard', 'AT:vat.reduced_10', 'AT:vat.input.none', 'AT:vat.input.non_deductible']));
      expect(codes).not.toContain('AT:vat.exempt.small_business');
      expect(file.help.taxCodes.find((code: Row) => code.key === 'AT:vat.standard')).toMatchObject({ direction: 'both', ratePercent: 20, validFrom: '2025-01-01' });
      const categories = file.help.expenseCategories.map((category: Row) => category.key);
      expect(categories).toContain('AT:ea.office_supplies');
      expect(categories).not.toContain('AT:ea.revenue_services');
      expect(categories.some((key: string) => key.startsWith('AT:sys.'))).toBe(false);
      // the names of the file are nowhere else
      const visible = result.out + result.err + (await readFile(report, 'utf8'));
      for (const secret of SECRETS) expect(visible, secret).not.toContain(secret);
    });

    it('does not overwrite a file that is there', async () => {
      const target = join(work, 'out2', 'accounts.json');
      await mkdir(join(work, 'out2'));
      await writeFile(target, 'the person is working on this');
      const result = await run2026(['--write-account-mapping', target]);
      expect(result.code).toBe(2);
      expect(result.err).toContain('not overwritten');
      expect(result.out).toBe('');
      expect(await readFile(target, 'utf8')).toBe('the person is working on this');
    });

    it('refuses a path that git would commit, and writes to one that git ignores', async () => {
      const refused = await run2026(['--write-account-mapping', join(repo, 'accounts.json')]);
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('git-ignored');
      expect(refused.out).toBe('');
      await expect(stat(join(repo, 'accounts.json'))).rejects.toThrow();
      await writeFile(join(repo, 'secret', 'tracked.json'), '{}');
      git('add', '-f', 'secret/tracked.json');
      expect((await run2026(['--write-account-mapping', join(repo, 'secret', 'tracked.json')])).code).toBe(2);
      expect(await run2026(['--write-account-mapping', join(repo, 'secret', 'ok.json')])).toMatchObject({ code: 0 });
      expect((await stat(join(repo, 'secret', 'ok.json'))).mode & 0o777).toBe(0o600);
    });

    it('needs --dry-run, and is not combined with --account-mapping', async () => {
      const target = join(work, 'never.json');
      const result = await cli(open2026, '2026-11-30', '2025', ['--write-account-mapping', target], { dryRun: false });
      expect(result.code).toBe(2);
      expect(result.err).toContain('--dry-run');
      await expect(stat(target)).rejects.toThrow();
      expect(() => parseArguments(['--export-dir', open2026, '--until', '2026-11-30', '--closed-through', '2025', '--dry-run', '--write-account-mapping', 'a', '--account-mapping', 'b'], {})).toThrow(UsageError);
    });
  });

  describe('--account-mapping, a 2026 open year', () => {
    let template: string;
    beforeAll(async () => {
      template = join(work, 'template-2026.json');
      expect((await run2026(['--write-account-mapping', template])).code).toBe(0);
    });

    it('plans the receipts a complete mapping leads to: the dry run says how many, unpaid and paid, and that nothing is applied yet', async () => {
      const file = await fillIn(template, join(work, 'filled-2026.json'));
      const report = join(work, 'report-filled.json');
      const result = await run2026(['--account-mapping', file, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      // without a bank mapping no paid voucher can be planned: the four unpaid ones come in
      expect(result.out).toContain('2026 open (not imported yet; the receipts are only planned)');
      expect(result.out).toContain('plan for open years (planned, nothing is written):');
      expect(result.out).toMatch(/^ {4}2026: 6 receipts planned \(6 unpaid, 0 paid\); not planned: /m);
      expect(result.out).toContain('open_receipt_payment_unresolved [flagged] voucher: 4');
      expect(result.out).toContain('open_receipt_part_payments [flagged] voucher: 2');
      expect(result.out).toContain('open_receipt_negative [flagged] voucher: 1');
      expect(result.out).toContain('open_receipt_payment_opposite [flagged] voucher: 1');
      expect(result.out).not.toContain('open_year_outside_knowledge [flagged] year');
      const json = JSON.parse(await readFile(report, 'utf8'));
      expect(json.planned.openYearPlans).toEqual([
        {
          year: 2026,
          insideKnowledge: true,
          unpaid: 6,
          paid: 0,
          notPlanned: { open_receipt_negative: 1, open_receipt_part_payments: 2, open_receipt_payment_opposite: 1, open_receipt_payment_unresolved: 4, open_receipt_zero_total: 1 },
        },
      ]);
      const visible = result.out + result.err + JSON.stringify(json);
      for (const secret of SECRETS) expect(visible, secret).not.toContain(secret);
    });

    it('plans the paid vouchers too once the bank account is mapped, and writes the planned receipts into the totals', async () => {
      const bankTemplate = join(work, 'bank-template.json');
      expect((await run2026(['--write-bank-mapping', bankTemplate])).code).toBe(0);
      const bank = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Row[] };
      for (const account of bank.checkAccounts) {
        account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
        if (account['id'] === '201') account['bankAccount'] = { name: 'Mapped Bank', iban: BANK_IBAN };
      }
      const bankFile = join(work, 'bank-filled.json');
      await writeFile(bankFile, JSON.stringify(bank));
      const file = await fillIn(template, join(work, 'filled-2026-bank.json'));
      const totals = join(work, 'totals-secret', 'totals.csv');
      const result = await run2026(['--bank-mapping', bankFile, '--account-mapping', file, '--totals', totals]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^ {4}2026: 8 receipts planned \(6 unpaid, 2 paid\); not planned: /m);
      const csv = await readFile(totals, 'utf8');
      expect(csv).toContain('# open_receipts_planned_not_applied');
      expect(csv).toContain('AT:ea.office_supplies;AT:vat.standard');
      expect((await stat(totals)).mode & 0o777).toBe(0o600);
      // the totals stay out of the console
      expect(result.out).not.toContain('AT:ea.office_supplies');
    });

    it('takes a row that is not an expense: the voucher is not planned (open_receipt_not_an_expense), and a file without the field "target" still passes', async () => {
      const file = await fillIn(template, join(work, 'not-expense.json'), (rows) => {
        Object.assign(rows[2] as Row, { target: 'not_an_expense', category: null, taxCodeKey: null });
      });
      const report = join(work, 'report-not-expense.json');
      const result = await run2026(['--account-mapping', file, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^ {4}2026: 5 receipts planned \(5 unpaid, 0 paid\); not planned: /m);
      expect(result.out).toContain('open_receipt_not_an_expense [flagged] voucher: 1');
      expect(JSON.parse(await readFile(report, 'utf8')).planned.openYearPlans[0].notPlanned).toMatchObject({ open_receipt_not_an_expense: 1 });
      // an older file: no "target" on any row
      const old = await fillIn(template, join(work, 'no-target.json'), (rows) => rows.forEach((row) => void delete row['target']));
      expect(await run2026(['--account-mapping', old])).toMatchObject({ code: 0, err: '' });
    });

    it('refuses a not-an-expense row that has a category, and an unknown target, with codes only', async () => {
      const conflict = await fillIn(template, join(work, 'conflict.json'), (rows) => void Object.assign(rows[2] as Row, { target: 'not_an_expense' }));
      const first = await run2026(['--account-mapping', conflict]);
      expect(first.code).toBe(1);
      expect(first.err).toContain('Refusing the account mapping (account_mapping_target_conflict: 1)');
      const unknown = await fillIn(template, join(work, 'unknown-target.json'), (rows) => void Object.assign(rows[2] as Row, { target: 'privat' }));
      const second = await run2026(['--account-mapping', unknown]);
      expect(second.code).toBe(1);
      expect(second.err).toContain('account_mapping_target_invalid: 1');
      expect(second.err).not.toContain('privat');
    });

    it('refuses a rate that is not the source rate', async () => {
      const file = await fillIn(template, join(work, 'wrong-rate.json'), (rows) => {
        for (const row of rows) if (row['ratePercent'] === 20) row['taxCodeKey'] = 'AT:vat.reduced_10';
      });
      const result = await run2026(['--account-mapping', file]);
      expect(result.code).toBe(1);
      expect(result.out).not.toContain('Import from');
      expect(result.err).toContain('Refusing the account mapping (account_mapping_tax_code_rate_mismatch: 2)');
      for (const secret of SECRETS) expect(result.out + result.err, secret).not.toContain(secret);
    });

    it('refuses a category the template does not know', async () => {
      const file = await fillIn(template, join(work, 'wrong-category.json'), (rows) => {
        (rows[2] as Row)['category'] = 'AT:ea.does_not_exist';
      });
      const result = await run2026(['--account-mapping', file]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('account_mapping_category_unknown: 1');
      expect(result.err).not.toContain('does_not_exist');
    });

    it('refuses a code that is not valid for input tax, an undecided combination and a mapping for another run, with codes and counts only', async () => {
      const output = await fillIn(template, join(work, 'output-code.json'), (rows) => {
        (rows[1] as Row)['taxCodeKey'] = 'AT:vat.exempt.small_business';
      });
      expect((await run2026(['--account-mapping', output])).err).toContain('account_mapping_tax_code_invalid: 1');
      expect((await run2026(['--account-mapping', template])).err).toContain('Refusing the account mapping (account_mapping_undecided: 4)');
      const file = await fillIn(template, join(work, 'ok.json'));
      const other = await cli(open2026, '2026-12-01', '2025', ['--account-mapping', file]);
      expect(other.code).toBe(1);
      expect(other.err).toContain('account_mapping_wrong_until: 1');
      const otherYear = await cli(open2026, '2026-11-30', '2024', ['--account-mapping', file]);
      expect(otherYear.err).toContain('account_mapping_wrong_closed_through: 1');
      const broken = join(work, 'broken.json');
      await writeFile(broken, 'not json');
      expect((await run2026(['--account-mapping', broken])).err).toContain('account_mapping_unreadable: 1');
    });

    it('takes both options as arguments', () => {
      const parsed = parseArguments(['--export-dir', open2026, '--until', '2026-11-30', '--closed-through', '2025', '--account-mapping', 'file.json'], {});
      expect(parsed).toMatchObject({ accountMapping: 'file.json', writeAccountMapping: undefined });
    });
  });

  describe('--account-mapping, a 2024 open year the Austrian module does not know', () => {
    it('plans nothing of it: the year is flagged, the documents keep their reasons, the run is not refused', async () => {
      const template = join(work, 'template-2024.json');
      const written = await run2024(['--write-account-mapping', template]);
      expect(written).toMatchObject({ code: 0, err: '' });
      expect(written.out).toContain('Account mapping template written: 0 combinations to decide.');
      const file = JSON.parse(await readFile(template, 'utf8'));
      expect(file.help.openYears).toEqual([{ year: 2024, inside: false }]);
      const result = await run2024(['--account-mapping', template]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toContain('open_year_outside_knowledge [flagged] year: 1');
      expect(result.out).toMatch(/^ {4}2024: 0 receipts planned \(0 unpaid, 0 paid\); not planned: open_year_outside_knowledge \d+$/m);
      expect(result.out).toContain('document_in_open_year [skipped] voucher:');
    });
  });
});
