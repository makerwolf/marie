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
import { ARCHIVED_INVOICE_STORE, CONTACT_STORE, DOCUMENT_LAYOUT_STORE, DOCUMENT_STORE, ITEM_STORE, MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE, createInMemoryInvoicing, registerInvoicingCommands, spreadDiscountAndTax, type PaymentState } from '@marie/invoicing';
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
import { applyDecisions } from './decisions.js';
import { discountedSums } from './estimates.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { applyInvoiceArchiveOnly } from './runner-archive.js';
import { applyPlan, type RunnerPorts } from './runner.js';
import { planSettlements } from './settlements.js';
import { BANK_IBAN, FIXTURE_SECRETS, addSettlements, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';
import { samplePdf } from '@marie/files/testing';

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
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: {
    validate: () => [], validateEstimate: () => [],
    requiredNotes: () => [],
    simplified: () => false,
    advanceFinalSupport: () => ({ supported: false as const, reason: { en: 'not supported' } }),
    numbering: () => ({ maxLength: 60, allowedCharacters: /^[A-Za-z0-9\-/. ]+$/, consecutiveWithinSeries: true, multipleSeriesAllowed: true, source }),
    requiredSellerStatements: () => ['name', 'address'],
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
    expenseCategories: () => [{ key: 'XX:office', label: null }],
    incomeCategories: () => [
      { key: 'XX:sales', label: null },
      { key: 'XX:other', label: null },
    ],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
}

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write', 'bank:read', 'bank:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'contacts:read', 'contacts:write', 'items:read', 'items:write', 'documents:send']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-29T10:00:00Z') });

interface Setup {
  /** The invoice series of MARIE before the run: a pattern and the next value (and the year of the last number given out), else none exists. */
  readonly sequence?: { readonly pattern: string; readonly reset: 'never' | 'yearly'; readonly nextValue: number; readonly lastYear?: number };
  readonly withoutIncome?: boolean;
  /** The chart has an account with the system role `cash`. */
  readonly cashAccount?: boolean;
  readonly archivedIncome?: boolean;
  readonly expenseSales?: boolean;
  /** The module's rate date refuses a supply date before 2026, as the Austrian one does outside its range. */
  readonly strictSupply?: boolean;
  /** An invoice of MARIE (not imported) with this number exists. */
  readonly existingNumber?: string;
  /** A cancellation document of MARIE (not imported) with this number exists. */
  readonly existingCancellationNumber?: string;
  /** The cancellation series of MARIE before the run. */
  readonly cancellationSequence?: { readonly pattern: string; readonly reset: 'never' | 'yearly'; readonly nextValue: number; readonly lastYear?: number };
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
  if (options.cashAccount === true) await ledger.createAccount({ key: 'cash', name: 'Cash', kind: 'asset', systemRole: 'cash' });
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
          [ITEM_STORE, invoicing.items],
          [DOCUMENT_STORE, invoicing.documents],
          [ORGANIZATION_PROFILE_STORE, invoicing.profiles],
          [MAIL_SETTINGS_STORE, invoicing.mailSettings],
          [DOCUMENT_LAYOUT_STORE, invoicing.layouts],
          [BANK_ACCOUNT_STORE, banks],
          [BANK_STATEMENT_STORE, statements],
          [ARCHIVED_INVOICE_STORE, invoicing.archive],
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
  if (options.cancellationSequence !== undefined) {
    await call(env, 'number_sequence.set', { scope: 'cancellation', pattern: options.cancellationSequence.pattern, reset: options.cancellationSequence.reset, nextValue: options.cancellationSequence.nextValue });
    if (options.cancellationSequence.lastYear !== undefined) {
      const stored = (await invoicing.documents.sequences()).find((sequence) => sequence.scope === 'cancellation');
      if (stored !== undefined) (stored as { lastYear: number | null }).lastYear = options.cancellationSequence.lastYear;
    }
  }
  if (options.existingCancellationNumber !== undefined) {
    await invoicing.documents.importIssued({
      type: 'cancellation', kind: 'regular', number: options.existingCancellationNumber, contactId: null, buyerAddress: null, issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
      totals: { net: -100, tax: -20, gross: -120, byRate: [] }, lines: [], pdf: null,
    });
  }
  if (options.existingNumber !== undefined) {
    const contact = (await call(env, 'contact.create', { name: 'Vorhanden GmbH' }))['contact'];
    await invoicing.documents.importIssued({
      type: 'invoice', kind: 'regular', number: options.existingNumber, contactId: contact.id, buyerAddress: null, issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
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
  /** The check account 202 is the cash box. */
  readonly cash?: boolean;
}

function planOf(exported: SyntheticExport, options: PlanOptions = {}): ImportPlan {
  const data = toExportData(exported);
  const base = buildPlan(data, fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks });
  const bankFile = structuredClone(buildBankMappingTemplate(data, UNTIL)) as unknown as { checkAccounts: Array<Record<string, any>> };
  const alpha = bankFile.checkAccounts.find((account) => account['id'] === '201') as Record<string, any>;
  alpha['target'] = 'bank_account';
  alpha['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
  (bankFile.checkAccounts.find((account) => account['id'] === '202') as Record<string, any>)['target'] = options.cash === true ? 'cash' : 'none';
  const withBank = applyBankMapping(base, parseBankMapping(bankFile, summarizeCheckAccounts(data, UNTIL), { until: UNTIL, closedThroughYear: 2025, usedByPayments: checkAccountsUsedBy(base) }));
  const country = portOf(options.codes);
  const accountTemplate = JSON.parse(JSON.stringify(buildAccountMappingTemplate(withBank, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of accountTemplate.combinations) {
    row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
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
      { year: 2026, invoices: { created: 10, existing: 0 }, cancellations: { created: 0, existing: 0 }, unpaid: 7, partlyPaid: 1, paid: 2, cancelled: 0, other: 0, paymentsBooked: 4, withoutFile: 1, cancellationsWithoutFile: 0, refused: { 'rejected:amount_exceeds_remaining': 1 } },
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

    it('stops the invoices when a category is not in the chart, and still applies the contacts (the receipts stop for the income category too)', async () => {
      const env = await setup({ withoutIncome: true });
      const exported = exportOf();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices).toMatchObject({ stopped: true, sequence: 'not_run' });
      expect(problemsOf(applied, 'open_invoice_category_missing', 'account')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_part_not_applied', 'year')).toBe(1);
      expect(applied.status).toBe('completed');
      // the contacts are there, no invoice and no reference to one
      // the income receipt of the export needs the same category: the receipts of open years stop with it (as for an expense category)
      expect(applied.open?.stopped).toBe(true);
      expect(await receiptsOf(env)).toBe(0);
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
      const draft = await call(env, 'invoice.draft.create', { contactId: contact['id'], issueDate: '2026-12-01', lines: [{ name: 'x', unitPrice: 1000, taxCodeKey: 'XX:out', accountId: (await call(env, 'account.list', { activeOnly: true }))['accounts'].find((account: any) => account.templateKey === 'XX:sales').id }] });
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
        if (name === 'import.find_bank_transaction') expect((await env.executor.execute('fiscal_year.close', { year: 2026 }, { ...context(), now: new Date('2027-01-05T10:00:00Z') })).status).toBe('executed');
        return run();
      },
    }));
    expect(applied.status).toBe('completed');
    expect(applied.problems.some((problem) => problem.reason.startsWith('rejected:') && problem.kind === 'payment')).toBe(true);
    expect(applied.openInvoices?.years[0]?.paymentsBooked).toBe(0);
  });
});

/** The export with one pair (invoice 8011 cancelled by 8012), optionally without the cancellation's PDF, and one advance invoice (8013) that is paid. */
const pairExport = (options: { cancellationFile?: null } = {}): SyntheticExport =>
  exportOf((b) => {
    b.invoice({ id: 8011, date: '2026-06-01', status: '200', number: 'RE-2026-0011', positions: [ONE] });
    b.invoice({ id: 8012, date: '2026-06-02', status: '200', type: 'SR', number: 'ST-2026-0001', origin: 8011, positions: [{ rate: 20, net: -10000 }], ...(options.cancellationFile === null && { file: null }) });
  });

const documentsOf = async (env: Env) => (await call(env, 'invoice.list', { limit: 200 }))['documents'] as Array<Record<string, any>>;

describe('the parts of the export become items (ADR-0036, decision 8)', () => {
  const ones = (partId: number) => ({ rate: 20, net: 10000, part: partId });
  /** Parts 1 (active), 2 (archived, stock), 3 (a number that exists in MARIE already), 4 (left out: no name); invoices 8101 to 8103 point at them. */
  const withParts = () =>
    exportOf((b) => {
      b.part({ id: 1, number: 'A-1', name: 'Zork Beratung', unit: 2, price: 10000 });
      b.part({ id: 2, number: 'A-2', name: 'Zork Altteil', status: '50', stock: true, price: 2500 });
      b.part({ id: 3, number: 'TAKEN', name: 'Zork Nummer', price: 100 });
      b.part({ id: 4, name: null });
      b.invoice({ id: 8101, date: '2026-06-01', status: '200', number: 'RE-2026-0101', positions: [ones(1), { rate: 20, net: 5000 }] });
      b.invoice({ id: 8102, date: '2026-06-02', status: '200', number: 'RE-2026-0102', positions: [ones(2), ones(1)] });
      b.invoice({ id: 8103, date: '2026-06-03', status: '200', number: 'RE-2026-0103', positions: [ones(4)] });
    });
  const itemsOf = async (env: Env): Promise<Array<Record<string, any>>> => (await call(env, 'item.list', { includeArchived: true, limit: 200 }))['items'];
  const prepare = async (env: Env) => {
    await call(env, 'item.create', { number: 'TAKEN', name: 'Schon da', unitPriceNet: 1 });
  };

  it('imports every part as an item, links the lines of the invoices to them and counts what it leaves behind', async () => {
    const env = await setup();
    await prepare(env);
    const exported = withParts();
    const plan = planOf(exported);
    expect(plan.items.map((item) => item.sourceId)).toEqual(['1', '2', '3']);
    expect(plan.partsWithStock).toBe(1);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.items).toEqual({ created: 3, existing: 0 });
    expect(problemsOf(applied, 'item_number_taken', 'item')).toBe(1);
    const reported = buildReport(plan, 'applied', applied);
    expect(problemsOf(reported, 'item_stock_not_taken_over', 'item')).toBe(1);
    expect(problemsOf(reported, 'item_name_missing', 'item')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_item_not_imported', 'invoice')).toBe(1);

    const items = await itemsOf(env);
    const byName = (name: string) => items.find((item) => item['name'] === name) as Record<string, any>;
    expect(byName('Zork Beratung')).toMatchObject({ number: 'A-1', unit: 'hour', unitPriceNet: 10000, archivedAt: null, accountId: null, taxCodeKey: null });
    expect(byName('Zork Altteil')).toMatchObject({ number: 'A-2', unitPriceNet: 2500 });
    expect(byName('Zork Altteil')['archivedAt']).not.toBeNull();
    // the number of the item that was there before is not taken from it
    expect(byName('Zork Nummer')['number']).toBeNull();
    expect(byName('Schon da')['number']).toBe('TAKEN');

    const invoices = await invoicesOf(env);
    const lineItems = (number: string): unknown[] => byNumber(invoices, number)['lines'].map((line: any) => line.itemId ?? null);
    expect(lineItems('RE-2026-0101')).toEqual([byName('Zork Beratung')['id'], null]);
    expect(lineItems('RE-2026-0102')).toEqual([byName('Zork Altteil')['id'], byName('Zork Beratung')['id']]);
    expect(lineItems('RE-2026-0103')).toEqual([null]);

    const references = (await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'part' }))['references'] as Array<Record<string, any>>;
    expect(references).toHaveLength(3);
    expect(references.every((reference) => reference['targetType'] === 'item' && /^[0-9a-f]{64}$/.test(reference['sourceFingerprint']))).toBe(true);
    const text = formatReport(buildReport(plan, 'applied', applied));
    expect(text).toContain('items: 3 created, 0 already there');
    for (const secret of ['Zork Beratung', 'Zork Altteil', 'A-1', 'TAKEN']) expect(text).not.toContain(secret);
  });

