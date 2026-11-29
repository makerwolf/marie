/**
 * The runner against the command layer with in-memory stores and a toy country: what an import makes, that a second
 * run makes nothing, that a failed run can be continued, and that nothing of the source ends up in a report.
 */
import {
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type ExecutionResult,
  type UnitOfWork,
} from '@marie/core';
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type SourceRef } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore } from '@marie/files';
import {
  FILING_STORE,
  InMemoryFilingRepository,
  InMemoryImportRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  IMPORT_STORE,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerImportCommands,
  registerLedgerCommands,
  registerTaxProfileCommands,
  registerVatReturnCommands,
} from '@marie/ledger';
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { accountCombinations, applyAccountMapping, buildAccountMappingTemplate, parseAccountMapping, type OpenYearCountry } from './account-mapping.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { applyPlan, RunnerError, type RunnerPorts } from './runner.js';
import { ExportBuilder, FIXTURE_SECRETS, fileChecksOf, openYearExport, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };

/** A country that is not any real one. It knows 2024 on: before that it refuses to give a retention period. */
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2024-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => [],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  // the toy module knows the periods of 2025 and 2026, as the real one knows 2026: a computation for 2024 would be refused anyway
  forms: {
    lineLabels: () => ({}),
    dueDate: () => undefined,
    versions: (date) => {
      if (date < '2024-01-01') throw new OutsideKnowledgeError('XX', date, '2024-01-01', '2030-12-31');
      return [{ formKey: 'XX:vat', version: '1', purpose: 'periodic_vat_return', validFrom: '2024-01-01', validTo: null, status: 'published', source }] as never;
    },
    finalize: () => ({ lines: [], problems: [], summary: [] }),
    exportFile: () => {
      throw new Error('not needed');
    },
  },
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: {
    retainUntil: (_type, relatesTo) => {
      if (relatesTo < '2024-01-01') throw new OutsideKnowledgeError('XX', relatesTo, '2024-01-01', '2030-12-31');
      return `${Number(relatesTo.slice(0, 4)) + 7}-12-31`;
    },
  },
  conformance: { fixtures: () => [] },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup() {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const receipts = new InMemoryReceiptRepository(ledger);
  const imports = new InMemoryImportRepository();
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [FILING_STORE, filings],
          [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
          [RECEIPT_STORE, receipts],
          [IMPORT_STORE, imports],
          [FILE_STORE, files],
          [FILE_ACCESS_LOG, new InMemoryFileAccessLog()],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries);
  registerImportCommands(registry);
  const executor = new CommandExecutor({ registry, unitOfWork });
  return { ledger, receipts, imports, files, audit, executor };
}
type Env = ReturnType<typeof setup>;

const planOf = (exported: SyntheticExport, options: { cutover?: string; closedThroughYear?: number | null } = {}): ImportPlan =>
  buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26', ...options });

function portsOf(env: Env, exported: SyntheticExport, wrap: (name: string, run: () => Promise<ExecutionResult>) => Promise<ExecutionResult> = (_name, run) => run()): RunnerPorts {
  return {
    execute: (name, input) => wrap(name, () => env.executor.execute(name, input, context())),
    readFile: async (name) => {
      const bytes = exported.files.get(name);
      if (bytes === undefined) throw new Error('no such file');
      return bytes;
    },
  };
}

const call = async (env: Env, name: string, input: unknown = {}): Promise<Record<string, any>> => {
  const result = await env.executor.execute(name, input, context());
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown) => {
  const result = await env.executor.execute(name, input, context());
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};
const allEntries = async (env: Env) => {
  const summaries = (await call(env, 'journal.list', { limit: 200 }))['entries'] as Array<{ id: string }>;
  return Promise.all(summaries.map(async (summary) => call(env, 'journal.get', { id: summary.id })));
};

