/**
 * The receipts of open years (ADR-0022, section 3, part 2), against the command layer with in-memory stores: every state a
 * planned receipt can come in (unpaid, paid, in review), the checks before anything is written (category, tax code), a second
 * run, a run that is stopped after any step and continued, refusals of the commands, reverse charge, and what a report may hold.
 * The same on PostgreSQL with the Austrian module is in `packages/server/src/import-sevdesk.db.test.ts`.
 */
import {
  BANK_STATEMENT_STORE,
  InMemoryBankStatementRepository,
  registerBankImportCommands,
  registerBankMatchingCommands,
  registerBankStatementCommands,
  type BankLinkEnvironment,
} from '@marie/bank';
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
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type SourceRef, type TaxCode } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore } from '@marie/files';
import {
  BANK_ACCOUNT_STORE,
  FILING_STORE,
  FX_RATE_STORE,
  IMPORT_STORE,
  InMemoryBankAccountRepository,
  InMemoryFxRateRepository,
  InMemoryFilingRepository,
  InMemoryImportRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerBankAccountCommands,
  registerImportCommands,
  registerLedgerCommands,
  registerTaxProfileCommands,
  registerVatReturnCommands,
} from '@marie/ledger';
import { ARCHIVED_INVOICE_STORE, createInMemoryArchive, registerArchiveCommands, CONTACT_STORE, ORGANIZATION_PROFILE_STORE, registerContactImportCommands } from '@marie/invoicing';
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { ZERO_RATE_REINTERPRETED_NOTE, accountCombinations, applyAccountMapping, parseAccountMapping, buildAccountMappingTemplate, type OpenYearCountry } from './account-mapping.js';
import { applyBankMapping, buildBankMappingTemplate, checkAccountsUsedBy, parseBankMapping, summarizeCheckAccounts } from './bank-mapping.js';
import { toyContactChecks, toyIdentifiers, inMemoryContactStore } from './contact-testing.js';
import { applyDecisions } from './decisions.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { planSettlements } from './settlements.js';
import { applyPlan, RunnerError, type RunnerPorts } from './runner.js';
import { BANK_IBAN, ExportBuilder, FIXTURE_SECRETS, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-29', reviewedByTaxAdvisor: false };

const taxCode = (key: string, over: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 2000, validFrom: '2024-01-01', source, ...over });
const CODES: readonly TaxCode[] = [
  taxCode('XX:std'),
  taxCode('XX:red', { rate: 1000 }),
  taxCode('XX:zero', { rate: 0, category: 'exempt' }),
  taxCode('XX:rc', { category: 'reverse_charge', inputDeductible: true }),
  taxCode('XX:out', { direction: 'output' }),
];

/** A country that is not any real one: a few tax codes, the periods of 2024 on, a retention period of seven years. */
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2024-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => CODES,
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.supplyDate ?? input.paymentDate, assumed: false, source }),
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

/** The toy module with a rate date that throws for a supply date outside its range (2026 on), like a real module. */
const strictToy: CountryModule = {
  ...toy,
  tax: {
    ...toy.tax,
    rateDate: (input) => {
      for (const date of [input.paymentDate, ...(input.supplyDate === undefined ? [] : [input.supplyDate])]) if (date < '2026-01-01') throw new OutsideKnowledgeError('XX', date, '2026-01-01', '2030-12-31');
      return { date: input.supplyDate ?? input.paymentDate, assumed: input.supplyDate === undefined, source };
    },
  },
};