  it('creates nothing and changes nothing on a second run, even after the items were edited', async () => {
    const env = await setup();
    const exported = withParts();
    const plan = planOf(exported);
    await applyPlan(plan, portsOf(env, exported));
    const first = await itemsOf(env);
    const edited = first.find((item) => item['name'] === 'Zork Beratung') as Record<string, any>;
    await call(env, 'item.update', { id: edited['id'], expectedVersion: edited['version'], number: 'A-1', name: 'Umbenannt', unitPriceNet: 1, unit: 'piece' });
    const before = await snapshot(env);
    const second = await applyPlan(plan, portsOf(env, exported));
    expect(second.items).toEqual({ created: 0, existing: 3 });
    expect(await snapshot(env)).toEqual(before);
    const after = await itemsOf(env);
    expect(after).toHaveLength(first.length);
    expect(after.find((item) => item['id'] === edited['id'])).toMatchObject({ name: 'Umbenannt', unitPriceNet: 1 });
    expect(problemsOf(second, 'item_source_changed')).toBe(0);
    // a newer export with another row for a part is only counted
    const changed = withParts();
    (changed.resources.parts[0] as Record<string, unknown>)['priceNet'] = '99.00';
    const third = await applyPlan(planOf(changed), portsOf(env, changed));
    expect(problemsOf(third, 'item_source_changed', 'item')).toBe(1);
    expect((await itemsOf(env)).find((item) => item['id'] === edited['id'])).toMatchObject({ unitPriceNet: 1 });
  });

  it('does not report a changed contact when a part has the same source id and a different fingerprint', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.contact({ id: 1, name: 'Zork Gleiche Nummer GmbH', customerNumber: 'KD-1', vatNumber: '' });
      b.part({ id: 1, number: 'A-1', name: 'Zork Beratung', price: 10000 });
    });
    await applyPlan(planOf(exported), portsOf(env, exported));
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(problemsOf(second, 'contact_source_changed')).toBe(0);
    expect(problemsOf(second, 'item_source_changed')).toBe(0);
  });

  it('imports without parts as before (no item, no reference)', async () => {
    const env = await setup();
    const exported = exportOf();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.items).toEqual({ created: 0, existing: 0 });
    expect(await itemsOf(env)).toEqual([]);
  });
});

