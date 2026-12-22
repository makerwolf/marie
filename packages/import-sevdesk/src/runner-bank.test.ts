/**
 * The runner with a bank mapping (ADR-0022, section 5), against the command layer with in-memory stores: bank accounts
 * (found by reference, found by IBAN, made), the seam, the statement of the old system imported once, entries on the
 * ledger account of the bank account, the links to the transactions, a second run that does nothing, a newer export that
 * adds only what is new, and the fallback when the seam is refused.
 */
import { InMemoryBankStatementRepository, registerBankImportCommands, registerBankStatementCommands, BANK_STATEMENT_STORE, type BankLinkEnvironment } from '@marie/bank';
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
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore } from '@marie/files';
import {
  BANK_ACCOUNT_STORE,
  FILING_STORE,
  IMPORT_STORE,
  InMemoryBankAccountRepository,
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
import { ARCHIVED_INVOICE_STORE, createInMemoryArchive, registerArchiveCommands, CONTACT_STORE, registerContactImportCommands } from '@marie/invoicing';
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { applyBankMapping, buildBankMappingTemplate, checkAccountsUsedBy, parseBankMapping, summarizeCheckAccounts } from './bank-mapping.js';
import { toyContactChecks, toyIdentifiers, inMemoryContactStore } from './contact-testing.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { applyPlan, type RunnerPorts } from './runner.js';
import { BANK_IBAN, FIXTURE_SECRETS, fileChecksOf, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };

/** A country that is not any real one: the statement upload asks it for a retention period, the receipts too. */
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
      if (relatesTo < '2023-01-01') throw new OutsideKnowledgeError('XX', relatesTo, '2023-01-01', '2030-12-31');
      return `${Number(relatesTo.slice(0, 4)) + 7}-12-31`;
    },
  },
  conformance: { fixtures: () => [] },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write', 'bank:read', 'bank:write', 'invoices:read']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

async function setup() {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const receipts = new InMemoryReceiptRepository(ledger);
  const imports = new InMemoryImportRepository();
  const archive = createInMemoryArchive();
  const contacts = inMemoryContactStore();
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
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
    entryOrigin: async () => null,
  } satisfies BankLinkEnvironment);
  const banks = new InMemoryBankAccountRepository((bankAccountId, seam) => statements.seamConflicts(bankAccountId, seam));
  // the chart the first bank account books to
  await ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset', systemRole: 'bank' });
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
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerBankStatementCommands(registry, countries);
  registerImportCommands(registry);
  registerArchiveCommands(registry, countries);
  registerContactImportCommands(registry, countries);
  registerBankImportCommands(registry);
  const executor = new CommandExecutor({ registry, unitOfWork });
  return { ledger, imports, contacts, statements, banks, executor, registry };
}
type Env = Awaited<ReturnType<typeof setup>>;

const UNTIL = '2026-01-01';