describe('applying the plan', () => {
  it('imports accounts, receipts with their files, posted entries and closes the years', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });

    expect(applied.status).toBe('completed');
    expect(applied.accounts).toEqual({ created: 9, existing: 0 });
    expect(applied.receipts).toEqual({ created: 11, existing: 0 });
    expect(applied.entries).toEqual({ created: 13, existing: 0 });
    expect(applied.receiptsWithFileStored).toBe(7);
    expect(applied.yearsClosed).toEqual([2023, 2024, 2025]);
    expect(applied.yearsLeftOpen).toEqual([]);
    expect(env.files.size).toBe(7);

    // entries are posted, from the import, balanced, with the tax information of the source and no tax code of any module
    const entries = await allEntries(env);
    expect(entries).toHaveLength(13);
    for (const entry of entries) {
      expect(entry).toMatchObject({ sourceType: 'import', status: 'posted' });
      expect(entry['sequenceNo']).not.toBeNull();
      expect(entry['lines'].reduce((total: number, line: { amount: number }) => total + line.amount, 0)).toBe(0);
      for (const line of entry['lines']) if (line.tax !== undefined) expect(line.tax.code).toBe('imported');
    }
    const first = entries.find((entry) => entry['entryDate'] === '2024-03-10');
    expect(first?.['lines'].find((line: any) => line.tax !== undefined).tax).toEqual({ code: 'imported', rateBp: 2000, baseAmount: 10000, amount: 2000 });

    // accounts: original names, imported, archived, hidden
    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(accounts).toHaveLength(9);
    for (const account of accounts) expect(account).toMatchObject({ imported: true, active: false, visibleInSimpleMode: false });
    expect(accounts.map((account) => account['name'])).toContain('Zzyzx Papier');
    expect((await call(env, 'account.list', { activeOnly: true }))['accounts']).toEqual([]);

    // years closed and marked as imported
    expect((await call(env, 'fiscal_year.list'))['years']).toEqual([2023, 2024, 2025].map((year) => ({ year, status: 'closed', imported: true })));
    expect(log.some((line) => line.startsWith('entries:'))).toBe(true);
  });

  it('makes a receipt of every voucher: as booked, frozen, with its file, linked to its entries (several, or none)', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const receipts = (await call(env, 'receipt.list', { limit: 100 }))['receipts'] as Array<Record<string, any>>;
    expect(receipts).toHaveLength(11);
    for (const receipt of receipts) expect(receipt).toMatchObject({ status: 'imported', origin: 'import', journalEntryId: null });
    const twoStep = receipts.find((receipt) => receipt['documentNumber'] === 'RN-5002') as Record<string, any>;
    const detail = await call(env, 'receipt.get', { id: twoStep['id'] });
    expect(detail['entries']).toHaveLength(2);
    expect(detail['checks']).toEqual([]);
    expect(detail['lines']).toHaveLength(2);
    expect(detail['lines'][0]).toMatchObject({ rateBpSnapshot: 2000, net: 4167, tax: 833 });
    expect(detail['files']).toHaveLength(1);
    expect(detail['files'][0]).toMatchObject({ mimeType: 'image/png', source: 'import' });
    // paid half before the cut-over and half after it: the receipt holds the first payment only
    const partly = receipts.find((receipt) => receipt['documentNumber'] === 'RN-5020') as Record<string, any>;
    expect((await call(env, 'receipt.get', { id: partly['id'] }))['entries']).toHaveLength(1);
    // an unpaid voucher, one paid only after the cut-over and one overpaid are not receipts at all: they could never be booked
    for (const number of ['RN-5005', 'RN-5013', 'RN-5017']) expect(receipts.find((receipt) => receipt['documentNumber'] === number), number).toBeUndefined();
    const withoutFile = receipts.find((receipt) => receipt['documentNumber'] === 'RN-5014') as Record<string, any>;
    expect((await call(env, 'receipt.get', { id: withoutFile['id'] }))['files']).toEqual([]);
    // the original file can be read back, byte for byte
    const file = await call(env, 'receipt.get_file', { receiptId: twoStep['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64')).toEqual(Buffer.from(exported.files.get('voucher-5002.png') as Uint8Array));
    // and nothing can change it
    for (const [name, input] of [
      ['receipt.update', { id: twoStep['id'], supplierName: 'Other' }],
      ['receipt.mark_ready', { id: twoStep['id'] }],
      ['receipt.reject', { id: twoStep['id'], reason: 'no' }],
      ['receipt.book', { id: twoStep['id'], paymentDate: '2026-02-01', paymentAccount: 'bank' }],
    ] as const) {
      expect(['frozen', 'wrong_status'], name).toContain((await refused(env, name, input)).code);
    }
  });

  it('keeps the original tax information visible and feeds no filing', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await env.ledger.listTaxLines({ from: '2000-01-01', to: '2030-12-31' })).toEqual([]);
    expect(await env.ledger.latestTaxedPostedEntryDate()).toBeNull();
    for (const year of [2023, 2024, 2025]) {
      for (const period of [{ kind: 'month', year, month: 3 }, { kind: 'quarter', year, quarter: 2 }]) {
        const result = await refused(env, 'vat_return.compute', { period });
        expect(result.code).toBe('imported_year');
        expect(result.details).toMatch(/imported year: no filings are computed/i);
        expect((await refused(env, 'vat_return.prepare', { period })).code).toBe('imported_year');
      }
    }
  });

  it('refuses posting into an imported year', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    await call(env, 'account.create', { key: 'bank', name: 'Bank', kind: 'asset' });
    await call(env, 'account.create', { key: 'rev', name: 'Revenue', kind: 'income' });
    const [bank, revenue] = ((await call(env, 'account.list', { activeOnly: true }))['accounts'] as Array<{ id: string }>).map((account) => account.id);
    const draft = await call(env, 'journal.draft.create', {
      entryDate: '2024-06-01',
      description: 'Late booking',
      lines: [
        { accountId: bank, amount: 100, currency: 'EUR' },
        { accountId: revenue, amount: -100, currency: 'EUR' },
      ],
    });
    expect((await refused(env, 'journal.post', { id: draft['id'] })).code).toBe('period_closed');
    // a year that is not imported is open
    const open = await call(env, 'journal.draft.create', {
      entryDate: '2026-06-01',
      description: 'First booking in MARIE',
      lines: [
        { accountId: bank, amount: 100, currency: 'EUR' },
        { accountId: revenue, amount: -100, currency: 'EUR' },
      ],
    });
    expect((await call(env, 'journal.post', { id: open['id'] }))['status']).toBe('posted');
  });

  it('keeps the file with the period of the day of the import where the module cannot answer for the date, and says so', async () => {
    const env = setup();
    const exported = syntheticExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    const receipts = (await call(env, 'receipt.list', { limit: 100 }))['receipts'] as Array<Record<string, any>>;
    const old = receipts.find((receipt) => receipt['documentNumber'] === 'RN-5000') as Record<string, any>;
    const recent = receipts.find((receipt) => receipt['documentNumber'] === 'RN-5001') as Record<string, any>;
    // 2023 is before what the toy module knows: the period of a capture today (2026 + 7)
    expect((await call(env, 'receipt.get', { id: old['id'] }))['files'][0]['retainUntil']).toBe('2033-12-31');
    // 2024-03-10: from the date of the record
    expect((await call(env, 'receipt.get', { id: recent['id'] }))['files'][0]['retainUntil']).toBe('2031-12-31');
    expect(applied.problems.find((problem) => problem.reason === 'retention_capture_date_used')).toEqual({ reason: 'retention_capture_date_used', kind: 'file', count: 1 });
    expect(applied.problems.find((problem) => problem.reason === 'retention_already_expired')).toBeUndefined();
  });

  it('records the run: who, when, from which system, up to which cut-over, with counts', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run).toMatchObject({ sourceSystem: 'sevdesk', cutoverDate: '2026-01-01', closedThroughYear: 2025, status: 'completed', startedBy: { type: 'user' } });
    expect(run.counts).toMatchObject({ accounts: { created: 9 }, receipts: { created: 11 }, entries: { created: 13 }, yearsClosed: [2023, 2024, 2025] });
    expect(run.finishedAt).not.toBeNull();
  });

  it('is idempotent: a second run imports nothing twice and writes nothing but its own run record', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    await applyPlan(plan, portsOf(env, exported));
    const before = { entries: (await allEntries(env)).length, receipts: ((await call(env, 'receipt.list', { limit: 100 }))['receipts'] as unknown[]).length, files: env.files.size, events: env.audit.events(ORG).length };
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.accounts).toEqual({ created: 0, existing: 9 });
    expect(again.receipts).toEqual({ created: 0, existing: 11 });
    expect(again.entries).toEqual({ created: 0, existing: 13 });
    expect(again.yearsClosed).toEqual([]);
    expect(again.yearsLeftOpen).toEqual([]);
    expect(await allEntries(env)).toHaveLength(before.entries);
    expect(((await call(env, 'receipt.list', { limit: 100 }))['receipts'] as unknown[]).length).toBe(before.receipts);
    expect(env.files.size).toBe(before.files);
    // start and finish of the run, nothing else
    expect(env.audit.events(ORG).length).toBe(before.events + 2);
    expect(env.audit.events(ORG).slice(before.events).map((event) => event.command)).toEqual(['import.start_run', 'import.finish_run']);
  });

  it('can be continued after a failure half-way: no year is closed, nothing is made twice', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    let entries = 0;
    const failing = portsOf(env, exported, async (name, run) => {
      if (name === 'import.entry' && (entries += 1) === 4) throw new Error('the database went away');
      return run();
    });
    await expect(applyPlan(plan, failing)).rejects.toThrow('the database went away');
    expect((await allEntries(env)).length).toBe(3);
    expect((await call(env, 'fiscal_year.list'))['years']).toEqual([]);
    expect(((await call(env, 'import.list_runs', {}))['runs'] as Array<{ status: string }>)[0]?.status).toBe('failed');

    const continued = await applyPlan(plan, portsOf(env, exported));
    expect(continued.entries).toEqual({ created: 10, existing: 3 });
    expect(continued.receipts.existing).toBe(11);
    expect(continued.yearsClosed).toEqual([2023, 2024, 2025]);
    expect(await allEntries(env)).toHaveLength(13);
    // the same state as an uninterrupted run
    const clean = setup();
    await applyPlan(plan, portsOf(clean, exported));
    const shape = async (e: Env) => (await allEntries(e)).map((entry) => [entry['entryDate'], entry['lines'].length, entry['lines'].map((line: any) => line.amount)]).sort();
    expect(await shape(env)).toEqual(await shape(clean));
  });

  it('does not close a year in which something could not be imported, and counts the refusal by its code', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    // the first run closed 2023 only (an earlier cut-over); the entries of 2023 can then not be posted again
    await call(env, 'fiscal_year.close', { year: 2024, imported: false });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.entries.created).toBe(8);
    expect(applied.problems.find((problem) => problem.reason === 'year_already_closed')).toEqual({ reason: 'year_already_closed', kind: 'entry', count: 5 });
    expect(applied.yearsClosed).toEqual([2023, 2025]);
  });

  it('refuses to apply a plan built without the essential resources', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = buildPlan({ ...toExportData(exported), missing: ['transactionLog'] }, fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    await expect(applyPlan(plan, portsOf(env, exported))).rejects.toThrow(RunnerError);
    expect(((await call(env, 'import.list_runs', {}))['runs'] as unknown[]).length).toBe(0);
  });

  it('counts a refused record by the code of the refusal and goes on', async () => {
    const env = setup();
    const exported = syntheticExport();
    await call(env, 'account.create', { key: 'sevdesk:tech:vat_input', name: 'Taken', kind: 'asset' });
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.problems.filter((problem) => problem.reason.startsWith('rejected:'))).toEqual([{ reason: 'rejected:duplicate_account_key', kind: 'account', count: 1 }]);
    // everything that needed that account was not imported, and the years it touches stay open
    expect(applied.problems.some((problem) => problem.reason === 'dependency_failed')).toBe(true);
    expect(applied.yearsLeftOpen.length).toBeGreaterThan(0);
    expect(applied.problems.find((problem) => problem.reason === 'year_left_open')).toMatchObject({ kind: 'year', count: applied.yearsLeftOpen.length });
  });
});