describe('cancellation pairs and advance invoices of the old system', () => {
  it('brings in the invoice and then the cancellation document with its original PDF; nothing is booked for it', async () => {
    const plain = await setup();
    await applyPlan(planOf(exportOf()), portsOf(plain, exportOf()));
    const env = await setup();
    const exported = pairExport();
    const plan = planOf(exported);
    expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8011')).toMatchObject({ state: 'cancelled', cancellation: { sourceId: '8012', number: 'ST-2026-0001' } });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.stopped).toBe(false);
    expect(applied.openInvoices?.years[0]).toMatchObject({ year: 2026, invoices: { created: 11, existing: 0 }, cancellations: { created: 1, existing: 0 }, unpaid: 7, partlyPaid: 1, paid: 2, cancelled: 1, other: 0, cancellationsWithoutFile: 0, refused: { 'rejected:amount_exceeds_remaining': 1 } });
    expect(problemsOf(applied, 'open_invoice_cancellation_not_applied')).toBe(0);
    expect(problemsOf(applied, 'open_invoice_cancellation_without_file')).toBe(0);

    const documents = await documentsOf(env);
    const invoice = byNumber(documents, 'RE-2026-0011');
    const cancellation = byNumber(documents, 'ST-2026-0001');
    expect((await call(env, 'invoice.get', { id: invoice['id'] }))['document']).toMatchObject({ status: 'cancelled', origin: 'import' });
    const detail = (await call(env, 'invoice.get', { id: cancellation['id'] }))['document'];
    expect(detail).toMatchObject({ type: 'cancellation', origin: 'import', status: 'issued', issueDate: '2026-06-02', totals: { net: -10000, tax: -2000, gross: -12000 }, organizationSnapshot: null });
    const file = await call(env, 'invoice.get_file', { id: cancellation['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(Buffer.from(exported.files.get('invoice-8012.pdf') as Uint8Array))).toBe(true);
    // the same references as the invoices: kind invoice, the source id of the cancellation record
    const references = (await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', limit: 1000 }))['references'] as Array<Record<string, any>>;
    expect(references.filter((reference) => reference['sourceKind'] === 'invoice' && ['8011', '8012'].includes(reference['sourceId']))).toHaveLength(2);
    // no booking for the pair: the entries are those of the run without it
    expect((await snapshot(env)).entries).toEqual((await snapshot(plain)).entries);
  });

  it('brings in a cancellation without a usable PDF and counts it', async () => {
    const env = await setup();
    const exported = pairExport({ cancellationFile: null });
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.openInvoices?.years[0]).toMatchObject({ cancellations: { created: 1, existing: 0 }, cancelled: 1, cancellationsWithoutFile: 1, withoutFile: 1 });
    expect(problemsOf(applied, 'open_invoice_cancellation_without_file', 'invoice')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_without_file', 'invoice')).toBe(1);
    expect(byNumber(await documentsOf(env), 'ST-2026-0001')).toMatchObject({ pdfFileId: null });
  });

  it('changes nothing in a second run, and counts the pair as already there', async () => {
    const env = await setup();
    const exported = pairExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await snapshot(env);
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await snapshot(env)).toEqual(before);
    expect(second.openInvoices?.years[0]).toMatchObject({ invoices: { created: 0, existing: 11 }, cancellations: { created: 0, existing: 1 }, cancelled: 1, other: 0 });
    expect(problemsOf(second, 'open_invoice_cancellation_not_applied')).toBe(0);
  });

  describe('stopped after any step and continued', () => {
    for (const [step, nth] of [['invoice.import_issued', 11], ['invoice.import_cancellation', 1], ['invoice.get', 6], ['invoice.get', 14]] as const) {
      it(`after ${step} was interrupted (call ${nth}), a second run ends in the state of one clean run`, async () => {
        const exported = pairExport();
        const clean = await setup();
        await applyPlan(planOf(exported), portsOf(clean, exported));
        const expected = await snapshot(clean);
        const env = await setup();
        let seen = 0;
        const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
          if (name === step) {
            seen += 1;
            if (seen === nth) return Promise.reject(new Error('interrupted'));
          }
          return run();
        };
        await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
        const resumed = await applyPlan(planOf(exported), portsOf(env, exported));
        expect(resumed.status).toBe('completed');
        expect(await snapshot(env)).toEqual(expected);
        expect(resumed.openInvoices?.years[0]).toMatchObject({ cancelled: 1, other: 0 });
      });
    }

    it('a cancellation that is missing after the invoice was made is made by the next run (the invoice is not made again)', async () => {
      const env = await setup();
      const exported = pairExport();
      const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => (name === 'invoice.import_cancellation' ? Promise.reject(new Error('interrupted')) : run());
      await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
      expect(byNumber(await documentsOf(env), 'RE-2026-0011')).toMatchObject({ status: 'issued' });
      expect((await documentsOf(env)).filter((document) => document['type'] === 'cancellation')).toHaveLength(0);
      const second = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(second.openInvoices?.years[0]).toMatchObject({ invoices: { created: 0, existing: 11 }, cancellations: { created: 1, existing: 0 } });
    });
  });

  describe('a refused cancellation leaves the invoice as it is, is counted and the run goes on', () => {
    const interruptedRun = async () => {
      const env = await setup();
      const exported = pairExport();
      const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => (name === 'invoice.import_cancellation' ? Promise.reject(new Error('interrupted')) : run());
      await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
      return { env, exported, invoice: byNumber(await documentsOf(env), 'RE-2026-0011') };
    };

    it('has_payments: a person recorded a payment in MARIE meanwhile', async () => {
      const { env, exported, invoice } = await interruptedRun();
      const payment = await call(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-12-02', amount: 12000, account: 'bank' });
      await call(env, 'journal.post', { id: payment['entry'].id });
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.status).toBe('completed');
      expect(problemsOf(applied, 'rejected:has_payments', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_cancellation_not_applied', 'invoice')).toBe(1);
      expect(applied.openInvoices?.years[0]).toMatchObject({ cancellations: { created: 0, existing: 0 }, cancelled: 0, paid: 3, refused: expect.objectContaining({ 'rejected:has_payments': 1 }) });
      expect((await call(env, 'invoice.get', { id: invoice['id'] }))['document']).toMatchObject({ status: 'paid' });
      // the rest of the run went on
      expect(byNumber(await documentsOf(env), 'RE-2026-0010')).toMatchObject({ status: 'paid' });
      expect(applied.openInvoices?.sequence).toBe('format_differs');
    });

    it('already_cancelled: a cancellation of MARIE is there', async () => {
      const { env, exported, invoice } = await interruptedRun();
      const own = await env.invoicing.documents.importIssued({
        type: 'cancellation', kind: 'regular', number: 'GS-1', contactId: null, buyerAddress: null, issueDate: '2026-06-03', serviceFrom: '2026-06-01', serviceTo: '2026-06-01', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
        totals: { net: -10000, tax: -2000, gross: -12000, byRate: [] }, lines: [], pdf: null,
      });
      await env.invoicing.documents.linkCancellation(own.id, invoice['id']);
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(problemsOf(applied, 'rejected:already_cancelled', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_cancellation_not_applied', 'invoice')).toBe(1);
      expect((await documentsOf(env)).filter((document) => document['type'] === 'cancellation' && document['number'] === 'ST-2026-0001')).toHaveLength(0);
      // a third run says the same and changes nothing
      const third = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(problemsOf(third, 'rejected:already_cancelled', 'invoice')).toBe(1);
    });

    it('number_conflict: the number is taken after the check (the command refuses it)', async () => {
      const env = await setup();
      const exported = pairExport();
      const blind = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
        name === 'invoice.find_cancellation_by_number' ? Promise.resolve({ status: 'executed', output: { found: [] } } as unknown as ExecutionResult) : run();
      // a cancellation with the number exists from the start: only the check is blinded
      await env.invoicing.documents.importIssued({
        type: 'cancellation', kind: 'regular', number: 'ST-2026-0001', contactId: null, buyerAddress: null, issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
        totals: { net: -100, tax: -20, gross: -120, byRate: [] }, lines: [], pdf: null,
      });
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: blind }));
      expect(applied.openInvoices?.stopped).toBe(false);
      expect(problemsOf(applied, 'rejected:number_conflict', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_cancellation_not_applied', 'invoice')).toBe(1);
      expect(byNumber((await documentsOf(env)).filter((document) => document['type'] === 'invoice'), 'RE-2026-0011')).toMatchObject({ status: 'issued' });
    });
  });

  describe('the check before anything is written', () => {
    it('stops the part when a cancellation number belongs to a cancellation that was not imported from this record', async () => {
      const env = await setup({ existingCancellationNumber: 'ST-2026-0001' });
      const exported = pairExport();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices).toMatchObject({ stopped: true, sequence: 'not_run', cancellationSequence: 'not_run' });
      expect(problemsOf(applied, 'open_invoice_number_collision', 'invoice')).toBe(1);
      expect(problemsOf(applied, 'open_invoice_part_not_applied', 'year')).toBe(1);
      expect(await invoicesOf(env)).toHaveLength(1);
    });

    it('a cancellation of this very record is no collision', async () => {
      const env = await setup();
      const exported = pairExport();
      await applyPlan(planOf(exported), portsOf(env, exported));
      const second = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(second.openInvoices?.stopped).toBe(false);
      expect(problemsOf(second, 'open_invoice_number_collision')).toBe(0);
    });
  });

  describe('the cancellation number series of MARIE', () => {
    const outcome = async (setupOptions: Setup, plain = false) => {
      const env = await setup(setupOptions);
      const exported = plain ? exportOf() : pairExport();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      const sequence = ((await call(env, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>).find((entry) => entry['scope'] === 'cancellation');
      return { applied, outcome: applied.openInvoices?.cancellationSequence, sequence };
    };

    it('moves forward past the highest old cancellation number, apart from the invoice series', async () => {
      const { outcome: result, sequence, applied } = await outcome({ cancellationSequence: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      expect(result).toBe('moved');
      expect(sequence).toMatchObject({ pattern: 'ST-{YYYY}-{seq:4}', nextValue: 2 });
      expect(applied.openInvoices?.sequence).toBe('format_differs');
    });

    it('leaves it alone when it is beyond the old numbers already', async () => {
      const { outcome: result, sequence } = await outcome({ cancellationSequence: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 50 } });
      expect(result).toBe('already_beyond');
      expect(sequence).toMatchObject({ nextValue: 50 });
    });

    it('changes nothing and says so when its format is not the old one', async () => {
      const first = await outcome({ cancellationSequence: { pattern: 'XX-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      expect(first.outcome).toBe('format_differs');
      expect(problemsOf(first.applied, 'open_invoice_sequence_format_differs', 'invoice')).toBe(2);
      const second = await outcome({ cancellationSequence: { pattern: 'GS-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      expect(second.outcome).toBe('format_differs');
      expect(second.sequence).toMatchObject({ pattern: 'GS-{YYYY}-{seq:4}', nextValue: 1 });
    });

    it('does not move a yearly series that restarts in the year of the old numbers', async () => {
      const { outcome: result, sequence, applied } = await outcome({ cancellationSequence: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 3, lastYear: 2025 } });
      expect(result).toBe('not_moved');
      expect(sequence).toMatchObject({ nextValue: 3 });
      expect(problemsOf(applied, 'open_invoice_sequence_not_moved', 'invoice')).toBe(1);
    });

    it('says nothing when the export has no cancellation numbers, and counts a refusal of the command', async () => {
      expect((await outcome({}, true)).outcome).toBe('none');
      const env = await setup({ cancellationSequence: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      const exported = pairExport();
      const refuse = (name: string, input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
        name === 'number_sequence.set' && (input as { scope: string }).scope === 'cancellation' ? Promise.resolve({ status: 'rejected', code: 'number_sequence_invalid', reason: 'refused for the test' } as unknown as ExecutionResult) : run();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuse }));
      expect(applied.openInvoices?.cancellationSequence).toBe('not_moved');
      expect(problemsOf(applied, 'rejected:number_sequence_invalid', 'invoice')).toBe(1);
    });
  });

  describe('advance invoices', () => {
    it('come in marked as advance invoices, otherwise as any invoice; the payment is booked as for any invoice', async () => {
      const env = await setup();
      const exported = exportOf((b) => {
        b.transaction(420, 201, '2026-07-02', { amount: 12000 });
        b.invoice({ id: 8013, date: '2026-06-20', status: '1000', type: 'AR', number: 'AR-2026-0001', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 8013, transaction: 420, amount: 12000, date: '2026-07-02' });
      });
      const plan = planOf(exported);
      expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8013')).toMatchObject({ sourceType: 'advance', state: 'paid' });
      const applied = await applyPlan(plan, portsOf(env, exported));
      expect(applied.openInvoices?.years[0]).toMatchObject({ invoices: { created: 11, existing: 0 }, paid: 3 });
      const documents = await documentsOf(env);
      const advance = (await call(env, 'invoice.get', { id: byNumber(documents, 'AR-2026-0001')['id'] }))['document'];
      expect(advance).toMatchObject({ kind: 'advance', status: 'paid', origin: 'import' });
      expect(advance['payments']).toEqual([expect.objectContaining({ paymentDate: '2026-07-02', amount: 12000, state: 'posted' })]);
      expect(byNumber(documents, 'RE-2026-0001')['kind']).toBe('regular');
    });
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
    expect(real).toContain('2026: 10 invoices created, 0 already there; now 7 unpaid, 1 partly paid, 2 paid; cancelled pairs: 0 created, 0 already there, 0 cancellations without a file; 4 payments booked, 1 without a file; refused: rejected:amount_exceeds_remaining 1');
    expect(real).toContain('number series: moved; cancellation number series: none');
    expect(real).toContain('open_invoice_payment_not_booked [flagged] payment: 2');
  });
});

describe('an invoice paid in cash', () => {
  /** 8011 is paid in full on the cash check account (202), by a transaction that is not stored anywhere. */
  const cashExport = (): SyntheticExport =>
    exportOf((b) => {
      b.transaction(411, 202, '2026-06-10', { amount: 12000 });
      b.invoice({ id: 8011, date: '2026-06-01', number: 'RE-2026-0011', positions: [ONE] });
      b.link({ object: 'Invoice', documentId: 8011, transaction: 411, amount: 12000, date: '2026-06-10' });
    });

  it('is not planned while 202 is not mapped: its payment cannot be used', () => {
    const plan = planOf(cashExport());
    expect(plan.openInvoices.map((invoice) => invoice.sourceId)).not.toContain('8011');
  });

  it('has the payment recorded on the cash account with invoice.record_payment, posted on the payment date; no bank transaction is involved', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const plan = planOf(exported, { cash: true });
    expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8011')).toMatchObject({ state: 'paid', payments: [{ checkAccountId: '202', amount: 12000, date: '2026-06-10' }] });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.openInvoices?.years[0]).toMatchObject({ invoices: { created: 11, existing: 0 }, paid: 3, paymentsBooked: 5 });
    const invoice = byNumber(await invoicesOf(env), 'RE-2026-0011');
    expect(invoice).toMatchObject({ status: 'paid', paidAmount: 12000, openAmount: 0 });
    expect(invoice['payments']).toEqual([expect.objectContaining({ paymentDate: '2026-06-10', amount: 12000, state: 'posted' })]);
    const entry = await call(env, 'journal.get', { id: invoice['payments'][0].journalEntryId });
    const cashAccount = ((await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>).find((account) => account['systemRole'] === 'cash') as Record<string, any>;
    expect(entry).toMatchObject({ status: 'posted', entryDate: '2026-06-10' });
    expect(entry['lines'].filter((line: any) => line.accountId === cashAccount['id']).map((line: any) => line.amount)).toEqual([12000]);
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>);
    expect(bank).toHaveLength(1);
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank[0]?.['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    expect(transactions.map((transaction) => transaction['bankReference'])).not.toContain('sevdesk:411');
    expect(problemsOf(applied, 'dependency_failed')).toBe(0);
  });

  it('changes nothing when it runs again', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const plan = planOf(exported, { cash: true });
    await applyPlan(plan, portsOf(env, exported));
    const before = await snapshot(env);
    await applyPlan(plan, portsOf(env, exported));
    expect(await snapshot(env)).toEqual(before);
  });

  it('discards the draft and does not book the payment when the cash account would move another amount', async () => {
    const env = await setup({ cashAccount: true });
    const exported = cashExport();
    const applied = await applyPlan(planOf(exported, { cash: true }), portsOf(env, exported, {
      wrap: async (name, _input, run) => {
        const result = await run();
        if (name !== 'invoice.record_payment' || result.status !== 'executed') return result;
        const output = structuredClone(result.output) as { entry: { lines: Array<{ amount: number }> } };
        output.entry.lines = output.entry.lines.map((line) => (line.amount === 12000 ? { ...line, amount: 12100 } : line));
        return { ...result, output } as ExecutionResult;
      },
    }));
    expect(problemsOf(applied, 'open_invoice_amount_differs', 'payment')).toBe(1);
    expect(byNumber(await invoicesOf(env), 'RE-2026-0011')).toMatchObject({ status: 'issued', payments: [], openAmount: 12000 });
  });

  it('counts the refusal of the command when the chart has no cash account, and goes on', async () => {
    const env = await setup();
    const exported = cashExport();
    const applied = await applyPlan(planOf(exported, { cash: true }), portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(byNumber(await invoicesOf(env), 'RE-2026-0011')).toMatchObject({ status: 'issued', payments: [] });
    expect(applied.problems.some((problem) => problem.reason.startsWith('rejected:') && problem.kind === 'payment')).toBe(true);
    expect(problemsOf(applied, 'open_invoice_payment_not_booked', 'payment')).toBeGreaterThanOrEqual(1);
  });
});

describe('an invoice dated before the range of the country, paid in an open year (ADR-0022, section 3)', () => {
  const oldExport = (): SyntheticExport =>
    exportOf((b) => {
      b.transaction(440, 201, '2026-06-20', { amount: 12000 });
      b.invoice({ id: 8040, date: '2025-12-10', number: 'RE-2025-0040', positions: [ONE] });
      b.link({ object: 'Invoice', documentId: 8040, transaction: 440, amount: 12000, date: '2026-06-20' });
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

  it('is planned marked, applied without a supply date, paid by payment date and posted; the invoice keeps its own date', async () => {
    const env = await setup({ strictSupply: true });
    const exported = oldExport();
    const plan = planOf(exported);
    expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8040')).toMatchObject({ state: 'paid', rateFromSource: true, invoiceDate: '2025-12-10' });
    expect(plan.openInvoices.filter((invoice) => invoice.rateFromSource === true)).toHaveLength(1);
    expect(problemsOf(plan, 'open_document_before_knowledge', 'invoice')).toBe(1);

    const asked: Array<{ paymentDate: string; supplyDate?: string }> = [];
    const calls: Array<{ name: string; input: any }> = [];
    const applied = await applyPlan(plan, portsOf(env, exported, { country: strictPort(asked), wrap: (name, input, run) => (calls.push({ name, input }), run()) }));
    expect(applied.status).toBe('completed');
    expect(applied.openInvoices?.stopped).toBe(false);
    // the port was asked for the payment date alone, never for a date of the document
    expect(asked.some((input) => input.paymentDate === '2026-06-20' && input.supplyDate === undefined)).toBe(true);
    expect(asked.some((input) => input.supplyDate === '2025-12-10')).toBe(false);
    // the commands are told: the codes of the payment date, the payment by payment date
    expect(calls.filter((entry) => entry.name === 'invoice.import_issued' && entry.input.sourceId === '8040').map((entry) => entry.input.rateDate)).toEqual(['2026-06-20']);
    expect(calls.filter((entry) => entry.name === 'bank_transaction.match' && entry.input.target.rateByPaymentDate === true)).toHaveLength(1);

    const invoice = byNumber(await invoicesOf(env), 'RE-2025-0040');
    expect(invoice).toMatchObject({ status: 'paid', origin: 'import', issueDate: '2025-12-10' });
    expect(invoice['payments']).toEqual([expect.objectContaining({ paymentDate: '2026-06-20', amount: 12000, state: 'posted' })]);
  });

  it('refuses the old supply date unless asked for by payment date; only an imported invoice may be paid that way', async () => {
    const env = await setup({ strictSupply: true });
    const accounts = (await call(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const input = (over: Record<string, unknown>) => ({
      sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: 'x1', number: 'OLD-1', contactId: null, buyerAddress: 'Corge Kunde GmbH', issueDate: '2025-12-10', serviceFrom: '2025-12-10', serviceTo: '2025-12-10', dueDate: null, currency: 'EUR',
      headerText: null, footerText: null, totals: { net: 10000, tax: 2000, gross: 12000 }, relatesTo: '2026-06-20',
      lines: [{ name: 'x', quantityMilli: 1000, unit: 'piece', unitPrice: 10000, discountBp: null, discountAmount: null, accountId: (accounts.find((account) => account.templateKey === 'XX:sales') as { id: string }).id, taxCodeKey: 'XX:out', rateBp: 2000, net: 10000, tax: 2000 }],
      ...over,
    });
    expect(await env.executor.execute('invoice.import_issued', input({}), context())).toMatchObject({ status: 'rejected' });
    const made = await call(env, 'invoice.import_issued', input({ rateDate: '2026-06-20' }));
    expect(made['status']).toBe('issued');
    const ordinary = await env.executor.execute('invoice.record_payment', { id: made['id'], paymentDate: '2026-06-20', amount: 12000, account: 'bank' }, context());
    expect(ordinary).toMatchObject({ status: 'rejected' });
    const byPayment = await call(env, 'invoice.record_payment', { id: made['id'], paymentDate: '2026-06-20', amount: 12000, account: 'bank', rateByPaymentDate: true });
    expect(byPayment['entry']).toMatchObject({ status: 'draft', entryDate: '2026-06-20' });
  });
});

describe('settlements: one bank transaction explained by links of opposite sign (ADR-0025, section 5)', () => {
  const settled = () => exportOf(addSettlements);
  const receiptsOf = async (env: Env) => {
    const listed = (await call(env, 'receipt.list', { limit: 200 }))['receipts'] as Array<Record<string, any>>;
    return Promise.all(listed.map(async (receipt) => call(env, 'receipt.get', { id: receipt['id'] })));
  };
  const receiptNumbered = (receipts: ReadonlyArray<Record<string, any>>, number: string): Record<string, any> => receipts.find((receipt) => receipt['documentNumber'] === number) as Record<string, any>;
  const transactionOf = async (env: Env, key: string): Promise<Record<string, any>> => {
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const transactions = (await call(env, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    return transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>;
  };
  /** Counts the commands that are run, and refuses `settle` when `refuseSettle` is set. */
  const spy = (options: { refuseSettle?: boolean } = {}) => {
    const names: string[] = [];
    const matched: string[] = [];
    return {
      names,
      matched,
      wrap: (name: string, input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
        names.push(name);
        if (name === 'bank_transaction.match') matched.push(String((input as { id: string }).id));
        if (name === 'bank_transaction.settle' && options.refuseSettle === true) return Promise.resolve({ status: 'rejected', code: 'wrong_direction', reason: 'refused for the test' } as unknown as ExecutionResult);
        return run();
      },
    };
  };

  it('plans the settlement of the export, marks the payments of its documents, and flags the one that cannot be applied', () => {
    const plan = planOf(settled());
    expect(plan.settlements.map((settlement) => [settlement.transactionId, settlement.year, settlement.status, settlement.paymentDate, settlement.amount])).toEqual([
      ['501', 2026, 'planned', '2026-08-12', 2400],
      ['502', 2026, 'part_not_planned', null, 8400],
    ]);
    expect(plan.settlements[0]?.parts.map((part) => [part.kind, part.sourceId, part.amount, part.planned])).toEqual([['invoice', '8101', 12000, true], ['receipt', '7101', 9600, true]]);
    expect(plan.settlements[1]?.parts.map((part) => [part.kind, part.sourceId, part.planned])).toEqual([['invoice', '8102', true], ['receipt', '7103', true], ['receipt', '7102', false]]);
    const marked = [
      ...plan.openReceipts.flatMap((receipt) => receipt.payments.map((payment) => `r${receipt.sourceId}:${payment.settlement}`)),
      ...plan.openInvoices.flatMap((invoice) => invoice.payments.map((payment) => `i${invoice.sourceId}:${payment.settlement}`)),
    ].filter((entry) => !entry.endsWith(':undefined'));
    expect(marked.sort()).toEqual(['i8101:501', 'i8102:502', 'r7101:501', 'r7103:502']);
    // the planned payments that stay unbooked are counted
    expect(plan.problems.filter((problem) => problem.reason === 'open_settlement_part_not_planned')).toEqual([{ reason: 'open_settlement_part_not_planned', kind: 'payment', count: 2 }]);
    expect(plan.problems.filter((problem) => problem.reason === 'open_settlement_dates_differ')).toEqual([]);
    // planning it again changes nothing
    expect(planSettlements(plan)).toEqual(plan);
  });

  it('is no settlement when the links have one sign, do not add up, or the transaction is in a closed year; and none without a bank mapping', () => {
    const plan = planOf(
      exportOf((b) => {
        addSettlements(b);
        // one sign: two vouchers on one transaction that is as large as both
        b.transaction(511, 201, '2026-09-01', { amount: -19200 });
        b.voucher({ id: 7111, date: '2026-08-30', positions: [{ account: 101, rate: 20, net: 8000 }], file: samplePdf('s7111') });
        b.voucher({ id: 7112, date: '2026-08-30', positions: [{ account: 101, rate: 20, net: 8000 }], file: samplePdf('s7112') });
        b.link({ object: 'Voucher', documentId: 7111, transaction: 511, amount: 9600, date: '2026-09-01' });
        b.link({ object: 'Voucher', documentId: 7112, transaction: 511, amount: 9600, date: '2026-09-01' });
        // opposite signs that do not add up to the transaction
        b.transaction(512, 201, '2026-09-02', { amount: 2500 });
        b.invoice({ id: 8111, date: '2026-08-01', number: 'RE-2026-0111', positions: [{ rate: 20, net: 10000 }] });
        b.voucher({ id: 7113, date: '2026-08-30', positions: [{ account: 101, rate: 20, net: 8000 }], file: samplePdf('s7113') });
        b.link({ object: 'Invoice', documentId: 8111, transaction: 512, amount: 12000, date: '2026-09-02' });
        b.link({ object: 'Voucher', documentId: 7113, transaction: 512, amount: 9600, date: '2026-09-02' });
        // a closed year
        b.transaction(513, 201, '2025-09-02', { amount: 2400 });
        b.invoice({ id: 8112, date: '2025-08-01', number: 'RE-2025-0112', positions: [{ rate: 20, net: 10000 }] });
        b.voucher({ id: 7114, date: '2025-08-30', positions: [{ account: 101, rate: 20, net: 8000 }], file: samplePdf('s7114') });
        b.link({ object: 'Invoice', documentId: 8112, transaction: 513, amount: 12000, date: '2025-09-02' });
        b.link({ object: 'Voucher', documentId: 7114, transaction: 513, amount: 9600, date: '2025-09-02' });
      }),
    );
    expect(plan.settlementGroups.map((group) => group.transactionId)).toEqual(['501', '502']);
    expect(plan.settlements.map((settlement) => settlement.transactionId)).toEqual(['501', '502']);
    // the payments that are not part of a settlement are planned as before, unmarked
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7113')?.payments[0]?.settlement).toBeUndefined();
    expect(plan.openReceipts.find((receipt) => receipt.sourceId === '7111')?.payments[0]?.settlement).toBeUndefined();
    // without a bank mapping the group is seen, but nothing is a settlement
    const exported = settled();
    const bare = buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: UNTIL, closedThroughYear: 2025, today: '2026-11-29', contactChecks: toyContactChecks });
    expect(bare.settlementGroups.map((group) => group.transactionId)).toEqual(['501', '502']);
    expect(bare.settlements).toEqual([]);
  });

  it('applies the settlement with one bank_transaction.settle, never one payment at a time, and leaves the one that cannot be applied alone', async () => {
    const env = await setup();
    const exported = settled();
    const commands = spy();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: commands.wrap }));
    expect(applied.status).toBe('completed');
    expect(commands.names.filter((name) => name === 'bank_transaction.settle')).toHaveLength(1);
    const t502 = await transactionOf(env, 'sevdesk:502');
    expect(commands.matched).not.toContain((await transactionOf(env, 'sevdesk:501'))['id']);
    expect(commands.matched).not.toContain(t502['id']);
    expect(applied.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });

    const invoices = await invoicesOf(env);
    const receipts = await receiptsOf(env);
    const invoice = byNumber(invoices, 'RE-2026-0101');
    expect(invoice).toMatchObject({ status: 'paid', paidAmount: 12000, openAmount: 0 });
    expect(invoice['payments']).toEqual([expect.objectContaining({ paymentDate: '2026-08-12', amount: 12000, state: 'posted' })]);
    const receipt = receiptNumbered(receipts, 'RN-7101');
    expect(receipt).toMatchObject({ status: 'booked' });
    // one entry for both, posted, dated the payment date; the bank account moves the difference
    expect(receipt['journalEntryId']).toBe(invoice['payments'][0].journalEntryId);
    const entry = await call(env, 'journal.get', { id: receipt['journalEntryId'] });
    expect(entry).toMatchObject({ status: 'posted', entryDate: '2026-08-12' });
    const bank = ((await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>)[0] as Record<string, any>;
    expect(entry['lines'].filter((line: any) => line.accountId === bank['ledgerAccountId']).reduce((sum: number, line: any) => sum + line.amount, 0)).toBe(2400);
    expect(await transactionOf(env, 'sevdesk:501')).toMatchObject({ state: 'matched', links: [expect.objectContaining({ amount: 2400, entryStatus: 'posted' })] });

    // the other one: nothing is booked, not even the documents that are planned; they stay as far as they got
    expect(t502['state']).toBe('open');
    expect(t502['links']).toEqual([]);
    expect(byNumber(invoices, 'RE-2026-0102')).toMatchObject({ status: 'issued', payments: [] });
    expect(receiptNumbered(receipts, 'RN-7103')).toMatchObject({ status: 'ready', journalEntryId: null, entries: [] });
    expect(problemsOf(applied, 'open_receipt_not_booked', 'receipt')).toBeGreaterThanOrEqual(1);
    expect(problemsOf(applied, 'open_invoice_payment_not_booked', 'payment')).toBeGreaterThanOrEqual(1);
    // what the open part says it did is what the documents are
    expect(applied.open?.years[0]?.booked).toBe(receipts.filter((one) => one['status'] === 'booked').length);
  });

  it('counts the settlement as already there in a second run and writes nothing', async () => {
    const env = await setup();
    const exported = settled();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await snapshot(env);
    const entriesBefore = ((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length;
    const commands = spy();
    const second = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: commands.wrap }));
    expect(second.settlements).toEqual({ years: [{ year: 2026, applied: 0, existing: 1, skipped: 0, refused: {} }] });
    expect(commands.names).not.toContain('bank_transaction.settle');
    expect(await snapshot(env)).toEqual(before);
    expect(((await call(env, 'journal.list', { limit: 200 }))['entries'] as unknown[]).length).toBe(entriesBefore);
  });

  it('applies it in a later run when the first could not (documents there, receipt ready, invoice unpaid): the end state is that of one clean run', async () => {
    const clean = await setup();
    const exported = settled();
    await applyPlan(planOf(exported), portsOf(clean, exported));
    const expected = await snapshot(clean);

    const env = await setup();
    const first = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: spy({ refuseSettle: true }).wrap }));
    expect(first.settlements).toEqual({ years: [{ year: 2026, applied: 0, existing: 0, skipped: 0, refused: { 'rejected:wrong_direction': 1 } }] });
    expect(problemsOf(first, 'rejected:wrong_direction', 'payment')).toBe(1);
    expect(receiptNumbered(await receiptsOf(env), 'RN-7101')).toMatchObject({ status: 'ready', entries: [] });
    expect(byNumber(await invoicesOf(env), 'RE-2026-0101')).toMatchObject({ status: 'issued', payments: [] });
    expect((await transactionOf(env, 'sevdesk:501'))['state']).toBe('open');

    const later = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(later.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });
    expect(await snapshot(env)).toEqual(expected);
  });

  it('posts the draft entry of an earlier run that was interrupted after the settlement was made', async () => {
    const clean = await setup();
    const exported = settled();
    await applyPlan(planOf(exported), portsOf(clean, exported));
    const expected = await snapshot(clean);

    const env = await setup();
    let afterSettle = false;
    const interrupt = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
      if (name === 'journal.post' && afterSettle) return Promise.reject(new Error('interrupted'));
      if (name === 'bank_transaction.settle') afterSettle = true;
      return run();
    };
    await expect(applyPlan(planOf(exported), portsOf(env, exported, { wrap: interrupt }))).rejects.toThrow('interrupted');
    expect(byNumber(await invoicesOf(env), 'RE-2026-0101')['payments']).toEqual([expect.objectContaining({ state: 'draft' })]);
    const commands = spy();
    const resumed = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: commands.wrap }));
    expect(commands.names).not.toContain('bank_transaction.settle');
    expect(resumed.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });
    expect(await snapshot(env)).toEqual(expected);
  });

  describe('is skipped and counted, not forced, when a document was dealt with some other way meanwhile', () => {
    it('a receipt that was booked', async () => {
      const env = await setup({ cashAccount: true });
      const exported = settled();
      await applyPlan(planOf(exported), portsOf(env, exported, { wrap: spy({ refuseSettle: true }).wrap }));
      const receipt = receiptNumbered(await receiptsOf(env), 'RN-7101');
      await call(env, 'receipt.book', { id: receipt['id'], paymentDate: '2026-08-12', paymentAccount: 'cash' });
      const commands = spy();
      const later = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: commands.wrap }));
      expect(commands.names).not.toContain('bank_transaction.settle');
      expect(later.settlements).toEqual({ years: [{ year: 2026, applied: 0, existing: 0, skipped: 1, refused: {} }] });
      expect(byNumber(await invoicesOf(env), 'RE-2026-0101')).toMatchObject({ status: 'issued', payments: [] });
    });

    it('an invoice that was paid', async () => {
      const env = await setup({ cashAccount: true });
      const exported = settled();
      await applyPlan(planOf(exported), portsOf(env, exported, { wrap: spy({ refuseSettle: true }).wrap }));
      const invoice = byNumber(await invoicesOf(env), 'RE-2026-0101');
      const recorded = await call(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-08-13', amount: 12000, account: 'cash' });
      await call(env, 'journal.post', { id: recorded['entry'].id });
      const commands = spy();
      const later = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: commands.wrap }));
      expect(commands.names).not.toContain('bank_transaction.settle');
      expect(later.settlements).toEqual({ years: [{ year: 2026, applied: 0, existing: 0, skipped: 1, refused: {} }] });
      expect(receiptNumbered(await receiptsOf(env), 'RN-7101')).toMatchObject({ status: 'ready', entries: [] });
    });
  });

  it('discards the draft and does not apply the settlement when the entry would move another amount on the bank account', async () => {
    const env = await setup();
    const exported = settled();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, {
      wrap: async (name, _input, run) => {
        const result = await run();
        if (name !== 'bank_transaction.settle' || result.status !== 'executed') return result;
        const output = structuredClone(result.output) as { entry: { lines: Array<{ amount: number }> } };
        output.entry.lines = output.entry.lines.map((line) => (line.amount === 12000 ? { ...line, amount: 12100 } : line));
        return { ...result, output } as ExecutionResult;
      },
    }));
    expect(applied.settlements).toEqual({ years: [{ year: 2026, applied: 0, existing: 0, skipped: 1, refused: {} }] });
    expect(problemsOf(applied, 'open_settlement_amount_differs', 'payment')).toBe(1);
    expect(byNumber(await invoicesOf(env), 'RE-2026-0101')).toMatchObject({ status: 'issued', payments: [] });
    expect(receiptNumbered(await receiptsOf(env), 'RN-7101')).toMatchObject({ status: 'ready', entries: [] });
    expect((await transactionOf(env, 'sevdesk:501'))['state']).toBe('open');
  });

  it('is said in the dry run and in the applied report with counts and codes only', async () => {
    const env = await setup();
    const exported = settled();
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    const dry = formatReport(buildReport(plan, 'dry_run'));
    const real = formatReport(buildReport(plan, 'applied', applied));
    expect(dry).toContain('settlements (several payment links of opposite sign on one bank transaction; planned, nothing is written):');
    expect(dry).toContain('2026: 1 planned, 1 not applied because a document is not planned, 0 not applied because the payments are dated on several days');
    expect(real).toContain('2026: 1 applied, 0 already there, 0 skipped; refused: none');
    expect(real).toContain('open_settlement_part_not_planned [flagged] payment: 2');
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    expect(run.counts.settlements).toEqual({ years: [{ year: 2026, applied: 1, existing: 0, skipped: 0, refused: {} }] });
    const everything = [dry, real, JSON.stringify(buildReport(plan, 'applied', applied)), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'RE-2026', 'Corge', 'Zzyzx', 'sevdesk:50']) expect(everything, secret).not.toContain(secret);
  });
});

