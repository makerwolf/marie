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
import { CONTACT_STORE, registerContactImportCommands } from '@marie/invoicing';
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { toyContactChecks, toyIdentifiers, inMemoryContactStore } from './contact-testing.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { parseIntervalMonths } from './receipt-series.js';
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
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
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
    expect(report.planned.receiptSeries).toEqual({ planned: 1, links: 3 });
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
