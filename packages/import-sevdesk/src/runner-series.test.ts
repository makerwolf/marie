/**
 * The templates of recurring vouchers (type RV) as receipt series: the plan, the runner against the command layer with in-memory stores, a second run,
 * a run that is stopped and continued, and what a report may hold.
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
import { samplePdf } from '@marie/files/testing';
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
import { ARCHIVED_INVOICE_STORE, createInMemoryArchive, registerArchiveCommands, CONTACT_STORE, registerContactImportCommands } from '@marie/invoicing';
import { InMemoryReceiptRepository, RECEIPT_STORE, periodAt, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { toyContactChecks, toyIdentifiers, inMemoryContactStore } from './contact-testing.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { combinationKey } from './account-mapping.js';
import { parseIntervalMonths, runningOf } from './receipt-series.js';
import { resolveSeriesTemplate, seriesRecurringCounts } from './series-template.js';
import { buildReport, formatReport } from './report.js';
import { applyPlan, type RunnerPorts } from './runner.js';
import { ExportBuilder, FIXTURE_SECRETS, fileChecksOf, toExportData, type SyntheticExport } from './testing.js';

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
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: toyIdentifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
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
  const archive = createInMemoryArchive();
  const contacts = inMemoryContactStore();
  const files = new InMemoryFileStore();
  const accessLog = new InMemoryFileAccessLog(ORG);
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
          [CONTACT_STORE, contacts],
          [ARCHIVED_INVOICE_STORE, archive],
          [FILE_STORE, files],
          [FILE_ACCESS_LOG, accessLog],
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
  registerArchiveCommands(registry, countries);
  registerContactImportCommands(registry, countries);
  const executor = new CommandExecutor({ registry, unitOfWork });
  return { ledger, receipts, imports, contacts, files, audit, accessLog, executor };
}
type Env = ReturnType<typeof setup>;

const planOf = (exported: SyntheticExport): ImportPlan =>
  buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26', contactChecks: toyContactChecks });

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

/** Three vouchers made from one template (two paid ones of closed years, a draft), and the cases that get no series or no link. */
function seriesExport(): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000');
  b.checkAccount(201, 'Fixture Bank Alpha');
  b.transaction(301, 201, '2024-03-10', { amount: -12000 }).transaction(302, 201, '2025-03-10', { amount: -12000 }).transaction(303, 201, '2025-04-10', { amount: -12000 });
  // the template: monthly, the contract as its file; the vouchers made from it have no file of their own
  b.recurringVoucher({ id: 6000, interval: 'P0Y1M', start: '2024-01-15', end: '2026-12-31', description: 'Plover Vertrag', file: samplePdf('contract') });
  b.voucher({ id: 6001, date: '2024-03-05', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6000 });
  b.link({ object: 'Voucher', documentId: 6001, transaction: 301, amount: 12000, date: '2024-03-10' });
  b.voucher({ id: 6002, date: '2025-03-05', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6000 });
  b.link({ object: 'Voucher', documentId: 6002, transaction: 302, amount: 12000, date: '2025-03-10' });
  b.voucher({ id: 6003, date: '2025-04-05', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6000 });
  // made from a voucher that is no template, and from one that is not in the export: no link
  b.voucher({ id: 6004, date: '2025-04-06', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6001 });
  b.link({ object: 'Voucher', documentId: 6004, transaction: 303, amount: 12000, date: '2025-04-10' });
  b.voucher({ id: 6005, date: '2025-04-07', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6999 });
  // a template whose interval is in days: no series, its voucher stays an ordinary receipt
  b.recurringVoucher({ id: 6100, interval: 'P7D', start: '2024-01-01' });
  b.voucher({ id: 6101, date: '2025-04-08', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6100 });
  // a template nothing was made from
  b.recurringVoucher({ id: 6200, interval: 'P1Y', start: '2024-01-01' });
  return b.build();
}