/** The port of the plan for open years, over the toy module; `codes` narrows what the port lists. */
function portOf(codes: (on: string) => readonly TaxCode[] = () => CODES): OpenYearCountry {
  return {
    knowledgeFrom: '2026-01-01',
    knowledgeUntil: '2026-12-31',
    taxCodes: (on) =>
      codes(on).map((code) => ({
        key: code.key,
        direction: code.direction,
        rateBp: code.rate,
        reverseCharge: code.category === 'reverse_charge' || code.category === 'intra_community',
        inputDeductible: code.inputDeductible ?? true,
        validFrom: code.validFrom,
        validUntil: code.validUntil ?? null,
        label: null,
      })),
    expenseCategories: () => [
      { key: 'XX:office', label: null },
      { key: 'XX:travel', label: null },
    ],
    incomeCategories: () => [{ key: 'XX:sales', label: null }],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
}

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write', 'bank:read', 'bank:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-29T10:00:00Z') });

interface Setup {
  /** Accounts the chart lacks or has archived, for the checks before the receipts. */
  readonly withoutCategory?: string;
  readonly archivedCategory?: string;
  readonly incomeCategory?: string;
  /** The chart has an account with the system role `cash`. */
  readonly cashAccount?: boolean;
  /** The module's rate date refuses a supply date before 2026, as the Austrian one does outside its range. */
  readonly strictSupply?: boolean;
}

async function setup(options: Setup = {}) {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const receipts = new InMemoryReceiptRepository(ledger);
  const imports = new InMemoryImportRepository();
  const archive = createInMemoryArchive();
  // no rate stored and none fetched: a booking by MARIE's rules for a foreign voucher is refused (fx_rate_missing)
  const fxRates = new InMemoryFxRateRepository();
  const contacts = inMemoryContactStore();
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
  const taxProfiles = new InMemoryTaxProfileRepository();
  const entryStatus = async (entryId: string) => {
    const entry = await ledger.getEntry(entryId);
    if (entry === undefined) return 'gone' as const;
    if (entry.status === 'draft') return 'draft' as const;
    const all = await ledger.listEntries({ limit: 1000 });
    return all.some((candidate) => candidate.reversesEntryId === entryId && candidate.status === 'posted') ? ('reversed' as const) : ('posted' as const);
  };
  const statements = new InMemoryBankStatementRepository({
    entryStatus,
    entryMovement: async (entryId, bankAccountId) => {
      const account = await banks.get(bankAccountId);
      const entry = await ledger.getEntry(entryId);
      if (account === undefined || entry === undefined) return 0;
      return entry.lines.filter((line) => line.accountId === account.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    },
    entryOrigin: async (entryId) => {
      const receiptId = (await ledger.getEntry(entryId))?.lines.find((line) => line.receiptId !== undefined)?.receiptId;
      return receiptId === undefined ? null : { kind: 'receipt' as const, id: receiptId };
    },
  } satisfies BankLinkEnvironment);
  const banks = new InMemoryBankAccountRepository((bankAccountId, seam) => statements.seamConflicts(bankAccountId, seam));
  // the chart of the organization: the bank, the tax accounts of the posting policy and two categories
  await ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset', systemRole: 'bank' });
  if (options.cashAccount === true) await ledger.createAccount({ key: 'cash', name: 'Cash', kind: 'asset', systemRole: 'cash' });
  await ledger.createAccount({ key: 'vat_input', name: 'Input tax', kind: 'asset', systemRole: 'vat_input' });
  await ledger.createAccount({ key: 'vat_payable', name: 'VAT payable', kind: 'liability', systemRole: 'vat_payable' });
  await ledger.createAccount({ key: 'private', name: 'Private', kind: 'equity', systemRole: 'private' });
  if (options.withoutCategory !== 'XX:office') await ledger.createAccount({ key: 'office', name: 'Office', kind: options.incomeCategory === 'XX:office' ? 'income' : 'expense', templateKey: 'XX:office' });
  await ledger.createAccount({ key: 'sales', name: 'Sales', kind: 'income', templateKey: 'XX:sales' });
  const travel = await ledger.createAccount({ key: 'travel', name: 'Travel', kind: 'expense', templateKey: 'XX:travel' });
  if (options.archivedCategory === 'XX:travel') await ledger.setAccountActive(travel.id, false);
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [FILING_STORE, filings],
          [TAX_PROFILE_STORE, taxProfiles],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
          [RECEIPT_STORE, receipts],
          [FX_RATE_STORE, fxRates],
          [IMPORT_STORE, imports],
          [CONTACT_STORE, contacts],
          [ORGANIZATION_PROFILE_STORE, { current: async () => undefined } as never],
          [BANK_ACCOUNT_STORE, banks],
          [BANK_STATEMENT_STORE, statements],
          [ARCHIVED_INVOICE_STORE, archive],
          [FILE_STORE, files],
          [FILE_ACCESS_LOG, new InMemoryFileAccessLog(ORG)],
          [FILE_LOCATOR, { locate: async (fileId: string) => statements.locateFile(fileId) }],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(options.strictSupply === true ? strictToy : toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerBankStatementCommands(registry, countries);
  registerBankMatchingCommands(registry, countries);
  registerImportCommands(registry);
  registerArchiveCommands(registry, countries);
  registerContactImportCommands(registry, countries);
  registerBankImportCommands(registry);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const env = { ledger, receipts, imports, statements, banks, files, audit, executor, registry };
  await call(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  return env;
}
type Env = Awaited<ReturnType<typeof setup>>;

async function call(env: Pick<Env, 'executor'>, name: string, input: unknown = {}): Promise<Record<string, any>> {
  const result = await env.executor.execute(name, input, context());
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
}

const UNTIL = '2026-11-30';

/** The synthetic open-year export with a few more vouchers for the cases below. */
function exportOf(extend?: (builder: Parameters<NonNullable<Parameters<typeof openYearExport>[0]>>[0]) => void): SyntheticExport {
  return openYearExport((b) => {
    // paid, but the transaction cannot be read: it is not stored
    b.transaction(330, 201, '2026-06-15', { amount: 'not a number' });
    b.voucher({ id: 7030, date: '2026-06-10', positions: [{ account: 101, rate: 20, net: 10000 }], file: null });
    b.link({ object: 'Voucher', documentId: 7030, transaction: 330, amount: 12000, date: '2026-06-15' });
    // paid on a transaction that is smaller than the receipt: the match is refused
    b.transaction(331, 201, '2026-06-16', { amount: -5000 });
    b.voucher({ id: 7031, date: '2026-06-11', positions: [{ account: 101, rate: 20, net: 10000 }], file: null });
    b.link({ object: 'Voucher', documentId: 7031, transaction: 331, amount: 12000, date: '2026-06-16' });
    extend?.(b);
  });
}

function planOf(exported: SyntheticExport, options: { codes?: (on: string) => readonly TaxCode[]; mapping?: (row: Record<string, unknown>) => void; cash?: boolean; foreign?: 'as_booked' | 'marie' } = {}): ImportPlan {
  const data = toExportData(exported);
  const base = buildPlan(data, fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks, ...(options.foreign !== undefined && { foreignCurrencyOpenYears: options.foreign }) });
  const bankFile = structuredClone(buildBankMappingTemplate(data, UNTIL)) as unknown as { checkAccounts: Array<Record<string, any>> };
  const alpha = bankFile.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;
  alpha['target'] = 'bank_account';
  alpha['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
  (bankFile.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>)['target'] = options.cash === true ? 'cash' : 'none';
  const withBank = applyBankMapping(base, parseBankMapping(bankFile, summarizeCheckAccounts(data, UNTIL), { until: UNTIL, closedThroughYear: 2025, usedByPayments: checkAccountsUsedBy(base) }));
  const country = portOf(options.codes);
  const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(withBank, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of template.combinations) {
    row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    options.mapping?.(row);
  }
  return applyAccountMapping(withBank, parseAccountMapping(template, accountCombinations(withBank, country), country, { until: UNTIL, closedThroughYear: 2025 }), country);
}

function portsOf(
  env: Env,
  exported: SyntheticExport,
  options: { country?: OpenYearCountry; wrap?: (name: string, input: unknown, run: () => Promise<ExecutionResult>) => Promise<ExecutionResult> } = {},
): RunnerPorts {
  const wrap = options.wrap ?? ((_name, _input, run) => run());
  return {
    execute: (name, input) => wrap(name, input, () => env.executor.execute(name, input, context())),
    readFile: async (name) => {
      const bytes = exported.files.get(name);
      if (bytes === undefined) throw new Error('no such file');
      return bytes;
    },
    readTransactionFile: async () => {
      const rows = exported.resources.checkAccountTransactions;
      return new TextEncoder().encode(JSON.stringify({ total: rows.length, objects: rows }));
    },
    openYearCountry: options.country ?? portOf(),
  };
}

const problemsOf = (applied: { problems: ReadonlyArray<{ reason: string; kind: string; count: number }> }, reason: string, kind?: string): number =>
  applied.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);

const receiptsOf = async (env: Env) => {
  const listed = (await call(env, 'receipt.list', { limit: 200 }))['receipts'] as Array<Record<string, any>>;
  return Promise.all(listed.map(async (receipt) => call(env, 'receipt.get', { id: receipt['id'] })));
};
const byNumber = (receipts: ReadonlyArray<Record<string, any>>, number: string): Record<string, any> => receipts.find((receipt) => receipt['documentNumber'] === number) as Record<string, any>;

/** What a run made of the open part, without ids and times. */
async function snapshot(env: Env) {
  const receipts = await receiptsOf(env);
  const entries = ((await call(env, 'journal.list', { limit: 200 }))['entries'] as Array<{ id: string }>);
  const detailed = await Promise.all(entries.map((entry) => call(env, 'journal.get', { id: entry.id })));
  const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
  const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: banks[0]?.['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
  return {
    receipts: receipts.map((receipt) => [receipt['documentNumber'], receipt['status'], receipt['origin'], receipt['lines'].map((line: any) => [line.accountId === null ? null : 'a', line.taxCodeKey, line.net, line.tax, line.rateBpSnapshot]), receipt['files'].length, receipt['entries'].map((entry: any) => [entry.status, entry.entryDate])]).sort(),
    entries: detailed.map((entry) => [entry['entryDate'], entry['status'], entry['sourceType'], entry['lines'].map((line: any) => line.amount)]).sort(),
    transactions: transactions.map((transaction) => [transaction['bankReference'], transaction['state'], transaction['links'].map((link: any) => [link.entryStatus, link.amount])]),
    files: env.files.size,
    references: ((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', limit: 1000 }))['references'] as unknown[]).length,
  };
}

describe('a run with the plan for open years', () => {
  it('makes ordinary receipts: unpaid ones ready, paid ones booked and posted through their stored transaction', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    expect(plan.openReceipts.map((receipt) => `${receipt.sourceId}:${receipt.state}`).sort()).toEqual(['7001:unpaid', '7002:paid', '7006:unpaid', '7007:unpaid', '7011:unpaid', '7013:unpaid', '7015:paid', '7030:paid', '7031:paid']);
    const applied = await applyPlan(plan, portsOf(env, exported));

    expect(applied.status).toBe('completed');
    // the closed part is as before (one voucher of 2025 is not there: this export has none), nothing of the open part closes a year
    expect(applied.yearsClosed).toEqual([]);
    expect(applied.open?.stopped).toBe(false);
    expect(applied.open?.years).toEqual([
      { year: 2026, receipts: { created: 9, existing: 0 }, ready: 7, inReview: 0, booked: 2, other: 0, refused: { 'rejected:amount_exceeds_remaining': 1 } },
    ]);
    expect(problemsOf(applied, 'bank_match_transaction_missing', 'receipt')).toBe(1);
    expect(problemsOf(applied, 'open_receipt_not_booked', 'receipt')).toBe(2);
    expect(problemsOf(applied, 'rejected:amount_exceeds_remaining', 'receipt')).toBe(1);

    const receipts = await receiptsOf(env);
    expect(receipts).toHaveLength(9);
    expect(receipts.every((receipt) => receipt['origin'] === 'import')).toBe(true);
    // ordinary: not frozen, not `imported`; the lines carry the category and tax code the mapping chose
    expect(receipts.map((receipt) => receipt['status']).sort()).toEqual(['booked', 'booked', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready']);
    // the unpaid revenue voucher is an income receipt of kind other, ready, on an income category (ADR-0045 slice 4)
    expect(byNumber(receipts, 'RN-7011')).toMatchObject({ direction: 'income', kind: 'other', status: 'ready', origin: 'import', netTotal: 20000, taxTotal: 4000 });
    expect(receipts.filter((receipt) => receipt['direction'] === 'income')).toHaveLength(1);
    const paid = byNumber(receipts, 'RN-7002');
    expect(paid).toMatchObject({ status: 'booked', origin: 'import', supplierName: 'Zzyzx Papier', issueDate: '2026-03-05', netTotal: 10000, taxTotal: 2000, grossTotal: 12000, reviewedBy: { type: 'user', id: 'u1' } });
    expect(paid['lines']).toEqual([expect.objectContaining({ taxCodeKey: 'XX:std', net: 10000, tax: 2000, rateBpSnapshot: 2000 })]);
    expect(paid['files']).toHaveLength(1);
    expect(paid['files'][0]).toMatchObject({ source: 'import', retainUntil: '2033-12-31' });
    expect(paid['entries']).toEqual([expect.objectContaining({ status: 'posted', entryDate: '2026-03-10' })]);
    expect(byNumber(receipts, 'RN-7001')).toMatchObject({ status: 'ready', journalEntryId: null, entries: [] });
    expect(byNumber(receipts, 'RN-7015')['files']).toHaveLength(0);
    

    // the entry is an ordinary entry: made by the receipt, posted, on the bank account, with the tax of the posting policy
    const entry = await call(env, 'journal.get', { id: paid['entries'][0].id });
    expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-03-10' });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    expect(entry['lines'].find((line: any) => line.accountId === bank['ledgerAccountId'])).toMatchObject({ amount: -12000 });
    expect(entry['lines'].filter((line: any) => line.tax !== undefined && line.tax !== null)[0]).toMatchObject({ tax: { code: 'XX:std', rateBp: 2000, baseAmount: 10000, amount: 2000 } });

    // the stored bank transactions: matched where the receipt is booked, open where it is not
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const state = (key: string) => (transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>)['state'];
    expect(state('sevdesk:301')).toBe('matched');
    expect(state('sevdesk:307')).toBe('matched');
    expect(state('sevdesk:331')).toBe('open');
    expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:330')).toBeUndefined();
    // closed parts are not touched: the run recorded the open years in its counts
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run.counts.open.years[0]).toMatchObject({ year: 2026, booked: 2 });
  });

  it('lets the person edit, reject, reopen, book and post such a receipt like any other', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const receipts = await receiptsOf(env);
    const unpaid = byNumber(receipts, 'RN-7001');

    // an edit moves a ready receipt back to review; it is marked ready again
    const edited = await call(env, 'receipt.update', { id: unpaid['id'], supplierName: 'Zzyzx Papier GmbH' });
    expect(edited).toMatchObject({ status: 'needs_review', origin: 'import', supplierName: 'Zzyzx Papier GmbH' });
    expect(await call(env, 'receipt.mark_ready', { id: unpaid['id'] })).toMatchObject({ status: 'ready' });
    // reject and reopen
    expect(await call(env, 'receipt.reject', { id: unpaid['id'], reason: 'not mine' })).toMatchObject({ status: 'rejected' });
    expect(await call(env, 'receipt.reopen', { id: unpaid['id'] })).toMatchObject({ status: 'needs_review' });
    await call(env, 'receipt.mark_ready', { id: unpaid['id'] });
    // book it by hand: a draft entry, posted, the receipt is booked
    const booked = await call(env, 'receipt.book', { id: unpaid['id'], paymentDate: '2026-11-20', paymentAccount: 'bank' });
    expect(booked['entry']).toMatchObject({ status: 'draft', entryDate: '2026-11-20' });
    expect(booked['receipt']).toMatchObject({ status: 'ready', origin: 'import' });
    await call(env, 'journal.post', { id: booked['entry'].id });
    expect(await call(env, 'receipt.get', { id: unpaid['id'] })).toMatchObject({ status: 'booked' });
    // a booked one is frozen, as every booked receipt
    const refusal = await env.executor.execute('receipt.update', { id: unpaid['id'], supplierName: 'x' }, context());
    expect(refusal).toMatchObject({ status: 'rejected', code: 'frozen' });
    // and the entry can be reversed, which releases the receipt
    await call(env, 'journal.reverse', { id: booked['entry'].id });
    expect(await call(env, 'receipt.get', { id: unpaid['id'] })).toMatchObject({ status: 'ready' });
  });

  it('matches a bank transaction of a later bank file to an unpaid receipt the ordinary way', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const unpaid = byNumber(await receiptsOf(env), 'RN-7001');
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    // a statement of the new time: after the seam
    const file = await env.statements.insertFile({ sha256: 'a'.repeat(64), size: 1, mimeType: 'text/csv', originalName: 'new.csv', storageKey: 'aa/' + 'a'.repeat(64), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: bank['id'], fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 1, addedCount: 1, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const [transaction] = await env.statements.insertTransactions([
      { bankAccountId: bank['id'], statementId: statement.id, dedupeKey: 'new-1', bookingDate: '2026-12-03', valueDate: null, amount: -12000, currency: 'EUR', counterpartyName: 'Zzyzx Papier', counterpartyIban: null, remittance: 'RN-7001', endToEndId: null, bankReference: null, details: [] },
    ]);
    const suggestions = (await call(env, 'bank_transaction.suggest', { id: (transaction as { id: string }).id }))['suggestions'] as Array<Record<string, any>>;
    expect(suggestions[0]).toMatchObject({ kind: 'receipt', id: unpaid['id'], openAmount: 12000 });
    const matched = await call(env, 'bank_transaction.match', { id: (transaction as { id: string }).id, target: { receiptId: unpaid['id'] } });
    expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-12-03' });
    await call(env, 'journal.post', { id: matched['entry'].id });
    expect(await call(env, 'receipt.get', { id: unpaid['id'] })).toMatchObject({ status: 'booked' });
    expect((await call(env, 'bank_transaction.get', { id: (transaction as { id: string }).id }))['transaction']).toMatchObject({ state: 'matched' });
  });

  it('changes nothing when it runs again', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await snapshot(env);
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await snapshot(env)).toEqual(before);
    expect(second.open?.years).toEqual([
      { year: 2026, receipts: { created: 0, existing: 9 }, ready: 7, inReview: 0, booked: 2, other: 0, refused: { 'rejected:amount_exceeds_remaining': 1 } },
    ]);
    expect(second.receipts.created).toBe(0);
    // the unpaid and the refused ones are still listed as flagged; nothing was made
    expect(problemsOf(second, 'open_receipt_not_booked')).toBe(2);
  });

  it('does not book again what a person released, and leaves what a person changed alone', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const receipts = await receiptsOf(env);
    const paid = byNumber(receipts, 'RN-7002');
    await call(env, 'journal.reverse', { id: paid['entries'][0].id });
    await call(env, 'receipt.update', { id: byNumber(receipts, 'RN-7001')['id'], supplierName: 'Changed' });
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await call(env, 'receipt.get', { id: paid['id'] })).toMatchObject({ status: 'ready', journalEntryId: null });
    expect((await call(env, 'receipt.get', { id: paid['id'] }))['entries']).toHaveLength(2);
    expect(second.open?.years[0]).toMatchObject({ booked: 1, inReview: 1 });
    expect(await call(env, 'receipt.get', { id: byNumber(receipts, 'RN-7001')['id'] })).toMatchObject({ status: 'needs_review', supplierName: 'Changed' });
  });

  describe('stopped after any step and continued', () => {
    const steps = ['receipt.import_open', 'import.find_bank_transaction', 'bank_transaction.match', 'journal.post'] as const;
    for (const step of steps) {
      it(`after ${step} was interrupted once, a second run ends in the state of one clean run`, async () => {
        const clean = await setup();
        const exported = exportOf();
        await applyPlan(planOf(exported), portsOf(clean, exported));
        const expected = await snapshot(clean);

        const env = await setup();
        let failed = false;
        const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
          if (name === step && !failed) {
            failed = true;
            return Promise.reject(new Error('interrupted'));
          }
          return run();
        };
        await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
        expect(failed).toBe(true);
        // the run was recorded as failed and nothing is half made: whatever is there is consistent
        const runs = (await call(env, 'import.list_runs', {}))['runs'] as Array<Record<string, any>>;
        expect(runs[0]).toMatchObject({ status: 'failed' });
        const resumed = await applyPlan(planOf(exported), portsOf(env, exported));
        expect(resumed.status).toBe('completed');
        expect(await snapshot(env)).toEqual(expected);
      });
    }

    it('after an interruption of the posting a draft entry is there, and the next run posts it', async () => {
      const env = await setup();
      const exported = exportOf();
      let seen = 0;
      const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
        if (name === 'journal.post') {
          seen += 1;
          if (seen === 1) return Promise.reject(new Error('interrupted'));
        }
        return run();
      };
      await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
      const middle = byNumber(await receiptsOf(env), 'RN-7002');
      expect(middle).toMatchObject({ status: 'ready' });
      expect(middle['journalEntryId']).not.toBeNull();
      expect(middle['entries']).toEqual([expect.objectContaining({ status: 'draft' })]);
      await applyPlan(planOf(exported), portsOf(env, exported));
      expect(byNumber(await receiptsOf(env), 'RN-7002')).toMatchObject({ status: 'booked' });
    });
  });

  describe('before anything of the open part is written', () => {
    it('stops the open part when a category is not in the chart, and still applies the closed part', async () => {
      const env = await setup({ withoutCategory: 'XX:office' });
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.open).toMatchObject({ stopped: true });
      expect(problemsOf(applied, 'open_category_missing', 'account')).toBe(1);
      expect(problemsOf(applied, 'open_part_not_applied', 'year')).toBe(1);
      expect(await receiptsOf(env)).toHaveLength(0);
      expect(applied.status).toBe('completed');
      // nothing of the open part: no receipt, no external reference to a voucher of an open year
      expect(((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'voucher', limit: 100 }))['references'] as unknown[]).length).toBe(0);
      // a run with the category in the chart applies it
      const fixed = await setup();
      expect((await applyPlan(planOf(exported), portsOf(fixed, exported))).open?.stopped).toBe(false);
    });

    it('stops it when the account of a category is archived, or is not an expense category', async () => {
      const exported = exportOf();
      const archivedEnv = await setup({ archivedCategory: 'XX:travel' });
      // the plan uses the travel category for the 10 % rows
      const archived = await applyPlan(planOf(exported, { mapping: (row) => (row['ratePercent'] === 10 ? (row['category'] = 'XX:travel') : undefined) }), portsOf(archivedEnv, exported));
      expect(archived.open?.stopped).toBe(true);
      expect(problemsOf(archived, 'open_category_archived', 'account')).toBe(1);
      expect(await receiptsOf(archivedEnv)).toHaveLength(0);
      const incomeEnv = await setup({ incomeCategory: 'XX:office' });
      const income = await applyPlan(planOf(exported), portsOf(incomeEnv, exported));
      expect(problemsOf(income, 'open_category_not_expense', 'account')).toBe(1);
      expect(income.open?.stopped).toBe(true);
    });

    it('stops it when a tax code is not valid on the payment date, or on the date the booking takes for the rate', async () => {
      const exported = exportOf();
      // the mapping was checked against a country that lists the code for the whole year; the apply step asks again on the payment dates
      const narrow = portOf((on) => CODES.filter((code) => code.key !== 'XX:std' || on <= '2026-03-09'));
      const env = await setup();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { country: narrow }));
      expect(applied.open?.stopped).toBe(true);
      // the receipts that a booking or their own date puts after 9 March: 7002 (paid on 10 March), 7011 (the income receipt, dated in June), 7013 (dated in July), 7015, 7030, 7031
      expect(problemsOf(applied, 'open_tax_code_invalid', 'receipt')).toBe(6);
      expect(await receiptsOf(env)).toHaveLength(0);
      // and when the rate date throws (outside the knowledge range): the paid receipts, which are the ones that ask for it
      const outside: OpenYearCountry = { ...portOf(), rateDate: () => { throw new OutsideKnowledgeError('XX', '2026-03-10', '2030-01-01', '2030-12-31'); } };
      const other = await setup();
      expect(problemsOf(await applyPlan(planOf(exported), portsOf(other, exported, { country: outside })), 'open_tax_code_invalid', 'receipt')).toBe(4);
    });

    it('refuses a plan with receipts of open years and no country to check them against, before the run is recorded', async () => {
      const env = await setup();
      const exported = exportOf();
      const { openYearCountry: _country, ...ports } = portsOf(env, exported);
      await expect(applyPlan(planOf(exported), ports)).rejects.toThrow(/no country/);
      expect(((await call(env, 'import.list_runs', {}))['runs'] as unknown[]).length).toBe(0);
    });
  });

  it('leaves a receipt that does not pass the checks in review, counted, and does not book it', async () => {
    const env = await setup();
    // a position whose tax has the other sign than its net: the check of a receipt refuses it, the source is consistent
    const exported = exportOf((b) => {
      b.transaction(340, 201, '2026-07-05', { amount: -8000 });
      b.voucher({ id: 7040, date: '2026-07-01', positions: [{ account: 101, rate: 20, net: 10000 }], extra: { sumTax: '-20.00', sumGross: '80.00' }, file: null });
      b.link({ object: 'Voucher', documentId: 7040, transaction: 340, amount: 8000, date: '2026-07-05' });
    });
    for (const position of exported.resources.voucherPositions as Array<Record<string, any>>) {
      if (position['voucher'].id === '7040') Object.assign(position, { sumTax: '-20.00', sumGross: '80.00' });
    }
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(problemsOf(applied, 'open_receipt_needs_review', 'receipt')).toBe(1);
    const review = byNumber(await receiptsOf(env), 'RN-7040');
    expect(review).toMatchObject({ status: 'needs_review', origin: 'import', journalEntryId: null, entries: [] });
    expect(review['checks'].map((check: any) => check.code)).toContain('line_sign_mismatch');
    expect(applied.open?.years[0]).toMatchObject({ inReview: 1, booked: 2 });
    // a person fixes it and books it the ordinary way
    await call(env, 'receipt.update', { id: review['id'], lines: [{ description: 'x', accountId: review['lines'][0].accountId, taxCodeKey: 'XX:std', net: 10000, tax: 2000 }] });
    expect(await call(env, 'receipt.mark_ready', { id: review['id'] })).toMatchObject({ status: 'ready' });
  });

  it('makes the receipt of a decision as an ordinary receipt that stays in review, not booked, with no payment imported', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      // a voucher with two payments and a file: held for its payments; it comes in by a decision
      b.transaction(360, 201, '2026-07-07', { amount: -6000 }).transaction(361, 201, '2026-07-08', { amount: -6000 });
      b.voucher({ id: 7060, date: '2026-07-03', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('o7060') });
      b.link({ object: 'Voucher', documentId: 7060, transaction: 360, amount: 6000, date: '2026-07-07' });
      b.link({ object: 'Voucher', documentId: 7060, transaction: 361, amount: 6000, date: '2026-07-08' });
    });
    const planned = planOf(exported);
    expect(planned.exceptions.find((exception) => exception.sourceId === '7060')).toMatchObject({ reason: 'open_receipt_part_payments', hasFile: true });
    const decided = applyDecisions(planned, [{ sourceKind: 'voucher', sourceId: '7060', reason: 'open_receipt_part_payments', choice: 'as_receipt_for_review' }], portOf());
    expect(decided).toMatchObject({ stale: 0, unknown: 0 });
    const plan = decided.plan;
    const withoutDecision = await setup();
    const reference = await applyPlan(planned, portsOf(withoutDecision, exported));

    const applied = await applyPlan(plan, portsOf(env, exported));
    const receipt = byNumber(await receiptsOf(env), 'RN-7060');
    // an ordinary receipt of origin import with its file and lines; it would pass the checks of a ready receipt, and is in review all the same
    expect(receipt).toMatchObject({ status: 'needs_review', origin: 'import', journalEntryId: null, entries: [], grossTotal: 12000 });
    expect(receipt['files']).toHaveLength(1);
    expect(receipt['checks'].filter((check: any) => check.severity === 'error')).toEqual([]);
    // the counts add up: one more receipt than without the decision, in review, none booked for it, and no flag for the checks
    const [before, after] = [reference.open?.years[0], applied.open?.years[0]];
    expect(after?.receipts.created).toBe((before?.receipts.created ?? 0) + 1);
    expect(after).toMatchObject({ inReview: (before?.inReview ?? 0) + 1, booked: before?.booked, ready: before?.ready });
    expect(problemsOf(applied, 'open_receipt_needs_review', 'receipt')).toBe(problemsOf(reference, 'open_receipt_needs_review', 'receipt'));
    expect(problemsOf(plan, 'open_receipt_by_decision', 'voucher')).toBe(1);
    // a person completes it and books it with the ordinary commands
    expect(await call(env, 'receipt.mark_ready', { id: receipt['id'] })).toMatchObject({ status: 'ready' });
    // a second run changes nothing
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.open?.years[0]?.receipts).toMatchObject({ created: 0 });
    expect(byNumber(await receiptsOf(env), 'RN-7060')['status']).toBe('ready');
  });

  it('books a receipt with a reverse-charge code: the document shows no tax and the booking computes it', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(350, 201, '2026-07-06', { amount: -5000 });
      b.voucher({ id: 7050, date: '2026-07-02', positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7050, transaction: 350, amount: 5000, date: '2026-07-06' });
    });
    const plan = planOf(exported, { mapping: (row) => (row['ratePercent'] === 0 ? (row['taxCodeKey'] = 'XX:rc') : undefined) });
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7050')?.lines[0]).toMatchObject({ taxCodeKey: 'XX:rc', tax: 0, rateBp: 0 });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.open?.stopped).toBe(false);
    const receipt = byNumber(await receiptsOf(env), 'RN-7050');
    expect(receipt).toMatchObject({ status: 'booked', netTotal: 5000, taxTotal: 0, grossTotal: 5000 });
    // the line keeps the document's tax (none); the tax of the entry is computed at the rate of the code, input tax and tax owed cancel
    expect(receipt['lines'][0]).toMatchObject({ net: 5000, tax: 0, rateBpSnapshot: 2000 });
    const entry = await call(env, 'journal.get', { id: receipt['entries'][0].id });
    expect(entry['lines'].map((line: any) => line.amount).sort((a: number, b: number) => a - b)).toEqual([-5000, -1000, 1000, 5000]);
  });

  it('raises the flag of asset positions for the planned receipts only, and treats a template of recurring vouchers as no receipt at all', async () => {
    const exported = exportOf((b) => {
      b.voucher({ id: 7060, date: '2026-08-02', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], file: null });
      // a voucher that is not planned (a negative total) raises nothing
      b.voucher({ id: 7061, date: '2026-08-03', status: '100', positions: [{ account: 101, rate: 20, net: -10000 }], file: null });
      // a template of recurring vouchers is never a candidate, whatever it holds
      b.voucher({ id: 7062, date: '2026-08-04', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], extra: { voucherType: 'RV' }, file: null });
    });
    for (const position of exported.resources.voucherPositions as Array<Record<string, any>>) {
      if (position['voucher'].id === '7060') position['isAsset'] = '1';
    }
    const plan = planOf(exported);
    expect(plan.openReceipts.some((receipt) => receipt.sourceId === '7060')).toBe(true);
    expect(plan.openReceipts.some((receipt) => receipt.sourceId === '7062')).toBe(false);
    expect(plan.openCandidates.some((candidate) => candidate.sourceId === '7062')).toBe(false);
    expect(plan.draftVouchers.some((draft) => draft.sourceId === '7062')).toBe(false);
    expect(plan.exceptions.some((exception) => exception.sourceId === '7062')).toBe(false);
    expect(plan.problems.filter((problem) => problem.reason === 'voucher_recurring').reduce((sum, problem) => sum + problem.count, 0)).toBe(1);
    expect(plan.problems.filter((problem) => problem.reason === 'position_asset_open_year').reduce((sum, problem) => sum + problem.count, 0)).toBe(1);
    expect(plan.problems.some((problem) => problem.reason === 'position_asset')).toBe(false);
  });

  describe('a voucher with a position marked as an asset (ADR-0027, section 4)', () => {
    /** The paid voucher 7002 (transaction 301) with its position marked as an asset. */
    const withAsset = (): SyntheticExport => {
      const exported = exportOf();
      for (const position of exported.resources.voucherPositions as Array<Record<string, any>>) {
        if (position['voucher'].id === '7002') position['isAsset'] = '1';
      }
      return exported;
    };
    const transactionState = async (env: Env, key: string): Promise<string> => {
      const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
      const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
      return (transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>)['state'];
    };

    it('stays in review with its line flagged, is not booked, its transaction stays open, and the reason is counted', async () => {
      const env = await setup();
      const exported = withAsset();
      const plan = planOf(exported);
      expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7002')).toMatchObject({ state: 'paid', hasAsset: true });
      const applied = await applyPlan(plan, portsOf(env, exported));
      expect(applied.open?.years[0]).toMatchObject({ receipts: { created: 9, existing: 0 }, inReview: 1, booked: 1 });
      expect(problemsOf(plan, 'position_asset_open_year', 'position')).toBe(1);
      expect(problemsOf(plan, 'position_asset')).toBe(0);
      expect(problemsOf(applied, 'open_receipt_needs_review')).toBe(0);
      const receipt = byNumber(await receiptsOf(env), 'RN-7002');
      expect(receipt).toMatchObject({ status: 'needs_review', journalEntryId: null, entries: [] });
      // the category the mapping chose is used; the switch is not turned on by itself
      expect(receipt['lines']).toEqual([expect.objectContaining({ importedAsset: true, asset: null, accountId: expect.any(String) })]);
      expect(await transactionState(env, 'sevdesk:301')).toBe('open');
      // an ordinary line has no hint
      expect(byNumber(await receiptsOf(env), 'RN-7001')['lines'][0]['importedAsset']).toBe(false);
    });

    it('needs no category: a line without a target comes in empty, and is refused as ready until capitalised or categorised', async () => {
      const env = await setup();
      const exported = withAsset();
      const plan = planOf(exported);
      const bare: ImportPlan = {
        ...plan,
        openReceipts: plan.openReceipts.map((receipt) => (receipt.sourceId === '7002' ? { ...receipt, lines: receipt.lines.map((line) => ({ ...line, categoryKey: null, taxCodeKey: null })) } : receipt)),
      };
      const applied = await applyPlan(bare, portsOf(env, exported));
      expect(applied.open?.stopped).toBe(false);
      const receipt = byNumber(await receiptsOf(env), 'RN-7002');
      expect(receipt).toMatchObject({ status: 'needs_review' });
      expect(receipt['lines'][0]).toMatchObject({ accountId: null, taxCodeKey: null, importedAsset: true });
      const refused = await env.executor.execute('receipt.mark_ready', { id: receipt['id'] }, context());
      expect(refused.status).toBe('rejected');
    });

    it('is not touched by a second run, and keeps the hint when the person edits the lines', async () => {
      const env = await setup();
      const exported = withAsset();
      await applyPlan(planOf(exported), portsOf(env, exported));
      const first = await snapshot(env);
      const again = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(again.open?.years[0]).toMatchObject({ receipts: { created: 0, existing: 9 }, inReview: 1 });
      expect(await snapshot(env)).toEqual(first);
      const receipt = byNumber(await receiptsOf(env), 'RN-7002');
      const line = receipt['lines'][0];
      await call(env, 'receipt.update', { id: receipt['id'], lines: [{ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax }] });
      expect(byNumber(await receiptsOf(env), 'RN-7002')['lines'][0]['importedAsset']).toBe(true);
    });
  });

  it('is refused for a bank movement that differs from the payment: the draft is discarded and the receipt stays ready', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    // the old system said 100.00 was paid, the receipt would move 120.00
    const changed: ImportPlan = { ...plan, openReceipts: plan.openReceipts.map((receipt) => (receipt.sourceId === '7002' ? { ...receipt, payments: receipt.payments.map((payment) => ({ ...payment, amount: 10000 })) } : receipt)) };
    const applied = await applyPlan(changed, portsOf(env, exported));
    expect(problemsOf(applied, 'open_receipt_amount_differs', 'receipt')).toBe(1);
    expect(byNumber(await receiptsOf(env), 'RN-7002')).toMatchObject({ status: 'ready', journalEntryId: null, entries: [] });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect((transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:301') as Record<string, any>)['state']).toBe('open');
  });

  it('counts a refused posting as rejected:<code>, leaves the draft and goes on', async () => {
    const env = await setup();
    const exported = exportOf();
    const refuse = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
      name === 'journal.post' ? Promise.resolve({ status: 'rejected', code: 'period_closed', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuse }));
    expect(applied.status).toBe('completed');
    expect(problemsOf(applied, 'rejected:period_closed', 'receipt')).toBe(2);
    expect(applied.open?.years[0]).toMatchObject({ booked: 0, ready: 9 });
    expect(byNumber(await receiptsOf(env), 'RN-7002')['entries']).toEqual([expect.objectContaining({ status: 'draft' })]);
    // the next run posts them
    const later = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(later.open?.years[0]).toMatchObject({ booked: 2 });
  });

  it('refuses a closed fiscal year for a payment date and goes on', async () => {
    const env = await setup();
    const exported = exportOf();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, {
      wrap: async (name, input, run) => {
        // a person closes 2026 after the receipts are made and before they are booked
        if (name === 'import.find_bank_transaction') expect((await env.executor.execute('fiscal_year.close', { year: 2026 }, { ...context(), now: new Date('2027-01-05T10:00:00Z') })).status).toBe('executed');
        return run();
      },
    }));
    expect(applied.status).toBe('completed');
    const refused = applied.problems.filter((problem) => problem.reason.startsWith('rejected:') && problem.kind === 'receipt');
    expect(refused.length).toBeGreaterThan(0);
    expect(applied.open?.years[0]?.booked).toBe(0);
    expect(applied.open?.years[0]?.ready).toBe(9);
  });
});

