/**
 * The issued invoices of open years (ADR-0022, section 3, part 2), against the command layer with in-memory stores: every state a planned
 * invoice can come in (unpaid, partly paid, paid), the contacts and the original PDF, the checks before anything is written (category,
 * tax code, number), a second run, a run that is stopped after any step and continued, refusals of the commands, the number series,
 * and what a report may hold. The same on PostgreSQL with the Austrian module is in `packages/server/src/import-sevdesk.invoices.db.test.ts`.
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
import { OutsideKnowledgeError, type CountryModule, type SourceRef, type TaxCode } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, decodeBase64 } from '@marie/files';
import { CONTACT_STORE, DOCUMENT_STORE, MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE, createInMemoryInvoicing, registerInvoicingCommands, type PaymentState } from '@marie/invoicing';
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
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { accountCombinations, applyAccountMapping, buildAccountMappingTemplate, parseAccountMapping, type OpenYearCountry } from './account-mapping.js';
import { applyBankMapping, buildBankMappingTemplate, checkAccountsUsedBy, parseBankMapping, summarizeCheckAccounts } from './bank-mapping.js';
import { toyContactChecks, toyIdentifiers } from './contact-testing.js';
import { applyInvoiceMapping, buildInvoiceMappingTemplate, invoiceCombinations, parseInvoiceMapping } from './invoice-mapping.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { applyPlan, type RunnerPorts } from './runner.js';
import { BANK_IBAN, FIXTURE_SECRETS, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-29', reviewedByTaxAdvisor: false };

const taxCode = (key: string, over: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 2000, validFrom: '2024-01-01', source, ...over });
const CODES: readonly TaxCode[] = [
  taxCode('XX:std'),
  taxCode('XX:red', { rate: 1000 }),
  taxCode('XX:zero', { rate: 0, category: 'exempt' }),
  taxCode('XX:out', { direction: 'output' }),
  taxCode('XX:in', { direction: 'input' }),
];

/** A country that is not any real one: a few tax codes, the periods of 2024 on, numbers of letters, digits and dashes. */
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2024-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => CODES,
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: () => ({ suggestions: [], noSuggestionReason: { en: 'none' } }),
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
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
  invoiceRules: {
    validate: () => [],
    requiredNotes: () => [],
    simplified: () => false,
    numbering: () => ({ maxLength: 60, allowedCharacters: /^[A-Za-z0-9\-/. ]+$/, consecutiveWithinSeries: true, multipleSeriesAllowed: true, source }),
    defaultIncomeAccount: () => 'XX:sales',
  },
  identifiers: toyIdentifiers,
  invoiceTexts: { labels: () => ({}) as never },
  retention: {
    retainUntil: (_type, relatesTo) => {
      if (relatesTo < '2024-01-01') throw new OutsideKnowledgeError('XX', relatesTo, '2024-01-01', '2030-12-31');
      return `${Number(relatesTo.slice(0, 4)) + 7}-12-31`;
    },
  },
  conformance: { fixtures: () => [] },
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
        validFrom: code.validFrom,
        validUntil: code.validUntil ?? null,
        label: null,
      })),
    expenseCategories: () => [{ key: 'XX:office', label: null }],
    incomeCategories: () => [
      { key: 'XX:sales', label: null },
      { key: 'XX:other', label: null },
    ],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
}

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write', 'bank:read', 'bank:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read', 'contacts:write', 'documents:send']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-29T10:00:00Z') });

interface Setup {
  /** The invoice series of MARIE before the run: a pattern and the next value (and the year of the last number given out), else none exists. */
  readonly sequence?: { readonly pattern: string; readonly reset: 'never' | 'yearly'; readonly nextValue: number; readonly lastYear?: number };
  readonly withoutIncome?: boolean;
  readonly archivedIncome?: boolean;
  readonly expenseSales?: boolean;
  /** An invoice of MARIE (not imported) with this number exists. */
  readonly existingNumber?: string;
}