describe('the interval of a template', () => {
  it('reads years and months as months, and nothing else', () => {
    expect(parseIntervalMonths('P0Y1M')).toBe(1);
    expect(parseIntervalMonths('P1Y')).toBe(12);
    expect(parseIntervalMonths('P3M')).toBe(3);
    expect(parseIntervalMonths('P1Y6M')).toBe(18);
    for (const bad of ['P7D', 'P1W', 'P1M1D', 'P0Y0M', 'P0M', 'P', 'PT1H', 'monthly', '', null, undefined, 12, 'P1.5M']) expect(parseIntervalMonths(bad), String(bad)).toBeNull();
  });
});

describe('the plan of receipt series', () => {
  const plan = planOf(seriesExport());
  const count = (reason: string): number => plan.problems.filter((problem) => problem.reason === reason).reduce((sum, problem) => sum + problem.count, 0);

  it('makes no receipt, candidate or draft of a template and one series of the template that vouchers were made from', () => {
    for (const id of ['6000', '6100', '6200']) {
      expect(plan.receipts.some((receipt) => receipt.sourceId === id)).toBe(false);
      expect(plan.draftVouchers.some((draft) => draft.sourceId === id)).toBe(false);
      expect(plan.openCandidates.some((candidate) => candidate.sourceId === id)).toBe(false);
    }
    expect(plan.receiptSeries).toHaveLength(1);
    expect(plan.receiptSeries[0]).toMatchObject({
      sourceId: '6000',
      intervalMonths: 1,
      startDate: '2024-01-15',
      endDate: '2026-12-31',
      supplierName: 'Zzyzx Papier',
      description: 'Plover Vertrag',
      name: 'Zzyzx Papier – Plover Vertrag',
      fileName: 'voucher-6000.pdf',
      relatesTo: '2026-12-31',
    });
  });

  it('links the vouchers the plan keeps, as receipt or as draft, and no other', () => {
    expect(plan.receiptSeriesLinks.map((link) => `${link.voucherSourceId}>${link.seriesSourceId}`).sort()).toEqual(['6001>6000', '6002>6000', '6003>6000']);
  });

  it('counts the templates, the unreadable one and the vouchers with an unknown origin', () => {
    expect(count('voucher_recurring')).toBe(3);
    expect(count('receipt_series_unreadable')).toBe(1);
    // 6004 (made from a voucher that is no template) and 6005 (made from a voucher that is not in the export)
    expect(count('receipt_series_origin_unknown')).toBe(2);
  });

  it('counts a voucher whose template carries the file as `file_on_template`, not as a voucher without a file reference', () => {
    // 6001, 6002 and 6003 (the draft) were made from 6000, which has the contract; 6004, 6005 and 6101 have no file anywhere
    expect(count('file_on_template')).toBe(3);
    expect(count('file_no_document_reference')).toBe(3);
    expect(plan.receipts.find((receipt) => receipt.sourceId === '6001')?.fileName).toBeNull();
  });

  it('knows the templates that vouchers were made from, kept or not, with their file', () => {
    expect(plan.voucherTemplateIds).toEqual({ '6001': '6000', '6002': '6000', '6003': '6000', '6101': '6100' });
    expect(plan.voucherTemplates['6000']).toEqual({ voucherId: '6000', name: 'Zzyzx Papier – Plover Vertrag', intervalMonths: 1, hasFile: true });
    // a template whose interval cannot be read is still a template with a document; one nothing was made from is not listed
    expect(plan.voucherTemplates['6100']).toMatchObject({ voucherId: '6100', intervalMonths: null, hasFile: false });
    expect(plan.voucherTemplates['6200']).toBeUndefined();
  });

  it('puts the counts, never a value, into the report', () => {
    const report = buildReport(plan, 'dry_run');
    expect(report.planned.receiptSeries).toEqual({ planned: 1, links: 3, running: 0, withTemplate: 0, incomplete: 0, notRunning: 1 });
    const text = formatReport(report);
    expect(text).toContain('receipt series: 1 planned');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Vertrag']) expect(text + JSON.stringify(report), secret).not.toContain(secret);
  });

  it('leaves the end empty when it is before the start, and leaves a template without a start out', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000');
    b.recurringVoucher({ id: 6300, interval: 'P1Y', start: '2025-02-01', end: '2024-01-01' });
    b.recurringVoucher({ id: 6301, interval: 'P1Y', start: null });
    b.voucher({ id: 6310, date: '2025-04-08', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6300 });
    b.voucher({ id: 6311, date: '2025-04-09', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 6301 });
    const small = planOf(b.build());
    expect(small.receiptSeries.map((series) => ({ id: series.sourceId, months: series.intervalMonths, end: series.endDate }))).toEqual([{ id: '6300', months: 12, end: null }]);
    expect(small.problems.find((problem) => problem.reason === 'receipt_series_unreadable')?.count).toBe(1);
  });
});