describe('what a report may contain, with the receipts of open years', () => {
  it('holds none of the names, IBANs, categories, tax codes or file names: not in the report, the console text, the log or the run record', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const dry = buildReport(plan, 'dry_run');
    const real = buildReport(plan, 'applied', applied);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [formatReport(dry), formatReport(real), JSON.stringify(dry), JSON.stringify(real), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'XX:office', 'XX:std', 'XX:red', 'XX:zero', 'RN-7002', 'Zzyzx']) expect(everything, secret).not.toContain(secret);
    for (const name of exported.files.keys()) expect(everything, name).not.toContain(name);
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.entries(value).forEach(([key, inner]) => {
        strings.push(key);
        collect(inner);
      });
    };
    collect(real);
    for (const text of strings) expect(text).toMatch(/^(\d{4}-\d{2}-\d{2}|[a-z_:A-Za-z0-9]+)$/);
  });

  it('says in the dry run that the receipts are planned and in the applied report what was done', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    const dry = formatReport(buildReport(plan, 'dry_run'));
    const real = formatReport(buildReport(plan, 'applied', applied));
    expect(dry).toContain('2026 open (not imported yet; the receipts are only planned)');
    expect(dry).toContain('plan for open years (planned, nothing is written):');
    expect(dry).not.toContain('not applied yet');
    expect(real).not.toContain('not applied yet');
    expect(real).not.toContain('planned, nothing is written');
    expect(real).toContain('2026: 9 receipts created, 0 already there; now 7 ready, 0 in review, 2 booked; refused: rejected:amount_exceeds_remaining 1');
    expect(real).toContain('open_receipt_not_booked [flagged] receipt: 2');
  });
});

describe('a receipt paid in cash', () => {
  const cashExport = (): SyntheticExport => exportOf();

  it('is booked on the cash account on the payment date with receipt.book, posted, with no bank account and no transaction for the cash check account', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const plan = planOf(exported, { cash: true });
    expect(plan.bankAccounts.map((account) => account.checkAccountId)).toEqual(['201']);
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7008')).toMatchObject({ state: 'paid', payments: [{ checkAccountId: '202', amount: 12000, date: '2026-06-01' }] });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.open?.years).toEqual([{ year: 2026, receipts: { created: 10, existing: 0 }, ready: 7, inReview: 0, booked: 3, other: 0, refused: { 'rejected:amount_exceeds_remaining': 1 } }]);
    expect(applied.bank?.accounts).toEqual({ created: 1, existing: 0 });

    const receipt = byNumber(await receiptsOf(env), 'RN-7008');
    expect(receipt['status']).toBe('booked');
    expect(receipt['entries']).toEqual([expect.objectContaining({ status: 'posted', entryDate: '2026-06-01' })]);
    const entry = await call(env, 'journal.get', { id: receipt['journalEntryId'] });
    const cashAccount = ((await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).find((account) => account['systemRole'] === 'cash') as Record<string, any>;
    expect(entry['lines'].filter((line: any) => line.accountId === cashAccount['id']).map((line: any) => line.amount)).toEqual([-12000]);
    // one bank account (the mapped 201), and the transaction of the cash check account (304) is stored nowhere
    const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    expect(banks).toHaveLength(1);
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: banks[0]?.['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect(transactions.map((transaction) => transaction['bankReference'])).not.toContain('sevdesk:304');
    expect(problemsOf(applied, 'dependency_failed')).toBe(0);
  });

  it('a second run changes nothing', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const plan = planOf(exported, { cash: true });
    await applyPlan(plan, portsOf(env, exported));
    const before = await snapshot(env);
    const second = await applyPlan(plan, portsOf(env, exported));
    expect(await snapshot(env)).toEqual(before);
    expect(second.open?.years[0]?.receipts).toEqual({ created: 0, existing: 10 });
    expect(second.open?.years[0]?.booked).toBe(3);
  });

  it('continues a receipt whose draft entry was made and not posted', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const plan = planOf(exported, { cash: true });
    let stop = true;
    await applyPlan(plan, portsOf(env, exported, {
      wrap: async (name, input, run) => {
        // the posting of the first cash entry is refused once (the run goes on, the draft stays)
        if (stop && name === 'journal.post') {
          const entry = await call(env, 'journal.get', { id: (input as { id: string }).id });
          if (entry['sourceType'] === 'receipt' && entry['lines'].some((line: any) => line.amount === -12000) && entry['entryDate'] === '2026-06-01') {
            stop = false;
            return { status: 'rejected', code: 'closed_for_test', reason: 'test' } as unknown as ExecutionResult;
          }
        }
        return run();
      },
    }));
    expect(byNumber(await receiptsOf(env), 'RN-7008')['status']).toBe('ready');
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(byNumber(await receiptsOf(env), 'RN-7008')['status']).toBe('booked');
    expect(again.open?.years[0]?.booked).toBe(3);
  });

  it('stays ready, counted as refused, when the chart has no cash account', async () => {
    const env = await setup();
    const exported = cashExport();
    const applied = await applyPlan(planOf(exported, { cash: true }), portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(byNumber(await receiptsOf(env), 'RN-7008')['status']).toBe('ready');
    expect(applied.problems.filter((problem) => problem.reason.startsWith('rejected:') && problem.kind === 'receipt').length).toBeGreaterThan(0);
    expect(problemsOf(applied, 'open_receipt_not_booked', 'receipt')).toBe(3);
  });

  it('without the mapping to the cash box the voucher is not planned, as before', async () => {
    const plan = planOf(cashExport());
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7008');
  });
});

