/**
 * The invoice mapping for open years on the command line of the sevdesk import, without a database (ADR-0022, section 3,
 * part 1): the template (tax types and dates of the account: only to a git-ignored place, mode 0600, never overwritten, never on
 * the console or in the report), the strict reading of the filled-in file against the Austrian module, and the plan a dry run
 * prints. Nothing is applied.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BANK_IBAN, FIXTURE_SECRETS, openYearExport, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArguments, runImportCli, UsageError } from './import-sevdesk.js';

const SECRETS = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'Fixture Bank Alpha', 'RE-8001', 'RE-8004', 'AT:ea.revenue_services', 'AT:vat.standard', 'AT:vat.reduced_10', 'AT:vat.exempt.small_business'];

type Row = Record<string, any>;

describe('the invoice mapping on the command line', () => {
  let work: string;
  let open2026: string;
  let open2025: string;
  let repo: string;

  const cli = async (exportDir: string, until: string, closedThrough: string, extra: string[], options: { dryRun?: boolean } = {}) => {
    let out = '';
    let err = '';
    const args = ['--export-dir', exportDir, '--until', until, '--closed-through', closedThrough, ...(options.dryRun === false ? [] : ['--dry-run']), ...extra];
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' });
    return { code, out, err };
  };
  const run2026 = (extra: string[]) => cli(open2026, '2026-11-30', '2025', extra);
  const run2025 = (extra: string[]) => cli(open2025, '2026-01-01', '2024', extra);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  /** The template as the person gets it, decided with the codes of the Austrian module. */
  const fillIn = async (template: string, target: string, change: (rows: Row[]) => void = () => undefined): Promise<string> => {
    const file = JSON.parse(await readFile(template, 'utf8')) as { combinations: Row[] };
    for (const row of file.combinations) {
      row['category'] = 'AT:ea.revenue_services';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.exempt.small_business';
    }
    change(file.combinations);
    await writeFile(target, JSON.stringify(file));
    return target;
  };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'marie-invmap-'));
    open2026 = join(work, 'export-2026');
    open2025 = join(work, 'export-2025');
    await writeExport(
      open2026,
      openYearExport((b) => {
        b.contact({ id: 33 });
        // three rates, unpaid; one paid in full through the bank account; a cancellation and the invoice it cancels
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8002, date: '2026-03-02', status: '200', positions: [{ rate: 10, net: 10000 }] });
        b.invoice({ id: 8003, date: '2026-03-03', status: '200', positions: [{ rate: 0, net: 10000 }] });
        b.transaction(501, 201, '2026-04-10', { amount: 12000 });
        b.invoice({ id: 8004, date: '2026-03-04', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8004, transaction: 501, amount: 12000, date: '2026-04-10' });
        b.invoice({ id: 8005, date: '2026-03-05', status: '200', positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8006, date: '2026-03-06', status: '200', type: 'SR', origin: 8005, positions: [{ rate: 20, net: -10000 }] });
      }),
    );
    await writeExport(
      open2025,
      syntheticExport((b) => {
        b.contact({ id: 33 });
      }),
    );
    repo = join(work, 'repo');
    await mkdir(join(repo, 'secret'), { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    await writeFile(join(repo, '.gitignore'), 'secret/\n');
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  describe('--write-invoice-mapping', () => {
    it('writes the template with owner-only mode: one row per combination, the help block of the Austrian module, nothing decided; the console says only how many', async () => {
      const target = join(work, 'out', 'invoices.json'); // outside any git repository
      const report = join(work, 'report-template.json');
      const result = await run2026(['--write-invoice-mapping', target, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^Invoice mapping template written: 3 combinations to decide\.$/m);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      const file = JSON.parse(await readFile(target, 'utf8'));
      expect(file).toMatchObject({ version: 1, until: '2026-11-30', closedThrough: 2025 });
      expect(file.combinations).toEqual([
        { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 0, positions: 1, firstDate: '2026-03-03', lastDate: '2026-03-03', category: null, taxCodeKey: null },
        { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 10, positions: 1, firstDate: '2026-03-02', lastDate: '2026-03-02', category: null, taxCodeKey: null },
        { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 3, firstDate: '2026-03-01', lastDate: '2026-03-05', category: null, taxCodeKey: null },
      ]);
      expect(file.help.knowledge).toEqual({ from: '2026-01-01', until: '2026-12-31' });
      expect(file.help.openYears).toEqual([{ year: 2026, inside: true }]);
      // the codes the module lists for output tax (no input-only code), the income categories of its template (no expense category, no system account)
      const codes = file.help.taxCodes.map((code: Row) => code.key);
      expect(codes).toEqual(expect.arrayContaining(['AT:vat.standard', 'AT:vat.reduced_10', 'AT:vat.exempt.small_business', 'AT:vat.out_of_scope.eu_b2b_service']));
      expect(codes).not.toContain('AT:vat.input.none');
      expect(codes).not.toContain('AT:vat.input.non_deductible');
      expect(file.help.taxCodes.find((code: Row) => code.key === 'AT:vat.standard')).toMatchObject({ direction: 'both', ratePercent: 20, validFrom: '2026-01-01' });
      const categories = file.help.incomeCategories.map((category: Row) => category.key);
      expect(categories).toEqual(expect.arrayContaining(['AT:ea.revenue_services', 'AT:ea.revenue_other']));
      expect(categories).not.toContain('AT:ea.office_supplies');
      expect(categories.some((key: string) => key.startsWith('AT:sys.'))).toBe(false);
      const visible = result.out + result.err + (await readFile(report, 'utf8'));
      for (const secret of SECRETS) expect(visible, secret).not.toContain(secret);
    });

    it('does not overwrite a file that is there', async () => {
      const target = join(work, 'out2', 'invoices.json');
      await mkdir(join(work, 'out2'));
      await writeFile(target, 'the person is working on this');
      const result = await run2026(['--write-invoice-mapping', target]);
      expect(result.code).toBe(2);
      expect(result.err).toContain('not overwritten');
      expect(result.out).toBe('');
      expect(await readFile(target, 'utf8')).toBe('the person is working on this');
    });

    it('refuses a path that git would commit, and writes to one that git ignores', async () => {
      const refused = await run2026(['--write-invoice-mapping', join(repo, 'invoices.json')]);
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('git-ignored');
      expect(refused.out).toBe('');
      await expect(stat(join(repo, 'invoices.json'))).rejects.toThrow();
      await writeFile(join(repo, 'secret', 'tracked.json'), '{}');
      git('add', '-f', 'secret/tracked.json');
      expect((await run2026(['--write-invoice-mapping', join(repo, 'secret', 'tracked.json')])).code).toBe(2);
      expect(await run2026(['--write-invoice-mapping', join(repo, 'secret', 'ok.json')])).toMatchObject({ code: 0 });
      expect((await stat(join(repo, 'secret', 'ok.json'))).mode & 0o777).toBe(0o600);
    });

    it('needs --dry-run, and is not combined with --invoice-mapping', async () => {
      const target = join(work, 'never.json');
      const result = await cli(open2026, '2026-11-30', '2025', ['--write-invoice-mapping', target], { dryRun: false });
      expect(result.code).toBe(2);
      expect(result.err).toContain('--dry-run');
      await expect(stat(target)).rejects.toThrow();
      expect(() => parseArguments(['--export-dir', open2026, '--until', '2026-11-30', '--closed-through', '2025', '--dry-run', '--write-invoice-mapping', 'a', '--invoice-mapping', 'b'], {})).toThrow(UsageError);
    });
  });

  describe('--invoice-mapping, a 2026 open year', () => {
    let template: string;
    beforeAll(async () => {
      template = join(work, 'template-2026.json');
      expect((await run2026(['--write-invoice-mapping', template])).code).toBe(0);
    });

    it('plans the invoices a complete mapping leads to: the dry run says how many, by state, and that nothing is applied yet', async () => {
      const file = await fillIn(template, join(work, 'filled-2026.json'));
      const report = join(work, 'report-filled.json');
      const result = await run2026(['--invoice-mapping', file, '--report', report]);
      expect(result).toMatchObject({ code: 0, err: '' });
      // without a bank mapping the paid invoice cannot be planned
      expect(result.out).toContain('plan for open invoices (planned, nothing is written):');
      expect(result.out).toMatch(/^ {4}2026: 4 invoices planned \(3 unpaid, 0 partly paid, 0 paid, 1 cancelled; 0 advance invoices among them\), 1 contacts; not planned: /m);
      // the cancellation invoice 8006 is planned with the invoice it cancels, 8005: the pair is not left for later
      expect(result.out).not.toContain('open_invoice_cancellation [flagged]');
      expect(result.out).toContain('open_invoice_payment_unresolved [flagged] invoice: 1');
      expect(result.out).toContain('contacts of the planned invoices: 1; number formats recognised: 1');
      const json = JSON.parse(await readFile(report, 'utf8'));
      expect(json.planned.openInvoiceYearPlans).toEqual([
        { year: 2026, insideKnowledge: true, unpaid: 3, partlyPaid: 0, paid: 0, cancelled: 1, advance: 0, contacts: 1, notPlanned: { open_invoice_payment_unresolved: 1 } },
      ]);
      const visible = result.out + result.err + JSON.stringify(json);
      for (const secret of SECRETS) expect(visible, secret).not.toContain(secret);
    });

    it('plans the paid invoice too once the bank account is mapped, and writes the planned invoices into the totals', async () => {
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
      const result = await run2026(['--bank-mapping', bankFile, '--invoice-mapping', file, '--totals', totals]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^ {4}2026: 5 invoices planned \(3 unpaid, 0 partly paid, 1 paid, 1 cancelled; 0 advance invoices among them\), 1 contacts; not planned: /m);
      const csv = await readFile(totals, 'utf8');
      expect(csv).toContain('# open_invoices_planned_not_applied');
      expect(csv).toContain('AT:ea.revenue_services;AT:vat.standard');
      expect(csv).toContain('# invoice_number_formats');
      expect((await stat(totals)).mode & 0o777).toBe(0o600);
      expect(result.out).not.toContain('AT:ea.revenue_services');
    });

    it('is a file of its own: it works without an account mapping, and an account mapping file is not an invoice mapping', async () => {
      const accounts = join(work, 'accounts-template.json');
      expect((await run2026(['--write-account-mapping', accounts])).code).toBe(0);
      const result = await run2026(['--invoice-mapping', accounts]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('Refusing the invoice mapping');
      expect(result.err).toContain('invoice_mapping_unknown_field');
    });

    it('refuses a rate that is not the source rate', async () => {
      const file = await fillIn(template, join(work, 'wrong-rate.json'), (rows) => {
        for (const row of rows) if (row['ratePercent'] === 20) row['taxCodeKey'] = 'AT:vat.reduced_10';
      });
      const result = await run2026(['--invoice-mapping', file]);
      expect(result.code).toBe(1);
      expect(result.out).not.toContain('Import from');
      expect(result.err).toContain('Refusing the invoice mapping (invoice_mapping_tax_code_rate_mismatch: 1)');
      for (const secret of SECRETS) expect(result.out + result.err, secret).not.toContain(secret);
    });

    it('refuses a code that is only for input tax', async () => {
      const file = await fillIn(template, join(work, 'input-code.json'), (rows) => {
        (rows[0] as Row)['taxCodeKey'] = 'AT:vat.input.none';
      });
      const result = await run2026(['--invoice-mapping', file]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('invoice_mapping_tax_code_invalid: 1');
    });

    it('refuses an expense category and a category the template does not know', async () => {
      const expense = await fillIn(template, join(work, 'expense-category.json'), (rows) => {
        (rows[2] as Row)['category'] = 'AT:ea.office_supplies';
      });
      const result = await run2026(['--invoice-mapping', expense]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('invoice_mapping_category_unknown: 1');
      expect(result.err).not.toContain('office_supplies');
      const unknown = await fillIn(template, join(work, 'unknown-category.json'), (rows) => {
        (rows[2] as Row)['category'] = 'AT:ea.does_not_exist';
      });
      expect((await run2026(['--invoice-mapping', unknown])).err).toContain('invoice_mapping_category_unknown: 1');
    });

    it('refuses an undecided combination and a mapping for another run, with codes and counts only', async () => {
      expect((await run2026(['--invoice-mapping', template])).err).toContain('Refusing the invoice mapping (invoice_mapping_undecided: 3)');
      const file = await fillIn(template, join(work, 'ok.json'));
      const other = await cli(open2026, '2026-12-01', '2025', ['--invoice-mapping', file]);
      expect(other.code).toBe(1);
      expect(other.err).toContain('invoice_mapping_wrong_until: 1');
      const otherYear = await cli(open2026, '2026-11-30', '2024', ['--invoice-mapping', file]);
      expect(otherYear.err).toContain('invoice_mapping_wrong_closed_through: 1');
      const broken = join(work, 'broken.json');
      await writeFile(broken, 'not json');
      expect((await run2026(['--invoice-mapping', broken])).err).toContain('invoice_mapping_unreadable: 1');
    });

    it('takes both options as arguments', () => {
      const parsed = parseArguments(['--export-dir', open2026, '--until', '2026-11-30', '--closed-through', '2025', '--invoice-mapping', 'file.json'], {});
      expect(parsed).toMatchObject({ invoiceMapping: 'file.json', writeInvoiceMapping: undefined });
    });
  });

  describe('--invoice-mapping, a 2025 open year the Austrian module does not know', () => {
    it('plans nothing of it: the year is flagged once, the documents keep their reasons, the run is not refused', async () => {
      const template = join(work, 'template-2025.json');
      const written = await run2025(['--write-invoice-mapping', template]);
      expect(written).toMatchObject({ code: 0, err: '' });
      expect(written.out).toContain('Invoice mapping template written: 0 combinations to decide.');
      const file = JSON.parse(await readFile(template, 'utf8'));
      expect(file.help.openYears).toEqual([{ year: 2025, inside: false }]);
      const result = await run2025(['--invoice-mapping', template]);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toContain('open_year_outside_knowledge [flagged] year: 1');
      expect(result.out).toMatch(/^ {4}2025: 0 invoices planned \(0 unpaid, 0 partly paid, 0 paid, 0 cancelled; 0 advance invoices among them\), 0 contacts; not planned: open_year_outside_knowledge \d+$/m);
      expect(result.out).toContain('document_in_open_year [skipped] invoice:');
    });
  });
});