describe('applying receipt series', () => {
  it('makes the series with its file, links the receipts of every status, answers the same on a second run', async () => {
    const env = setup();
    const exported = seriesExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.receiptSeries).toEqual({
      planned: 1,
      series: { created: 1, existing: 0 },
      skipped: 0,
      withoutFile: 0,
      recurring: { templateSet: 0, withoutTemplate: 0 },
      refused: {},
      links: { planned: 3, created: 3, existing: 0, skipped: 0, refused: {} },
    });
    const listed = (await call(env, 'receipt_series.list'))['series'] as Array<Record<string, any>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ intervalMonths: 1, startDate: '2024-01-15', endDate: '2026-12-31', origin: 'import', receiptCount: 3 });
    const detail = await call(env, 'receipt_series.get', { id: listed[0]?.['id'] });
    expect(detail['file']).toMatchObject({ mimeType: 'application/pdf', source: 'import' });
    // a frozen receipt of a closed year and the draft in review both name the series
    expect((detail['receipts'] as Array<{ status: string }>).map((receipt) => receipt.status).sort()).toEqual(['imported', 'imported', 'needs_review']);
    const imported = (detail['receipts'] as Array<{ id: string; status: string }>).find((receipt) => receipt.status === 'imported');
    expect((await call(env, 'receipt.get', { id: imported?.id }))['series']).toEqual({ id: listed[0]?.['id'], name: 'Zzyzx Papier – Plover Vertrag' });
    const everyReceipt = (await call(env, 'receipt.list', { limit: 50 }))['receipts'] as Array<{ id: string; series: unknown }>;
    expect(everyReceipt.filter((receipt) => receipt.series !== null)).toHaveLength(3);
    // the document of the template is read as a file, with an entry in the file access log
    const file = await call(env, 'receipt_series.get_file', { seriesId: listed[0]?.['id'] });
    expect(file['mimeType']).toBe('application/pdf');
    expect(file['size']).toBeGreaterThan(0);
    expect(env.accessLog.entries.filter((entry) => entry.receiptSeriesId === listed[0]?.['id'])).toHaveLength(1);

    // a second run changes nothing
    const again = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(again.receiptSeries).toMatchObject({ series: { created: 0, existing: 1 }, links: { created: 0, existing: 3, skipped: 0 } });
    expect(((await call(env, 'receipt_series.list'))['series'] as unknown[]).length).toBe(1);
  });

  it('continues a run that was stopped between two links', async () => {
    const env = setup();
    const exported = seriesExport();
    let linkCalls = 0;
    await expect(
      applyPlan(
        planOf(exported),
        portsOf(env, exported, async (name, run) => {
          if (name === 'receipt_series.import_link' && (linkCalls += 1) === 2) throw new Error('stopped');
          return run();
        }),
      ),
    ).rejects.toThrow('stopped');
    expect((await call(env, 'receipt_series.list'))['series'][0]).toMatchObject({ receiptCount: 1 });
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.receiptSeries).toMatchObject({ series: { created: 0, existing: 1 }, links: { created: 2, existing: 1 } });
    expect((await call(env, 'receipt_series.list'))['series'][0]).toMatchObject({ receiptCount: 3 });
  });

  it('makes no series when no receipt of it exists, and counts it', async () => {
    const env = setup();
    const exported = seriesExport();
    const plan = planOf(exported);
    // the vouchers of the series are not part of what is applied: the series has nobody to join
    const emptied: ImportPlan = {
      ...plan,
      receipts: plan.receipts.filter((receipt) => !['6001', '6002'].includes(receipt.sourceId)),
      draftVouchers: plan.draftVouchers.filter((draft) => draft.sourceId !== '6003'),
      entries: plan.entries.filter((entry) => !['6001', '6002'].includes(entry.receiptSourceId ?? '')),
    };
    const applied = await applyPlan(emptied, portsOf(env, exported));
    expect(applied.receiptSeries).toMatchObject({ planned: 1, series: { created: 0, existing: 0 }, skipped: 1, links: { planned: 3, created: 0, skipped: 3 } });
    expect(applied.problems.find((problem) => problem.reason === 'receipt_series_not_applied')?.count).toBe(1);
    expect((await call(env, 'receipt_series.list'))['series']).toEqual([]);
  });

  it('puts counts, codes and kinds into the report and the run record, never a name or an id', async () => {
    const env = setup();
    const exported = seriesExport();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const real = buildReport(plan, 'applied', applied);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [formatReport(real), JSON.stringify(real), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Vertrag']) expect(everything, secret).not.toContain(secret);
    expect(everything).toContain('receipt series: 1 created');
    expect(run.counts['receiptSeries']).toMatchObject({ planned: 1 });
    for (const name of exported.files.keys()) expect(everything, name).not.toContain(name);
  });
});