describe('a receipt dated before the range of the country, paid in an open year (ADR-0022, section 3)', () => {
  const oldExport = (): SyntheticExport =>
    exportOf((b) => {
      b.transaction(340, 201, '2026-06-20', { amount: -12000 });
      b.voucher({ id: 7040, date: '2025-12-10', positions: [{ account: 101, rate: 20, net: 10000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7040, transaction: 340, amount: 12000, date: '2026-06-20' });
    });
  /** A port whose rate date refuses a supply date before 2026 (as the Austrian module does) and records what it was asked. */
  const strictPort = (asked: Array<{ paymentDate: string; supplyDate?: string }>): OpenYearCountry => ({
    ...portOf(),
    rateDate: (input) => {
      asked.push(input);
      for (const date of [input.paymentDate, ...(input.supplyDate === undefined ? [] : [input.supplyDate])]) if (date < '2026-01-01') throw new Error('outside the range');
      return input.supplyDate ?? input.paymentDate;
    },
  });

  it('is planned marked, applied without a supply date, booked on the payment date and posted; the receipt keeps its own date', async () => {
    const env = await setup({ strictSupply: true });
    const exported = oldExport();
    const plan = planOf(exported);
    const planned = plan.openReceipts.find((receipt) => receipt.sourceId === '7040');
    expect(planned).toMatchObject({ state: 'paid', rateFromSource: true, issueDate: '2025-12-10' });
    expect(plan.openReceipts.filter((receipt) => receipt.rateFromSource === true)).toHaveLength(1);

    const asked: Array<{ paymentDate: string; supplyDate?: string }> = [];
    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { country: strictPort(asked), wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    expect(applied.status).toBe('completed');
    expect(applied.open?.stopped).toBe(false);
    // the port was asked for the payment date alone, never for the date of the document
    expect(asked.some((input) => input.paymentDate === '2026-06-20' && input.supplyDate === undefined)).toBe(true);
    expect(asked.some((input) => input.supplyDate === '2025-12-10')).toBe(false);
    // the booking is asked for by payment date
    expect(calls.filter((entry) => entry.name === 'bank_transaction.match' && entry.input.target.rateByPaymentDate === true)).toHaveLength(1);
    // flagged by the plan (the run record carries the plan's problems)
    expect(problemsOf(plan, 'open_document_before_knowledge', 'voucher')).toBe(1);

    const receipt = byNumber(await receiptsOf(env), 'RN-7040');
    expect(receipt).toMatchObject({ status: 'booked', origin: 'import', issueDate: '2025-12-10' });
    expect(receipt['entries']).toEqual([expect.objectContaining({ status: 'posted', entryDate: '2026-06-20' })]);
  });

  it('the booking refuses the old supply date unless it is asked for by payment date; with a supply date given too it is refused', async () => {
    const env = await setup({ strictSupply: true });
    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const made = await call(env, 'receipt.import_open', {
      sourceSystem: 'sevdesk',
      sourceKind: 'voucher',
      sourceId: 'x1',
      kind: 'invoice',
      supplierName: 'Zzyzx',
      supplierVatId: null,
      documentNumber: 'OLD-1',
      issueDate: '2025-12-11',
      dueDate: null,
      currency: 'EUR',
      netTotal: 10000,
      taxTotal: 2000,
      grossTotal: 12000,
      paymentHints: {},
      relatesTo: '2026-06-21',
      lines: [{ description: 'x', accountId: (accounts.find((account) => account.templateKey === 'XX:office') as { id: string }).id, taxCodeKey: 'XX:std', net: 10000, tax: 2000 }],
    });
    expect(made['status']).toBe('ready');
    const ordinary = await env.executor.execute('receipt.book', { id: made['id'], paymentDate: '2026-06-21', paymentAccount: 'bank' }, context());
    expect(ordinary).toMatchObject({ status: 'rejected' });
    const both = await env.executor.execute('receipt.book', { id: made['id'], paymentDate: '2026-06-21', paymentAccount: 'bank', rateByPaymentDate: true, supplyDate: '2026-06-01' }, context());
    expect(both).toMatchObject({ status: 'rejected' });
    const byPayment = await call(env, 'receipt.book', { id: made['id'], paymentDate: '2026-06-21', paymentAccount: 'bank', rateByPaymentDate: true });
    expect(byPayment['entry']).toMatchObject({ status: 'draft', entryDate: '2026-06-21' });
  });
});

describe('the check before the first write', () => {
  it('refuses the whole run with one code when a year the run books into has no tax profile, and writes nothing', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    const before = await snapshot(env);
    const asked: string[] = [];
    const ports = portsOf(env, exported, {
      wrap: async (name, _input, run) => {
        asked.push(name);
        // the organization has no period yet, as seen by the runner
        if (name === 'tax_profile.list') return { status: 'executed', output: { periods: [] } } as unknown as ExecutionResult;
        return run();
      },
    });
    const failure = await applyPlan(plan, ports).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(RunnerError);
    expect((failure as RunnerError).code).toBe('import_tax_profile_missing');
    expect((failure as RunnerError).message).toContain('2026');
    expect(asked).toEqual(['tax_profile.list']);
    expect(await snapshot(env)).toEqual(before);
  });

  it('starts when the profile covers the year', async () => {
    const env = await setup();
    const exported = exportOf();
    const asked: string[] = [];
    const ports = portsOf(env, exported, { wrap: async (name, _input, run) => (asked.push(name), run()) });
    await applyPlan(planOf(exported), ports);
    expect(asked[0]).toBe('tax_profile.list');
    expect(asked).toContain('import.start_run');
  });
});

describe('payments to and from the tax office: vouchers on a VAT payment account (account mapping target tax_office_vat)', () => {
  /** Two payments on "Bezahlte Umsatzsteuer" (3500): 500.00 paid out, and a refund of 300.00 booked as a revenue voucher. */
  const taxExport = (extend?: (builder: Parameters<NonNullable<Parameters<typeof openYearExport>[0]>>[0]) => void) =>
    exportOf((b) => {
      b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
      b.transaction(401, 201, '2026-02-15', { amount: -50000, payee: 'Finanzamt Zzyzx' });
      b.voucher({ id: 7401, date: '2026-02-15', positions: [{ account: 104, rate: 0, net: 50000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7401, transaction: 401, amount: 50000, date: '2026-02-15' });
      b.transaction(402, 201, '2026-03-20', { amount: 30000, payee: 'Finanzamt Zzyzx' });
      b.voucher({ id: 7402, date: '2026-03-20', direction: 'D', positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7402, transaction: 402, amount: 30000, date: '2026-03-20' });
      extend?.(b);
    });
  const asTaxOffice = (row: Record<string, unknown>): void => {
    if (row['accountId'] !== '104') return;
    row['target'] = 'tax_office_vat';
    row['category'] = null;
    row['taxCodeKey'] = null;
  };
  const bankOf = async (env: Env): Promise<Record<string, any>> => ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
  const transactionsOf = async (env: Env): Promise<Array<Record<string, any>>> =>
    (await call(env, 'bank_transaction.list', { bankAccountId: (await bankOf(env))['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;

  it('plans the payment and the refund as tax office payments, and makes no receipt for either', () => {
    const plan = planOf(taxExport(), { mapping: asTaxOffice });
    expect(plan.taxOfficePayments).toEqual([
      { kind: 'vat', sourceId: '7401', year: 2026, date: '2026-02-15', amount: -50000, transactionId: '401', checkAccountId: '201' },
      { kind: 'vat', sourceId: '7402', year: 2026, date: '2026-03-20', amount: 30000, transactionId: '402', checkAccountId: '201' },
    ]);
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7401');
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7402');
    expect(problemsOf(plan, 'open_receipt_tax_office_vat', 'voucher')).toBe(2);
    // the two documents leave the list of documents that fall out
    expect(plan.exceptions.map((exception) => exception.sourceId)).not.toContain('7401');
    expect(plan.exceptions.map((exception) => exception.sourceId)).not.toContain('7402');
  });

  it('books a payment as a payment to the tax office (debit VAT payable, credit the bank) and a refund the other way round, posted, with no receipt', async () => {
    const env = await setup();
    const exported = taxExport();
    const plan = planOf(exported, { mapping: asTaxOffice });
    const applied = await applyPlan(plan, portsOf(env, exported));

    expect(applied.taxOffice).toEqual({ years: [{ year: 2026, booked: 2, existing: 0, skipped: 0, refused: {} }] });
    const receipts = await receiptsOf(env);
    expect(receipts.map((receipt) => receipt['documentNumber'])).not.toContain('RN-7401');
    expect(receipts.map((receipt) => receipt['documentNumber'])).not.toContain('RN-7402');

    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>;
    const vat = (accounts.find((account) => account.systemRole === 'vat_payable') as { id: string }).id;
    const bank = await bankOf(env);
    const transactions = await transactionsOf(env);
    for (const [key, date, amount] of [['sevdesk:401', '2026-02-15', -50000], ['sevdesk:402', '2026-03-20', 30000]] as const) {
      const transaction = transactions.find((candidate) => candidate['bankReference'] === key) as Record<string, any>;
      expect(transaction['state']).toBe('matched');
      expect(transaction['links']).toEqual([expect.objectContaining({ entryStatus: 'posted', amount })]);
      const entry = await call(env, 'journal.get', { id: transaction['links'][0].entryId });
      expect(entry).toMatchObject({ status: 'posted', entryDate: date });
      expect(entry['lines'].find((line: any) => line.accountId === bank['ledgerAccountId'])).toMatchObject({ amount });
      expect(entry['lines'].find((line: any) => line.accountId === vat)).toMatchObject({ amount: -amount });
    }
    expect(problemsOf(applied, 'open_tax_office_not_booked')).toBe(0);

    // a second run changes nothing
    const entriesBefore = ((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length;
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.taxOffice).toEqual({ years: [{ year: 2026, booked: 0, existing: 2, skipped: 0, refused: {} }] });
    expect(((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length).toBe(entriesBefore);
  });

  describe('the targets private and income_tax (ADR-0040)', () => {
    const asTarget = (accountId: string, target: string) => (row: Record<string, unknown>): void => {
      if (row['accountId'] !== accountId) return;
      row['target'] = target;
      row['category'] = null;
      row['taxCodeKey'] = null;
    };
    /** 501 Privatentnahmen (money out), 502 Einkommensteuer (a refund, money in), on the same bank account as the VAT payments. */
    const privateExport = (extend?: Parameters<typeof taxExport>[0]) =>
      taxExport((b) => {
        b.accountingType(105, 'Privatentnahmen', '9120');
        b.accountingType(106, 'Einkommensteuer', '9220');
        b.transaction(501, 201, '2026-04-10', { amount: -20000, payee: 'Wolfgang' });
        b.voucher({ id: 7501, date: '2026-04-10', positions: [{ account: 105, rate: 0, net: 20000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7501, transaction: 501, amount: 20000, date: '2026-04-10' });
        b.transaction(502, 201, '2026-05-12', { amount: 15000, payee: 'Finanzamt Zzyzx' });
        b.voucher({ id: 7502, date: '2026-05-12', direction: 'D', positions: [{ account: 106, rate: 0, net: 15000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7502, transaction: 502, amount: 15000, date: '2026-05-12' });
        extend?.(b);
      });
    const both = (row: Record<string, unknown>): void => {
      asTaxOffice(row);
      asTarget('105', 'private')(row);
      asTarget('106', 'income_tax')(row);
    };

    it('plans the withdrawal as private and the refund as income tax, and makes no receipt for either', () => {
      const plan = planOf(privateExport(), { mapping: both });
      expect(plan.taxOfficePayments.map((payment) => [payment.sourceId, payment.kind])).toEqual([['7401', 'vat'], ['7402', 'vat'], ['7501', 'private'], ['7502', 'income_tax']]);
      expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7501');
      expect(problemsOf(plan, 'open_receipt_private', 'voucher')).toBe(1);
      expect(problemsOf(plan, 'open_receipt_income_tax', 'voucher')).toBe(1);
    });

    it('flags mixed lines and a payment that cannot be booked, and leaves them open', () => {
      const exported = privateExport((b) => {
        b.transaction(503, 201, '2026-06-01', { amount: -30000 });
        b.voucher({ id: 7503, date: '2026-06-01', positions: [{ account: 105, rate: 0, net: 10000 }, { account: 106, rate: 0, net: 20000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7503, transaction: 503, amount: 30000, date: '2026-06-01' });
        b.voucher({ id: 7504, date: '2026-06-02', positions: [{ account: 105, rate: 0, net: 5000 }], file: null });
        b.voucher({ id: 7505, date: '2026-06-03', positions: [{ account: 106, rate: 0, net: 5000 }], file: null });
        b.transaction(504, 201, '2026-06-04', { amount: -7000 });
        b.voucher({ id: 7506, date: '2026-06-04', positions: [{ account: 105, rate: 0, net: 9000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7506, transaction: 504, amount: 7000, date: '2026-06-04' });
      });
      const plan = planOf(exported, { mapping: both });
      expect(plan.taxOfficePayments.map((payment) => payment.sourceId)).toEqual(['7401', '7402', '7501', '7502']);
      // ADR-0049: private and income tax lines on one voucher are not a shape that is split (it had `open_private_mixed_lines` before)
      expect(problemsOf(plan, 'open_split_kinds_mixed', 'voucher')).toBe(1);
      expect(problemsOf(plan, 'open_private_mixed_lines')).toBe(0);
      expect(problemsOf(plan, 'open_private_payment_unusable', 'voucher')).toBe(2);
      expect(problemsOf(plan, 'open_income_tax_payment_unusable', 'voucher')).toBe(1);
    });

    it('books the withdrawal as a private withdrawal and the refund as income tax, posted', async () => {
      const env = await setup();
      const exported = privateExport();
      const plan = planOf(exported, { mapping: both });
      const applied = await applyPlan(plan, portsOf(env, exported));
      expect(applied.taxOffice).toEqual({ years: [{ year: 2026, booked: 4, existing: 0, skipped: 0, refused: {} }] });
      const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>;
      const privateAccount = (accounts.find((account) => account.systemRole === 'private') as { id: string }).id;
      const transactions = await transactionsOf(env);
      const withdrawal = transactions.find((candidate) => candidate['bankReference'] === 'sevdesk:501') as Record<string, any>;
      expect(withdrawal['state']).toBe('matched');
      const entry = await call(env, 'journal.get', { id: withdrawal['links'][0].entryId });
      expect(entry).toMatchObject({ status: 'posted', entryDate: '2026-04-10' });
      expect(entry['lines'].find((line: any) => line.accountId === privateAccount)).toMatchObject({ amount: 20000 });
      const refund = transactions.find((candidate) => candidate['bankReference'] === 'sevdesk:502') as Record<string, any>;
      expect(refund['state']).toBe('matched');
      const refundEntry = await call(env, 'journal.get', { id: refund['links'][0].entryId });
      // income tax is paid from the owner's account in the books: the part lands on the private account, a refund the other way round
      expect(refundEntry['lines'].find((line: any) => line.accountId === privateAccount)).toMatchObject({ amount: -15000 });
      expect(refundEntry['lines'].find((line: any) => line.accountId === (accounts.find((account) => account.systemRole === 'vat_payable') as { id: string }).id)).toBeUndefined();
    });
  });

  it('posts the draft entry that an earlier run made and did not post, and does not book it twice', async () => {
    const env = await setup();
    const exported = taxExport();
    const plan = planOf(exported, { mapping: asTaxOffice });
    let refusePosting = true;
    const ports = portsOf(env, exported, {
      wrap: async (name, _input, run) => (refusePosting && name === 'journal.post' ? ({ status: 'rejected', code: 'period_closed', reason: 'refused' } as unknown as ExecutionResult) : run()),
    });
    const first = await applyPlan(plan, ports);
    refusePosting = false;
    expect(first.taxOffice?.years[0]).toMatchObject({ booked: 0 });
    expect(problemsOf(first, 'rejected:period_closed', 'payment')).toBe(2);
    expect((await transactionsOf(env)).filter((transaction) => ['sevdesk:401', 'sevdesk:402'].includes(transaction['bankReference'])).map((transaction) => transaction['state'])).toEqual(['drafted', 'drafted']);

    const second = await applyPlan(plan, portsOf(env, exported));
    expect(second.taxOffice?.years[0]).toMatchObject({ booked: 2, existing: 0, skipped: 0 });
    expect((await transactionsOf(env)).filter((transaction) => ['sevdesk:401', 'sevdesk:402'].includes(transaction['bankReference'])).map((transaction) => [transaction['state'], transaction['links'].length])).toEqual([['matched', 1], ['matched', 1]]);
  });

  describe('a voucher that is split over two bookings on one payment (ADR-0049)', () => {
    const asTarget = (accountId: string, target: string) => (row: Record<string, unknown>): void => {
      if (row['accountId'] !== accountId) return;
      row['target'] = target;
      row['category'] = null;
      row['taxCodeKey'] = null;
    };
    /** 104 VAT payment, 105 private, 106 income tax, 107 not an expense; 101 is an ordinary expense account. */
    const everyTarget = (row: Record<string, unknown>): void => {
      asTarget('104', 'tax_office_vat')(row);
      asTarget('105', 'private')(row);
      asTarget('106', 'income_tax')(row);
      asTarget('107', 'not_an_expense')(row);
    };
    const splitExport = (extend?: Parameters<typeof exportOf>[0]) =>
      exportOf((b) => {
        b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
        b.accountingType(105, 'Privatentnahmen', '9120');
        b.accountingType(106, 'Einkommensteuer', '9220');
        b.accountingType(107, 'Quux Durchlaufposten', '9999');
        // a purchase: the office part (4990 gross with 20 % VAT) and a private part (2500), one payment of 7490
        b.transaction(601, 201, '2026-07-01', { amount: -7490, payee: 'Quux Markt' });
        b.voucher({ id: 7601, date: '2026-07-01', positions: [{ account: 101, rate: 20, net: 4158 }, { account: 105, rate: 0, net: 2500 }], file: null });
        b.link({ object: 'Voucher', documentId: 7601, transaction: 601, amount: 7490, date: '2026-07-01' });
        // the transfer to the tax office for VAT and income tax together
        b.transaction(602, 201, '2026-07-15', { amount: -429200, payee: 'Finanzamt Zzyzx' });
        b.voucher({ id: 7602, date: '2026-07-15', positions: [{ account: 104, rate: 0, net: 375700 }, { account: 106, rate: 0, net: 53500 }], file: null });
        b.link({ object: 'Voucher', documentId: 7602, transaction: 602, amount: 429200, date: '2026-07-15' });
        extend?.(b);
      });

    it('plans the receipt of the receipt lines only, with its payment reduced, and the private lines as a share of the same transaction', () => {
      const plan = planOf(splitExport(), { mapping: everyTarget });
      const receipt = plan.openReceipts.find((candidate) => candidate.sourceId === '7601');
      expect(receipt).toMatchObject({ state: 'paid', netTotal: 4158, taxTotal: 832, grossTotal: 4990 });
      expect(receipt?.lines).toHaveLength(1);
      expect(receipt?.payments).toEqual([expect.objectContaining({ amount: 4990, transactionId: '601' })]);
      expect(plan.taxOfficePayments.find((payment) => payment.sourceId === '7601')).toEqual({ kind: 'private', share: true, sourceId: '7601', year: 2026, date: '2026-07-01', amount: -2500, transactionId: '601', checkAccountId: '201' });
      expect(problemsOf(plan, 'open_receipt_split_private', 'voucher')).toBe(1);
      expect(plan.exceptions.map((exception) => exception.sourceId)).not.toContain('7601');
    });

    it('plans a transfer for two taxes as one booking with two parts', () => {
      const plan = planOf(splitExport(), { mapping: everyTarget });
      expect(plan.taxOfficePayments.find((payment) => payment.sourceId === '7602')).toEqual({
        kind: 'parts',
        parts: [{ part: 'vat', amount: 375700 }, { part: 'income_tax', amount: 53500 }],
        sourceId: '7602',
        year: 2026,
        date: '2026-07-15',
        amount: -429200,
        transactionId: '602',
        checkAccountId: '201',
      });
      expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7602');
      expect(problemsOf(plan, 'open_receipt_tax_office_parts', 'voucher')).toBe(1);
      expect(plan.exceptions.map((exception) => exception.sourceId)).not.toContain('7602');
    });

    it('counts both cases in the report', () => {
      const plan = planOf(splitExport(), { mapping: everyTarget });
      const report = buildReport(plan, 'dry_run');
      expect(report.problems.filter((problem) => problem.reason === 'open_receipt_split_private').map((problem) => problem.count)).toEqual([1]);
      expect(report.problems.filter((problem) => problem.reason === 'open_receipt_tax_office_parts').map((problem) => problem.count)).toEqual([1]);
      expect(report.planned.taxOffice?.plannedPayments).toEqual([{ year: 2026, count: 1 }]);
    });

    it('books the receipt and the private share on one transaction, and the two taxes in one entry; a second run changes nothing', async () => {
      const env = await setup();
      const exported = splitExport();
      const plan = planOf(exported, { mapping: everyTarget });
      const applied = await applyPlan(plan, portsOf(env, exported));
      expect(applied.taxOffice).toEqual({ years: [{ year: 2026, booked: 2, existing: 0, skipped: 0, refused: {} }] });
      expect(problemsOf(applied, 'open_tax_office_not_booked')).toBe(0);

      const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>;
      const privateAccount = (accounts.find((account) => account.systemRole === 'private') as { id: string }).id;
      const vat = (accounts.find((account) => account.systemRole === 'vat_payable') as { id: string }).id;
      const bank = await bankOf(env);
      const transactions = await transactionsOf(env);

      const purchase = transactions.find((candidate) => candidate['bankReference'] === 'sevdesk:601') as Record<string, any>;
      expect(purchase['state']).toBe('matched');
      expect(purchase['links'].map((link: any) => [link.entryStatus, link.amount, link.receiptId === null])).toEqual([['posted', -4990, false], ['posted', -2500, true]]);
      const receipt = byNumber(await receiptsOf(env), 'RN-7601');
      expect(receipt).toMatchObject({ status: 'booked', grossTotal: 4990 });
      const privateEntry = await call(env, 'journal.get', { id: purchase['links'][1].entryId });
      expect(privateEntry['lines'].find((line: any) => line.accountId === privateAccount)).toMatchObject({ amount: 2500 });
      expect(privateEntry['lines'].find((line: any) => line.accountId === bank['ledgerAccountId'])).toMatchObject({ amount: -2500 });

      const taxes = transactions.find((candidate) => candidate['bankReference'] === 'sevdesk:602') as Record<string, any>;
      expect(taxes['state']).toBe('matched');
      expect(taxes['links']).toHaveLength(1);
      const taxEntry = await call(env, 'journal.get', { id: taxes['links'][0].entryId });
      expect(taxEntry['lines'].find((line: any) => line.accountId === bank['ledgerAccountId'])).toMatchObject({ amount: -429200 });
      expect(taxEntry['lines'].find((line: any) => line.accountId === vat)).toMatchObject({ amount: 375700 });
      expect(taxEntry['lines'].find((line: any) => line.accountId === privateAccount)).toMatchObject({ amount: 53500 });

      const before = await snapshot(env);
      const again = await applyPlan(plan, portsOf(env, exported));
      expect(again.taxOffice).toEqual({ years: [{ year: 2026, booked: 0, existing: 2, skipped: 0, refused: {} }] });
      expect(await snapshot(env)).toEqual(before);
    });

    it('posts the drafts of an earlier run that stopped before posting, for the receipt and for the share', async () => {
      const env = await setup();
      const exported = splitExport();
      const plan = planOf(exported, { mapping: everyTarget });
      let refusePosting = true;
      const ports = portsOf(env, exported, {
        wrap: async (name, _input, run) => (refusePosting && name === 'journal.post' ? ({ status: 'rejected', code: 'period_closed', reason: 'refused' } as unknown as ExecutionResult) : run()),
      });
      await applyPlan(plan, ports);
      refusePosting = false;
      const purchase = (await transactionsOf(env)).find((candidate) => candidate['bankReference'] === 'sevdesk:601') as Record<string, any>;
      expect(purchase['state']).toBe('drafted');
      expect(purchase['links'].map((link: any) => link.entryStatus)).toEqual(['draft', 'draft']);

      const second = await applyPlan(plan, portsOf(env, exported));
      expect(second.taxOffice?.years[0]).toMatchObject({ booked: 2, skipped: 0 });
      const after = (await transactionsOf(env)).find((candidate) => candidate['bankReference'] === 'sevdesk:601') as Record<string, any>;
      expect(after['state']).toBe('matched');
      expect(after['links'].map((link: any) => [link.entryStatus, link.amount])).toEqual([['posted', -4990], ['posted', -2500]]);
    });

    it('does not force the private share when the receipt was not booked: the rest of the transaction is not the private amount', async () => {
      const env = await setup();
      const exported = splitExport();
      const plan = planOf(exported, { mapping: everyTarget });
      const ports = portsOf(env, exported, {
        wrap: async (name, _input, run) => (name === 'bank_transaction.match' ? ({ status: 'rejected', code: 'period_closed', reason: 'refused' } as unknown as ExecutionResult) : run()),
      });
      const applied = await applyPlan(plan, ports);
      expect(problemsOf(applied, 'open_tax_office_not_booked', 'payment')).toBe(1);
      expect(applied.taxOffice?.years[0]).toMatchObject({ booked: 1, skipped: 1 });
      const purchase = (await transactionsOf(env)).find((candidate) => candidate['bankReference'] === 'sevdesk:601') as Record<string, any>;
      expect(purchase['state']).toBe('open');
      expect(purchase['links']).toEqual([]);
    });

    it('lets a voucher fall out, each with its own reason, when it is not one of the two shapes or does not add up', () => {
      const exported = splitExport((b) => {
        // not an expense line next to a private line
        b.transaction(611, 201, '2026-08-01', { amount: -3000 });
        b.voucher({ id: 7611, date: '2026-08-01', positions: [{ account: 107, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7611, transaction: 611, amount: 3000, date: '2026-08-01' });
        // a receipt line, a private line and an income tax line
        b.transaction(612, 201, '2026-08-02', { amount: -3000 });
        b.voucher({ id: 7612, date: '2026-08-02', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 1000 }, { account: 106, rate: 0, net: 1000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7612, transaction: 612, amount: 3000, date: '2026-08-02' });
        // VAT and private
        b.transaction(613, 201, '2026-08-03', { amount: -3000 });
        b.voucher({ id: 7613, date: '2026-08-03', positions: [{ account: 104, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7613, transaction: 613, amount: 3000, date: '2026-08-03' });
        // two payments
        b.transaction(614, 201, '2026-08-04', { amount: -1000 });
        b.transaction(615, 201, '2026-08-05', { amount: -2000 });
        b.voucher({ id: 7614, date: '2026-08-04', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7614, transaction: 614, amount: 1000, date: '2026-08-04' });
        b.link({ object: 'Voucher', documentId: 7614, transaction: 615, amount: 2000, date: '2026-08-05' });
        // no payment
        b.voucher({ id: 7615, date: '2026-08-06', status: '100', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        // paid from a check account that is not mapped to a bank account
        b.transaction(616, 202, '2026-08-07', { amount: -3000 });
        b.voucher({ id: 7616, date: '2026-08-07', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7616, transaction: 616, amount: 3000, date: '2026-08-07' });
        // the payment is less than the voucher
        b.transaction(617, 201, '2026-08-08', { amount: -2500 });
        b.voucher({ id: 7617, date: '2026-08-08', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7617, transaction: 617, amount: 2500, date: '2026-08-08' });
        // the transaction is larger than the payment of the voucher
        b.transaction(618, 201, '2026-08-09', { amount: -4000 });
        b.voucher({ id: 7618, date: '2026-08-09', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7618, transaction: 618, amount: 3000, date: '2026-08-09' });
        // two taxes whose transfer does not match the sum
        b.transaction(619, 201, '2026-08-10', { amount: -4000 });
        b.voucher({ id: 7619, date: '2026-08-10', positions: [{ account: 104, rate: 0, net: 1000 }, { account: 106, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7619, transaction: 619, amount: 4000, date: '2026-08-10' });
        // an asset position among the receipt lines
        b.transaction(620, 201, '2026-08-11', { amount: -3000 });
        b.voucher({ id: 7620, date: '2026-08-11', positions: [{ account: 101, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7620, transaction: 620, amount: 3000, date: '2026-08-11' });
        // a 0 % line that would be reinterpreted at the code of the mapping
        b.transaction(621, 201, '2026-08-12', { amount: -3000 });
        b.voucher({ id: 7621, date: '2026-08-12', positions: [{ account: 103, rate: 0, net: 1000 }, { account: 105, rate: 0, net: 2000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7621, transaction: 621, amount: 3000, date: '2026-08-12' });
      });
      for (const position of exported.resources.voucherPositions as Array<Record<string, any>>) {
        if (position['voucher'].id === '7620' && position['accountingType']?.id === '101') position['isAsset'] = '1';
      }
      const codes = (): readonly TaxCode[] => [...CODES, taxCode('XX:nd', { direction: 'input', inputDeductible: false })];
      const plan = planOf(exported, { codes, mapping: (row) => (everyTarget(row), void (row['accountId'] === '103' && row['ratePercent'] === 0 && Object.assign(row, { taxCodeKey: 'XX:nd' }))) });
      const reasonOf = (id: string): unknown => plan.exceptions.find((exception) => exception.sourceId === id)?.reason;
      expect(reasonOf('7611')).toBe('open_split_not_an_expense');
      expect(reasonOf('7612')).toBe('open_split_kinds_mixed');
      expect(reasonOf('7613')).toBe('open_split_kinds_mixed');
      expect(reasonOf('7614')).toBe('open_split_several_payments');
      expect(reasonOf('7615')).toBe('open_split_unpaid');
      expect(reasonOf('7616')).toBe('open_split_payment_not_bank');
      expect(reasonOf('7617')).toBe('open_split_amount_differs');
      expect(reasonOf('7618')).toBe('open_split_amount_differs');
      expect(reasonOf('7619')).toBe('open_split_amount_differs');
      expect(reasonOf('7620')).toBe('open_split_receipt_not_booked');
      expect(reasonOf('7621')).toBe('open_split_receipt_not_booked');
      // none of them offers more than leaving it out (a split voucher is no receipt for review, as the private mixed ones before)
      for (const id of ['7611', '7612', '7613', '7614', '7615', '7616', '7617', '7618', '7619', '7620', '7621']) {
        expect(plan.exceptions.find((exception) => exception.sourceId === id)?.choices, id).toEqual(['leave_out']);
      }
      expect(problemsOf(plan, 'open_private_mixed_lines')).toBe(0);
      for (const code of ['open_split_not_an_expense', 'open_split_unpaid', 'open_split_payment_not_bank', 'open_split_several_payments', 'open_split_receipt_not_booked']) expect(problemsOf(plan, code, 'voucher'), code).toBeGreaterThan(0);
      expect(problemsOf(plan, 'open_split_amount_differs', 'voucher')).toBe(3);
      // the two good ones are still planned
      expect(plan.taxOfficePayments.map((payment) => payment.sourceId).sort()).toEqual(['7601', '7602']);
    });
  });

  it('does not plan a voucher that has lines on a VAT payment account and on another', () => {
    const exported = taxExport((b) => {
      b.transaction(403, 201, '2026-04-02', { amount: -12000 });
      b.voucher({ id: 7403, date: '2026-04-02', positions: [{ account: 104, rate: 0, net: 2000 }, { account: 101, rate: 20, net: 8333 }], file: null });
      b.link({ object: 'Voucher', documentId: 7403, transaction: 403, amount: 12000, date: '2026-04-02' });
    });
    const plan = planOf(exported, { mapping: asTaxOffice });
    expect(plan.taxOfficePayments.map((payment) => payment.sourceId)).toEqual(['7401', '7402']);
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7403');
    expect(problemsOf(plan, 'open_tax_office_mixed_lines', 'voucher')).toBe(1);
  });

  it('does not plan a payment that has no single usable transaction (a part payment, no payment)', () => {
    const exported = taxExport((b) => {
      b.transaction(404, 201, '2026-05-04', { amount: -20000 });
      b.voucher({ id: 7404, date: '2026-05-04', positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7404, transaction: 404, amount: 20000, date: '2026-05-04' });
      b.voucher({ id: 7405, date: '2026-05-05', positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
    });
    const plan = planOf(exported, { mapping: asTaxOffice });
    expect(plan.taxOfficePayments.map((payment) => payment.sourceId)).toEqual(['7401', '7402']);
    expect(problemsOf(plan, 'open_tax_office_payment_unusable', 'voucher')).toBe(2);
  });

  it('keeps the old behaviour without the target: the payment is an ordinary receipt, the refund (a revenue voucher) is not planned', () => {
    const plan = planOf(taxExport());
    expect(plan.taxOfficePayments).toEqual([]);
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).toContain('7401');
    expect(problemsOf(plan, 'open_receipt_revenue_voucher', 'voucher')).toBe(1);
  });

  it('books nothing for a payment whose parts do not add up to the transaction: the command refuses it, counted, and the transaction stays open', async () => {
    const env = await setup();
    const exported = taxExport();
    const plan = planOf(exported, { mapping: asTaxOffice });
    // the plan says 400.00, the stored transaction is 500.00
    const changed = { ...plan, taxOfficePayments: plan.taxOfficePayments.map((payment) => (payment.sourceId === '7401' ? { ...payment, amount: -40000 } : payment)) };
    const applied = await applyPlan(changed, portsOf(env, exported));
    expect(problemsOf(applied, 'rejected:amount_mismatch', 'payment')).toBe(1);
    expect(applied.taxOffice?.years[0]).toMatchObject({ booked: 1, refused: { 'rejected:amount_mismatch': 1 } });
    expect((await transactionsOf(env)).find((transaction) => transaction['bankReference'] === 'sevdesk:401')?.['state']).toBe('open');
  });
});

describe('a line booked at 0 % that is taken over with input tax that is not deducted (vehicle accounts)', () => {
  const codes = (): readonly TaxCode[] => [...CODES, taxCode('XX:nd', { direction: 'input', inputDeductible: false })];
  const exported = () => exportOf((b) => void b.voucher({ id: 7040, date: '2026-06-02', status: '100', positions: [{ account: 103, rate: 0, net: 6000 }], file: null }));
  const planFor = (data: SyntheticExport): ImportPlan => planOf(data, { codes, mapping: (row) => void (row['accountId'] === '103' && row['ratePercent'] === 0 && Object.assign(row, { taxCodeKey: 'XX:nd' })) });

  it('keeps the gross, splits net and tax, stays in review with the note, and is not booked', async () => {
    const env = await setup();
    const data = exported();
    const plan = planFor(data);
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7040')).toMatchObject({ grossTotal: 6000, netTotal: 5000, taxTotal: 1000, zeroRateReinterpreted: true, lines: [{ net: 5000, tax: 1000, rateBp: 2000 }] });
    expect(problemsOf(plan, 'open_receipt_zero_rate_reinterpreted', 'voucher')).toBe(1);
    const applied = await applyPlan(plan, portsOf(env, data, { country: portOf(codes) }));
    expect(problemsOf(applied, 'open_receipt_needs_review')).toBe(0);
    const receipt = byNumber(await receiptsOf(env), 'RN-7040');
    expect(receipt).toMatchObject({ status: 'needs_review', journalEntryId: null, grossTotal: 6000, netTotal: 5000, taxTotal: 1000, paymentHints: { note: ZERO_RATE_REINTERPRETED_NOTE } });
    expect(receipt['lines'][0]).toMatchObject({ net: 5000, tax: 1000, taxCodeKey: 'XX:nd' });
    // an ordinary receipt has no note
    expect(byNumber(await receiptsOf(env), 'RN-7001')['paymentHints']['note']).toBeUndefined();
  });
});

describe('a voucher in a foreign currency (ADR-0041)', () => {
  /** A dollar voucher (5000 cents of Euro = 5500 cents of dollars, rate 1.1) and the bank's charge as a Euro voucher on the same transaction. */
  const withDollar = (b: Parameters<NonNullable<Parameters<typeof openYearExport>[0]>>[0]): void => {
    b.transaction(360, 201, '2026-09-03', { amount: -5100 });
    b.voucher({ id: 7070, date: '2026-09-01', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
    b.voucher({ id: 7071, date: '2026-09-02', description: 'fee', positions: [{ account: 101, rate: 0, net: 100 }], file: null });
    b.link({ object: 'Voucher', documentId: 7070, transaction: 360, amount: 5000, date: '2026-09-03' });
    b.link({ object: 'Voucher', documentId: 7071, transaction: 360, amount: 100, date: '2026-09-03' });
  };
  const reverseCharge = (row: Record<string, unknown>): void => {
    if (row['ratePercent'] === 0) row['taxCodeKey'] = 'XX:rc';
  };

  it('as_booked: matched with the paid amount, not with what is left of the transaction; the rate of the old system is kept, source import; the fee voucher stays its own receipt', async () => {
    const env = await setup();
    const exported = exportOf(withDollar);
    const plan = planOf(exported, { foreign: 'as_booked', mapping: reverseCharge });
    const planned = plan.openReceipts.find((receipt) => receipt.sourceId === '7070');
    expect(planned).toMatchObject({ currency: 'USD', netTotal: 5500, taxTotal: 0, grossTotal: 5500, state: 'paid', foreignConversion: { choice: 'as_booked', rate: '1.10000000' } });
    expect(planned?.payments.map((payment) => payment.amount)).toEqual([5000]);
    expect(plan.problems.find((problem) => problem.reason === 'currency_foreign_as_booked')?.count).toBe(1);

    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    expect(applied.open?.stopped).toBe(false);
    const match = calls.filter((entry) => entry.name === 'bank_transaction.match' && entry.input.target.vatRate !== undefined);
    expect(match).toHaveLength(1);
    expect(match[0]?.input.target).toMatchObject({ amount: 5000, vatRate: '1.10000000', vatRateSource: 'import' });
    const receipts = await receiptsOf(env);
    const dollar = byNumber(receipts, 'RN-7070');
    expect(dollar).toMatchObject({ status: 'booked', currency: 'USD', netTotal: 5500, grossTotal: 5500, fx: { vatRate: '1.10000000', vatRateSource: 'import', paidBase: 5000 } });
    const fee = byNumber(receipts, 'fee');
    expect(fee).toMatchObject({ status: 'booked', currency: 'EUR', grossTotal: 100 });
  });

  it('a dollar revenue voucher and the bank fee voucher on one transaction are applied with one settle: the bank amount and the old rate go with the part', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(361, 201, '2026-09-03', { amount: 4900 });
      b.voucher({ id: 7080, date: '2026-09-01', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 0, net: 5000 }], file: null });
      b.voucher({ id: 7081, date: '2026-09-02', description: 'fee', positions: [{ account: 101, rate: 0, net: 100 }], file: null });
      b.link({ object: 'Voucher', documentId: 7080, transaction: 361, amount: 5000, date: '2026-09-03' });
      b.link({ object: 'Voucher', documentId: 7081, transaction: 361, amount: 100, date: '2026-09-03' });
    });
    const plan = planOf(exported, { foreign: 'as_booked' });
    expect(plan.settlements.map((settlement) => [settlement.transactionId, settlement.status, settlement.amount])).toEqual([['361', 'planned', 4900]]);
    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    const settle = calls.filter((entry) => entry.name === 'bank_transaction.settle');
    expect(settle).toHaveLength(1);
    expect(settle[0]?.input.parts).toEqual([expect.objectContaining({ amount: 5000, vatRate: '1.10000000', vatRateSource: 'import' }), { receiptId: expect.any(String) }]);
    expect(applied.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });
    const receipts = await receiptsOf(env);
    expect(byNumber(receipts, 'RN-7080')).toMatchObject({ status: 'booked', currency: 'USD', fx: { vatRateSource: 'import', paidBase: 5000 } });
    expect(byNumber(receipts, 'fee')).toMatchObject({ status: 'booked' });
    const entry = await call(env, 'journal.get', { id: byNumber(receipts, 'RN-7080')['journalEntryId'] });
    expect(entry['status']).toBe('posted');
  });
  it('the supply day of a foreign voucher is its delivery period (end for the rate day); a Euro voucher carries none', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      withDollar(b);
      b.voucher({ id: 7072, date: '2026-09-05', status: '100', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 1000 }], file: null, extra: { deliveryDate: '2026-08-20T00:00:00+02:00' } });
      b.voucher({ id: 7073, date: '2026-09-06', status: '100', description: 'plain', positions: [{ account: 101, rate: 0, net: 100 }], file: null, extra: { deliveryDate: '2026-08-21T00:00:00+02:00' } });
    });
    const row = (exported.resources.vouchers as Array<Record<string, unknown>>).find((voucher) => voucher['id'] === '7070') as Record<string, unknown>;
    row['deliveryDate'] = '2026-08-01T00:00:00+02:00';
    row['deliveryDateUntil'] = '2026-08-31T00:00:00+02:00';
    const plan = planOf(exported, { foreign: 'marie', mapping: reverseCharge });
    const conversion = (sourceId: string) => plan.openReceipts.find((receipt) => receipt.sourceId === sourceId)?.foreignConversion;
    expect(conversion('7070')).toMatchObject({ serviceDateFrom: '2026-08-01', serviceDateTo: '2026-08-31' });
    expect(conversion('7072')).toMatchObject({ serviceDateFrom: '2026-08-20', serviceDateTo: '2026-08-20' });
    const calls: Array<{ name: string; input: any }> = [];
    await applyPlan(plan, portsOf(env, exported, { wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    const made = (id: string) => calls.find((entry) => entry.name === 'receipt.import_open' && entry.input.sourceId === id)?.input;
    expect(made('7070')).toMatchObject({ serviceDateFrom: '2026-08-01', serviceDateTo: '2026-08-31' });
    expect(made('7072')).toMatchObject({ serviceDateFrom: '2026-08-20', serviceDateTo: '2026-08-20' });
    expect(made('7073')).not.toHaveProperty('serviceDateFrom');
    const receipts = await receiptsOf(env);
    const dollar = byNumber(receipts, 'RN-7070');
    expect(dollar['serviceDateFrom']).toBe('2026-08-01');
    expect(dollar['serviceDateTo']).toBe('2026-08-31');
  });

  it('marie: matched with the paid amount too; a refused booking (no rate for the day) leaves the receipt unbooked, counted, and the fee voucher is booked', async () => {
    const env = await setup();
    const exported = exportOf(withDollar);
    const plan = planOf(exported, { foreign: 'marie', mapping: reverseCharge });
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7070')?.foreignConversion).toEqual({ choice: 'marie', rate: null, serviceDateFrom: null, serviceDateTo: null });
    expect(plan.problems.find((problem) => problem.reason === 'currency_foreign_marie')?.count).toBe(1);
    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    expect(applied.open?.stopped).toBe(false);
    const attempt = calls.find((entry) => entry.name === 'bank_transaction.match' && entry.input.target.amount === 5000);
    expect(attempt?.input.target).not.toHaveProperty('vatRate');
    const receipts = await receiptsOf(env);
    const dollar = byNumber(receipts, 'RN-7070');
    // no rate is stored and none can be fetched here: the booking is refused for it and the receipt stays ready, like any other refused booking of the run
    expect(dollar['status']).toBe('ready');
    expect(problemsOf(applied, 'rejected:fx_rate_missing', 'receipt')).toBe(1);
    expect(byNumber(receipts, 'fee')).toMatchObject({ status: 'booked' });
  });

  it('without a choice the voucher is not planned and not made', async () => {
    const env = await setup();
    const exported = exportOf(withDollar);
    const plan = planOf(exported, { mapping: reverseCharge });
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7070')).toBeUndefined();
    expect(plan.problems.find((problem) => problem.reason === 'currency_foreign_choice_missing')?.count).toBe(1);
    await applyPlan(plan, portsOf(env, exported));
    expect(byNumber(await receiptsOf(env), 'RN-7070')).toBeUndefined();
  });

  it('closed year: the receipt is imported in its currency with the amounts of the document', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(361, 201, '2025-05-03', { amount: -5000 });
      b.voucher({ id: 7072, date: '2025-05-01', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7072, transaction: 361, amount: 5000, date: '2025-05-03' });
    });
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    const imported = byNumber(await receiptsOf(env), 'RN-7072');
    expect(imported).toMatchObject({ status: 'imported', currency: 'USD', netTotal: 5500, grossTotal: 5500 });
  });
});

describe('draft vouchers (ADR-0042)', () => {
  const draftExport = () =>
    exportOf((b) => {
      b.accountingType(104, 'Unmapped Konto', '7777');
      // a draft with everything, dated in the open year, on a combination of the mapping
      b.voucher({ id: 7090, date: '2026-09-01', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('d7090') });
      // a draft with nothing but its file
      b.voucher({
        id: 7091,
        date: null,
        status: '50',
        positions: [],
        file: samplePdf('d7091'),
        extra: { supplierName: null, description: null, vatNumber: null, iban: null, currency: null, sumNet: null, sumTax: null, sumGross: null, paymentDeadline: null, create: '2026-08-03T10:00:00+02:00' },
      });
      // a draft with a position that the account mapping knows nothing about
      b.voucher({ id: 7092, date: '2026-09-02', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }, { account: 104, rate: 10, net: 2000 }], file: null });
      // a draft of a closed year, and one after the cut-over
      b.voucher({ id: 7093, date: '2025-05-01', status: '50', positions: [{ account: 101, rate: 20, net: 5000 }], file: samplePdf('d7093') });
      b.voucher({ id: 7094, date: '2027-03-01', status: '50', positions: [{ account: 101, rate: 20, net: 5000 }], file: null });
      // a draft in a foreign currency: kept as it is, nothing converted
      b.voucher({ id: 7095, date: '2026-09-03', status: '50', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
    });

  it('plans them whatever their date, and adds nothing to the receipts of the open years or to the mapping', () => {
    const exported = draftExport();
    const plan = planOf(exported);
    expect(plan.draftVouchers.map((draft) => draft.sourceId).sort()).toEqual(['7090', '7091', '7092', '7093', '7094', '7095']);
    expect(plan.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7090');
    expect(plan.openCandidates.map((candidate) => candidate.sourceId)).not.toContain('7090');
    expect(plan.problems.find((problem) => problem.reason === 'open_receipt_draft')).toMatchObject({ kind: 'voucher', count: 6 });
    const nothing = plan.draftVouchers.find((draft) => draft.sourceId === '7091');
    expect(nothing).toMatchObject({ issueDate: null, supplierName: null, currency: null, netTotal: null, grossTotal: null, lines: [], relatesTo: '2026-08-03', fileName: expect.any(String) });
    const foreign = plan.draftVouchers.find((draft) => draft.sourceId === '7095');
    expect(foreign).toMatchObject({ currency: 'USD', netTotal: 5500, grossTotal: 5500 });
    expect(foreign?.lines).toEqual([expect.objectContaining({ net: 5500, tax: 0 })]);
  });

  it('makes receipts in review with the file, never booked; a second run makes nothing more', async () => {
    const env = await setup();
    const exported = draftExport();
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.drafts).toEqual({ created: 6, existing: 0, refused: {} });
    const receipts = await receiptsOf(env);
    const draft = (number: string) => byNumber(receipts, number);
    for (const number of ['RN-7090', 'RN-7092', 'RN-7093', 'RN-7094', 'RN-7095']) expect(draft(number), number).toMatchObject({ status: 'needs_review', origin: 'import', journalEntryId: null, entries: [] });
    // the full draft: category and tax code of the mapping, its file
    expect(draft('RN-7090')).toMatchObject({ supplierName: 'Zzyzx Papier', issueDate: '2026-09-01', netTotal: 10000, taxTotal: 2000, grossTotal: 12000 });
    expect(draft('RN-7090')['lines']).toEqual([expect.objectContaining({ taxCodeKey: 'XX:std', net: 10000, tax: 2000 })]);
    expect(draft('RN-7090')['lines'][0]['accountId']).not.toBeNull();
    expect(draft('RN-7090')['files']).toHaveLength(1);
    // the position without a target comes in without a category and a tax code, the other one as the mapping says
    expect(draft('RN-7092')['lines'].map((line: any) => [line.accountId === null, line.taxCodeKey])).toEqual([[false, 'XX:std'], [true, null]]);
    // closed year and after the cut-over: the same
    expect(draft('RN-7093')).toMatchObject({ issueDate: '2025-05-01', status: 'needs_review' });
    expect(draft('RN-7093')['files']).toHaveLength(1);
    expect(draft('RN-7094')).toMatchObject({ issueDate: '2027-03-01' });
    // a foreign currency stays what it is
    expect(draft('RN-7095')).toMatchObject({ currency: 'USD', netTotal: 5500, grossTotal: 5500 });
    // nothing but a file: every field empty, no lines, the file is there
    const bare = receipts.find((receipt) => receipt['documentNumber'] === null && receipt['issueDate'] === null) as Record<string, any>;
    expect(bare).toMatchObject({ status: 'needs_review', origin: 'import', supplierName: null, currency: null, netTotal: null, grossTotal: null, lines: [] });
    expect(bare['files']).toHaveLength(1);

    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.drafts).toEqual({ created: 0, existing: 6, refused: {} });
    expect(await receiptsOf(env)).toHaveLength(receipts.length);
  });

  it('drops a tax code that is not valid on the date of the draft, and keeps the category', async () => {
    const env = await setup();
    const exported = draftExport();
    const country = portOf((on) => (on >= '2027-01-01' ? [] : CODES));
    await applyPlan(planOf(exported), portsOf(env, exported, { country }));
    const late = byNumber(await receiptsOf(env), 'RN-7094');
    expect(late['lines']).toEqual([expect.objectContaining({ taxCodeKey: null })]);
    expect(late['lines'][0]['accountId']).not.toBeNull();
  });

  it('does not need the category of a mapping to be in the chart: the line comes in without it, also when the open part stops', async () => {
    const env = await setup({ withoutCategory: 'XX:office' });
    const exported = draftExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    // the receipts of the plan need the category: the open part stops; the drafts are not a reason and still come in
    expect(applied.open?.stopped).toBe(true);
    expect(applied.drafts).toMatchObject({ created: 6 });
    const full = byNumber(await receiptsOf(env), 'RN-7090');
    expect(full).toMatchObject({ status: 'needs_review' });
    expect(full['lines']).toEqual([expect.objectContaining({ accountId: null, taxCodeKey: 'XX:std' })]);
  });

  it('brings in the vouchers a person chose for review through the same runner: an expense and an income receipt, with their file, never booked, a second run makes nothing more', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      // two vouchers held for a reason that is no payment hold (a zero total, a negative total): the strict path does not serve them
      b.voucher({ id: 7120, date: '2026-09-05', positions: [{ account: 101, rate: 20, net: 0 }], file: samplePdf('d7120') });
      b.voucher({ id: 7121, date: '2026-09-05', status: '100', positions: [{ account: 101, rate: 20, net: -5000 }], file: samplePdf('d7121') });
      // a revenue voucher with a total of zero
      b.voucher({ id: 7122, date: '2026-09-07', direction: 'D', status: '100', positions: [{ account: 102, rate: 20, net: 0 }], file: samplePdf('d7122') });
    });
    const planned = planOf(exported);
    const reasonOf = (id: string) => planned.exceptions.find((exception) => exception.sourceId === id)?.reason;
    expect(reasonOf('7120')).toBe('open_receipt_zero_total');
    expect(reasonOf('7121')).toBe('open_receipt_negative');
    expect(reasonOf('7122')).toBe('open_receipt_zero_total');
    const decided = applyDecisions(
      planned,
      ['7120', '7121', '7122'].map((sourceId) => ({ sourceKind: 'voucher' as const, sourceId, reason: reasonOf(sourceId) as 'open_receipt_zero_total', choice: 'as_receipt_for_review' as const })),
      portOf(),
    );
    expect(decided).toMatchObject({ stale: 0, unknown: 0 });
    expect(decided.plan.openReceipts.map((receipt) => receipt.sourceId)).toEqual(planned.openReceipts.map((receipt) => receipt.sourceId));
    const applied = await applyPlan(decided.plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.drafts).toEqual({ created: 3, existing: 0, refused: {} });
    const receipts = await receiptsOf(env);
    for (const number of ['RN-7120', 'RN-7121', 'RN-7122']) {
      expect(byNumber(receipts, number), number).toMatchObject({ status: 'needs_review', origin: 'import', journalEntryId: null, entries: [] });
      expect(byNumber(receipts, number)['files'], number).toHaveLength(1);
    }
    expect(byNumber(receipts, 'RN-7121')).toMatchObject({ direction: 'expense', grossTotal: -6000 });
    expect(byNumber(receipts, 'RN-7122')).toMatchObject({ direction: 'income' });
    // the lines take the category and tax code of the mapping, on the side of the voucher
    expect(byNumber(receipts, 'RN-7121')['lines']).toEqual([expect.objectContaining({ taxCodeKey: 'XX:std' })]);
    const again = await applyPlan(decided.plan, portsOf(env, exported));
    expect(again.drafts).toEqual({ created: 0, existing: 3, refused: {} });
    expect(await receiptsOf(env)).toHaveLength(receipts.length);
  });

  it('adds no reason to stop and no row to the mapping when it is the only voucher of the plan', async () => {
    const env = await setup({ withoutCategory: 'XX:office' });
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000');
    b.voucher({ id: 7100, date: '2026-09-04', status: '50', positions: [{ account: 101, rate: 20, net: 1000 }], file: null });
    const exported = b.build();
    const plan = buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks });
    expect(accountCombinations(plan, portOf())).toEqual([]);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.drafts).toMatchObject({ created: 1 });
    expect(byNumber(await receiptsOf(env), 'RN-7100')).toMatchObject({ status: 'needs_review' });
  });
});

describe('income receipts and overpaid vouchers of open years (backlog tests)', () => {
  const banksOf = async (env: Env): Promise<Record<string, any>> => ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
  const transactionOf = async (env: Env, reference: string): Promise<Record<string, any>> => {
    const listed = (await call(env, 'bank_transaction.list', { bankAccountId: (await banksOf(env))['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    return listed.find((transaction) => transaction['bankReference'] === reference) as Record<string, any>;
  };

  it('a revenue voucher paid from the cash box is an income receipt booked on the cash account on the payment date, as income received', async () => {
    const env = await setup({ cashAccount: true });
    const exported = exportOf((b) => {
      b.transaction(380, 202, '2026-06-03', { amount: 12000 });
      b.voucher({ id: 7601, date: '2026-06-02', direction: 'D', status: '1000', positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('o7601') });
      b.link({ object: 'Voucher', documentId: 7601, transaction: 380, amount: 12000, date: '2026-06-03' });
    });
    const plan = planOf(exported, { cash: true });
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7601')).toMatchObject({ direction: 'income', state: 'paid', payments: [{ checkAccountId: '202', amount: 12000, date: '2026-06-03' }] });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    const receipt = byNumber(await receiptsOf(env), 'RN-7601');
    expect(receipt).toMatchObject({ direction: 'income', kind: 'other', status: 'booked', origin: 'import', grossTotal: 12000 });
    const entry = await call(env, 'journal.get', { id: receipt['journalEntryId'] });
    expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-06-03' });
    const cash = ((await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).find((account) => account['systemRole'] === 'cash') as Record<string, any>;
    // money comes in: the cash account is debited
    expect(entry['lines'].filter((line: any) => line.accountId === cash['id']).map((line: any) => line.amount)).toEqual([12000]);
    // no bank transaction for the cash desk
    expect(await transactionOf(env, 'sevdesk:380')).toBeUndefined();
  });

  it('an overpaid receipt is booked at its own gross, the match covers that amount only, and the rest of the bank transaction stays open', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(390, 201, '2026-06-20', { amount: -15000 });
      b.voucher({ id: 7611, date: '2026-06-18', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('o7611') });
      b.link({ object: 'Voucher', documentId: 7611, transaction: 390, amount: 15000, date: '2026-06-20' });
    });
    const plan = planOf(exported);
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7611')).toMatchObject({ state: 'paid', payments: [{ amount: 12000, date: '2026-06-20', excess: 3000 }] });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(problemsOf(applied, 'open_receipt_amount_differs')).toBe(0);
    const receipt = byNumber(await receiptsOf(env), 'RN-7611');
    expect(receipt).toMatchObject({ status: 'booked', grossTotal: 12000 });
    const transaction = await transactionOf(env, 'sevdesk:390');
    expect(transaction['links'].map((link: any) => [link.entryStatus, Math.abs(link.amount)])).toEqual([['posted', 12000]]);
    // the transaction is not covered: 3000 of it is left to book
    expect(transaction['state']).not.toBe('matched');
    expect(transaction['amount']).toBe(-15000);
  });

  it('a revenue voucher in a foreign currency on a tax office account needs no choice and is a payment in Euro; one on an ordinary account still waits for the choice', () => {
    const exported = exportOf((b) => {
      b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
      b.transaction(395, 201, '2026-06-22', { amount: 30000, payee: 'Finanzamt Zzyzx' });
      b.voucher({ id: 7621, date: '2026-06-22', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7621, transaction: 395, amount: 30000, date: '2026-06-22' });
      b.voucher({ id: 7622, date: '2026-06-23', direction: 'D', status: '100', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 20, net: 10000 }], file: null });
    });
    const asTaxOffice = (row: Record<string, unknown>): void => {
      if (row['accountId'] !== '104') return;
      row['target'] = 'tax_office_vat';
      row['category'] = null;
      row['taxCodeKey'] = null;
    };
    // without a mapping target it is an open candidate, not held for the foreign-currency choice, and its figures are the Euro ones of the old system
    const unmapped = planOf(exported);
    expect(problemsOf(unmapped, 'currency_foreign_choice_missing', 'voucher')).toBe(1);
    expect(unmapped.exceptions.find((exception) => exception.sourceId === '7621')?.reason).not.toBe('currency_foreign_choice_missing');
    expect(unmapped.exceptions.find((exception) => exception.sourceId === '7622')?.reason).toBe('currency_foreign_choice_missing');
    const candidate = unmapped.openCandidates.find((item) => item.sourceId === '7621');
    expect(candidate).toMatchObject({ vatPaymentOnly: true, direction: 'D' });
    expect(candidate?.foreign ?? null).toBeNull();
    expect(candidate?.grossTotal).toBe(30000);
    // with the target it is a tax office payment of the Euro amount
    const mapped = planOf(exported, { mapping: asTaxOffice });
    expect(mapped.taxOfficePayments.find((payment) => payment.sourceId === '7621')).toEqual({ kind: 'vat', sourceId: '7621', year: 2026, date: '2026-06-22', amount: 30000, transactionId: '395', checkAccountId: '201' });
  });
});

describe('a draft voucher of the revenue direction (ADR-0042, ADR-0045)', () => {
  it('comes in as an income receipt in review, on the income side; an expense draft stays an expense receipt; a second run makes nothing more', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.voucher({ id: 7191, date: '2026-09-10', status: '50', direction: 'D', positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('d7191') });
      b.voucher({ id: 7192, date: '2026-09-11', status: '50', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('d7192') });
    });
    const plan = planOf(exported);
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7191')).toMatchObject({ direction: 'income' });
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7192')?.direction).toBeUndefined();
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.drafts).toEqual({ created: 2, existing: 0, refused: {} });
    const receipts = await receiptsOf(env);
    expect(byNumber(receipts, 'RN-7191')).toMatchObject({ direction: 'income', status: 'needs_review', origin: 'import', journalEntryId: null, entries: [] });
    expect(byNumber(receipts, 'RN-7191')['lines']).toEqual([expect.objectContaining({ taxCodeKey: 'XX:std', net: 10000 })]);
    expect(byNumber(receipts, 'RN-7192')).toMatchObject({ direction: 'expense', status: 'needs_review' });
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.drafts).toEqual({ created: 0, existing: 2, refused: {} });
    expect(await receiptsOf(env)).toHaveLength(receipts.length);
  });
});

describe('foreign-currency revenue vouchers on tax office and private accounts (ADR-0041, backlog tests)', () => {
  /** Dollar vouchers of the revenue direction: 30000 Euro cents on "Bezahlte Umsatzsteuer", 15000 on "Privateinlagen", 8000 on "Einkommensteuer". */
  const dollarExport = () =>
    exportOf((b) => {
      b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
      b.accountingType(105, 'Privateinlagen', '9130');
      b.accountingType(106, 'Einkommensteuer', '9220');
      b.transaction(701, 201, '2026-06-22', { amount: 30000, payee: 'Finanzamt Zzyzx' });
      b.voucher({ id: 7701, date: '2026-06-22', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7701, transaction: 701, amount: 30000, date: '2026-06-22' });
      b.transaction(702, 201, '2026-06-23', { amount: 15000, payee: 'Wolfgang' });
      b.voucher({ id: 7702, date: '2026-06-23', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 105, rate: 0, net: 15000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7702, transaction: 702, amount: 15000, date: '2026-06-23' });
      b.transaction(703, 201, '2026-06-24', { amount: 8000, payee: 'Finanzamt Zzyzx' });
      b.voucher({ id: 7703, date: '2026-06-24', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 106, rate: 0, net: 8000 }], file: null });
      b.link({ object: 'Voucher', documentId: 7703, transaction: 703, amount: 8000, date: '2026-06-24' });
    });
  const targets = (row: Record<string, unknown>): void => {
    const target = { '104': 'tax_office_vat', '105': 'private', '106': 'income_tax' }[String(row['accountId'])];
    if (target === undefined) return;
    row['target'] = target;
    row['category'] = null;
    row['taxCodeKey'] = null;
  };

  it('a voucher on a private account is a candidate in the base currency without the foreign-currency choice; mapped, it is a private payment of the Euro amount', () => {
    const exported = dollarExport();
    const unmapped = planOf(exported);
    expect(problemsOf(unmapped, 'currency_foreign_choice_missing', 'voucher')).toBe(0);
    for (const id of ['7702', '7703']) {
      expect(unmapped.exceptions.find((exception) => exception.sourceId === id)?.reason, id).not.toBe('currency_foreign_choice_missing');
      expect(unmapped.openCandidates.find((item) => item.sourceId === id), id).toMatchObject({ direction: 'D' });
      expect(unmapped.openCandidates.find((item) => item.sourceId === id)?.foreign ?? null, id).toBeNull();
    }
    expect(unmapped.openCandidates.find((item) => item.sourceId === '7702')?.grossTotal).toBe(15000);
    const mapped = planOf(exported, { mapping: targets });
    expect(mapped.taxOfficePayments.map((payment) => [payment.sourceId, payment.kind, payment.amount])).toEqual([['7701', 'vat', 30000], ['7702', 'private', 15000], ['7703', 'income_tax', 8000]]);
    expect(mapped.openReceipts.map((receipt) => receipt.sourceId)).toEqual(expect.not.arrayContaining(['7701', '7702', '7703']));
  });

  it('books the three on their stored transactions in Euro: no receipt, no new transaction, a second run changes nothing', async () => {
    const env = await setup();
    const exported = dollarExport();
    const plan = planOf(exported, { mapping: targets });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.taxOffice).toEqual({ years: [{ year: 2026, booked: 3, existing: 0, skipped: 0, refused: {} }] });
    expect((await receiptsOf(env)).map((receipt) => receipt['documentNumber'])).not.toContain('RN-7702');
    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>;
    const roleId = (role: string) => (accounts.find((account) => account.systemRole === role) as { id: string }).id;
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const listed = async () => (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const transactions = await listed();
    const entryOf = async (reference: string) => {
      const transaction = transactions.find((candidate) => candidate['bankReference'] === reference) as Record<string, any>;
      expect(transaction['state'], reference).toBe('matched');
      expect(transaction['currency'], reference).toBe('EUR');
      return call(env, 'journal.get', { id: transaction['links'][0].entryId });
    };
    const lineOn = (entry: Record<string, any>, accountId: string) => entry['lines'].find((line: any) => line.accountId === accountId);
    const vatEntry = await entryOf('sevdesk:701');
    expect(vatEntry).toMatchObject({ status: 'posted', entryDate: '2026-06-22' });
    expect(lineOn(vatEntry, bank['ledgerAccountId'])).toMatchObject({ amount: 30000 });
    expect(lineOn(vatEntry, roleId('vat_payable'))).toMatchObject({ amount: -30000 });
    // a deposit: the bank is debited, the private account credited
    const deposit = await entryOf('sevdesk:702');
    expect(deposit).toMatchObject({ status: 'posted', entryDate: '2026-06-23' });
    expect(lineOn(deposit, bank['ledgerAccountId'])).toMatchObject({ amount: 15000 });
    expect(lineOn(deposit, roleId('private'))).toMatchObject({ amount: -15000 });
    const refund = await entryOf('sevdesk:703');
    expect(lineOn(refund, bank['ledgerAccountId'])).toMatchObject({ amount: 8000 });
    expect(lineOn(refund, roleId('private'))).toMatchObject({ amount: -8000 });

    const before = { transactions: transactions.length, entries: ((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length };
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.taxOffice).toEqual({ years: [{ year: 2026, booked: 0, existing: 3, skipped: 0, refused: {} }] });
    expect({ transactions: (await listed()).length, entries: ((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length }).toEqual(before);
  });
});

describe('foreign-currency vouchers: a review decision and the expense refund target (ADR-0024, ADR-0045, backlog tests)', () => {
  const dollar = { currency: 'USD', foreignAmounts: { perEuro: 1.1 } } as const;
  const asRefund = (row: Record<string, unknown>): void => {
    if (row['direction'] !== 'income' || row['accountId'] !== '101') return;
    row['target'] = 'expense_refund';
    row['category'] = 'XX:office';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : 'XX:rc';
  };

  it('a foreign-currency income voucher is offered no review while the conversion choice is missing; with the choice, one held for a zero total or part payments can come in as an income receipt in its currency, in review, not booked, with its file', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      // 7801: a total of zero (lenient path); 7802: paid in two parts (strict path, income category from the mapping)
      b.voucher({ id: 7801, date: '2026-09-10', direction: 'D', status: '100', ...dollar, positions: [{ account: 102, rate: 20, net: 0 }], file: samplePdf('f7801') });
      b.transaction(820, 201, '2026-09-20', { amount: 5000 });
      b.transaction(821, 201, '2026-09-21', { amount: 6000 });
      b.voucher({ id: 7802, date: '2026-09-11', direction: 'D', status: '1000', ...dollar, positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('f7802') });
      b.link({ object: 'Voucher', documentId: 7802, transaction: 820, amount: 5000, date: '2026-09-20' });
      b.link({ object: 'Voucher', documentId: 7802, transaction: 821, amount: 6000, date: '2026-09-21' });
    });
    const waiting = planOf(exported);
    const exceptionOf = (plan: ImportPlan, id: string) => plan.exceptions.find((exception) => exception.sourceId === id);
    expect(exceptionOf(waiting, '7801')).toMatchObject({ reason: 'currency_foreign_choice_missing', choices: ['leave_out'] });
    const planned = planOf(exported, { foreign: 'as_booked' });
    const reasons = (id: string) => exceptionOf(planned, id);
    expect(reasons('7801')).toMatchObject({ reason: 'open_receipt_zero_total', direction: 'income', currency: 'USD', choices: ['leave_out', 'as_receipt_for_review'] });
    expect(reasons('7802')).toMatchObject({ reason: 'open_receipt_part_payments', direction: 'income', currency: 'USD', choices: ['leave_out', 'as_receipt_for_review'] });
    expect(planned.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7801');
    expect(planned.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7802');
    const decided = applyDecisions(
      planned,
      ['7801', '7802'].map((sourceId) => ({ sourceKind: 'voucher' as const, sourceId, reason: reasons(sourceId)?.reason as 'open_receipt_zero_total', choice: 'as_receipt_for_review' as const })),
      portOf(),
    );
    expect(decided).toMatchObject({ stale: 0, unknown: 0 });
    const applied = await applyPlan(decided.plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    const receipts = await receiptsOf(env);
    const planCalls = (id: string) => decided.plan.openReceipts.find((receipt) => receipt.sourceId === id) ?? decided.plan.draftVouchers.find((draft) => draft.sourceId === id);
    expect(planCalls('7801')).toMatchObject({ currency: 'USD', grossTotal: 0 });
    expect(planCalls('7802')).toMatchObject({ currency: 'USD', grossTotal: 13200 });
    for (const number of ['RN-7801', 'RN-7802']) {
      expect(byNumber(receipts, number), number).toMatchObject({ direction: 'income', status: 'needs_review', origin: 'import', currency: 'USD', journalEntryId: null, entries: [] });
      expect(byNumber(receipts, number)['files'], number).toHaveLength(1);
    }
    expect(byNumber(receipts, 'RN-7802')).toMatchObject({ grossTotal: 13200, netTotal: 11000 });
    // nothing is matched: no payment of the old system is carried over, both transactions stay open
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    for (const key of ['sevdesk:820', 'sevdesk:821']) expect(transactions.find((transaction) => transaction['bankReference'] === key), key).toMatchObject({ state: 'open', links: [] });
    const before = receipts.length;
    await applyPlan(decided.plan, portsOf(env, exported));
    expect(await receiptsOf(env)).toHaveLength(before);
  });

  it('an expense refund in a foreign currency comes in as a credit note in that currency, booked and matched with the paid amount; without a conversion choice it waits', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(810, 201, '2026-10-12', { amount: 5000 });
      b.voucher({ id: 7811, date: '2026-10-05', direction: 'D', status: '1000', ...dollar, positions: [{ account: 101, rate: 0, net: 5000 }], file: samplePdf('f7811') });
      b.link({ object: 'Voucher', documentId: 7811, transaction: 810, amount: 5000, date: '2026-10-12' });
    });
    const waiting = planOf(exported, { mapping: asRefund });
    expect(waiting.exceptions.find((exception) => exception.sourceId === '7811')).toMatchObject({ reason: 'currency_foreign_choice_missing', choices: ['leave_out'] });
    expect(waiting.openReceipts.map((receipt) => receipt.sourceId)).not.toContain('7811');

    const plan = planOf(exported, { mapping: asRefund, foreign: 'as_booked' });
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7811')).toMatchObject({ kind: 'credit_note', currency: 'USD', grossTotal: 5500, state: 'paid', foreignConversion: { choice: 'as_booked', rate: '1.10000000' } });
    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    expect(applied.open?.stopped).toBe(false);
    const match = calls.filter((entry) => entry.name === 'bank_transaction.match' && entry.input.target.vatRate !== undefined);
    expect(match).toHaveLength(1);
    expect(match[0]?.input.target).toMatchObject({ amount: 5000, vatRate: '1.10000000', vatRateSource: 'import' });
    const receipt = byNumber(await receiptsOf(env), 'RN-7811');
    expect(receipt).toMatchObject({ status: 'booked', direction: 'expense', kind: 'credit_note', currency: 'USD', grossTotal: 5500, fx: { vatRate: '1.10000000', vatRateSource: 'import', paidBase: 5000 } });
    const entry = await call(env, 'journal.get', { id: receipt['journalEntryId'] });
    expect(entry).toMatchObject({ status: 'posted', entryDate: '2026-10-12' });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    // the Euro amounts: the bank is debited by what came in, the expense credited by the same
    expect(entry['lines'].filter((line: any) => line.accountId === bank['ledgerAccountId']).map((line: any) => line.amount)).toEqual([5000]);
    expect(entry['lines'].reduce((sum: number, line: any) => sum + line.amount, 0)).toBe(0);
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:810')).toMatchObject({ state: 'matched' });
  });

  it('a foreign refund in a settlement with a Euro receipt is applied with one settle: the refund is given its bank amount and the old rate, the Euro receipt nothing', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      // one transaction of +26.00: the refund of 50.00 (dollars) comes in, a Euro receipt of 24.00 goes out
      b.transaction(830, 201, '2026-10-14', { amount: 2600 });
      b.voucher({ id: 7821, date: '2026-10-05', direction: 'D', status: '1000', ...dollar, positions: [{ account: 101, rate: 0, net: 5000 }], file: samplePdf('f7821') });
      b.voucher({ id: 7822, date: '2026-10-06', positions: [{ account: 101, rate: 20, net: 2000 }], file: samplePdf('f7822') });
      b.link({ object: 'Voucher', documentId: 7821, transaction: 830, amount: 5000, date: '2026-10-14' });
      b.link({ object: 'Voucher', documentId: 7822, transaction: 830, amount: 2400, date: '2026-10-14' });
    });
    const plan = planSettlements(planOf(exported, { mapping: asRefund, foreign: 'as_booked' }));
    expect(plan.settlements).toEqual([expect.objectContaining({ transactionId: '830', status: 'planned', amount: 2600, parts: [expect.objectContaining({ sourceId: '7821', planned: true }), expect.objectContaining({ sourceId: '7822', planned: true })] })]);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });
    const receipts = await receiptsOf(env);
    for (const number of ['RN-7821', 'RN-7822']) expect(byNumber(receipts, number), number).toMatchObject({ status: 'booked' });
    expect(byNumber(receipts, 'RN-7821')).toMatchObject({ fx: { vatRateSource: 'import', paidBase: 5000 } });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:830')).toMatchObject({ state: 'matched' });
  });
});