/** The template with the first check account (the bank) decided: a bank account of its own; the cash desk is left out. */
function mappingOf(exported: SyntheticExport, change: (alpha: Record<string, any>) => void = () => undefined): unknown {
  const file = structuredClone(buildBankMappingTemplate(toExportData(exported), UNTIL)) as unknown as { checkAccounts: Array<Record<string, any>> };
  const alpha = file.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;
  alpha['target'] = 'bank_account';
  alpha['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
  (file.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>)['target'] = 'none';
  change(alpha);
  return file;
}

function planOf(exported: SyntheticExport, options: { closedThroughYear?: number | null; mapping?: unknown } = {}): ImportPlan {
  const closedThroughYear = options.closedThroughYear === undefined ? 2025 : options.closedThroughYear;
  const data = toExportData(exported);
  const plan = buildPlan(data, fileChecksOf(exported), { cutover: UNTIL, closedThroughYear, today: '2026-11-26', contactChecks: toyContactChecks });
  const mapping = options.mapping === undefined ? mappingOf(exported) : options.mapping;
  return applyBankMapping(plan, parseBankMapping(mapping, summarizeCheckAccounts(data, UNTIL), { until: UNTIL, closedThroughYear, usedByPayments: checkAccountsUsedBy(plan) }));
}

function portsOf(env: Env, exported: SyntheticExport, wrap: (name: string, input: unknown, run: () => Promise<ExecutionResult>) => Promise<ExecutionResult> = (_name, _input, run) => run()): RunnerPorts {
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
const problemsOf = (applied: { problems: ReadonlyArray<{ reason: string; kind: string; count: number }> }, reason: string): number => applied.problems.filter((problem) => problem.reason === reason).reduce((sum, problem) => sum + problem.count, 0);
const transactionsOf = async (env: Env, bankAccountId: string) =>
  (await call(env, 'bank_transaction.list', { bankAccountId, limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;

/** A voucher paid on a transaction that only a newer export has: dated and paid in 2025, so only a run that closes 2025 imports it. */
const newer = (): SyntheticExport =>
  syntheticExport((b) => {
    b.transaction(310, 201, '2025-12-01', { amount: -1200 });
    b.voucher({ id: 5021, date: '2025-11-20', positions: [{ account: 101, rate: 20, net: 1000 }] });
    b.link({ object: 'Voucher', documentId: 5021, transaction: 310, amount: 1200, date: '2025-12-01' });
  });

describe('a run with a bank mapping', () => {
  it('makes the bank account with its seam, stores the old transactions up to it and imports no account for the mapped check account', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));

    expect(applied.status).toBe('completed');
    // 9 accounts without a mapping; the bank's check account is the bank account now
    expect(applied.accounts).toEqual({ created: 8, existing: 0 });
    expect(applied.entries).toEqual({ created: 14, existing: 0 });
    expect(applied.bank?.accounts).toEqual({ created: 1, existing: 0 });

    const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    expect(banks).toHaveLength(1);
    // the closed years end on 31 December 2025: the bank account starts on 1 January 2026; the seam is the last old transaction
    expect(banks[0]).toMatchObject({ name: 'Plover Girokonto', iban: BANK_IBAN, startDate: '2026-01-01', seamDate: '2025-09-10', active: true });
    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(accounts.filter((account) => account['imported'])).toHaveLength(8);
    expect(accounts.some((account) => account['name'] === 'Fixture Bank Alpha')).toBe(false);
    // the bank's ledger account is not an imported one: it is never archived by the run
    expect(accounts.find((account) => account['id'] === banks[0]?.['ledgerAccountId'])).toMatchObject({ imported: false, active: true });

    // one statement of the old system; every transaction of 201 up to the seam; the one after the seam and the unreadable one are counted
    const statements = (await call(env, 'bank_statement.list', {}))['statements'] as Array<Record<string, any>>;
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({ format: 'sevdesk', status: 'imported', sourceAccountRef: '201', addedCount: 6, skippedAfterSeam: 1 });
    expect(applied.bank?.statements).toEqual({ created: 1, existing: 0 });
    expect(applied.bank?.transactions).toEqual({ added: 6, duplicates: 0, skippedAfterSeam: 1, skippedZero: 0, unreadable: { bad_amount: 1 } });
    const stored = await transactionsOf(env, banks[0]?.['id']);
    expect(stored.map((transaction) => transaction['bankReference'])).toEqual(['sevdesk:307', 'sevdesk:301', 'sevdesk:304', 'sevdesk:305', 'sevdesk:302', 'sevdesk:308']);
    // all of them lie before the start date: stored, not open
    for (const transaction of stored) expect(transaction['state']).toBe('before_start');

    // the cash desk is not mapped: it is an imported, archived account as before
    expect(accounts.find((account) => account['name'] === 'Fixture Cash Desk')).toMatchObject({ imported: true, active: false });
  });

  it('books the payments of the bank on its ledger account and links them to the stored transactions', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;

    const summaries = (await call(env, 'journal.list', { limit: 200 }))['entries'] as Array<{ id: string }>;
    const entries = await Promise.all(summaries.map(async (summary) => call(env, 'journal.get', { id: summary.id })));
    const onBank = entries.filter((entry) => entry['lines'].some((line: any) => line.accountId === bank['ledgerAccountId']));
    // 14 entries: the payment without a link and the one on the cash desk are not on the bank
    expect(onBank).toHaveLength(12);
    for (const entry of entries) expect(entry).toMatchObject({ sourceType: 'import', status: 'posted' });

    // 10 of the 11 are linked; the payment on the transaction that could not be read has no transaction to link
    expect(applied.bank?.matches).toEqual({ created: 11, existing: 0 });
    expect(problemsOf(applied, 'bank_match_transaction_missing')).toBe(1);
    expect(applied.yearsClosed).toEqual([2023, 2024, 2025]);
    expect(applied.yearsLeftOpen).toEqual([]);

    const stored = await transactionsOf(env, bank['id']);
    const byKey = new Map(stored.map((transaction) => [transaction['bankReference'], transaction]));
    // 305 was paid in two parts by two documents: 63.00 and 35.30 add up to the whole transaction
    const two = byKey.get('sevdesk:305') as Record<string, any>;
    expect(two['links'].map((link: any) => link.amount).sort((a: number, b: number) => a - b)).toEqual([-6300, -3530]);
    expect(two['matchedAmount']).toBe(-9830);
    // a link has the amount of the payment, signed like the transaction
    expect((byKey.get('sevdesk:302') as Record<string, any>)['links'].map((link: any) => link.amount)).toEqual([120000]);
    expect((byKey.get('sevdesk:308') as Record<string, any>)['links'].map((link: any) => link.amount)).toEqual([-600]);
    // each link points at an entry that moves the bank's ledger account by the same amount
    for (const transaction of stored) {
      for (const link of transaction['links']) {
        const entry = entries.find((candidate) => candidate['id'] === link.entryId) as Record<string, any>;
        expect(entry['lines'].filter((line: any) => line.accountId === bank['ledgerAccountId']).map((line: any) => line.amount)).toEqual([link.amount]);
        expect(link['entryStatus']).toBe('posted');
      }
    }
    // a transaction that no payment links to is open to match, but lies before the start date, so it is not open
    expect(entries.filter((entry) => entry['lines'].some((line: any) => line.accountId === bank['ledgerAccountId']))).toHaveLength(12);
  });

  it('does nothing when it runs again with the same export: nothing new, nothing doubled', async () => {
    const env = await setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.accounts).toEqual({ created: 0, existing: 8 });
    expect(second.receipts.created).toBe(0);
    expect(second.entries).toEqual({ created: 0, existing: 14 });
    expect(second.bank).toEqual({
      accounts: { created: 0, existing: 1 },
      statements: { created: 0, existing: 1 },
      transactions: { added: 0, duplicates: 0, skippedAfterSeam: 0, skippedZero: 0, unreadable: {} },
      matches: { created: 0, existing: 11 },
    });
    expect(second.problems.filter((problem) => problem.reason.startsWith('rejected:'))).toEqual([]);
    expect((await call(env, 'bank_account.list'))['bankAccounts']).toHaveLength(1);
    expect(((await call(env, 'bank_statement.list', {}))['statements'] as unknown[]).length).toBe(1);
  });

  it('adds only the new transactions and their links when a newer export brings more, and links in a closed year', async () => {
    const env = await setup();
    const first = syntheticExport();
    // the first run closes only 2024: the later payments wait, and their transactions are stored all the same
    const one = await applyPlan(planOf(first, { closedThroughYear: 2024 }), portsOf(env, first));
    expect(one.yearsClosed).toEqual([2023, 2024]);
    expect(one.bank?.accounts).toEqual({ created: 1, existing: 0 });
    // the bank account of this run starts at the first of January 2025
    expect(((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0]).toMatchObject({ startDate: '2025-01-01', seamDate: '2025-09-10' });
    expect(one.bank?.matches.created).toBe(5);

    const exported = newer();
    const two = await applyPlan(planOf(exported, { closedThroughYear: 2025 }), portsOf(env, exported));
    expect(two.yearsClosed).toEqual([2025]);
    // another file: a second statement; the rows it shares with the first are duplicates, only the new one is added
    expect(two.bank?.accounts).toEqual({ created: 0, existing: 1 });
    expect(two.bank?.statements).toEqual({ created: 1, existing: 0 });
    expect(two.bank?.transactions).toEqual({ added: 1, duplicates: 6, skippedAfterSeam: 1, skippedZero: 0, unreadable: { bad_amount: 1 } });
    // the seam moved to the last transaction of the newer export
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    expect(bank['seamDate']).toBe('2025-12-01');
    // the entries of 2024 are there already and keep their links; the entries of 2025 are new, with links made in the run that closes the year
    expect(two.entries.existing).toBe(6);
    expect(two.bank?.matches.existing).toBe(5);
    // 2025: payments 5007 (cash desk, no link), 6001, 5014, 5015, 5017, 5018, 5019 (unreadable), 5020 and 5021 (new): 7 links, 1 missing
    expect(two.bank?.matches.created).toBe(7);
    expect(problemsOf(two, 'bank_match_transaction_missing')).toBe(1);
    const stored = await transactionsOf(env, bank['id']);
    expect(stored).toHaveLength(7);
    expect((stored.find((transaction) => transaction['bankReference'] === 'sevdesk:310') as Record<string, any>)['links']).toHaveLength(1);
    // a third run with the newer export does nothing
    const three = await applyPlan(planOf(exported, { closedThroughYear: 2025 }), portsOf(env, exported));
    expect(three.bank?.transactions.added).toBe(0);
    expect(three.bank?.statements).toEqual({ created: 0, existing: 1 });
    expect(three.bank?.matches).toEqual({ created: 0, existing: 12 });
  });

  it('finds a bank account that has the IBAN already, and keeps it as it is', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const mine = (await call(env, 'bank_account.create', { name: 'Mein Girokonto', iban: BANK_IBAN, startDate: '2024-01-01' }))['bankAccount'];
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.bank?.accounts).toEqual({ created: 0, existing: 1 });
    const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    expect(banks).toHaveLength(1);
    expect(banks[0]).toMatchObject({ id: mine['id'], name: 'Mein Girokonto', startDate: '2024-01-01', seamDate: '2025-09-10' });
    // and remembers it: the next run finds it by the reference
    const references = (await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'bank_account' }))['references'] as Array<Record<string, any>>;
    expect(references).toEqual([expect.objectContaining({ sourceId: '201', targetType: 'bank_account', targetId: mine['id'] })]);
  });

  it('finds a bank account by its reference even when the person renamed it and changed its IBAN', async () => {
    const env = await setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const [bank] = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    await call(env, 'bank_account.update', { id: bank?.['id'], name: 'Renamed', iban: null });
    const again = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(again.bank?.accounts).toEqual({ created: 0, existing: 1 });
    expect((await call(env, 'bank_account.list'))['bankAccounts']).toHaveLength(1);
  });

  it('makes a second bank account with a ledger account of its own when there is one already', async () => {
    const env = await setup();
    const exported = syntheticExport();
    await call(env, 'bank_account.create', { name: 'Other bank', iban: null, startDate: '2024-01-01' });
    await applyPlan(planOf(exported), portsOf(env, exported));
    const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    expect(banks).toHaveLength(2);
    expect(banks[0]?.['ledgerAccountId']).not.toBe(banks[1]?.['ledgerAccountId']);
    expect(banks[1]).toMatchObject({ name: 'Plover Girokonto', seamDate: '2025-09-10' });
  });

  it('starts the bank account on the earliest transaction when no year is closed', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const plan = planOf(exported, { closedThroughYear: null });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.entries.created).toBe(0);
    expect(((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0]).toMatchObject({ startDate: '2023-11-05' });
    // transactions inside the open years are stored and are open to match
    const stored = await transactionsOf(env, ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0]?.['id']);
    expect(stored).toHaveLength(6);
    for (const transaction of stored) expect(transaction['state']).toBe('open');
  });

  describe('when the seam is refused', () => {
    it('stores nothing for that check account, says so, still books the entries and keeps the years closed; a later run completes it', async () => {
      const env = await setup();
      const exported = syntheticExport();
      const refuseSeam = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
        name === 'bank_account.update' ? Promise.resolve({ status: 'rejected', code: 'seam_in_use', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, refuseSeam));
      expect(applied.status).toBe('completed');
      expect(problemsOf(applied, 'rejected:seam_in_use')).toBe(1);
      expect(problemsOf(applied, 'bank_transactions_not_stored')).toBe(1);
      expect(applied.bank?.statements).toEqual({ created: 0, existing: 0 });
      expect(applied.bank?.transactions.added).toBe(0);
      expect(applied.bank?.matches).toEqual({ created: 0, existing: 0 });
      // every payment of the bank has its link missing, and none of that leaves a year open
      expect(problemsOf(applied, 'bank_match_transaction_missing')).toBe(12);
      expect(applied.entries.created).toBe(14);
      expect(applied.yearsClosed).toEqual([2023, 2024, 2025]);
      expect(applied.yearsLeftOpen).toEqual([]);
      expect(((await call(env, 'bank_statement.list', {}))['statements'] as unknown[]).length).toBe(0);

      const later = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(later.bank?.statements).toEqual({ created: 1, existing: 0 });
      expect(later.bank?.transactions.added).toBe(6);
      // the years are closed: the entries are there already, the links are made all the same
      expect(later.entries).toEqual({ created: 0, existing: 14 });
      expect(later.bank?.matches).toEqual({ created: 11, existing: 0 });
      expect(later.problems.filter((problem) => problem.reason.startsWith('rejected:'))).toEqual([]);
    });

    it('counts a refused statement the same way', async () => {
      const env = await setup();
      const exported = syntheticExport();
      const refuseUpload = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
        name === 'bank_statement.upload' ? Promise.resolve({ status: 'rejected', code: 'file_not_supported', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, refuseUpload));
      expect(problemsOf(applied, 'rejected:file_not_supported')).toBe(1);
      expect(problemsOf(applied, 'bank_transactions_not_stored')).toBe(1);
      expect(applied.entries.created).toBe(14);
    });
  });

  it('leaves the entries of a check account whose bank account could not be made undone and the year open', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const refuseBank = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
      name === 'import.bank_account' ? Promise.resolve({ status: 'rejected', code: 'duplicate_iban', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, refuseBank));
    expect(problemsOf(applied, 'rejected:duplicate_iban')).toBe(1);
    expect(problemsOf(applied, 'dependency_failed')).toBe(12);
    expect(applied.entries.created).toBe(2);
    expect(applied.yearsLeftOpen.length).toBeGreaterThan(0);
  });
});