/** The combination every position of the synthetic templates has (booking account 101, tax type custom, 20 %). */
const COMBINATION = combinationKey('101', 'custom', null, 2000);
const TARGETS = { [COMBINATION]: { category: 'XX:office', taxCodeKey: 'XX:std' } };

/** Templates in every state at the cut-over 2026-01-01; every one has a draft voucher made from it, so that the plan keeps its series. */
function runningExport(): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000');
  const made = (id: number, date: string, origin: number): void => void b.voucher({ id, date, status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], origin });
  // monthly, no end, the contract as a file: running, one document for all periods; the latest voucher is the second one
  b.recurringVoucher({ id: 7000, interval: 'P0Y1M', start: '2025-01-10', description: 'Plover Vertrag', file: samplePdf('contract'), positions: [{ account: 101, rate: 20, net: 10000, comment: 'Miete' }, { account: 101, rate: 20, net: 2500, comment: 'Betriebskosten' }] });
  made(7001, '2025-11-10', 7000);
  made(7002, '2025-12-10', 7000);
  // yearly, no file: running, one document per period
  b.recurringVoucher({ id: 7100, interval: 'P1Y', start: '2023-02-20' });
  made(7101, '2025-02-20', 7100);
  // ended before the cut-over
  b.recurringVoucher({ id: 7200, interval: 'P0Y1M', start: '2025-01-10', end: '2025-11-30' });
  made(7201, '2025-11-10', 7200);
  // the latest voucher is one day older than two intervals before the cut-over / exactly two intervals before it
  b.recurringVoucher({ id: 7300, interval: 'P0Y1M', start: '2025-01-31' });
  made(7301, '2025-10-31', 7300);
  b.recurringVoucher({ id: 7400, interval: 'P0Y1M', start: '2025-01-01' });
  made(7401, '2025-11-01', 7400);
  // an end date after the cut-over keeps it running; one before its first period does not
  b.recurringVoucher({ id: 7500, interval: 'P0Y1M', start: '2025-01-10', end: '2026-06-30' });
  made(7501, '2025-12-10', 7500);
  b.recurringVoucher({ id: 7600, interval: 'P0Y1M', start: '2025-01-10', end: '2026-01-05' });
  made(7601, '2025-12-10', 7600);
  // the month end: from the 31st on
  b.recurringVoucher({ id: 7700, interval: 'P0Y1M', start: '2025-01-31' });
  made(7701, '2025-12-31', 7700);
  b.recurringVoucher({ id: 7800, interval: 'P0Y1M', start: '2025-01-30' });
  made(7801, '2025-11-30', 7800);
  // a foreign currency template
  b.recurringVoucher({ id: 7900, interval: 'P0Y1M', start: '2025-01-10', currency: 'USD' });
  made(7901, '2025-12-10', 7900);
  // a voucher of the export that the plan keeps as nothing (a revenue voucher) still counts for the latest date
  b.recurringVoucher({ id: 8000, interval: 'P0Y1M', start: '2025-01-10' });
  made(8001, '2025-05-10', 8000);
  b.voucher({ id: 8002, date: '2025-12-12', direction: 'D', status: '1000', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 8000 });
  return b.build();
}