describe('taking over the number series of the old system', () => {
  const OLD = 'RE-%YYYY-%NUMBER';
  const withSequences = (format: string, next: string, extra?: (b: Parameters<NonNullable<Parameters<typeof exportOf>[0]>>[0]) => void): SyntheticExport =>
    exportOf((b) => {
      b.sequence('Invoice', 'RE', format, next);
      extra?.(b);
    });
  const listed = async (env: Env, scope: string) => ((await call(env, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>).find((entry) => entry['scope'] === scope);
  const refuseSet = (scope: string) => (name: string, input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
    name === 'number_sequence.set' && (input as { scope: string }).scope === scope ? Promise.resolve({ status: 'rejected', code: 'number_sequence_invalid', reason: 'refused for the test' } as unknown as ExecutionResult) : run();

  it('sets a series that has given out no number to the pattern and the next number of the old system, and says so before and after', async () => {
    const env = await setup();
    const exported = withSequences(OLD, '3');
    const plan = planOf(exported);
    expect(plan.numberSeries.invoice).toEqual({ status: 'proposal', pattern: 'RE-{YYYY}-{seq:4}', reset: 'never', nextValue: 11 });
    const dry = formatReport(buildReport(plan, 'dry_run'));
    expect(dry).toContain('invoices set to RE-{YYYY}-{seq:4} (restart: never), next number RE-2026-0011; estimates not taken over (sequence_missing)');
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.sequence).toBe('taken_over');
    expect(applied.openInvoices?.estimateSequence).toBe('none');
    expect(await listed(env, 'invoice')).toMatchObject({ pattern: 'RE-{YYYY}-{seq:4}', reset: 'never', nextValue: 11, example: 'RE-2026-0011' });
    expect(problemsOf(applied, 'open_invoice_sequence_taken_over', 'invoice')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_sequence_format_differs')).toBe(0);
    expect(formatReport(buildReport(plan, 'applied', applied))).toContain('number series: taken_over;');
  });

  it('keeps a larger next number of the old system', async () => {
    const env = await setup();
    const exported = withSequences(OLD, '500');
    await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await listed(env, 'invoice')).toMatchObject({ nextValue: 500 });
  });

  it('changes nothing in a second run: it finds the pattern in place', async () => {
    const env = await setup();
    const exported = withSequences(OLD, '3');
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await listed(env, 'invoice');
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.openInvoices?.sequence).toBe('already_beyond');
    expect(problemsOf(second, 'open_invoice_sequence_taken_over')).toBe(0);
    expect(await listed(env, 'invoice')).toEqual(before);
  });

  it('leaves the old logic alone when MARIE has given out numbers in the series already', async () => {
    const env = await setup({ sequence: { pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1, lastYear: 2026 } });
    const exported = withSequences(OLD, '3');
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.openInvoices?.sequence).toBe('moved');
    expect(problemsOf(applied, 'open_invoice_sequence_taken_over')).toBe(0);
    expect(await listed(env, 'invoice')).toMatchObject({ pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 11 });
  });

  it('takes nothing over when a format has a token that MARIE does not know: today\'s logic runs and the report says why', async () => {
    const env = await setup();
    const exported = withSequences('RE-%YYYY-%MONTH-%NUMBER', '3');
    const plan = planOf(exported);
    expect(plan.numberSeries.invoice).toEqual({ status: 'none', reason: 'sequence_format_unknown' });
    expect(formatReport(buildReport(plan, 'dry_run'))).toContain('invoices not taken over (sequence_format_unknown)');
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.sequence).toBe('format_differs');
    expect(plan.problems.find((problem) => problem.reason === 'open_invoice_sequence_not_taken_over')).toMatchObject({ kind: 'invoice', count: 1 });
    expect(await listed(env, 'invoice')).toBeUndefined();
  });

  it('is counted as not moved when the command refuses (the country limits)', async () => {
    const env = await setup();
    const exported = withSequences(OLD, '3');
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuseSet('invoice') }));
    expect(applied.openInvoices?.sequence).toBe('not_moved');
    expect(problemsOf(applied, 'rejected:number_sequence_invalid', 'invoice')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_sequence_not_moved', 'invoice')).toBe(1);
    expect(problemsOf(applied, 'open_invoice_sequence_taken_over')).toBe(0);
    expect(await listed(env, 'invoice')).toBeUndefined();
  });

  it('does nothing when the export has no such record', async () => {
    const env = await setup();
    const exported = exportOf();
    const plan = planOf(exported);
    expect(plan.numberSeries).toEqual({ invoice: { status: 'none', reason: 'sequence_missing' }, estimate: { status: 'none', reason: 'sequence_missing' } });
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.sequence).toBe('format_differs');
    expect(applied.openInvoices?.estimateSequence).toBe('none');
    expect(problemsOf(applied, 'open_invoice_sequence_not_taken_over')).toBe(0);
  });

  describe('estimates', () => {
    const estimates = () => withSequences(OLD, '3', (b) => b.sequence('Order', 'AN', 'AN-%YY-%NUMBER', '0007'));

    it('takes the series over with the width of the digits of the next number', async () => {
      const env = await setup();
      const exported = estimates();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices?.estimateSequence).toBe('taken_over');
      expect(await listed(env, 'estimate')).toMatchObject({ pattern: 'AN-{YY}-{seq:4}', reset: 'never', nextValue: 7, example: 'AN-26-0007' });
      expect(problemsOf(applied, 'open_invoice_sequence_taken_over', 'invoice')).toBe(2);
      const second = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(second.openInvoices?.estimateSequence).toBe('already_beyond');
      expect(await listed(env, 'estimate')).toMatchObject({ pattern: 'AN-{YY}-{seq:4}', nextValue: 7 });
    });

    it('leaves a series alone that has given out numbers, and says nothing', async () => {
      const env = await setup();
      await call(env, 'number_sequence.set', { scope: 'estimate', pattern: 'AN-{YYYY}-{seq:3}', reset: 'yearly', nextValue: 4 });
      const stored = (await env.invoicing.documents.sequences()).find((sequence) => sequence.scope === 'estimate');
      (stored as { lastYear: number | null }).lastYear = 2026;
      const exported = estimates();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.openInvoices?.estimateSequence).toBe('none');
      expect(await listed(env, 'estimate')).toMatchObject({ pattern: 'AN-{YYYY}-{seq:3}', nextValue: 4 });
    });

    it('is counted as not moved when the command refuses', async () => {
      const env = await setup();
      const exported = estimates();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap: refuseSet('estimate') }));
      expect(applied.openInvoices?.estimateSequence).toBe('not_moved');
      expect(problemsOf(applied, 'open_invoice_sequence_not_moved', 'invoice')).toBe(1);
      expect(await listed(env, 'estimate')).toBeUndefined();
    });
  });

  describe('the cancellation series when the old system numbered cancellations among the invoices', () => {
    const shared = () =>
      exportOf((b) => {
        b.invoice({ id: 8011, date: '2026-06-01', status: '200', number: 'RE-2026-0011', positions: [ONE] });
        b.invoice({ id: 8012, date: '2026-06-02', status: '200', type: 'SR', number: 'RE-2026-0012', origin: 8011, positions: [{ rate: 20, net: -10000 }] });
      });

    it('does not flag the format and leaves the cancellation series of MARIE as it is', async () => {
      const env = await setup({ cancellationSequence: { pattern: 'XX-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 } });
      const exported = shared();
      const plan = planOf(exported);
      expect(plan.cancellationsShareInvoiceSeries).toBe(true);
      const applied = await applyPlan(plan, portsOf(env, exported));
      expect(applied.openInvoices?.cancellationSequence).toBe('shared_with_invoices');
      expect(problemsOf(applied, 'open_invoice_sequence_format_differs', 'invoice')).toBe(1);
      expect(await listed(env, 'cancellation')).toMatchObject({ pattern: 'XX-{YYYY}-{seq:4}', nextValue: 1 });
    });

    it('is not shared when the cancellation numbers have a format of their own', async () => {
      const plan = planOf(pairExport());
      expect(plan.cancellationsShareInvoiceSeries).toBe(false);
    });
  });
});

describe('the estimates of the old system', () => {
  const withEstimates = (extend?: (b: Parameters<NonNullable<Parameters<typeof exportOf>[0]>>[0]) => void): SyntheticExport =>
    exportOf((b) => {
      b.estimate({ id: 9001, date: '2025-02-01', status: '200', number: 'AN-2025-0001', positions: [ONE] });
      b.estimate({ id: 9002, date: '2026-01-10', status: '300', number: 'AN-2026-0002', contact: 34, positions: [ONE] });
      b.estimate({ id: 9003, date: '2026-02-10', status: '500', number: 'AN-2026-0003', positions: [ONE, { rate: 20, net: 5000, optional: true }] });
      b.estimate({ id: 9004, date: '2026-03-10', status: '1000', number: 'AN-2026-0004', file: null, positions: [{ rate: 10, net: 2000 }] });
      b.estimate({ id: 9005, date: '2026-03-11', status: '100', number: 'AN-2026-0005', positions: [ONE] });
      b.estimate({ id: 9006, date: '2026-03-12', status: '200', type: 'AB', number: 'AB-2026-0006', positions: [ONE] });
      b.estimate({ id: 9007, date: '2026-03-13', status: '200', number: null, positions: [ONE] });
      b.estimate({ id: 9008, date: '2026-03-14', status: '200', number: 'AN-2026-0008', positions: [{ rate: 20, net: 0 }] });
      extend?.(b);
    });
  const estimatesOf = async (env: Env) => {
    const listed = (await call(env, 'estimate.list', { limit: 200 }))['documents'] as Array<Record<string, any>>;
    return Promise.all(listed.map(async (document) => (await call(env, 'estimate.get', { id: document['id'] }))['document'] as Record<string, any>));
  };

  it('plans the estimates of any year by status, leaves out drafts, other types and unusable ones, and counts the reasons', () => {
    const plan = planOf(withEstimates());
    expect(plan.estimates.map((estimate) => `${estimate.number}:${estimate.status}`).sort()).toEqual([
      'AN-2025-0001:issued', 'AN-2026-0002:declined', 'AN-2026-0003:accepted', 'AN-2026-0004:accepted',
    ]);
    expect(plan.estimateCounts).toMatchObject({ drafts: 1, otherTypes: 1, planned: { issued: 1, accepted: 2, declined: 1 } });
    expect(plan.estimateCounts.notPlanned['estimate_number_missing']).toBe(1);
    expect(Object.values(plan.estimateCounts.notPlanned).reduce((sum, count) => sum + count, 0)).toBe(2);
    // the optional position is not a line; the total is the one of the counted positions
    const counted = plan.estimates.find((estimate) => estimate.number === 'AN-2026-0003');
    expect(counted?.lines.map((line) => line.net)).toEqual([10000]);
    expect([counted?.netTotal, counted?.taxTotal, counted?.grossTotal]).toEqual([10000, 2000, 12000]);
    expect(plan.problems.find((problem) => problem.reason === 'estimate_optional_left_out')).toMatchObject({ kind: 'position', count: 1 });
    expect(plan.problems.find((problem) => problem.reason === 'estimate_draft')).toMatchObject({ kind: 'estimate', count: 1 });
    expect(plan.problems.find((problem) => problem.reason === 'estimate_type_not_imported')).toMatchObject({ kind: 'estimate', count: 1 });
    const text = formatReport(buildReport(plan, 'dry_run'));
    expect(text).toContain('estimate');
    expect(text).not.toContain('AN-2026');
  });

  it('lists a combination only estimates use in the mapping template, checked on the cut-over date', () => {
    const exported = withEstimates((b) => b.estimate({ id: 9010, date: '2026-03-16', status: '200', number: 'AN-2026-0010', positions: [{ rate: 13, net: 1000 }] }));
    const base = planOf(exported, { withoutInvoiceMapping: true });
    const rows = invoiceCombinations(base, portOf());
    const row = rows.find((candidate) => candidate.rateBp === 1300);
    expect(row).toBeDefined();
    expect(row?.lastDate && row.lastDate >= UNTIL).toBe(true);
  });

  it('only counts them while there is no invoice mapping', () => {
    const plan = planOf(withEstimates(), { withoutInvoiceMapping: true });
    expect(plan.estimates).toEqual([]);
    expect(plan.estimateCounts.found).toBeGreaterThan(0);
  });

  it('leaves an estimate out that disagrees with its header sums', () => {
    const plan = planOf(withEstimates((b) => b.estimate({ id: 9009, date: '2026-03-15', status: '200', number: 'AN-2026-0009', positions: [ONE], sums: { net: 9999, tax: 2000, gross: 11999 } })));
    expect(plan.estimates.find((estimate) => estimate.number === 'AN-2026-0009')).toBeUndefined();
    expect(plan.estimateCounts.notPlanned['estimate_sums_mismatch']).toBe(1);
  });

  it('plans an amount discount on the whole order when the positions less it give the sums of the order (ADR-0037)', () => {
    const plan = planOf(withEstimates((b) => b.estimate({ id: 9020, date: '2026-03-15', status: '200', number: 'AN-2026-0020', positions: [ONE], sums: { net: 9000, tax: 1800, gross: 10800 }, extra: { sumDiscounts: '-10.00' } })));
    const planned = plan.estimates.find((estimate) => estimate.number === 'AN-2026-0020');
    expect(planned).toMatchObject({ discount: 1000, netTotal: 9000, taxTotal: 1800, grossTotal: 10800 });
    expect(planned?.lines[0]?.net).toBe(10000);
    expect(plan.estimates.filter((estimate) => estimate.number !== 'AN-2026-0020').every((estimate) => estimate.discount === null)).toBe(true);
  });

  it('leaves an estimate out whose discount does not give its header sums', () => {
    const plan = planOf(withEstimates((b) => b.estimate({ id: 9021, date: '2026-03-15', status: '200', number: 'AN-2026-0021', positions: [ONE], sums: { net: 9500, tax: 1900, gross: 11400 }, extra: { sumDiscounts: '-10.00' } })));
    expect(plan.estimates.find((estimate) => estimate.number === 'AN-2026-0021')).toBeUndefined();
    expect(plan.estimateCounts.notPlanned['estimate_sums_mismatch']).toBe(1);
  });

  it('leaves an estimate out whose sumDiscounts is positive (a surcharge, which MARIE does not have)', () => {
    const plan = planOf(withEstimates((b) => b.estimate({ id: 9023, date: '2026-03-15', status: '200', number: 'AN-2026-0023', positions: [ONE], sums: { net: 11000, tax: 2200, gross: 13200 }, extra: { sumDiscounts: '10.00' } })));
    expect(plan.estimates.find((estimate) => estimate.number === 'AN-2026-0023')).toBeUndefined();
    expect(plan.estimateCounts.notPlanned['estimate_sums_mismatch']).toBe(1);
  });

  it('works out the discounted sums as MARIE does for its own discount', () => {
    const cases: Array<[Array<{ net: number; rateBp: number }>, number]> = [
      [[{ net: 10000, rateBp: 2000 }], 1000],
      [[{ net: 100000, rateBp: 2000 }, { net: 50000, rateBp: 1000 }], 7777],
      [[{ net: 3333, rateBp: 2000 }, { net: 3333, rateBp: 1000 }, { net: 3334, rateBp: 0 }], 101],
      [[{ net: 3333, rateBp: 2000 }, { net: 3334, rateBp: 2000 }], 3333 + 3334],
    ];
    for (const [positions, discount] of cases) {
      const spread = spreadDiscountAndTax(positions.map((position) => ({ net: position.net, taxCodeKey: `r${position.rateBp}`, rateBp: position.rateBp })), 'net', { amount: discount });
      const net = positions.reduce((sum, position) => sum + position.net, 0) - discount;
      const tax = spread.tax.reduce((sum, value) => sum + value, 0);
      expect(discountedSums(positions, discount)).toEqual({ net, tax, gross: net + tax });
    }
    expect(discountedSums([{ net: 100, rateBp: 2000 }], 101)).toBeNull();
  });

  it('makes an issued estimate with the discount on the whole document', async () => {
    const env = await setup();
    const exported = withEstimates((b) => b.estimate({ id: 9022, date: '2026-03-15', status: '200', number: 'AN-2026-0022', positions: [ONE], sums: { net: 9000, tax: 1800, gross: 10800 }, extra: { sumDiscounts: '-10.00' } }));
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(byNumber(await estimatesOf(env), 'AN-2026-0022')).toMatchObject({ discount: { amount: 1000 }, totals: expect.objectContaining({ discountNet: 1000, net: 9000, tax: 1800, gross: 10800 }) });
  });

  it('makes issued estimates in the old status with the original PDF, and nothing is booked', async () => {
    const env = await setup();
    const exported = withEstimates();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.status).toBe('completed');
    expect(applied.estimates).toMatchObject({ stopped: false, estimates: { created: 4, existing: 0 }, issued: 1, accepted: 2, declined: 1, other: 0, withoutFile: 1, refused: {} });
    const estimates = await estimatesOf(env);
    expect(estimates.every((estimate) => estimate['origin'] === 'import' && estimate['validUntil'] === null && estimate['organizationSnapshot'] === null)).toBe(true);
    expect(byNumber(estimates, 'AN-2026-0002')).toMatchObject({ status: 'declined', issueDate: '2026-01-10' });
    expect(byNumber(estimates, 'AN-2025-0001')).toMatchObject({ status: 'issued', issueDate: '2025-02-01', buyerAddress: 'Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien' });
    expect(byNumber(estimates, 'AN-2026-0003')).toMatchObject({ status: 'accepted', totals: expect.objectContaining({ net: 10000 }) });
    expect(byNumber(estimates, 'AN-2026-0004')).toMatchObject({ pdfFileId: null });
    const file = await call(env, 'invoice.get_file', { id: byNumber(estimates, 'AN-2025-0001')['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(Buffer.from(exported.files.get('order-9001.pdf') as Uint8Array))).toBe(true);
    // an estimate books nothing and is no invoice
    expect((await invoicesOf(env)).filter((invoice) => invoice['type'] === 'estimate')).toEqual([]);
    expect(problemsOf(applied, 'estimate_without_file', 'estimate')).toBe(1);
  });

  it('changes nothing in a second run', async () => {
    const env = await setup();
    const exported = withEstimates();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await estimatesOf(env);
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.estimates).toMatchObject({ stopped: false, estimates: { created: 0, existing: 4 }, issued: 1, accepted: 2, declined: 1 });
    expect(await estimatesOf(env)).toEqual(before);
  });

  describe('links to the invoices made from them', () => {
    /** 8001 and 8002 were made from estimate 9001 (open year), 8020 too (closed year: no document), 8003 from a draft estimate, 8004 from an order that is not in the export. */
    const linked = (): SyntheticExport =>
      withEstimates((b) => {
        b.invoice({ id: 8101, date: '2026-06-10', status: '200', number: 'RE-2026-0101', originOrder: 9001, positions: [ONE] });
        b.invoice({ id: 8102, date: '2026-06-11', status: '200', number: 'RE-2026-0102', originOrder: 9001, positions: [ONE] });
        b.invoice({ id: 8103, date: '2026-06-12', status: '200', number: 'RE-2026-0103', originOrder: 9005, positions: [ONE] });
        b.invoice({ id: 8104, date: '2026-06-13', status: '200', number: 'RE-2026-0104', originOrder: 9999, positions: [ONE] });
        b.invoice({ id: 8105, date: '2026-06-14', status: '100', number: 'RE-2026-0105', originOrder: 9001, positions: [ONE] });
        b.invoice({ id: 8106, date: '2026-06-15', status: '200', number: 'RE-2026-0106', originOrder: 9002, positions: [ONE] });
        b.invoice({ id: 8021, date: '2025-07-01', number: 'RE-2025-0301', originOrder: 9001, positions: [ONE] });
        b.transaction(411, 201, '2025-07-05', { amount: 12000 });
        b.link({ object: 'Invoice', documentId: 8021, transaction: 411, amount: 12000, date: '2025-07-05' });
      });
    const linksOf = async (env: Env, number: string) => {
      const estimate = byNumber(await estimatesOf(env), number);
      return (estimate['links'] as Array<Record<string, any>>).filter((link) => link['relation'] === 'converted_to');
    };

    it('plans a link per planned invoice whose origin is a planned estimate, and counts the invoices that are no documents', () => {
      const plan = planOf(linked());
      expect(plan.estimateLinks).toHaveLength(3);
      expect(plan.estimateLinks.map((link) => `${link.invoiceSourceId}>${link.estimateSourceId}`).sort()).toEqual(['8101>9001', '8102>9001', '8106>9002']);
      // 8021 is of a closed year: counted, not linked
      expect(plan.estimateLinksInvoiceNotImported).toBe(1);
      expect(plan.problems.find((problem) => problem.reason === 'estimate_link_invoice_not_imported')).toMatchObject({ kind: 'invoice', count: 1 });
      const text = formatReport(buildReport(plan, 'dry_run'));
      expect(text).toContain('estimate links: 3 planned');
      expect(text).not.toContain('RE-2026-0101');
    });

    it('plans none without links in the export', () => {
      const plan = planOf(withEstimates());
      expect(plan.estimateLinks).toEqual([]);
      expect(plan.estimateLinksInvoiceNotImported).toBe(0);
    });

    it('links the estimates and the invoices, leaves their status, and a second run changes nothing', async () => {
      const env = await setup();
      const exported = linked();
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.estimates?.links).toEqual({ planned: 3, created: 3, existing: 0, skipped: 0, invoiceNotImported: 1, refused: {} });
      const first = await linksOf(env, 'AN-2025-0001');
      expect(first).toHaveLength(2);
      const invoices = await invoicesOf(env);
      expect(first.map((link) => link['toDocumentId']).sort()).toEqual([byNumber(invoices, 'RE-2026-0101')['id'], byNumber(invoices, 'RE-2026-0102')['id']].sort());
      expect(byNumber(await estimatesOf(env), 'AN-2025-0001')['status']).toBe('issued');
      expect(await linksOf(env, 'AN-2026-0002')).toHaveLength(1);
      expect(byNumber(await estimatesOf(env), 'AN-2026-0002')['status']).toBe('declined');
      const second = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(second.estimates?.links).toMatchObject({ planned: 3, created: 0, existing: 3, skipped: 0 });
      expect(await linksOf(env, 'AN-2025-0001')).toHaveLength(2);
    });

    it('counts a refusal as rejected:<code> and goes on', async () => {
      const env = await setup();
      const exported = linked();
      let refusedOnce = false;
      const wrap = (name: string, _input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> => {
        if (name === 'estimate.import_link' && !refusedOnce) {
          refusedOnce = true;
          return Promise.resolve({ status: 'rejected', code: 'invalid_input', reason: 'refused for the test' } as unknown as ExecutionResult);
        }
        return run();
      };
      const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap }));
      expect(applied.estimates?.links).toMatchObject({ planned: 3, created: 2, existing: 0, refused: { 'rejected:invalid_input': 1 } });
      expect(problemsOf(applied, 'rejected:invalid_input', 'estimate')).toBe(1);
      // the next run completes the missing link
      const next = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(next.estimates?.links).toMatchObject({ created: 1, existing: 2 });
    });

    it('refuses the wrong types', async () => {
      const env = await setup();
      const exported = linked();
      await applyPlan(planOf(exported), portsOf(env, exported));
      const invoices = await invoicesOf(env);
      const estimates = await estimatesOf(env);
      const estimateId = byNumber(estimates, 'AN-2025-0001')['id'];
      const invoiceId = byNumber(invoices, 'RE-2026-0101')['id'];
      const swapped = await env.executor.execute('estimate.import_link', { estimateId: invoiceId, invoiceId: estimateId }, context());
      expect(swapped).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    });
  });

  it('counts a refusal of the command as rejected:<code> and goes on', async () => {
    const env = await setup();
    const exported = withEstimates();
    const wrap = (name: string, input: unknown, run: () => Promise<ExecutionResult>): Promise<ExecutionResult> =>
      name === 'estimate.import_issued' && (input as { number: string }).number === 'AN-2026-0003'
        ? Promise.resolve({ status: 'rejected', code: 'number_conflict', reason: 'refused for the test' } as unknown as ExecutionResult)
        : run();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported, { wrap }));
    expect(applied.estimates).toMatchObject({ stopped: false, estimates: { created: 3, existing: 0 }, refused: { 'rejected:number_conflict': 1 } });
    expect(problemsOf(applied, 'rejected:number_conflict', 'estimate')).toBe(1);
    expect((await estimatesOf(env)).map((estimate) => estimate['number']).sort()).toEqual(['AN-2025-0001', 'AN-2026-0002', 'AN-2026-0004']);
  });

  it('stops this part, and only this part, when a number belongs to an estimate that is not from the source', async () => {
    const env = await setup();
    await env.invoicing.documents.importIssued({
      type: 'estimate', kind: 'regular', number: 'AN-2026-0002', contactId: null, buyerAddress: null, issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', language: 'de-AT', headerText: null, footerText: null,
      totals: { net: 100, tax: 20, gross: 120, byRate: [] }, lines: [], pdf: null,
    });
    const exported = withEstimates();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.estimates).toMatchObject({ stopped: true, estimates: { created: 0, existing: 0 } });
    expect(problemsOf(applied, 'estimate_number_collision', 'estimate')).toBe(1);
    expect((await invoicesOf(env)).filter((invoice) => invoice['type'] === 'invoice')).toHaveLength(10);
  });

  it('takes the estimate series over from the old numbers', async () => {
    const env = await setup();
    const exported = withEstimates((b) => b.sequence('Order', 'AN', 'AN-%YYYY-%NUMBER', '0003').sequence('Invoice', 'RE', 'RE-%YYYY-%NUMBER', '0011'));
    const plan = planOf(exported);
    expect(plan.estimateNumberFormats.length).toBeGreaterThan(0);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.openInvoices?.estimateSequence).toBe('taken_over');
    const sequence = ((await call(env, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>).find((entry) => entry['scope'] === 'estimate');
    expect(sequence).toMatchObject({ pattern: 'AN-{YYYY}-{seq:4}' });
    // never at or below the highest old number of the cut-over year (0008, planned or not)
    expect(sequence?.['nextValue']).toBeGreaterThan(8);
  });
});

