/**
 * The VAT return of a period from the posted ledger, against the real Austrian
 * module on PostgreSQL: figures per form line, the journal lines behind them,
 * the estimate, reversals, tax point versus entry date, and the file.
 * See docs/spikes/0014-uva-report-notes.md.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'audit:read', 'filings:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

const root = join(import.meta.dirname, '..', '..', '..');
const XSD = join(root, '.tools', 'finanzonline', 'BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd');
const XMLLINT = '/usr/bin/xmllint';
const canValidate = existsSync(XSD) && existsSync(XMLLINT);
const scratch = mkdtempSync(join(tmpdir(), 'marie-vat-return-'));

type Org = { id: string; user: string };
const std = 'AT:vat.standard';
const RC = 'AT:vat.reverse_charge.foreign_service';

describe.skipIf(!databaseTestsEnabled)('VAT return on PostgreSQL with the Austrian module', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'standard' | 'small' | 'broken' | 'empty' | 'exempt', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-11-26T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;
  const install = (org: Org, schemeKey: string) =>
    run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(schemeKey, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(schemeKey) });

  /** Records and posts a booking; returns the posted entry. */
  async function book(org: Org, kind: 'expense' | 'income', template: string, taxCodeKey: string, net: number, tax: number, paymentDate: string, supplyDate?: string) {
    const booked = await run(org, kind === 'expense' ? 'booking.record_expense' : 'booking.record_income', {
      paymentDate,
      ...(supplyDate !== undefined && { supplyDate }),
      paymentAccount: 'bank',
      description: `${kind} ${template} ${taxCodeKey}`,
      lines: [{ accountId: await accountId(org, template), taxCodeKey, net, tax }],
    });
    return run(org, 'journal.post', { id: booked['entry'].id });
  }

  const compute = (org: Org, period: unknown) => run(org, 'vat_return.compute', { period });
  const month = (m: number) => ({ kind: 'month', year: 2026, month: m });
  const amounts = (result: Record<string, any>) => Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((l) => [l.lineKey, l.amount]));
  const summary = (result: Record<string, any>) => Object.fromEntries((result['summary'] as Array<{ key: string; amount: number }>).map((s) => [s.key, s.amount]));
  const contributions = (result: Record<string, any>, lineKey: string) => (result['lines'] as Array<{ lineKey: string; contributions: any[] }>).find((l) => l.lineKey === lineKey)?.contributions ?? [];

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['standard', 'small', 'broken', 'empty', 'exempt'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('standard scheme, monthly filing', () => {
    const org = () => orgs.standard;
    let officeEntry: string;

    it('books July 2026 and June 2026 supplies', async () => {
      const o = org();
      await install(o, 'AT:standard');
      await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await book(o, 'income', 'AT:ea.revenue_services', std, 1000_00, 200_00, '2026-07-03');
      await book(o, 'income', 'AT:ea.revenue_services', 'AT:vat.reduced_4_9', 100_00, 4_90, '2026-07-03', '2026-07-01');
      officeEntry = (await book(o, 'expense', 'AT:ea.office_supplies', std, 300_00, 60_00, '2026-07-08'))['id'];
      await book(o, 'expense', 'AT:ea.software_subscriptions', RC, 100_00, 0, '2026-07-20', '2026-07-15');
      await book(o, 'expense', 'AT:ea.vehicle_costs', 'AT:vat.input.non_deductible', 50_00, 10_00, '2026-07-09');
      await book(o, 'income', 'AT:ea.revenue_services', 'AT:vat.out_of_scope.eu_b2b_service', 500_00, 0, '2026-07-11');
      // Supplied in June, paid in July: the tax is owed at the end of June.
      await book(o, 'expense', 'AT:ea.software_subscriptions', RC, 200_00, 0, '2026-07-05', '2026-06-10');
    });

    it('computes every line of July 2026 with the journal lines behind it, and the estimate', async () => {
      const result = await compute(org(), month(7));
      expect(result).toMatchObject({ formKey: 'AT:U30', formVersion: '2026', period: { from: '2026-07-01', to: '2026-07-31' } });
      expect(amounts(result)).toEqual({ '000': 1100_00, '022': 1000_00, '124': 100_00, '057': 20_00, '060': 60_00, '066': 20_00 });
      expect(result['problems']).toEqual([]);
      expect(result['warnings']).toEqual([]);
      // 200 + 4.90 + 20 owed, 60 + 20 deducted; line 095 is only an estimate.
      expect(summary(result)).toEqual({ output_tax: 224_90, input_tax: 80_00, payable: 144_90 });
      expect(result['summary'].find((s: { key: string }) => s.key === 'payable')).toMatchObject({ estimate: true, lineKey: '095' });
      expect(result['lines'].find((l: { lineKey: string }) => l.lineKey === '022').label).toContain('20%');

      // Drill-down: each figure names the journal lines; ids match the database.
      const lineRows = await rows(
        `SELECT l.id, e.sequence_no, l.tax_code, l.tax_base_amount::int AS base, l.tax_amount::int AS tax
           FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.organization_id = $1 AND l.tax_code IS NOT NULL ORDER BY e.sequence_no`,
        [org().id],
      );
      const idOf = (code: string, base: number) => lineRows.find((r) => r.tax_code === code && r.base === base)?.id;
      expect(contributions(result, '022')).toEqual([expect.objectContaining({ journalLineId: idOf(std, 1000_00), taxCode: std, side: 'output', amountType: 'base', amount: 1000_00, taxPointDate: '2026-07-03' })]);
      expect(contributions(result, '000').map((c) => c.amount)).toEqual([1000_00, 100_00]);
      expect(contributions(result, '060')).toEqual([expect.objectContaining({ journalLineId: idOf(std, 300_00), side: 'input', amountType: 'tax', amount: 60_00, sequenceNo: 3 })]);
      expect(contributions(result, '057')).toEqual([expect.objectContaining({ journalLineId: idOf(RC, 100_00), side: 'output', amount: 20_00, taxPointDate: '2026-07-31' })]);
      expect(contributions(result, '066')).toHaveLength(1);
      // The non-deductible expense and the EU service feature nowhere.
      const everywhere = (result['lines'] as Array<{ contributions: Array<{ taxCode: string }> }>).flatMap((l) => l.contributions.map((c) => c.taxCode));
      expect(everywhere).not.toContain('AT:vat.input.non_deductible');
      expect(everywhere).not.toContain('AT:vat.out_of_scope.eu_b2b_service');
    });

    it('puts the reverse-charge purchase supplied in June into June, which has figures but no file', async () => {
      const june = await compute(org(), month(6));
      expect(amounts(june)).toEqual({ '000': 0, '057': 40_00, '066': 40_00 });
      expect(june['problems']).toEqual([]);
      expect(summary(june)).toMatchObject({ payable: 0 });
      expect(contributions(june, '057')[0]).toMatchObject({ taxPointDate: '2026-06-30', entryDate: '2026-07-05' });
      expect(await refused(org(), 'vat_return.export', { period: month(6), taxNumber: '123456789' })).toMatchObject({ reason: 'domain_error', code: 'period_not_supported' });
    });

    it('computes the quarter with a warning that the profile files monthly, and refuses periods outside the module\'s knowledge', async () => {
      const quarter = await compute(org(), { kind: 'quarter', year: 2026, quarter: 3 });
      expect(amounts(quarter)).toEqual(amounts(await compute(org(), month(7))));
      expect(quarter['warnings']).toEqual([expect.objectContaining({ code: 'period_kind_differs_from_profile' })]);
      expect(await refused(org(), 'vat_return.compute', { period: { kind: 'month', year: 2028, month: 1 } })).toMatchObject({ reason: 'domain_error', code: 'outside_knowledge' });
    });

    it('exports July 2026 as a file that is valid against the BMF XSD', async () => {
      const file = await run(org(), 'vat_return.export', { period: month(7), taxNumber: '123456789' });
      expect(file).toMatchObject({ fileName: 'U30-2026-07.xml', mediaType: 'application/xml' });
      expect(file['content']).toContain('<KZ022 type="kz">1000.00</KZ022>');
      expect(file['content']).toContain('<KZ057 type="kz">20.00</KZ057>');
      expect(file['content']).toContain('<KZ066 type="kz">20.00</KZ066>');
      expect(file['content']).not.toContain('KZ095');
      if (canValidate) {
        const path = join(scratch, 'standard-2026-07.xml');
        writeFileSync(path, file['content'], 'latin1');
        const lint = spawnSync(XMLLINT, ['--schema', XSD, '--noout', path], { encoding: 'utf8' });
        expect(`${lint.stdout}${lint.stderr}`).toContain('validates');
        expect(lint.status).toBe(0);
      } else {
        console.warn('[vat-return] xmllint or the BMF XSD is missing: XSD validation skipped.');
      }
      expect(await refused(org(), 'vat_return.export', { period: month(7), taxNumber: '000000001' })).toMatchObject({ reason: 'domain_error', code: 'invalid_parameters' });
      // The current month is not over: the BMF rule on the period refuses it.
      expect(await refused(org(), 'vat_return.export', { period: { kind: 'quarter', year: 2026, quarter: 4 }, taxNumber: '123456789' })).toMatchObject({ reason: 'domain_error', code: 'checks_failed' });
    });

    it('changes the figures when an entry is reversed, even if the reversal is dated later: the tax point decides', async () => {
      await run(org(), 'journal.reverse', { id: officeEntry, entryDate: '2026-08-03' });
      const july = await compute(org(), month(7));
      expect(amounts(july)).toEqual({ '000': 1100_00, '022': 1000_00, '124': 100_00, '057': 20_00, '060': 0, '066': 20_00 });
      expect(summary(july)).toEqual({ output_tax: 224_90, input_tax: 20_00, payable: 204_90 });
      // Line 060 nets to zero: it shows as 0 and both journal lines stay visible; the export leaves it out.
      expect(july['lines'].find((l: { lineKey: string }) => l.lineKey === '060')).toMatchObject({ amount: 0 });
      expect(contributions(july, '060').map((c) => c.amount)).toEqual([60_00, -60_00]);
      expect(amounts(await compute(org(), month(8)))).toEqual({ '000': 0 });
    });
  });

  describe('small-business scheme', () => {
    it('reports exempt turnover in 000 and 016 and a reverse-charge purchase as 057 without 066', async () => {
      const o = orgs.small;
      await install(o, 'AT:small_business');
      await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:small_business', vatBasis: 'cash', vatFilingFrequency: 'quarterly' });
      await book(o, 'income', 'AT:ea.revenue_services', 'AT:vat.exempt.small_business', 500_00, 0, '2026-07-06');
      await book(o, 'expense', 'AT:ea.software_subscriptions', RC, 100_00, 0, '2026-07-20', '2026-07-15');
      await book(o, 'expense', 'AT:ea.office_supplies', std, 100_00, 20_00, '2026-07-21');

      const result = await compute(o, { kind: 'quarter', year: 2026, quarter: 3 });
      expect(amounts(result)).toEqual({ '000': 500_00, '016': 500_00, '057': 20_00 });
      expect(result['problems']).toEqual([]);
      expect(result['warnings']).toEqual([]);
      expect(summary(result)).toEqual({ output_tax: 20_00, input_tax: 0, payable: 20_00 });

      const file = await run(o, 'vat_return.export', { period: { kind: 'quarter', year: 2026, quarter: 3 }, taxNumber: '123456789' });
      expect(file['fileName']).toBe('U30-2026-Q3.xml');
      expect(file['content']).toContain('<KZ057 type="kz">20.00</KZ057>');
      expect(file['content']).not.toContain('KZ066');
      if (canValidate) {
        const path = join(scratch, 'small-2026-Q3.xml');
        writeFileSync(path, file['content'], 'latin1');
        expect(spawnSync(XMLLINT, ['--schema', XSD, '--noout', path], { encoding: 'utf8' }).status).toBe(0);
      }
    });
  });

  describe('exempt supplies of § 6 Abs 1 UStG (ADR-0046)', () => {
    const lineOf: Record<string, string> = {
      'AT:vat.exempt.export': '011',
      'AT:vat.exempt.export_processing': '012',
      'AT:vat.exempt.international': '015',
      'AT:vat.exempt.real_estate_supply': '019',
      'AT:vat.exempt.no_deduction_counted': '020',
      'AT:vat.exempt.no_deduction_not_counted': '020',
    };

    it('posts no tax and reports the base in 000 and in the line of the code', async () => {
      const o = orgs.exempt;
      await install(o, 'AT:standard');
      await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      let net = 100_00;
      for (const code of Object.keys(lineOf)) {
        // the two codes of line 020 go to September, see the next test
        const paymentDate = lineOf[code] === '020' ? '2026-09-05' : '2026-08-05';
        const entry = await book(o, 'income', 'AT:ea.revenue_services', code, net, 0, paymentDate);
        const taxLines = await rows(`SELECT 1 FROM journal_line WHERE entry_id = $1 AND tax_code IS NOT NULL AND tax_amount <> 0`, [entry['id']]);
        expect(taxLines, code).toEqual([]);
        // a tax amount on an exempt code is refused
        await refused(o, 'booking.record_income', { paymentDate: '2026-08-06', paymentAccount: 'bank', description: 'tax on exempt', lines: [{ accountId: await accountId(o, 'AT:ea.revenue_services'), taxCodeKey: code, net, tax: 20 }] });
        net += 100_00;
      }
      const result = await compute(o, month(8));
      expect(amounts(result)).toEqual({ '000': 1000_00, '011': 100_00, '012': 200_00, '015': 300_00, '019': 400_00 });
      expect(result['problems']).toEqual([]);
      expect(result['warnings']).toEqual([]);
      expect(summary(result)).toEqual({ output_tax: 0, input_tax: 0, payable: 0 });
    });

    it('line 020 is filled, and compute names the missing § 6 Abs 1 number (VST) as a problem', async () => {
      const result = await compute(orgs.exempt, month(9));
      expect(amounts(result)).toEqual({ '000': 1100_00, '020': 1100_00 });
      expect(result['problems']).toMatchObject([{ rule: 'KZ020 nur zusammen mit VST', severity: 'error' }]);
      expect(result['parameterDeclarations']).toMatchObject([{ key: 'exemptSection', neededWhenLine: '020', needed: true }]);
      expect(summary(result)).toEqual({ output_tax: 0, input_tax: 0, payable: 0 });
      expect(await refused(orgs.exempt, 'vat_return.prepare', { period: month(9) })).toMatchObject({ code: 'has_problems' });
      expect(await refused(orgs.exempt, 'vat_return.export', { period: month(9), taxNumber: '123456789' })).toMatchObject({ code: 'has_problems' });
      // The August period has no line 020: the parameter is declared and not needed.
      expect((await compute(orgs.exempt, month(8)))['parameterDeclarations']).toMatchObject([{ key: 'exemptSection', needed: false }]);
    });

    it('with the number (parameter exemptSection) line 020 computes without the problem, is prepared, exported with VST, and get returns it', async () => {
      const o = orgs.exempt;
      expect(await refused(o, 'vat_return.compute', { period: month(9), parameters: { vst: '16' } })).toMatchObject({ code: 'invalid_parameters' });
      const computed = await run(o, 'vat_return.compute', { period: month(9), parameters: { exemptSection: '16' } });
      expect(computed['problems']).toEqual([]);
      expect(computed['parameters']).toEqual({ exemptSection: '16' });
      const wrong = await run(o, 'vat_return.compute', { period: month(9), parameters: { exemptSection: 'x1' } });
      expect(wrong['problems'].map((p: { rule: string }) => p.rule)).toContain('xsd:VST');

      const prepared = await run(o, 'vat_return.prepare', { period: month(9), parameters: { exemptSection: '16' } });
      expect(prepared['parameters']).toEqual({ exemptSection: '16' });
      expect((await run(o, 'vat_return.get', { filingId: prepared['id'] }))['parameters']).toEqual({ exemptSection: '16' });
      expect((await run(o, 'vat_return.list', {}))['filings']).toHaveLength(1);
      // A later view of the period, the export of the stored filing and the state list use the stored number.
      expect((await compute(o, month(9)))['problems']).toEqual([]);
      const file = await run(o, 'vat_return.export', { filingId: prepared['id'], taxNumber: '123456789' });
      expect(file['content']).toContain('<VST>16</VST>');
      expect((await run(o, 'vat_return.export', { period: month(9), taxNumber: '123456789' }))['content']).toContain('<VST>16</VST>');
      expect((await run(o, 'vat_return.periods', { year: 2026, kind: 'month' }))['periods'].find((p: any) => p.period.month === 9)).toMatchObject({ state: 'prepared', errorCount: 0 });
      if (canValidate) {
        const path = join(scratch, 'exempt-2026-09.xml');
        writeFileSync(path, file['content'], 'latin1');
        expect(spawnSync(XMLLINT, ['--schema', XSD, '--noout', path], { encoding: 'utf8' }).status).toBe(0);
      }
      // Marking as submitted recomputes with the stored number; a correction can be prepared again with it.
      await run(o, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-10-05' });
      await run(o, 'vat_return.start_correction', { filingId: prepared['id'] });
      const corrected = await run(o, 'vat_return.prepare', { period: month(9), parameters: { exemptSection: '16' } });
      expect(corrected).toMatchObject({ correctsFilingId: prepared['id'], parameters: { exemptSection: '16' } });
      await run(o, 'vat_return.discard', { filingId: corrected['id'] });
    });

    it('under the small-business scheme the codes post and report like the small-business code (no check against the scheme)', async () => {
      const o = orgs.small;
      await book(o, 'income', 'AT:ea.revenue_services', 'AT:vat.exempt.real_estate_supply', 200_00, 0, '2026-10-06');
      const result = await compute(o, { kind: 'quarter', year: 2026, quarter: 4 });
      expect(amounts(result)).toEqual({ '000': 200_00, '019': 200_00 });
      expect(result['problems']).toEqual([]);
    });
  });

  describe('problems', () => {
    it('reports a tax code the module does not know, never drops it, and refuses to export', async () => {
      const o = orgs.broken;
      await install(o, 'AT:standard');
      await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await book(o, 'income', 'AT:ea.revenue_services', std, 100_00, 20_00, '2026-07-03');
      const bank = await accountId(o, 'AT:sys.bank');
      const draft = await run(o, 'journal.draft.create', {
        entryDate: '2026-07-15',
        description: 'imported with a retired code',
        lines: [
          { accountId: await accountId(o, 'AT:ea.revenue_services'), amount: -50_00, currency: 'EUR', tax: { code: 'AT:vat.retired', rateBp: 2000, baseAmount: 50_00, amount: 10_00, pointDate: '2026-07-15' } },
          { accountId: bank, amount: 50_00, currency: 'EUR' },
        ],
      });
      await run(o, 'journal.post', { id: draft['id'] });
      // A booking with no tax point date cannot be placed in a period by its tax line.
      const undated = await run(o, 'journal.draft.create', {
        entryDate: '2026-07-16',
        description: 'no tax point',
        lines: [
          { accountId: await accountId(o, 'AT:ea.revenue_services'), amount: -30_00, currency: 'EUR', tax: { code: std, rateBp: 2000, baseAmount: 30_00, amount: 6_00 } },
          { accountId: bank, amount: 30_00, currency: 'EUR' },
        ],
      });
      await run(o, 'journal.post', { id: undated['id'] });

      const result = await compute(o, month(7));
      expect(amounts(result)).toEqual({ '000': 100_00, '022': 100_00 });
      expect(result['problems']).toEqual([
        expect.objectContaining({ source: 'ledger', severity: 'error', rule: 'unknown_tax_code', entryId: draft['id'], journalLineId: expect.any(String) }),
        expect.objectContaining({ source: 'ledger', severity: 'error', rule: 'tax_point_missing', entryId: undated['id'] }),
      ]);
      const refusal = await refused(o, 'vat_return.export', { period: month(7), taxNumber: '123456789' });
      expect(refusal).toMatchObject({ reason: 'domain_error', code: 'has_problems' });
    });

    it('answers an empty period with a zero line 000 and no problems, and keeps tenants apart', async () => {
      const result = await compute(orgs.empty, month(7));
      expect(amounts(result)).toEqual({ '000': 0 });
      expect(result['problems']).toEqual([]);
      expect(result['warnings']).toEqual([expect.objectContaining({ code: 'no_tax_profile' })]);
    });
  });
});