type Planned = ImportPlan['receiptSeries'][number];
const seriesOf = (plan: ImportPlan, id: string): Planned => plan.receiptSeries.find((series) => series.sourceId === id) as Planned;

describe('which templates keep running', () => {
  const plan = planOf(runningExport());

  it('takes a template without an end whose latest voucher is recent: the first period is that date plus the interval, one document for all periods with a file', () => {
    expect(seriesOf(plan, '7000').running).toEqual({ kind: 'standing', firstPeriod: '2026-01-10' });
  });

  it('takes a yearly template, per period without a file, and counts the interval from the latest voucher', () => {
    expect(seriesOf(plan, '7100').running).toEqual({ kind: 'per_period', firstPeriod: '2026-02-20' });
  });

  it('leaves out a template that has ended, and one whose latest voucher is older than two intervals before the cut-over', () => {
    expect(seriesOf(plan, '7200').running).toBeNull();
    expect(seriesOf(plan, '7300').running).toBeNull();
    // two intervals exactly: still running, and the grid reaches the cut-over day itself
    expect(seriesOf(plan, '7400').running).toEqual({ kind: 'per_period', firstPeriod: '2026-01-01' });
  });

  it('keeps an end date on or after the cut-over, and drops one that lies before the first period', () => {
    expect(seriesOf(plan, '7500').running).toEqual({ kind: 'per_period', firstPeriod: '2026-01-10' });
    expect(seriesOf(plan, '7600').running).toBeNull();
  });

  it('keeps the day of the month and clamps it to short months, from the date of the latest voucher', () => {
    expect(seriesOf(plan, '7700').running?.firstPeriod).toBe('2026-01-31');
    // 30 November + 1 = 30 December, + 2 = 30 January
    expect(seriesOf(plan, '7800').running?.firstPeriod).toBe('2026-01-30');
    expect(runningOf({ intervalMonths: 1, endDate: null, latest: '2026-01-31', cutover: '2026-02-01', hasFile: false })?.firstPeriod).toBe('2026-02-28');
    expect(runningOf({ intervalMonths: 3, endDate: null, latest: '2025-11-30', cutover: '2026-01-01', hasFile: false })?.firstPeriod).toBe('2026-02-28');
  });

  it('counts any voucher of the export made from the template, kept or not, and nothing dated on or after the cut-over', () => {
    // 8001 (2025-05-10) is the only one the plan keeps; 8002 (2025-12-12) is a revenue voucher it does not, and it decides
    expect(seriesOf(plan, '8000').running).toEqual({ kind: 'per_period', firstPeriod: '2026-01-12' });
    expect(runningOf({ intervalMonths: 1, endDate: null, latest: '2026-01-02', cutover: '2026-01-01', hasFile: false })).toBeNull();
    expect(runningOf({ intervalMonths: 1, endDate: null, latest: null, cutover: '2026-01-01', hasFile: false })).toBeNull();
  });

  it('is the grid of the series of the receipts package', () => {
    for (const [latest, months] of [['2025-11-30', 1], ['2025-12-31', 1], ['2025-08-31', 3], ['2025-02-28', 12], ['2024-02-29', 12]] as const) {
      const first = runningOf({ intervalMonths: months, endDate: null, latest, cutover: '2026-01-01', hasFile: false });
      const expected = [1, 2, 3, 4, 5].map((step) => periodAt(latest, months, step)).find((date) => date >= '2026-01-01');
      expect(first?.firstPeriod ?? null, `${latest} + ${months}`).toBe(expected ?? null);
    }
  });

  it('counts the templates that are not running with an info reason, and the running ones as without a template while there is no mapping', () => {
    const count = (reason: string): number => plan.problems.filter((problem) => problem.reason === reason).reduce((sum, problem) => sum + problem.count, 0);
    expect(plan.receiptSeries.filter((series) => series.running === null).map((series) => series.sourceId)).toEqual(['7200', '7300', '7600']);
    expect(count('receipt_series_not_running')).toBe(3);
    expect(count('receipt_series_template_incomplete')).toBe(plan.receiptSeries.length - 3);
    expect(seriesRecurringCounts(plan)).toMatchObject({ planned: plan.receiptSeries.length, notRunning: 3, withTemplate: 0 });
  });
});