describe('an issued invoice that falls out, brought in as an income receipt for review', () => {
  const FINAL = { id: 8030, date: '2026-05-20', status: '200', number: 'RE-2026-0030', positions: [ONE] } as const;
  const withFinal = (type: string): SyntheticExport => exportOf((b) => b.invoice({ ...FINAL, type }));
  const decided = (exported: SyntheticExport): ImportPlan => {
    const plan = planOf(exported);
    const result = applyDecisions(plan, [{ sourceKind: 'invoice', sourceId: '8030', reason: 'open_invoice_advance_or_final', choice: 'as_receipt_for_review' }], portOf());
    expect(result).toMatchObject({ stale: 0, unknown: 0 });
    return result.plan;
  };
  const receiptsOf = async (env: Env) => {
    const listed = (await call(env, 'receipt.list', { limit: 200 }))['receipts'] as Array<Record<string, any>>;
    return Promise.all(listed.map(async (receipt) => call(env, 'receipt.get', { id: receipt['id'] })));
  };

  it('makes an income receipt in review with its original, not an invoice of MARIE, and nothing twice', async () => {
    const env = await setup();
    const exported = withFinal('ER');
    const plan = decided(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    const [receipt] = (await receiptsOf(env)).filter((candidate) => candidate['documentNumber'] === 'RE-2026-0030');
    expect(receipt).toMatchObject({ status: 'needs_review', origin: 'import', direction: 'income', kind: 'other', supplierName: 'Corge Kunde GmbH', issueDate: '2026-05-20', netTotal: 10000, taxTotal: 2000, grossTotal: 12000, journalEntryId: null, entries: [] });
    expect(receipt?.['files']).toHaveLength(1);
    expect(receipt?.['importedFrom']).toEqual({ sourceSystem: 'sevdesk', sourceKind: 'invoice_receipt' });
    // the lines have the category and the tax code of the confirmed invoice mapping
    expect(receipt?.['lines']).toEqual([expect.objectContaining({ net: 10000, tax: 2000, taxCodeKey: 'XX:out', accountId: expect.any(String) })]);
    // not an invoice of MARIE: not in the list, no number taken
    expect((await invoicesOf(env)).some((invoice) => invoice['number'] === 'RE-2026-0030')).toBe(false);
    expect(applied.drafts).toMatchObject({ created: 1 });
    expect(problemsOf(applied, 'open_invoice_by_decision', 'invoice')).toBe(0); // counted in the plan, not made by the run
    expect(problemsOf(plan, 'open_invoice_by_decision', 'invoice')).toBe(1);
    // a second run makes nothing twice
    const before = await snapshot(env);
    const receiptsBefore = (await receiptsOf(env)).length;
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.drafts).toMatchObject({ created: 0, existing: 1 });
    expect((await receiptsOf(env)).length).toBe(receiptsBefore);
    expect(await snapshot(env)).toEqual(before);
    // the reference is of its own kind: the one an issued invoice uses is not taken
    const kinds = new Set(((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'invoice_receipt', limit: 100 }))['references'] as Array<Record<string, any>>).map((reference) => reference['sourceId']));
    expect([...kinds]).toEqual(['8030']);
    const invoiceRefs = ((await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'invoice', limit: 100 }))['references'] as Array<Record<string, any>>).map((reference) => reference['sourceId']);
    expect(invoiceRefs).not.toContain('8030');
  });

  it('offers nothing while the invoice waits for the invoice mapping, and reads the line key for later', async () => {
    const env = await setup();
    const exported = withFinal('ER');
    const plan = applyDecisions(planOf(exported, { withoutInvoiceMapping: true }), [{ sourceKind: 'invoice', sourceId: '8030', reason: 'document_in_open_year', choice: 'as_receipt_for_review' }], portOf());
    // before the invoice mapping the invoice waits (document_in_open_year): no choice, nothing made
    expect(plan.stale).toBe(1);
    const lenient = planOf(exported, { withoutInvoiceMapping: true }).reviewFallbacks.find((fallback) => fallback.fromInvoice === true && fallback.sourceId === '8030');
    expect(lenient?.lines[0]?.invoiceKey).toEqual(expect.any(String));
    const applied = await applyPlan(plan.plan, portsOf(env, exported));
    expect(applied.drafts).toBeUndefined();
  });

  it('does not make the invoice too when it was brought in as a receipt earlier and is planned as an invoice now', async () => {
    const env = await setup();
    // run 1: a final invoice, decided as a receipt
    const first = withFinal('ER');
    await applyPlan(decided(first), portsOf(env, first));
    // run 2: the same record is a regular invoice now (the mapping, or the export, changed): the invoice is planned, the receipt exists
    const second = withFinal('RE');
    const plan = planOf(second);
    expect(plan.openInvoices.some((invoice) => invoice.sourceId === '8030')).toBe(true);
    const applied = await applyPlan(plan, portsOf(env, second));
    expect(problemsOf(applied, 'open_invoice_receipt_conflict', 'invoice')).toBe(1);
    expect((await invoicesOf(env)).some((invoice) => invoice['number'] === 'RE-2026-0030')).toBe(false);
    expect((await receiptsOf(env)).filter((receipt) => receipt['documentNumber'] === 'RE-2026-0030')).toHaveLength(1);
  });

  it('does not make the receipt too when the invoice exists as an invoice of MARIE and falls out again', async () => {
    const env = await setup();
    const first = withFinal('RE');
    await applyPlan(planOf(first), portsOf(env, first));
    expect((await invoicesOf(env)).some((invoice) => invoice['number'] === 'RE-2026-0030')).toBe(true);
    const second = withFinal('ER');
    const applied = await applyPlan(decided(second), portsOf(env, second));
    expect(problemsOf(applied, 'open_invoice_receipt_conflict', 'invoice')).toBe(1);
    expect((await receiptsOf(env)).some((receipt) => receipt['documentNumber'] === 'RE-2026-0030')).toBe(false);
  });
});

