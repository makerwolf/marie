/**
 * The annual report on PostgreSQL (ADR-0051, slice 1): the column `account.reports_as`, the keyset page of ledger lines, the VAT lines with the
 * tax-field mark of their entry, and `annual_report.get`, `annual_report.lines` and `annual_report.export` end to end with the Austrian module.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderTablePdf } from '@marie/einvoice';
import { profitOfRange, registerAnnualReportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgLedgerRepository } from './ledger-repository.js';
import { PgTaxProfileRepository } from './tax-profile-repository.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork, bindTransaction } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('the annual report on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const ids: Record<string, string> = {};
  const now = new Date('2026-12-12T09:00:00Z');

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const taxed = (net: number) => ({ code: STD, rateBp: 2000, baseAmount: net, amount: net / 5, pointDate: '2026-06-01' });
  async function post(entryDate: string, description: string, lines: Array<{ accountId: string; amount: number; tax?: ReturnType<typeof taxed> }>): Promise<string> {
    const draft = await run('journal.draft.create', { entryDate, description, lines: lines.map((line) => ({ ...line, currency: 'EUR' })) });
    await run('journal.post', { id: draft['id'] });
    return draft['id'] as string;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'Muster e.U.', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'report@example.test', ownerName: 'report' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry, countries);
    registerTaxProfileCommands(registry, countries);
    registerAnnualReportCommands(registry, countries, { pdf: { render: (document) => renderTablePdf({ ...document, producer: 'MARIE' }) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    const accounts = austria.chart.template('AT:standard', '2026-03-15');
    const installed = await executor.execute('chart.install_template', { locale: 'de-AT', accounts, systemAccounts: austria.chart.systemAccounts('AT:standard') }, ctx());
    expect(installed.status).toBe('executed');
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'gross' });
    for (const account of (await run('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>) ids[(account['templateKey'] ?? account['key']) as string] = account['id'];
    ids['bank'] = (await run('account.list', { activeOnly: false }))['accounts'].find((account: Record<string, any>) => account['systemRole'] === 'bank').id;
    ids['own'] = (await run('account.create', { key: 'fotomodelle', name: 'Fotomodelle', kind: 'expense' }))['id'];

    const vatPayable = ids['AT:sys.vat_payable'] as string;
    const vatInput = ids['AT:sys.vat_input'] as string;
    const bank = ids['bank'] as string;
    await post('2026-02-01', 'Honorar', [{ accountId: bank, amount: 120_00 }, { accountId: ids['AT:ea.revenue_services'] as string, amount: -100_00, tax: taxed(100_00) }, { accountId: vatPayable, amount: -20_00 }]);
    await post('2026-03-01', 'Papier', [{ accountId: ids['AT:ea.office_supplies'] as string, amount: 50_00, tax: taxed(50_00) }, { accountId: vatInput, amount: 10_00 }, { accountId: bank, amount: -60_00 }]);
    await post('2026-04-01', 'Essen mit Kunden', [{ accountId: ids['AT:ea.hospitality'] as string, amount: 40_00, tax: taxed(40_00) }, { accountId: vatInput, amount: 8_00 }, { accountId: bank, amount: -48_00 }]);
    await post('2026-04-15', 'Finanzamt', [{ accountId: vatPayable, amount: 5_00 }, { accountId: bank, amount: -5_00 }]);
    await post('2026-05-01', 'Models', [{ accountId: ids['own'] as string, amount: 10_00 }, { accountId: bank, amount: -10_00 }]);
    await post('2025-05-01', 'Vorjahr', [{ accountId: bank, amount: 30_00 }, { accountId: ids['AT:ea.revenue_services'] as string, amount: -30_00 }]);
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores and clears the category an account reports as', async () => {
    expect(await run('account.set_report_category', { accountId: ids['own'], reportsAs: 'AT:ea.advertising' })).toEqual({ accountId: ids['own'], reportsAs: 'AT:ea.advertising' });
    const listed = (await run('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(listed.find((account) => account['id'] === ids['own'])?.['reportsAs']).toBe('AT:ea.advertising');
    expect(listed.filter((account) => account['reportsAs'] !== null)).toHaveLength(1);
    expect(await t.admin.query('SELECT reports_as FROM account WHERE id = $1', [ids['own']])).toMatchObject({ rows: [{ reports_as: 'AT:ea.advertising' }] });
    const refusal = await executor.execute('account.set_report_category', { accountId: ids['AT:ea.advertising'], reportsAs: 'AT:ea.advertising' }, ctx());
    expect(JSON.stringify(refusal)).toContain('account_has_template_category');
    await expect(t.admin.query(`UPDATE account SET reports_as = 'not a key!' WHERE id = $1`, [ids['own']])).rejects.toThrow();
  });

  it('pages the lines of accounts by keyset and counts them, and marks the VAT lines of entries with tax fields', async () => {
    await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org.id, user(org.user));
      const repo = new PgLedgerRepository(trx, org.id);
      const range = { from: '2026-01-01', to: '2026-12-31' };
      const accounts = [ids['AT:sys.vat_payable'] as string, ids['AT:sys.vat_input'] as string];
      const first = await repo.accountLinesPage(accounts, range, { limit: 2, currency: 'EUR' });
      expect(first.total).toBe(4);
      expect(first.lines.map((line) => line.entryDate)).toEqual(['2026-02-01', '2026-03-01']);
      const last = first.lines.at(-1);
      const second = await repo.accountLinesPage(accounts, range, { limit: 5, currency: 'EUR', after: { entryDate: last?.entryDate as string, sequenceNo: last?.sequenceNo as number, position: last?.position as number } });
      expect(second.lines.map((line) => line.entryDate)).toEqual(['2026-04-01', '2026-04-15']);
      expect((await repo.accountLinesPage(accounts, range, { limit: 5, currency: 'USD' })).total).toBe(0);
      const vat = await repo.vatLines(range);
      expect(vat.map((line) => [line.entryDate, line.amount, line.entryHasTax])).toEqual([
        ['2026-02-01', -20_00, true],
        ['2026-03-01', 10_00, true],
        ['2026-04-01', 8_00, true],
        ['2026-04-15', 5_00, false],
      ]);
    });
  });

  it('reports the year in form order with the correction, the VAT presentation and the unassigned block; the result is the profit', async () => {
    const report = await run('annual_report.get', { year: 2026 });
    const line = (key: string) => (report['lines'] as Array<Record<string, any>>).find((entry) => entry['lineKey'] === key) as Record<string, any>;
    expect(report['form']).toMatchObject({ key: 'AT:E1a', version: '2026', status: 'assumed', assumedFrom: '2025' });
    expect(report['profitVatTreatment']).toBe('gross');
    expect(line('9040').amount).toBe(100_00);
    expect(line('9093').amount).toBe(20_00);
    expect(line('9233').amount).toBe(18_00);
    expect(line('9200').amount).toBe(50_00); // advertising 10,00 (own account, assigned) and hospitality 40,00
    expect(line('9280').amount).toBe(20_00);
    expect(line('9230').accounts.map((entry: Record<string, any>) => [entry['part'], entry['amount']]).sort()).toEqual([['category', 50_00], ['tax_office_payment', 5_00]]);
    expect(line('9040').previousAmount).toBe(30_00);
    expect(report['unassigned']).toEqual([]);
    expect(report['totals'].income).toEqual({ amount: 120_00, previousAmount: 30_00 });
    expect(report['totals'].expenses.amount).toBe(50_00 + 40_00 + 10_00 + 18_00 + 5_00);
    expect(report['notes']).toEqual(expect.arrayContaining(['form_assumed', 'figures_for_typing']));
    // 2025 has a published form, the previous year (2024) has none
    const profit = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org.id, user(org.user));
      return profitOfRange(new PgLedgerRepository(trx, org.id), new PgTaxProfileRepository(trx, org.id), { from: '2026-01-01', to: '2026-12-31' }, 'EUR');
    });
    expect(report['totals'].result.amount).toBe(profit.result);
    expect(report['totals'].resultAfterCorrections.amount).toBe(profit.result + 20_00);
    expect(report['allowanceProposal']).toEqual({ lineKey: '9221', amount: Math.floor((report['totals'].resultAfterCorrections.amount * 1500 + 5000) / 10_000) });
    const old = await run('annual_report.get', { year: 2025 });
    expect(old['form']).toMatchObject({ version: '2025', status: 'published' });
    expect((old['lines'] as Array<Record<string, any>>).find((entry) => entry['lineKey'] === '9040')?.['amount']).toBe(30_00);
    const none = await run('annual_report.get', { year: 2024 });
    expect(none['form']).toBeNull();
    expect(none['lines']).toEqual([]);
  });

  it('lists the ledger lines behind a line and exports the report', async () => {
    const lines = await run('annual_report.lines', { year: 2026, lineKey: '9200' });
    expect(lines['lines'].map((entry: Record<string, any>) => [entry['entryDate'], entry['amount'], entry['part']])).toEqual([['2026-04-01', 40_00, 'category'], ['2026-05-01', 10_00, 'category']]);
    expect(lines['total']).toEqual({ count: 2, amount: 50_00 });
    const vat = await run('annual_report.lines', { year: 2026, lineKey: '9233' });
    expect(vat['lines'].map((entry: Record<string, any>) => [entry['amount'], entry['part']])).toEqual([[10_00, 'vat_paid'], [8_00, 'vat_paid']]);
    const csv = await run('annual_report.export', { year: 2026, format: 'csv' });
    expect(csv['fileName']).toBe('e1a-2026.csv');
    expect(Buffer.from(csv['contentBase64'], 'base64').toString('utf8')).toContain('9040;');
    const pdf = await run('annual_report.export', { year: 2026, format: 'pdf', locale: 'en' });
    expect(pdf['fileName']).toBe('e1a-2026.pdf');
    expect(Buffer.from(pdf['contentBase64'], 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
  it('moves input tax that was not deducted from the line of the cost to 9233 (E 2 note 24), in the year 2027 of its own', async () => {
    const bank = ids['bank'] as string;
    const supplies = ids['AT:ea.office_supplies'] as string;
    const tax = (net: number, amount: number) => ({ code: STD, rateBp: 2000, baseAmount: net, amount, pointDate: '2027-02-01' });
    await post('2027-02-01', 'Ohne Vorsteuerabzug', [{ accountId: supplies, amount: 60_00, tax: tax(50_00, 10_00) }, { accountId: bank, amount: -60_00 }]);
    await post('2027-03-01', 'Gutschrift dazu', [{ accountId: supplies, amount: -12_00, tax: tax(-10_00, -2_00) }, { accountId: bank, amount: 12_00 }]);
    const report = await run('annual_report.get', { year: 2027 });
    const line = (key: string) => (report['lines'] as Array<Record<string, any>>).find((entry) => entry['lineKey'] === key) as Record<string, any>;
    expect(line('9230').amount).toBe(40_00);
    expect(line('9233').amount).toBe(8_00);
    expect(line('9233').accounts).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: supplies, part: 'vat_paid_non_deductible', amount: 8_00 })]));
    expect(report['totals'].expenses.amount).toBe(48_00);
    const behind = await run('annual_report.lines', { year: 2027, lineKey: '9233' });
    expect(behind['lines'].map((entry: Record<string, any>) => [entry['amount'], entry['part']])).toEqual([[10_00, 'vat_paid_non_deductible'], [-2_00, 'vat_paid_non_deductible']]);
    expect(behind['total']).toEqual({ count: 2, amount: 8_00 });
  });
});