describe('closed years and open years', () => {
  // 2023 and 2024 are finished, 2025 is running; one voucher is paid half in 2024 and half in 2025
  const years = (): SyntheticExport => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10');
    const voucher = (id: number, date: string, payments: Array<[number, string]>) => {
      b.voucher({ id, date, positions: [{ account: 101, rate: 20, net: 1000 }] });
      for (const [amount, on] of payments) b.link({ object: 'Voucher', documentId: id, transaction: 301, amount, date: on });
    };
    voucher(1, '2023-04-01', [[1200, '2023-04-10']]);
    voucher(2, '2024-04-01', [[1200, '2024-04-10']]);
    voucher(3, '2024-05-01', [[600, '2024-05-10'], [600, '2025-02-10']]);
    voucher(4, '2025-03-01', [[1200, '2025-03-10']]);
    voucher(5, '2024-06-01', [[1200, '2025-04-10']]);
    return b.build();
  };

  it('closes only the closed years and imports nothing of an open year', async () => {
    const env = setup();
    const exported = years();
    const plan = planOf(exported, { closedThroughYear: 2024 });
    expect(plan.openYears).toEqual([2025]);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.yearsClosed).toEqual([2023, 2024]);
    expect(applied.receipts).toEqual({ created: 3, existing: 0 });
    expect(applied.entries).toEqual({ created: 3, existing: 0 });
    expect((await call(env, 'fiscal_year.list'))['years']).toEqual([2023, 2024].map((year) => ({ year, status: 'closed', imported: true })));
    expect((await allEntries(env)).every((entry) => entry['entryDate'] < '2025-01-01')).toBe(true);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run.closedThroughYear).toBe(2024);
  });

  it('closes nothing when no year is closed', async () => {
    const env = setup();
    const exported = years();
    const applied = await applyPlan(planOf(exported, { closedThroughYear: null }), portsOf(env, exported));
    expect(applied.receipts).toEqual({ created: 0, existing: 0 });
    expect(applied.entries).toEqual({ created: 0, existing: 0 });
    expect(applied.yearsClosed).toEqual([]);
    expect((await call(env, 'fiscal_year.list'))['years']).toEqual([]);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run.closedThroughYear).toBeNull();
  });

  it('can be run again on a fresh export with a larger last closed year: the newly closed year comes in, the rest is not made twice', async () => {
    const env = setup();
    const first = planOf(years(), { closedThroughYear: 2023 });
    expect((await applyPlan(first, portsOf(env, years()))).yearsClosed).toEqual([2023]);
    const second = await applyPlan(planOf(years(), { closedThroughYear: 2024 }), portsOf(env, years()));
    expect(second.yearsClosed).toEqual([2024]);
    // 2024 had nothing in MARIE before: its receipts and entries are new, 2023 is what the first run made
    expect(second.receipts).toEqual({ created: 2, existing: 1 });
    expect(second.entries).toEqual({ created: 2, existing: 1 });
    const third = await applyPlan(planOf(years(), { closedThroughYear: 2025, cutover: '2026-01-01' }), portsOf(env, years()));
    expect(third.yearsClosed).toEqual([2025]);
    // 2025: voucher 4 and the later payments of vouchers 3 and 5 (voucher 5 was dated 2024 and paid in 2025: a receipt of 2024 whose year is closed, its entry is 2025's)
    expect(third.receipts).toEqual({ created: 2, existing: 3 });
    expect(third.entries).toEqual({ created: 3, existing: 3 });
    expect(third.problems.filter((problem) => problem.reason.startsWith('rejected:') || problem.reason === 'year_already_closed')).toEqual([]);
    expect((await call(env, 'fiscal_year.list'))['years']).toEqual([2023, 2024, 2025].map((year) => ({ year, status: 'closed', imported: true })));
    expect(await allEntries(env)).toHaveLength(6);
  });
});