describe('the template of a running series', () => {
  const plan = planOf(runningExport());

  it('takes supplier, VAT id, IBAN and the positions, and the category and tax code of the mapping for each', () => {
    const template = resolveSeriesTemplate(seriesOf(plan, '7000'), TARGETS);
    expect(template).toMatchObject({ supplierName: 'Zzyzx Papier', supplierVatId: 'ATU99887766', iban: 'AT611904300234573201', currency: 'EUR' });
    expect(template?.lines).toEqual([
      { description: 'Miete', categoryKey: 'XX:office', taxCodeKey: 'XX:std', net: 10000, tax: 2000, rateBp: 2000 },
      { description: 'Betriebskosten', categoryKey: 'XX:office', taxCodeKey: 'XX:std', net: 2500, tax: 500, rateBp: 2000 },
    ]);
  });

  it('has none when a position has no target, for a foreign currency, and for a series that does not run', () => {
    expect(resolveSeriesTemplate(seriesOf(plan, '7000'), {})).toBeNull();
    expect(resolveSeriesTemplate(seriesOf(plan, '7000'), { [combinationKey('101', 'custom', null, 1000)]: { category: 'XX:office', taxCodeKey: 'XX:red' } })).toBeNull();
    expect(seriesOf(plan, '7900').running).not.toBeNull();
    expect(seriesOf(plan, '7900').templateSource).toBeNull();
    expect(resolveSeriesTemplate(seriesOf(plan, '7900'), TARGETS)).toBeNull();
    expect(resolveSeriesTemplate(seriesOf(plan, '7200'), TARGETS)).toBeNull();
  });

  it('counts the running ones with and without a template', () => {
    expect(seriesRecurringCounts({ receiptSeries: plan.receiptSeries, accountTargets: TARGETS })).toMatchObject({ running: 8, withTemplate: 7, incomplete: 1, notRunning: 3 });
  });

  it('has none for a position the old system marked as an asset', () => {
    const series = seriesOf(plan, '7100');
    const source = series.templateSource as NonNullable<Planned['templateSource']>;
    expect(resolveSeriesTemplate({ ...series, templateSource: { ...source, lines: source.lines.map((line) => ({ ...line, asset: true })) } }, TARGETS)).toBeNull();
  });
});