describe('import.bank_match', () => {
  it('is refused in the wrong direction, for an entry that was not imported, and does nothing twice', async () => {
    const env = await setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const stored = await transactionsOf(env, bank['id']);
    const linked = stored.find((transaction) => transaction['bankReference'] === 'sevdesk:302') as Record<string, any>;
    const entryId = linked['links'][0].entryId;
    // the same pair again: nothing happens
    expect(await call(env, 'import.bank_match', { bankAccountId: bank['id'], transactionKey: 'sevdesk:302', entryId, amount: 120000 })).toEqual({ result: 'existing' });
    // a transaction that is not stored
    expect(await call(env, 'import.bank_match', { bankAccountId: bank['id'], transactionKey: 'sevdesk:306', entryId, amount: 120000 })).toEqual({ result: 'transaction_missing' });
    // an outgoing transaction cannot take a link of money in
    const refusal = await refused(env, 'import.bank_match', { bankAccountId: bank['id'], transactionKey: 'sevdesk:301', entryId, amount: 120000 });
    expect(refusal.code).toBe('wrong_direction');
    // an entry that did not come from an import is not linked by this command
    const sales = await call(env, 'account.create', { key: 'sales', name: 'Sales', kind: 'income' });
    const manual = await call(env, 'journal.draft.create', {
      entryDate: '2026-02-01',
      description: 'By hand',
      lines: [
        { accountId: bank['ledgerAccountId'], amount: -100, currency: 'EUR' },
        { accountId: sales['id'], amount: 100, currency: 'EUR' },
      ],
    });
    expect((await refused(env, 'import.bank_match', { bankAccountId: bank['id'], transactionKey: 'sevdesk:301', entryId: manual['id'], amount: -100 })).code).toBe('entry_not_linkable');
    // it asks for the old system's key, nothing else
    expect((await refused(env, 'import.bank_match', { bankAccountId: bank['id'], transactionKey: 'other:301', entryId, amount: 1 })).status).toBe('rejected');
  });
});