describe('what a report may contain', () => {
  it('holds none of the values of the source: not in the report, not on the console, not in the run record', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const dry = formatReport(buildReport(plan, 'dry_run'));
    const real = buildReport(plan, 'applied', applied);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [dry, formatReport(real), JSON.stringify(real), JSON.stringify(buildReport(plan, 'dry_run')), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of FIXTURE_SECRETS) expect(everything, secret).not.toContain(secret);
    // names of files and ids too
    for (const name of exported.files.keys()) expect(everything, name).not.toContain(name);
    for (const row of exported.resources.vouchers) expect(everything).not.toContain(`"${(row as { id: string }).id}"`);
    // what it does hold: codes, kinds, counts and years
    expect(dry).toContain('document_open_at_boundary [skipped] voucher: 3');
    expect(dry).toContain('2024 closed: 4 receipts (4 with a file), 5 entries');
  });

  it('is built from a shape with no room for values', () => {
    const report = buildReport(planOf(syntheticExport()), 'dry_run');
    // the only strings in the report are fixed words: source system, mode, a date, codes and kinds, resource names
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(report);
    for (const text of strings) expect(text).toMatch(/^(\d{4}-\d{2}-\d{2}|[a-z_:A-Za-z]+)$/);
  });
});

describe('the plan for open years', () => {
  const country: OpenYearCountry = {
    knowledgeFrom: '2026-01-01',
    knowledgeUntil: '2026-12-31',
    taxCodes: () => [
      { key: 'XX:std', direction: 'both', rateBp: 2000, validFrom: '2026-01-01', validUntil: null, label: null },
      { key: 'XX:red', direction: 'both', rateBp: 1000, validFrom: '2026-01-01', validUntil: null, label: null },
      { key: 'XX:zero', direction: 'both', rateBp: 0, validFrom: '2026-01-01', validUntil: null, label: null },
    ],
    expenseCategories: () => [{ key: 'XX:office', label: null }],
  };
  // a closed year (2025) and the open year of the synthetic open-year export
  const exported = (): SyntheticExport =>
    openYearExport((b) => {
      b.transaction(401, 201, '2025-03-10', { amount: -12000 });
      b.voucher({ id: 7100, date: '2025-03-01', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 closed') });
      b.link({ object: 'Voucher', documentId: 7100, transaction: 401, amount: 12000, date: '2025-03-10' });
    });
  const plans = (): { plain: ImportPlan; mapped: ImportPlan } => {
    const plain = planOf(exported(), { cutover: '2026-11-30' });
    const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(plain, country))) as { combinations: Array<Record<string, unknown>> };
    for (const row of template.combinations) {
      row['category'] = 'XX:office';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    }
    const mapping = parseAccountMapping(template, accountCombinations(plain, country), country, { until: plain.cutover, closedThroughYear: 2025 });
    return { plain, mapped: applyAccountMapping(plain, mapping, country) };
  };
  /** What a run made, without ids and times. */
  const snapshot = async (env: Env) => ({
    accounts: ((await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).map((account) => [account['name'], account['kind'], account['active']]),
    receipts: ((await call(env, 'receipt.list', { limit: 100 }))['receipts'] as Array<Record<string, any>>).map((receipt) => [receipt['documentNumber'], receipt['status'], receipt['netTotal'], receipt['grossTotal']]),
    entries: (await allEntries(env)).map((entry) => [entry['entryDate'], entry['lines'].map((line: { amount: number }) => line.amount)]),
    years: (await call(env, 'fiscal_year.list'))['years'],
    files: env.files.size,
    events: env.audit.events(ORG).map((event) => event.command),
  });

  it('is ignored by the runner: a run with the plan changes nothing compared with one without it', async () => {
    const { plain, mapped } = plans();
    expect(mapped.openReceipts.length).toBeGreaterThan(0);
    const without = setup();
    const withMapping = setup();
    const appliedWithout = await applyPlan(plain, portsOf(without, exported()));
    const appliedWith = await applyPlan(mapped, portsOf(withMapping, exported()));
    expect(appliedWith).toEqual(appliedWithout);
    expect(await snapshot(withMapping)).toEqual(await snapshot(without));
    expect(appliedWith.receipts.created).toBe(1);
    // nothing of the open year is a receipt of MARIE
    expect(((await call(withMapping, 'receipt.list', { limit: 100 }))['receipts'] as unknown[]).length).toBe(1);
  });

  it('says in the applied report the same as in the dry run, in codes and counts only', async () => {
    const { mapped } = plans();
    const env = setup();
    const log: string[] = [];
    const applied = await applyPlan(mapped, portsOf(env, exported()), { log: (line) => log.push(line) });
    const dry = buildReport(mapped, 'dry_run');
    const real = buildReport(mapped, 'applied', applied);
    expect(real.planned.openYearPlans).toEqual(dry.planned.openYearPlans);
    expect(formatReport(real)).toContain('plan for open years (not applied yet):');
    expect(formatReport(real)).toContain('2026 open (not imported yet; the plan for open years is not applied yet)');
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [formatReport(dry), formatReport(real), JSON.stringify(real), JSON.stringify(dry), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'XX:office', 'XX:std']) expect(everything, secret).not.toContain(secret);
    for (const name of exported().files.keys()) expect(everything, name).not.toContain(name);
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(real);
    for (const text of strings) expect(text).toMatch(/^(\d{4}-\d{2}-\d{2}|[a-z_:A-Za-z]+)$/);
  });
});