describe('applying a series that keeps running', () => {
  const withTargets = (exported: SyntheticExport, targets: ImportPlan['accountTargets'] = TARGETS): ImportPlan => ({ ...planOf(exported), accountTargets: targets });
  const list = async (env: Env) => (await call(env, 'receipt_series.list', { limit: 100 }))['series'] as Array<Record<string, any>>;

  async function chart(env: Env): Promise<void> {
    await env.ledger.createAccount({ key: 'office', name: 'Office', kind: 'expense', templateKey: 'XX:office' });
  }

  it('hands kind, first period and template to the command, once, and a second run changes nothing', async () => {
    const env = setup();
    await chart(env);
    const exported = runningExport();
    const plan = withTargets(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.receiptSeries?.recurring).toEqual({ templateSet: 7, withoutTemplate: 1 });
    const listed = await list(env);
    expect(listed.filter((series) => series['kind'] !== null)).toHaveLength(7);
    const standing = listed.filter((series) => series['kind'] === 'standing');
    expect(standing).toHaveLength(1);
    const detail = await call(env, 'receipt_series.get', { id: standing[0]?.['id'] });
    expect(detail).toMatchObject({ kind: 'standing', firstPeriod: '2026-01-10', intervalMonths: 1, origin: 'import' });
    expect(detail['versions']).toHaveLength(1);
    expect(detail['versions'][0]).toMatchObject({ validFrom: '2026-01-10', supplierName: 'Zzyzx Papier', supplierVatId: 'ATU99887766', currency: 'EUR', dueDays: 0, paymentHints: { iban: 'AT611904300234573201' } });
    expect(detail['versions'][0].lines.map((line: any) => [line.description, line.taxCodeKey, line.net, line.tax, line.accountId === null])).toEqual([
      ['Miete', 'XX:std', 10000, 2000, false],
      ['Betriebskosten', 'XX:std', 2500, 500, false],
    ]);
    // the contract stays the document of the series, the version holds none
    expect(detail['file']).not.toBeNull();
    expect(detail['versions'][0].hasFile).toBe(false);
    // not running at the cut-over, or in a foreign currency: no kind, no template
    const bare = listed.filter((series) => series['kind'] === null);
    expect(bare.map((series) => series['versionCount'])).toEqual(bare.map(() => 0));
    expect(bare).toHaveLength(plan.receiptSeries.length - 7);

    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.receiptSeries?.recurring).toEqual({ templateSet: 0, withoutTemplate: 1 });
    const after = await list(env);
    expect(after.map((series) => [series['id'], series['kind'], series['firstPeriod'], series['versionCount']])).toEqual(listed.map((series) => [series['id'], series['kind'], series['firstPeriod'], series['versionCount']]));
  });

  it('completes a bare series of an earlier run, and never changes one that has a kind and a template', async () => {
    const env = setup();
    await chart(env);
    const exported = runningExport();
    // the earlier run had no confirmed targets: every series comes in bare
    await applyPlan(withTargets(exported, {}), portsOf(env, exported));
    const bare = await list(env);
    expect(bare.every((series) => series['kind'] === null && series['versionCount'] === 0)).toBe(true);

    const completed = await applyPlan(withTargets(exported), portsOf(env, exported));
    expect(completed.receiptSeries).toMatchObject({ series: { created: 0, existing: bare.length }, recurring: { templateSet: 7, withoutTemplate: 1 } });
    const done = await list(env);
    expect(done.filter((series) => series['kind'] !== null)).toHaveLength(7);
    expect(done.every((series) => series['versionCount'] === (series['kind'] === null ? 0 : 1))).toBe(true);

    // a person adds a version; a later run with other targets leaves the series as it is
    const standing = done.find((series) => series['kind'] === 'standing') as Record<string, any>;
    await call(env, 'receipt_series.set_template', { seriesId: standing['id'], validFrom: '2026-06-01', currency: 'EUR', lines: [{ description: 'Neu', accountId: null, taxCodeKey: null, net: 1, tax: 0 }] });
    const other = await applyPlan(withTargets(exported, { [COMBINATION]: { category: 'XX:office', taxCodeKey: 'XX:red' } }), portsOf(env, exported));
    expect(other.receiptSeries?.recurring.templateSet).toBe(0);
    const detail = await call(env, 'receipt_series.get', { id: standing['id'] });
    expect(detail['versions']).toHaveLength(2);
    expect(detail['versions'][0].lines.map((line: any) => line.taxCodeKey)).toEqual(['XX:std', 'XX:std']);
  });

  it('brings a running series in without a template, and counts it, when the chart lacks its category', async () => {
    const env = setup();
    const exported = runningExport();
    const applied = await applyPlan(withTargets(exported), portsOf(env, exported));
    expect(applied.receiptSeries?.recurring).toEqual({ templateSet: 0, withoutTemplate: 8 });
    // the run counts the seven whose template the chart cannot carry; the plan (its own list) counted the one it cannot resolve
    expect(applied.problems.find((problem) => problem.reason === 'receipt_series_template_incomplete')?.count).toBe(7);
    expect((await list(env)).every((series) => series['kind'] === null)).toBe(true);
  });

  it('takes no value of a template into the report', async () => {
    const env = setup();
    await chart(env);
    const exported = runningExport();
    const plan = withTargets(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    const text = [formatReport(buildReport(plan, 'dry_run')), formatReport(buildReport(plan, 'applied', applied)), JSON.stringify(applied)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Vertrag', 'Betriebskosten', 'Miete']) expect(text, secret).not.toContain(secret);
    expect(text).toContain('still running at the cut-over');
  });
});