describe('an invoice that the customer paid more than it was worth (ADR-0047 slice 1)', () => {
  it('is paid up to what is open: the match covers that amount, the rest of the bank transaction stays open, a second run changes nothing', async () => {
    const env = await setup();
    const exported = exportOf((b) => {
      b.transaction(480, 201, '2026-06-10', { amount: 15000 });
      b.invoice({ id: 8080, date: '2026-06-01', number: 'RE-2026-0080', positions: [ONE] });
      b.link({ object: 'Invoice', documentId: 8080, transaction: 480, amount: 15000, date: '2026-06-10' });
    });
    const plan = planOf(exported);
    expect(plan.openInvoices.find((invoice) => invoice.sourceId === '8080')).toMatchObject({ state: 'paid', payments: [{ amount: 12000, date: '2026-06-10', excess: 3000 }] });
    expect(problemsOf(plan, 'payment_exceeds_document', 'payment')).toBe(1);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(applied.status).toBe('completed');
    const invoice = byNumber(await invoicesOf(env), 'RE-2026-0080');
    expect(invoice).toMatchObject({ status: 'paid', payments: [expect.objectContaining({ paymentDate: '2026-06-10', amount: 12000, state: 'posted' })] });
    const banks = (await call(env, 'bank_account.list'))['bankAccounts'] as Array<Record<string, any>>;
    const listed = (await call(env, 'bank_transaction.list', { bankAccountId: banks[0]?.['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const transaction = listed.find((candidate) => candidate['bankReference'] === 'sevdesk:480') as Record<string, any>;
    expect(transaction['links'].map((link: any) => [link.entryStatus, link.amount])).toEqual([['posted', 12000]]);
    expect(transaction['amount']).toBe(15000);
    expect(transaction['state']).not.toBe('matched');
    const before = await snapshot(env);
    const again = await applyPlan(plan, portsOf(env, exported));
    expect(again.status).toBe('completed');
    expect(await snapshot(env)).toEqual(before);
  });
});

describe('a discount on the whole invoice and a rounding cent in the totals (ADR-0037, 2026-12-12)', () => {
  const discounted = (b: Parameters<NonNullable<Parameters<typeof exportOf>[0]>>[0]): void => {
    b.invoice({
      id: 8101,
      date: '2026-05-20',
      status: '200',
      number: 'RE-2026-0101',
      positions: [{ rate: 20, net: 45000 }, { rate: 20, net: 25000 }],
      extra: { sumNet: '600.00', sumTax: '120.00', sumGross: '720.00', sumDiscounts: '-100.00' },
    });
  };

  it('plans the invoice with its lines before the discount and its totals after it', () => {
    const plan = planOf(exportOf(discounted));
    const planned = plan.openInvoices.find((invoice) => invoice.sourceId === '8101');
    expect(planned).toMatchObject({ discount: 10000, netTotal: 60000, taxTotal: 12000, grossTotal: 72000 });
    expect(planned?.lines.map((line) => line.net)).toEqual([45000, 25000]);
  });

  it('makes the issued invoice with the discount: lines before it, totals after it', async () => {
    const env = await setup();
    const exported = exportOf(discounted);
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.status).toBe('completed');
    const made = byNumber(await invoicesOf(env), 'RE-2026-0101');
    expect(made).toMatchObject({ discount: { amount: 10000 }, totals: expect.objectContaining({ discountNet: 10000, net: 60000, tax: 12000, gross: 72000 }) });
  });

  it('plans an estimate whose header has a rounding cent more than its positions, with the header sums', () => {
    // a gross of 999 at 20 %: the position says net 833 and tax 166, the header 832 and 167
    const exported = exportOf((b) => b.estimate({ id: 9030, date: '2026-03-15', status: '200', number: 'AN-2026-0030', positions: [{ rate: 20, net: 833 }], sums: { net: 832, tax: 167, gross: 999 } }));
    const row = (exported.resources as Record<string, Array<Record<string, any>>>)['orderPositions']?.find((position) => position['sumNet'] === '8.33');
    expect(row).toBeDefined();
    Object.assign(row as object, { sumTax: '1.66', sumGross: '9.99' });
    const plan = planOf(exported);
    const planned = plan.estimates.find((estimate) => estimate.number === 'AN-2026-0030');
    expect(planned).toMatchObject({ netTotal: 832, taxTotal: 167, grossTotal: 999, discount: null });
    expect(planned?.lines.map((line) => [line.net, line.tax])).toEqual([[832, 167]]);
    expect(plan.problems.find((problem) => problem.reason === 'estimate_sums_rounding_cent')?.count).toBe(1);
  });
});

describe('HTML in the text of a position (ADR-0054 section 9)', () => {
  const HTML_TEXT = '<p>Zwei <b>Stunden</b></p><ul><li>eins</li></ul>';
  const LOSSY_TEXT = '<p>Siehe <a href="https://example.org">Link</a></p><img src="x.png">';

  it('translates the text of invoice and estimate positions into the structure and counts the positions that lost something', () => {
    const plan = planOf(
      exportOf((b) => {
        b.invoice({ id: 8101, date: '2026-05-01', status: '200', number: 'RE-2026-0101', positions: [{ rate: 20, net: 10000, text: HTML_TEXT }, { rate: 20, net: 5000, text: LOSSY_TEXT }, { rate: 20, net: 2000, text: LOSSY_TEXT }] });
        b.estimate({ id: 9101, date: '2026-02-01', status: '200', number: 'AN-2026-0101', positions: [{ rate: 20, net: 10000, text: HTML_TEXT }, { rate: 20, net: 5000, text: LOSSY_TEXT }] });
      }),
    );
    const invoice = plan.openInvoiceCandidates.find((candidate) => candidate.sourceId === '8101');
    expect(invoice?.lines[0]?.description).toEqual({
      blocks: [
        { type: 'paragraph', runs: [{ text: 'Zwei ' }, { text: 'Stunden', bold: true }] },
        { type: 'bulletList', items: [{ runs: [{ text: 'eins' }] }] },
      ],
    });
    expect(JSON.stringify(invoice?.lines)).not.toMatch(/href|<a|<img|<p>/);
    expect(invoice?.textDropped).toBe(2);
    expect(plan.estimates.find((estimate) => estimate.number === 'AN-2026-0101')?.lines[0]?.description).toMatchObject({ blocks: [{ type: 'paragraph' }, { type: 'bulletList' }] });
    // two positions of the invoice and one of the estimate
    const reasons = plan.problems.filter((problem) => problem.reason === 'position_text_formatting_dropped');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatchObject({ kind: 'position', count: 3 });
  });

  it('counts nothing when the formatting is all taken over', () => {
    const plan = planOf(exportOf((b) => b.invoice({ id: 8101, date: '2026-05-01', status: '200', number: 'RE-2026-0101', positions: [{ rate: 20, net: 10000, text: HTML_TEXT }] })));
    expect(plan.problems.some((problem) => problem.reason === 'position_text_formatting_dropped')).toBe(false);
  });
});

describe('the titles of the old system (ADR-0068)', () => {
  const titled = () =>
    exportOf((b) => {
      b.invoice({ id: 8100, date: '2026-05-20', status: '200', number: 'RE-2026-0100', positions: [ONE], extra: { header: 'Rechnung Nr. RE-2026-0100 - Fotos Sommerfest' } });
      b.invoice({ id: 8101, date: '2025-03-01', number: 'RE-2025-0101', positions: [ONE], extra: { header: 'Relaunch der Website' } });
      b.estimate({ id: 9100, date: '2026-02-01', status: '200', number: 'AN-2026-0100', positions: [ONE], extra: { header: 'Angebot Nr. AN-2026-0100: Messestand' } });
      b.invoice({ id: 8102, date: '2026-05-21', status: '200', number: 'RE-2026-0102', positions: [ONE], extra: { header: 'Rechnung Nr. RE-2026-0102' } });
    });
  const titlesOf = async (env: Env) => {
    const rows = [...(await documentsOf(env)), ...((await call(env, 'estimate.list', { limit: 200 }))['documents'] as Array<Record<string, any>>), ...((await call(env, 'archived_invoice.list', { limit: 200 }))['invoices'] as Array<Record<string, any>>)];
    return Object.fromEntries(rows.filter((row) => row['title'] !== null).map((row) => [row['number'], row['title']]));
  };
  const EXPECTED = { 'RE-2026-0100': 'Fotos Sommerfest', 'RE-2025-0101': 'Relaunch der Website', 'AN-2026-0100': 'Messestand' };

  it('come with the records of a run', async () => {
    const env = await setup();
    const exported = titled();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(await titlesOf(env)).toEqual(EXPECTED);
    expect(applied.titles).toBeUndefined();
  });

  /** An import from before titles: the plan carried none. */
  const without = (plan: ImportPlan): ImportPlan => ({
    ...plan,
    openInvoices: plan.openInvoices.map((entry) => ({ ...entry, title: null })),
    estimates: plan.estimates.map((entry) => ({ ...entry, title: null })),
    archivedInvoices: plan.archivedInvoices.map((entry) => ({ ...entry, title: null })),
  });

  for (const [name, again] of [['a second run', applyPlan], ['the archive run', applyInvoiceArchiveOnly]] as const) {
    it(`are added by ${name}, never over a title that is there or was removed`, async () => {
      const env = await setup();
      const exported = titled();
      const plan = planOf(exported);
      await applyPlan(without(plan), portsOf(env, exported));
      expect(await titlesOf(env)).toEqual({});
      const documents = await documentsOf(env);
      await call(env, 'document.set_title', { id: byNumber(documents, 'RE-2026-0100')['id'], title: null });
      const added = await again(plan, portsOf(env, exported));
      expect(added.titles).toEqual({ added: 2, existing: 1 });
      expect(await titlesOf(env)).toEqual({ 'RE-2025-0101': 'Relaunch der Website', 'AN-2026-0100': 'Messestand' });
      const calls: string[] = [];
      const third = await again(plan, portsOf(env, exported, { wrap: (name, _input, next) => (calls.push(name), next()) }));
      expect(third.titles).toEqual({ added: 0, existing: 3 });
      // nothing is missing, so no title is written and the audit log gets no line for one
      expect(calls).toContain('import.titles_missing');
      expect(calls).not.toContain('import.set_titles');
    });
  }
});