describe('import.find_bank_transaction', () => {
  it('finds a stored transaction by the key of the old system, says null for one that is not stored, and refuses another key or a bank account that is not there', async () => {
    const env = await setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const stored = await transactionsOf(env, bank['id']);
    const known = stored.find((transaction) => transaction['bankReference'] === 'sevdesk:302') as Record<string, any>;
    expect(await call(env, 'import.find_bank_transaction', { bankAccountId: bank['id'], transactionKey: 'sevdesk:302' })).toEqual({ transactionId: known['id'] });
    // after the seam: not stored
    expect(await call(env, 'import.find_bank_transaction', { bankAccountId: bank['id'], transactionKey: 'sevdesk:306' })).toEqual({ transactionId: null });
    expect((await refused(env, 'import.find_bank_transaction', { bankAccountId: bank['id'], transactionKey: 'other:302' })).status).toBe('rejected');
    expect((await refused(env, 'import.find_bank_transaction', { bankAccountId: '00000000-0000-7000-8000-0000000000ff', transactionKey: 'sevdesk:302' })).code).toBe('unknown_bank_account');
    // read only: nothing was written
    expect(env.registry.get('import.find_bank_transaction')).toMatchObject({ scope: 'bank:read', risk: 'read' });
  });
});

describe('what a report may contain, with a bank mapping', () => {
  it('holds none of the names, IBANs or texts of the accounts: not in the report, the console text, the log or the run record', async () => {
    const env = await setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const dry = buildReport(plan, 'dry_run');
    const real = buildReport(plan, 'applied', applied);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [formatReport(dry), formatReport(real), JSON.stringify(dry), JSON.stringify(real), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN]) expect(everything, secret).not.toContain(secret);
    expect(JSON.stringify(run.counts)).toContain('"bank"');
    // what it does hold: counts and codes
    expect(formatReport(real)).toContain('bank transactions: 6 added, 0 duplicates, 1 after the seam, 0 of amount 0, unreadable: bad_amount 1');
    expect(formatReport(real)).toContain('bank matches: 11 created, 0 already there');
    expect(formatReport(real)).toContain('bank_match_transaction_missing [flagged] payment: 1');
  });

  it('is built from a shape with no room for values', () => {
    const exported = syntheticExport();
    const report = buildReport(planOf(exported), 'dry_run');
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(report);
    for (const text of strings) expect(text).toMatch(/^(\d{4}-\d{2}-\d{2}|[a-z_:A-Za-z]+)$/);
    expect(report.planned.bank).toEqual({ accounts: 1, entries: 12 });
  });
});