async function setup(options: Setup = {}) {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const receipts = new InMemoryReceiptRepository(ledger);
  const imports = new InMemoryImportRepository();
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
  const taxProfiles = new InMemoryTaxProfileRepository();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const entryStatus = async (entryId: string): Promise<PaymentState | 'gone'> => {
    const entry = await ledger.getEntry(entryId);
    if (entry === undefined) return 'gone';
    if (entry.status === 'draft') return 'draft';
    const all = await ledger.listEntries({ limit: 1000 });
    return all.some((candidate) => candidate.reversesEntryId === entryId && candidate.status === 'posted') ? 'reversed' : 'posted';
  };
  const invoicing = createInMemoryInvoicing({ entryState: entryStatus, constraints: toy.invoiceRules.numbering() });
  const statements = new InMemoryBankStatementRepository({
    entryStatus,
    entryMovement: async (entryId, bankAccountId) => {
      const account = await banks.get(bankAccountId);
      const entry = await ledger.getEntry(entryId);
      if (account === undefined || entry === undefined) return 0;
      return entry.lines.filter((line) => line.accountId === account.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    },
    entryOrigin: async (entryId) => {
      const lines = (await ledger.getEntry(entryId))?.lines ?? [];
      const documentId = lines.find((line) => line.documentId !== undefined)?.documentId;
      if (documentId !== undefined) {
        const document = await invoicing.documents.get(documentId);
        return { kind: 'invoice' as const, id: documentId, number: document?.number ?? null, ...(document?.contactId != null && { contactId: document.contactId }) };
      }
      const receiptId = lines.find((line) => line.receiptId !== undefined)?.receiptId;
      return receiptId === undefined ? null : { kind: 'receipt' as const, id: receiptId };
    },
  } satisfies BankLinkEnvironment);
  const banks = new InMemoryBankAccountRepository((bankAccountId, seam) => statements.seamConflicts(bankAccountId, seam));
  // the chart of the organization: the bank, the tax accounts of the posting policy, two expense and the income categories
  await ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset', systemRole: 'bank' });
  await ledger.createAccount({ key: 'vat_input', name: 'Input tax', kind: 'asset', systemRole: 'vat_input' });
  await ledger.createAccount({ key: 'vat_payable', name: 'VAT payable', kind: 'liability', systemRole: 'vat_payable' });
  await ledger.createAccount({ key: 'office', name: 'Office', kind: 'expense', templateKey: 'XX:office' });
  if (!options.withoutIncome) {
    const sales = await ledger.createAccount({ key: 'sales', name: 'Sales', kind: options.expenseSales ? 'expense' : 'income', templateKey: 'XX:sales' });
    if (options.archivedIncome) await ledger.setAccountActive(sales.id, false);
  }
  await ledger.createAccount({ key: 'other', name: 'Other income', kind: 'income', templateKey: 'XX:other' });
  await invoicing.profiles.replace({
    legalName: 'Muster e.U.', addressLine1: 'Gasse 1', addressLine2: null, postalCode: '1000', city: 'Stadt', country: 'XX', vatId: null, taxNumber: null, email: null, phone: null, web: null,
    bankAccountHolder: null, iban: null, bic: null, companyRegisterNumber: null, invoiceFooterText: null, defaultPaymentDays: null, defaultIncomeAccountId: null, logoFileId: null,
  });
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
          [IMPORT_STORE, imports],
          [CONTACT_STORE, invoicing.contacts],
          [DOCUMENT_STORE, invoicing.documents],
          [ORGANIZATION_PROFILE_STORE, invoicing.profiles],
          [MAIL_SETTINGS_STORE, invoicing.mailSettings],
          [BANK_ACCOUNT_STORE, banks],
          [BANK_STATEMENT_STORE, statements],
          [FILE_STORE, files],
          [FILE_ACCESS_LOG, accessLog],
          [
            FILE_LOCATOR,
            {
              locate: async (fileId: string) => {
                for (const document of await invoicing.documents.list({ limit: 200 })) {
                  const file = await invoicing.documents.getFile(document.id);
                  if (file?.id === fileId) return { ...file, owner: { kind: 'document' as const, id: document.id } };
                }
                return statements.locateFile(fileId);
              },
            },
          ],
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
  registerBankMatchingCommands(registry, countries);
  registerImportCommands(registry);
  registerBankImportCommands(registry);
  registerInvoicingCommands(registry, countries, { renderer: { render: async () => new TextEncoder().encode('%PDF-1.7\n% rendered by the test\n%%EOF\n') } });
  const executor = new CommandExecutor({ registry, unitOfWork });
  const env = { ledger, receipts, imports, statements, banks, files, audit, invoicing, accessLog, executor, registry };
  await call(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  if (options.sequence !== undefined) {
    await call(env, 'number_sequence.set', { scope: 'invoice', pattern: options.sequence.pattern, reset: options.sequence.reset, nextValue: options.sequence.nextValue });
    if (options.sequence.lastYear !== undefined) {
      const stored = (await invoicing.documents.sequences()).find((sequence) => sequence.scope === 'invoice');
      if (stored !== undefined) (stored as { lastYear: number | null }).lastYear = options.sequence.lastYear;
    }
  }
  if (options.existingNumber !== undefined) {
    const contact = (await call(env, 'contact.create', { name: 'Vorhanden GmbH' }))['contact'];
    await invoicing.documents.importIssued({
      type: 'invoice', importedAs: null, number: options.existingNumber, contactId: contact.id, buyerAddress: null, issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
      totals: { net: 100, tax: 20, gross: 120, byRate: [] }, lines: [], pdf: null,
    });
  }
  return env;
}
type Env = Awaited<ReturnType<typeof setup>>;

async function call(env: Pick<Env, 'executor'>, name: string, input: unknown = {}): Promise<Record<string, any>> {
  const result = await env.executor.execute(name, input, context());
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
}

const UNTIL = '2026-11-30';
const ONE = { rate: 20, net: 10000 };

/** The open-year export with the invoices below (ids 8001 and on; numbers RE-2026-0001 and on). */
function exportOf(extend?: (builder: Parameters<NonNullable<Parameters<typeof openYearExport>[0]>>[0]) => void): SyntheticExport {
  return openYearExport((b) => {
    b.contact({ id: 33, name: 'Corge Kunde GmbH', customerNumber: 'KD-33', vatNumber: '' }).contact({ id: 34, person: true, surename: 'Erika', familyname: 'Mustermann', customerNumber: 'KD-34', vatNumber: '' });
    b.unit(1, 'C62').unit(2, 'HUR');
    b.transaction(401, 201, '2026-03-20', { amount: 4000 }).transaction(402, 201, '2026-04-10', { amount: 5000 }).transaction(403, 201, '2026-04-20', { amount: 7000 });
    b.transaction(404, 201, '2026-05-10', { amount: 12000 }).transaction(405, 201, '2026-05-12', { amount: 'not a number' }).transaction(406, 201, '2026-05-14', { amount: 5000 });
    b.transaction(407, 201, '2026-06-02', { amount: 12000 });
    // 8001 unpaid; 8002 partly paid; 8003 paid by two transactions (a person as the contact)
    b.invoice({ id: 8001, date: '2026-02-10', status: '200', number: 'RE-2026-0001', positions: [ONE] });
    b.invoice({ id: 8002, date: '2026-03-01', status: '200', number: 'RE-2026-0002', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8002, transaction: 401, amount: 4000, date: '2026-03-20' });
    b.invoice({ id: 8003, date: '2026-04-01', number: 'RE-2026-0003', contact: 34, positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8003, transaction: 402, amount: 5000, date: '2026-04-10' });
    b.link({ object: 'Invoice', documentId: 8003, transaction: 403, amount: 7000, date: '2026-04-20' });
    // 8004 has no PDF; 8005 no contact; 8006 a contact that is not in the export
    b.invoice({ id: 8004, date: '2026-05-04', status: '200', number: 'RE-2026-0004', file: null, positions: [ONE] });
    b.invoice({ id: 8005, date: '2026-05-05', status: '200', number: 'RE-2026-0005', contact: null, positions: [ONE] });
    b.invoice({ id: 8006, date: '2026-05-06', status: '200', number: 'RE-2026-0006', contact: 99, positions: [ONE] });
    // 8007: a position with a quantity, a unit and a discount, one that is plain; two rates
    b.invoice({
      id: 8007,
      date: '2026-05-07',
      status: '200',
      number: 'RE-2026-0007',
      positions: [
        { rate: 10, net: 13500, quantity: '1.5', price: 10000, discount: '10', isPercentage: true, unit: 2, text: 'Waldo Leistung' },
        { rate: 20, net: 5000, quantity: '2', price: 2500, unit: 1 },
      ],
    });
    // 8008 is paid on a transaction that cannot be read (it is not stored); 8009 on one that is smaller than the payment (the match is refused)
    b.invoice({ id: 8008, date: '2026-05-08', number: 'RE-2026-0008', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8008, transaction: 405, amount: 12000, date: '2026-05-12' });
    b.invoice({ id: 8009, date: '2026-05-09', number: 'RE-2026-0009', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8009, transaction: 406, amount: 12000, date: '2026-05-14' });
    // 8010 paid in full on one transaction
    b.invoice({ id: 8010, date: '2026-05-30', number: 'RE-2026-0010', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8010, transaction: 407, amount: 12000, date: '2026-06-02' });
    // in the closed year: paid in full (imported as before, nothing of the open part), and an old number of the series
    b.invoice({ id: 8020, date: '2025-06-01', number: 'RE-2025-0300', positions: [ONE] });
    b.transaction(410, 201, '2025-06-05', { amount: 12000 });
    b.link({ object: 'Invoice', documentId: 8020, transaction: 410, amount: 12000, date: '2025-06-05' });
    extend?.(b);
  });
}

interface PlanOptions {
  readonly codes?: (on: string) => readonly TaxCode[];
  readonly invoiceMapping?: (row: Record<string, unknown>) => void;
  readonly withoutInvoiceMapping?: boolean;
}

function planOf(exported: SyntheticExport, options: PlanOptions = {}): ImportPlan {
  const data = toExportData(exported);
  const base = buildPlan(data, fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks });
  const bankFile = structuredClone(buildBankMappingTemplate(data, UNTIL)) as unknown as { checkAccounts: Array<Record<string, any>> };
  const alpha = bankFile.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;
  alpha['target'] = 'bank_account';
  alpha['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
  (bankFile.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>)['target'] = 'none';
  const withBank = applyBankMapping(base, parseBankMapping(bankFile, summarizeCheckAccounts(data, UNTIL), { until: UNTIL, closedThroughYear: 2025, usedByPayments: checkAccountsUsedBy(base) }));
  const country = portOf(options.codes);
  const accountTemplate = JSON.parse(JSON.stringify(buildAccountMappingTemplate(withBank, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of accountTemplate.combinations) {
    row['category'] = 'XX:office';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
  }
  const withReceipts = applyAccountMapping(withBank, parseAccountMapping(accountTemplate, accountCombinations(withBank, country), country, { until: UNTIL, closedThroughYear: 2025 }), country);
  if (options.withoutInvoiceMapping === true) return withReceipts;
  const invoiceTemplate = JSON.parse(JSON.stringify(buildInvoiceMappingTemplate(withReceipts, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of invoiceTemplate.combinations) {
    row['category'] = 'XX:sales';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:out' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    options.invoiceMapping?.(row);
  }
  return applyInvoiceMapping(withReceipts, parseInvoiceMapping(invoiceTemplate, invoiceCombinations(withReceipts, country), country, { until: UNTIL, closedThroughYear: 2025 }), country);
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

const invoicesOf = async (env: Env) => {
  const listed = (await call(env, 'invoice.list', { limit: 200 }))['documents'] as Array<Record<string, any>>;
  return Promise.all(listed.map(async (document) => (await call(env, 'invoice.get', { id: document['id'] }))['document'] as Record<string, any>));
};
const byNumber = (documents: ReadonlyArray<Record<string, any>>, number: string): Record<string, any> => documents.find((document) => document['number'] === number) as Record<string, any>;

/** What a run made, without ids and times. */
async function snapshot(env: Env) {
  const invoices = await invoicesOf(env);
  const entries = (await call(env, 'journal.list', { limit: 200 }))['entries'] as Array<{ id: string }>;
  const detailed = await Promise.all(entries.map((entry) => call(env, 'journal.get', { id: entry.id })));
  const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
  const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: banks[0]?.['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
  const sequences = (await call(env, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>;
  return {
    invoices: invoices
      .map((invoice) => [invoice['number'], invoice['status'], invoice['origin'], invoice['contactId'] === null ? null : 'c', invoice['buyerAddress'], invoice['totals'], invoice['pdfFileId'] === null ? null : 'f', invoice['payments'].map((payment: any) => [payment.paymentDate, payment.amount, payment.state])])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    entries: detailed.map((entry) => [entry['entryDate'], entry['status'], entry['sourceType'], entry['lines'].map((line: any) => line.amount)]).sort(),
    transactions: transactions.map((transaction) => [transaction['bankReference'], transaction['state'], transaction['links'].map((link: any) => [link.entryStatus, link.amount])]),
    contacts: ((await call(env, 'contact.list', { includeArchived: true, limit: 200 }))['contacts'] as unknown[]).length,
    files: env.files.size,
    sequences: sequences.map((sequence) => [sequence['scope'], sequence['pattern'], sequence['nextValue']]),
    references: ((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', limit: 1000 }))['references'] as unknown[]).length,
  };
}

describe('a run with the plan for the issued invoices of open years', () => {
  it('makes issued invoices with their original PDF, the contacts, and books the payments the ordinary way', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    expect(plan.openInvoices.map((invoice) => `${invoice.sourceId}:${invoice.state}`).sort()).toEqual([
      '8001:unpaid', '8002:partly_paid', '8003:paid', '8004:unpaid', '8005:unpaid', '8006:unpaid', '8007:unpaid', '8008:paid', '8009:paid', '8010:paid',
    ]);
    const applied = await applyPlan(plan, portsOf(env, exported));

    expect(applied.status).toBe('completed');
    expect(applied.open?.stopped).toBe(false);
    expect(applied.openInvoices?.stopped).toBe(false);
    expect(applied.openInvoices?.years).toEqual([
      { year: 2026, invoices: { created: 10, existing: 0 }, unpaid: 7, partlyPaid: 1, paid: 2, other: 0, paymentsBooked: 4, withoutFile: 1, refused: { 'rejected:amount_exceeds_remaining': 1 } },
    ]);
    expect(problemsOf(applied, 'bank_match_transaction_missing', 'payment')).toBe(1);
    expect(problemsOf(applied, 'rejected:amount_exceeds_remaining', 'payment')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_payment_not_booked', 'payment')).toBe(2);
    expect(problemsOf(applied, 'open_invoice_without_file', 'invoice')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_contact_not_imported', 'invoice')).toBe(0);

    const invoices = await invoicesOf(env);
    expect(invoices.filter((invoice) => invoice['type'] === 'invoice')).toHaveLength(10);
    expect(invoices.every((invoice) => invoice['origin'] === 'import')).toBe(true);
    // the number of the old system, exactly; the original PDF, byte for byte; no snapshot of MARIE
    const unpaid = byNumber(invoices, 'RE-2026-0001');
    expect(unpaid).toMatchObject({ status: 'issued', origin: 'import', issueDate: '2026-02-10', dueDate: '2026-02-24', buyerAddress: 'Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien', headerText: 'Waldo Leistung Marke Fred', footerText: 'Garply Kundenmail', openAmount: 12000, organizationSnapshot: null, contactSnapshot: null, embeddedXml: null });
    expect(unpaid['totals']).toMatchObject({ net: 10000, tax: 2000, gross: 12000 });
    expect(unpaid['lines']).toEqual([expect.objectContaining({ net: 10000, tax: 2000, gross: 12000, rateBp: 2000, taxCodeKey: 'XX:out', quantity: '1', unit: 'piece' })]);
    const file = await call(env, 'invoice.get_file', { id: unpaid['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(Buffer.from(exported.files.get('invoice-8001.pdf') as Uint8Array))).toBe(true);
    // the contact is the imported one; a person is a contact too; none and unknown: the address as printed
    const contacts = (await call(env, 'contact.list', { includeArchived: true, limit: 200 }))['contacts'] as Array<Record<string, any>>;
    expect(unpaid['contactId']).toBe(contacts.find((contact) => contact['name'] === 'Corge Kunde GmbH')?.['id']);
    expect(byNumber(invoices, 'RE-2026-0003')['contactId']).toBe(contacts.find((contact) => contact['name'] === 'Erika Mustermann')?.['id']);
    expect(byNumber(invoices, 'RE-2026-0005')).toMatchObject({ contactId: null, contactName: 'Corge Kunde GmbH' });
    expect(byNumber(invoices, 'RE-2026-0006')).toMatchObject({ contactId: null });
    expect(byNumber(invoices, 'RE-2026-0004')).toMatchObject({ pdfFileId: null });
    // a position with a quantity, a unit and a discount
    expect(byNumber(invoices, 'RE-2026-0007')['lines'][0]).toMatchObject({ quantity: '1.5', unit: 'hour', discountBp: 1000, net: 13500, unitPrice: 10000, discountNet: 1500 });
    expect(byNumber(invoices, 'RE-2026-0007')['totals']['byRate']).toHaveLength(2);

    // the payments: ordinary entries, posted, on the bank account, with the date of the old system; the status follows them
    expect(byNumber(invoices, 'RE-2026-0002')).toMatchObject({ status: 'partly_paid', paidAmount: 4000, openAmount: 8000 });
    expect(byNumber(invoices, 'RE-2026-0002')['payments']).toEqual([expect.objectContaining({ paymentDate: '2026-03-20', amount: 4000, state: 'posted' })]);
    const paid = byNumber(invoices, 'RE-2026-0003');
    expect(paid).toMatchObject({ status: 'paid', paidAmount: 12000, openAmount: 0 });
    expect(paid['payments'].map((payment: any) => [payment.paymentDate, payment.amount, payment.state])).toEqual([['2026-04-10', 5000, 'posted'], ['2026-04-20', 7000, 'posted']]);
    const entry = await call(env, 'journal.get', { id: paid['payments'][0].journalEntryId });
    expect(entry).toMatchObject({ sourceType: 'document', status: 'posted', entryDate: '2026-04-10' });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    expect(entry['lines'].find((line: any) => line.accountId === bank['ledgerAccountId'])).toMatchObject({ amount: 5000 });
    // the unreadable one is not booked, the refused one is not booked; both stay as far as they got (issued)
    expect(byNumber(invoices, 'RE-2026-0008')).toMatchObject({ status: 'issued', payments: [] });
    expect(byNumber(invoices, 'RE-2026-0009')).toMatchObject({ status: 'issued', payments: [] });
    expect(byNumber(invoices, 'RE-2026-0010')).toMatchObject({ status: 'paid' });

    // the bank transactions: matched where the invoice is paid, open where it is not
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const state = (key: string) => (transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>)['state'];
    expect(['sevdesk:401', 'sevdesk:402', 'sevdesk:403', 'sevdesk:407'].map(state)).toEqual(['matched', 'matched', 'matched', 'matched']);
    expect(state('sevdesk:406')).toBe('open');
    expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:405')).toBeUndefined();
    // the closed part is as before: the invoice of 2025 is not one of the open part
    expect(invoices.find((invoice) => invoice['number'] === 'RE-2025-0300')).toBeUndefined();
    // the run recorded the open invoices in its counts
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run.counts.openInvoices.years[0]).toMatchObject({ year: 2026, paid: 2 });
  });

  it('lets the person do with such an invoice what is allowed: pay it, refund it, send it; the original goes out; reopen is refused', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const invoices = await invoicesOf(env);
    const unpaid = byNumber(invoices, 'RE-2026-0001');
    // not reopened: MARIE cannot print a new version of it
    const refusal = await env.executor.execute('invoice.reopen', { id: unpaid['id'] }, context());
    expect(refusal).toMatchObject({ status: 'rejected', code: 'imported_document' });
    expect((await call(env, 'invoice.get', { id: unpaid['id'] }))['reopen']).toMatchObject({ allowed: false, reasonCode: 'imported' });
    // a payment of the new time, and a refund
    const payment = await call(env, 'invoice.record_payment', { id: unpaid['id'], paymentDate: '2026-12-02', amount: 12000, account: 'bank' });
    await call(env, 'journal.post', { id: payment['entry'].id });
    expect((await call(env, 'invoice.get', { id: unpaid['id'] }))['document']).toMatchObject({ status: 'paid' });
    const refund = await call(env, 'invoice.record_refund', { id: unpaid['id'], refundDate: '2026-12-05', amount: 2000, account: 'bank' });
    await call(env, 'journal.post', { id: refund['entry'].id });
    expect((await call(env, 'invoice.get', { id: unpaid['id'] }))['document']).toMatchObject({ status: 'partly_paid' });
    // the e-mail takes the original PDF (an unknown recipient is typed in: this invoice has a contact without an address, so nothing is suggested)
    const defaults = await call(env, 'document.send.defaults', { id: byNumber(invoices, 'RE-2026-0002')['id'] });
    expect(defaults).toMatchObject({ to: [], attachmentName: 'invoice-RE-2026-0002.pdf' });
    expect(defaults['warnings'].map((warning: any) => warning.id)).toEqual(['einvoice_consent_missing@contact']);
    // the original file is the one that is stored: the same bytes by the download and by the file store
    const file = await call(env, 'invoice.get_file', { id: byNumber(invoices, 'RE-2026-0002')['id'] });
    expect(file).toMatchObject({ name: 'invoice-RE-2026-0002.pdf', mimeType: 'application/pdf' });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(Buffer.from(exported.files.get('invoice-8002.pdf') as Uint8Array))).toBe(true);
    // an invoice without a contact can be sent to a typed recipient, one without a PDF cannot
    const bare = byNumber(invoices, 'RE-2026-0005');
    expect(await call(env, 'document.send.defaults', { id: bare['id'] })).toMatchObject({ to: [] });
    const noPdf = await env.executor.execute('document.send.defaults', { id: byNumber(invoices, 'RE-2026-0004')['id'] }, context());
    expect(noPdf).toMatchObject({ status: 'rejected' });
  });

  it('matches a bank transaction of a later bank file to an unpaid imported invoice the ordinary way', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const unpaid = byNumber(await invoicesOf(env), 'RE-2026-0001');
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    // a statement of the new time: after the seam
    const file = await env.statements.insertFile({ sha256: 'a'.repeat(64), size: 1, mimeType: 'text/csv', originalName: 'new.csv', storageKey: 'aa/' + 'a'.repeat(64), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: bank['id'], fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 1, addedCount: 1, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const [transaction] = await env.statements.insertTransactions([
      { bankAccountId: bank['id'], statementId: statement.id, dedupeKey: 'new-1', bookingDate: '2026-12-03', valueDate: null, amount: 12000, currency: 'EUR', counterpartyName: 'Corge Kunde GmbH', counterpartyIban: null, remittance: 'RE-2026-0001', endToEndId: null, bankReference: null, details: [] },
    ]);
    const suggestions = (await call(env, 'bank_transaction.suggest', { id: (transaction as { id: string }).id }))['suggestions'] as Array<Record<string, any>>;
    expect(suggestions[0]).toMatchObject({ kind: 'invoice', id: unpaid['id'], number: 'RE-2026-0001', openAmount: 12000 });
    const matched = await call(env, 'bank_transaction.match', { id: (transaction as { id: string }).id, target: { invoiceId: unpaid['id'] } });
    expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-12-03' });
    await call(env, 'journal.post', { id: matched['entry'].id });
    expect((await call(env, 'invoice.get', { id: unpaid['id'] }))['document']).toMatchObject({ status: 'paid' });
    expect((await call(env, 'bank_transaction.get', { id: (transaction as { id: string }).id }))['transaction']).toMatchObject({ state: 'matched' });
  });

  it('leaves out a planned invoice that a cancellation invoice cancels (it is no open unpaid invoice; a later change applies it) and counts it', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.invoice({ id: 8011, date: '2026-06-01', status: '200', number: 'RE-2026-0011', positions: [ONE] });
      b.invoice({ id: 8012, date: '2026-06-02', status: '200', type: 'SR', number: 'ST-2026-0001', origin: 8011, positions: [{ rate: 20, net: -10000 }] });
    });
    const plan = planOf(exported);
    expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8011')).toMatchObject({ state: 'cancelled', cancellation: { sourceId: '8012' } });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.stopped).toBe(false);
    expect(applied.openInvoices?.years[0]).toMatchObject({ year: 2026, invoices: { created: 10, existing: 0 }, unpaid: 7 });
    expect(problemsOf(applied, 'open_invoice_cancellation_not_applied', 'invoice')).toBe(1);
    const found = (await call(env, 'invoice.find_by_number', { numbers: ['RE-2026-0011', 'ST-2026-0001'] }))['found'] as unknown[];
    expect(found).toEqual([]);
  });

  it('changes nothing when it runs again', async () => {
    const env = await setup({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await snapshot(env);
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await snapshot(env)).toEqual(before);
    expect(second.openInvoices?.years).toEqual([expect.objectContaining({ year: 2026, invoices: { created: 0, existing: 10 }, paymentsBooked: 4, paid: 2, partlyPaid: 1, unpaid: 7 })]);
    expect(second.contacts).toEqual({ created: 0, existing: 2 });
    expect(second.openInvoices?.sequence).toBe('already_beyond');
  });

  it('does not book again what a person reversed, and leaves a cancelled invoice alone', async () => {
    const env = await setup();
    const exported = exportOf();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const invoices = await invoicesOf(env);
    const paid = byNumber(invoices, 'RE-2026-0010');
    await call(env, 'journal.reverse', { id: paid['payments'][0].journalEntryId });
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect((await call(env, 'invoice.get', { id: paid['id'] }))['document']).toMatchObject({ status: 'issued' });
    expect((await call(env, 'invoice.get', { id: paid['id'] }))['document']['payments']).toHaveLength(1);
    expect(second.openInvoices?.years[0]).toMatchObject({ paid: 1 });
  });

  describe('stopped after any step and continued', () => {
    const steps = ['invoice.import_issued', 'import.find_bank_transaction', 'bank_transaction.match', 'journal.post'] as const;
    for (const step of steps) {
      for (const nth of [1, 3]) {
        it(`after ${step} was interrupted (call ${nth}), a second run ends in the state of one clean run`, async () => {
          const clean = await setup();
          const exported = exportOf();
          await applyPlan(planOf(exported), portsOf(clean, exported));
          const expected = await snapshot(clean);

          const env = await setup();
          let seen = 0;
          let failed = false;
          const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
            if (name === step) {
              seen += 1;
              if (seen === nth) {
                failed = true;
                return Promise.reject(new Error('interrupted'));
              }
            }
            return run();
          };
          await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
          expect(failed).toBe(true);
          const runs = (await call(env, 'import.list_runs', {}))['runs'] as Array<Record<string, any>>;
          expect(runs[0]).toMatchObject({ status: 'failed' });
          const resumed = await applyPlan(planOf(exported), portsOf(env, exported));
          expect(resumed.status).toBe('completed');
          expect(await snapshot(env)).toEqual(expected);
        });
      }
    }

    it('after an interruption of the posting a draft entry is there, and the next run posts it', async () => {
      const env = await setup();
      const exported = exportOf();
      let posts = 0;
      const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
        // the receipts of the open part are posted first: the first posting of an invoice payment is the one that fails
        if (name === 'journal.post') {
          posts += 1;
          if (posts === 3) return Promise.reject(new Error('interrupted'));
        }
        return run();
      };
      await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
      const middle = byNumber(await invoicesOf(env), 'RE-2026-0002');
      expect(middle['payments']).toEqual([expect.objectContaining({ state: 'draft' })]);
      expect(middle).toMatchObject({ status: 'issued' });
      await applyPlan(planOf(exported), portsOf(env, exported));
      expect(byNumber(await invoicesOf(env), 'RE-2026-0002')).toMatchObject({ status: 'partly_paid' });
    });
  });

  describe('before anything of the invoices is written', () => {
    const receiptsOf = async (env: Env) => ((await call(env, 'receipt.list', { limit: 200 }))['receipts'] as unknown[]).length;

    it('stops the invoices when a category is not in the chart, and still applies the receipts and the contacts', async () => {
      const env = await setup({ withoutIncome: true });
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices).toMatchObject({ stopped: true, sequence: 'not_run' });
      expect(problemsOf(applied, 'open_invoice_category_missing', 'account')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_part_not_applied', 'year')).toBe(1);
      expect(applied.status).toBe('completed');
      // the receipts and the contacts are there, no invoice and no reference to one
      expect(applied.open?.stopped).toBe(false);
      expect(await receiptsOf(env)).toBeGreaterThan(0);
      expect(applied.contacts.created).toBe(2);
      expect((await invoicesOf(env)).filter((invoice) => invoice['type'] === 'invoice')).toHaveLength(0);
      expect(((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'invoice', limit: 100 }))['references'] as unknown[]).length).toBe(0);
      // a run with the category in the chart applies it
      const fixed = await setup();
      expect((await applyPlan(planOf(exported), portsOf(fixed, exported))).openInvoices?.stopped).toBe(false);
    });

    it('stops them when the account of a category is archived, or is not an income category', async () => {
      const exported = exportOf();
      const archivedEnv = await setup({ archivedIncome: true });
      const archived = await applyPlan(planOf(exported), portsOf(archivedEnv, exported));
      expect(archived.openInvoices?.stopped).toBe(true);
      expect(problemsOf(archived, 'open_invoice_category_archived', 'account')).toBe(1);
      expect(await invoicesOf(archivedEnv)).toHaveLength(0);
      const expenseEnv = await setup({ expenseSales: true });
      const expense = await applyPlan(planOf(exported), portsOf(expenseEnv, exported));
      expect(problemsOf(expense, 'open_invoice_category_not_income', 'account')).toBe(1);
      expect(expense.openInvoices?.stopped).toBe(true);
    });

    it('stops them when a tax code is not valid for output tax on a date a booking uses, or is for input tax only', async () => {
      const exported = exportOf();
      // the mapping was checked against a country that lists the code for the whole year; the apply step asks again on the payment dates
      const narrow = portOf((on) => CODES.filter((code) => code.key !== 'XX:out' || on <= '2026-04-15'));
      const env = await setup();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { country: narrow }));
      expect(applied.openInvoices?.stopped).toBe(true);
      // the invoices with a date, a service end, a payment or a rate date after 15 April that use the code: 8003 (second payment), 8004 to 8010 at the 20 % rate (8007 has two rates)
      expect(problemsOf(applied, 'open_invoice_tax_code_invalid', 'invoice')).toBe(8);
      expect(await invoicesOf(env)).toHaveLength(0);
      // a code that is for input tax only on the payment date
      const inputOnly = portOf((on) => CODES.map((code) => (code.key === 'XX:out' && on >= '2026-06-01' ? { ...code, direction: 'input' as const } : code)));
      const other = await setup();
      expect(problemsOf(await applyPlan(planOf(exported), portsOf(other, exported, { country: inputOnly })), 'open_invoice_tax_code_invalid', 'invoice')).toBe(1);
      // and when the rate date throws (outside the knowledge range): the invoices that ask for it, which are all of them
      const outside: OpenYearCountry = { ...portOf(), rateDate: () => { throw new OutsideKnowledgeError('XX', '2026-03-10', '2030-01-01', '2030-12-31'); } };
      const third = await setup();
      expect(problemsOf(await applyPlan(planOf(exported), portsOf(third, exported, { country: outside })), 'open_invoice_tax_code_invalid', 'invoice')).toBe(10);
    });

    it('stops them when a planned number belongs to an invoice that exists and was not imported from this source record', async () => {
      const env = await setup({ existingNumber: 'RE-2026-0004' });
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices?.stopped).toBe(true);
      expect(problemsOf(applied, 'open_invoice_number_collision', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_part_not_applied', 'year')).toBe(1);
      expect(await invoicesOf(env)).toHaveLength(1);
      // the exit of the command line is 3 for a stopped part (see the server test); the contacts and receipts are not affected
      expect(applied.contacts.created).toBe(2);
      expect(await receiptsOf(env)).toBeGreaterThan(0);
    });

    it('finds no collision with the invoices that this source imported earlier (a second run)', async () => {
      const env = await setup();
      const exported = exportOf();
      await applyPlan(planOf(exported), portsOf(env, exported));
      const second = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(second.openInvoices?.stopped).toBe(false);
      expect(problemsOf(second, 'open_invoice_number_collision')).toBe(0);
    });

    it('refuses a plan with invoices of open years and no country to check them against, before the run is recorded', async () => {
      const env = await setup();
      const exported = exportOf();
      const { openYearCountry: _country, ...ports } = portsOf(env, exported);
      await expect(applyPlan(planOf(exported), ports)).rejects.toThrow(/no country/);
      expect(((await call(env, 'import.list_runs', {}))['runs'] as unknown[]).length).toBe(0);
    });

    it('applies nothing of the invoices without an invoice mapping, whatever else the plan holds', async () => {
      const env = await setup();
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported, { withoutInvoiceMapping: true }), portsOf(env, exported));
      expect(applied.openInvoices).toBeUndefined();
      expect((await invoicesOf(env)).filter((invoice) => invoice['type'] === 'invoice')).toHaveLength(0);
      expect(applied.contacts.created).toBe(2);
    });
  });

  describe('the number series of MARIE', () => {
    const outcome = async (setupOptions: Setup) => {
      const env = await setup(setupOptions);
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      const sequence = ((await call(env, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>).find((entry) => entry['scope'] === 'invoice');
      return { applied, outcome: applied.openInvoices?.sequence, sequence, env };
    };

    it('moves forward past the highest old number when it has the format of the old numbers', async () => {
      const { outcome: result, sequence, applied } = await outcome({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      expect(result).toBe('moved');
      expect(sequence).toMatchObject({ pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 11 });
      expect(problemsOf(applied, 'open_invoice_sequence_format_differs')).toBe(0);
    });

    it('lets the next invoice MARIE issues take the number after the old ones', async () => {
      const { env } = await outcome({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      const contact = (await call(env, 'contact.create', { name: 'Neu GmbH' }))['contact'];
      const draft = await call(env, 'invoice.draft.create', { contactId: contact['id'], issueDate: '2026-12-01', lines: [{ description: 'x', unitPrice: 1000, taxCodeKey: 'XX:out', accountId: (await call(env, 'account.list', { activeOnly: true }))['accounts'].find((account: any) => account.templateKey === 'XX:sales').id }] });
      const issues = (await call(env, 'invoice.validate', { id: draft['id'] }))['issues'] as Array<{ id: string }>;
      const issued = await call(env, 'invoice.issue', { id: draft['id'], acknowledgedWarnings: issues.map((issue) => issue.id) });
      expect(issued['number']).toBe('RE-2026-0011');
    });

    it('leaves it alone when it is beyond the old numbers already, and never moves it backwards', async () => {
      const { outcome: result, sequence } = await outcome({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 50 } });
      expect(result).toBe('already_beyond');
      expect(sequence).toMatchObject({ nextValue: 50 });
    });

    it('changes nothing and says so when its format is not one of the old numbers (the default series, another prefix)', async () => {
      const first = await outcome({});
      expect(first.outcome).toBe('format_differs');
      expect(problemsOf(first.applied, 'open_invoice_sequence_format_differs', 'invoice')).toBe(1);
      expect(first.sequence).toBeUndefined();
      const second = await outcome({ sequence: { pattern: 'R-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      expect(second.outcome).toBe('format_differs');
      expect(second.sequence).toMatchObject({ pattern: 'R-{YYYY}-{seq:4}', nextValue: 1 });
      // a different width is another format, too
      const third = await outcome({ sequence: { pattern: 'RE-{YYYY}-{seq:5}', reset: 'yearly', nextValue: 1 } });
      expect(third.outcome).toBe('format_differs');
    });

    it('does not move a yearly series that restarts in the year of the old numbers: a person sets it', async () => {
      const { outcome: result, sequence, applied } = await outcome({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 3, lastYear: 2025 } });
      expect(result).toBe('not_moved');
      expect(sequence).toMatchObject({ nextValue: 3 });
      expect(problemsOf(applied, 'open_invoice_sequence_not_moved', 'invoice')).toBe(1);
    });

    it('says nothing about a series when no old number has a counter', async () => {
      const env = await setup();
      const exported = exportOf();
      const plan = planOf(exported);
      const noCounters: ImportPlan = { ...plan, invoiceNumberFormats: [] };
      const applied = await applyPlan(noCounters, portsOf(env, exported));
      expect(applied.openInvoices?.sequence).toBe('none');
      expect(problemsOf(applied, 'open_invoice_sequence_format_differs')).toBe(0);
    });

    it('is a plain `number_sequence.set` of the existing command: refused numbers are counted as the command refused them', async () => {
      const env = await setup({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      const exported = exportOf();
      const refuse = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
        name === 'number_sequence.set' ? Promise.resolve({ status: 'rejected', code: 'number_sequence_invalid', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuse }));
      expect(applied.openInvoices?.sequence).toBe('not_moved');
      expect(problemsOf(applied, 'rejected:number_sequence_invalid', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_sequence_not_moved', 'invoice')).toBe(1);
    });
  });

  it('is refused for a bank movement that differs from the payment: the draft is discarded and the payment is not booked', async () => {
    const env = await setup();
    const exported = exportOf();
    // what the entry moves on the bank account is changed on its way back: the old system said 40.00 was paid, the booking says 41.00
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, {
      wrap: async (name, _input, run) => {
        const result = await run();
        if (name !== 'bank_transaction.match' || result.status !== 'executed') return result;
        const output = structuredClone(result.output) as { entry: { lines: Array<{ amount: number }> } };
        output.entry.lines = output.entry.lines.map((line) => (line.amount === 4000 ? { ...line, amount: 4100 } : line));
        return { ...result, output } as ExecutionResult;
      },
    }));
    expect(problemsOf(applied, 'open_invoice_amount_differs', 'payment')).toBe(1);
    const invoice = byNumber(await invoicesOf(env), 'RE-2026-0002');
    expect(invoice).toMatchObject({ status: 'issued', payments: [], openAmount: 12000 });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect((transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:401') as Record<string, any>)['state']).toBe('open');
  });

  it('counts a refused posting as rejected:<code>, leaves the draft and goes on', async () => {
    const env = await setup();
    const exported = exportOf();
    const refuse = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
      name === 'journal.post' ? Promise.resolve({ status: 'rejected', code: 'period_closed', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuse }));
    expect(applied.status).toBe('completed');
    expect(problemsOf(applied, 'rejected:period_closed', 'payment')).toBeGreaterThanOrEqual(4);
    expect(applied.openInvoices?.years[0]).toMatchObject({ paymentsBooked: 0, paid: 0, partlyPaid: 0, unpaid: 10 });
    expect(byNumber(await invoicesOf(env), 'RE-2026-0002')['payments']).toEqual([expect.objectContaining({ state: 'draft' })]);
    // the next run posts them
    const later = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(later.openInvoices?.years[0]).toMatchObject({ paymentsBooked: 4 });
  });

  it('refuses a payment in a closed fiscal year and goes on', async () => {
    const env = await setup();
    const exported = exportOf();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, {
      wrap: async (name, _input, run) => {
        // a person closes 2026 after the invoices are made and before they are booked
        if (name === 'import.find_bank_transaction') await call(env, 'fiscal_year.close', { year: 2026 });
        return run();
      },
    }));
    expect(applied.status).toBe('completed');
    expect(applied.problems.some((problem) => problem.reason.startsWith('rejected:') && problem.kind === 'payment')).toBe(true);
    expect(applied.openInvoices?.years[0]?.paymentsBooked).toBe(0);
  });
});

describe('what a report may contain, with the invoices of open years', () => {
  it('holds none of the names, addresses, numbers, IBANs, categories, tax codes or file names: not in the report, the console text, the log or the run record', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const dry = buildReport(plan, 'dry_run');
    const real = buildReport(plan, 'applied', applied);
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const everything = [formatReport(dry), formatReport(real), JSON.stringify(dry), JSON.stringify(real), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'XX:office', 'XX:sales', 'XX:out', 'XX:std', 'RE-2026', 'RE-2025', 'Corge', 'Grault', 'Waldo', 'Garply', 'Mustermann', 'KD-33', 'Zzyzx']) expect(everything, secret).not.toContain(secret);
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
    // no bytes of a PDF either
    expect(everything).not.toContain('%PDF');
    expect(decodeBase64('', 1)).toEqual(new Uint8Array());
  });

  it('says in the dry run that the invoices are planned and in the applied report what was done and what became of the series', async () => {
    const env = await setup({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
    const exported = exportOf();
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    const dry = formatReport(buildReport(plan, 'dry_run'));
    const real = formatReport(buildReport(plan, 'applied', applied));
    expect(dry).toContain('plan for open invoices (planned, nothing is written):');
    expect(dry).not.toContain('Applied');
    expect(real).not.toContain('planned, nothing is written');
    expect(real).not.toContain('not applied yet');
    expect(real).toContain('2026: 10 invoices created, 0 already there; now 7 unpaid, 1 partly paid, 2 paid; 4 payments booked, 1 without a file; refused: rejected:amount_exceeds_remaining 1');
    expect(real).toContain('number series: moved');
    expect(real).toContain('open_invoice_payment_not_booked [flagged] payment: 2');
  });
});
