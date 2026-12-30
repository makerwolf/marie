/** Shared setup of the in-memory invoicing tests: stores, the real Austrian module, the real renderer. */
import {
  AGENT_DOWNLOAD_STORE,
  AGENT_UPLOAD_STORE,
  COMMIT_HOOKS,
  InMemoryAgentUploadStore,
  CommitHookList,
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  DOCUMENT_AVAILABLE_HOOK,
  InMemoryAuditLog,
  InMemoryInquiryStore,
  InMemoryMemberStore,
  INQUIRY_STORE,
  MEMBER_STORE,
  type MemberRecord,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { BANK_CONNECTION_STORE, BANK_ERSTE_CONNECT_STORE, BANK_FETCH_KEY_STORE, BANK_SETTING_STORE, documentAvailableHook, InMemoryBankSettingRepository, registerBankAutoBookCommands, registerBankSettingsCommands, registerBankTransferCommands, InMemoryBankConnectionRepository, InMemoryBankFetchKeyRepository, InMemoryErsteConnectRepository, InMemoryBankStatementRepository, BANK_STATEMENT_STORE, registerBankMatchingCommands, registerBankReceiptSuggestCommands, registerBankEntrySuggestCommands, registerBankStrongProposalCommands, registerBankSeriesProposalCommands, registerBankStatementCommands, type BankLinkEnvironment, type LinkDocument, type LinkableDocument } from '@marie/bank';
import { austria, vehicleCostBand } from '@marie/country-at';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, decodeBase64, sha256Hex } from '@marie/files';
import { ARCHIVED_INVOICE_STORE, isImportedDocument, CONTACT_STORE, DOCUMENT_LAYOUT_STORE, DOCUMENT_STORE, FONT_STORE, ITEM_STORE, MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE, createInMemoryInvoicing, registerInvoicingCommands, type InvoiceRenderer, type MailMessage, type MailSender, type PaymentState } from '@marie/invoicing';
import {
  BANK_ACCOUNT_STORE,
  FILING_STORE,
  IMPORT_STORE,
  InMemoryBankAccountRepository,
  FX_RATE_SOURCE,
  FX_RATE_STORE,
  InMemoryFilingRepository,
  InMemoryFxRateRepository,
  InMemoryImportRepository,
  InMemoryVatCarryOverRepository,
  VAT_CARRY_OVER_STORE,
  ASSET_STORE,
  InMemoryAssetRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryOrganizationSetupRepository,
  InMemoryTaxProfileRepository,
  LEDGER_STORE,
  LedgerError,
  ORGANIZATION_SETUP_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerBankAccountCommands,
  registerVehicleCommands,
  InMemoryVehicleRepository,
  VEHICLE_STORE,
  registerFxRateCommands,
  registerImportCommands,
  registerLedgerCommands,
  registerVatReturnCommands,
  registerTaxProfileCommands,
  registerBookingCommands,
  type Account,
  type FxRateSource,
  OWED_TAX_PORT,
} from '@marie/ledger';
import { EXTRACTION_SETTING_STORE, EXTRACTION_TOKEN_STORE, InMemoryExtractionSettingRepository, InMemoryExtractionTokenRepository, type ExtractionTokenSealer, InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands, owedTaxPort } from '@marie/receipts';
import { einvoiceRenderer, structuredReader } from './commands.js';
import { registerAgentDownloadCommands } from './agent-downloads.js';
import { registerAgentUploadCommands } from './agent-uploads.js';
import { registerInquiryCommands } from './inquiries.js';
import { registerMemberCommands } from './members.js';
import type { ExtractionJob } from './extraction-job.js';
import { knownContactsOf, ownIdentityOf } from './receipt-identity.js';
import { registerJournalDocumentsCommands } from './journal-documents.js';
import { registerJournalReversePreviewCommands } from './journal-reverse-preview.js';
import { registerMonitorCommands } from './monitors.js';
import { registerRecapitulativeStatementCommands } from './recapitulative-statement.js';
import { registerOverviewCommands } from './overview.js';
import { registerMoneyFlowCommand } from './money-flow.js';
import { closeExtras } from './year-close-items.js';
import { registerSetupCommands } from './setup.js';

export { austria };

export const ORG = '00000000-0000-7000-8000-000000000001';
export const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'contacts:read', 'contacts:write', 'items:read', 'items:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'bank:read', 'bank:write', 'files:read', 'documents:send', 'mail_settings:read', 'mail_settings:write', 'bank_fetch_key:read', 'bank_fetch_key:write', 'bank_connections:write', 'setup:write', 'members:read', 'members:write', 'inquiries:read', 'inquiries:write', 'extraction_settings:write', 'extraction_provider:write']);
/** The owner of the in-memory organization: the person `user` stands for. */
export const OWNER_MEMBER: MemberRecord = {
  id: '00000000-0000-7000-8000-0000000000a1',
  userId: 'u1',
  name: 'Olga Owner',
  email: 'owner@example.test',
  role: 'owner',
  agentsAllowed: true,
  expiresAt: null,
  endedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};
/** A stand-in for the secret box: scrambles the token so that the plain text is not in the stored bytes. */
const testTokenSealer: ExtractionTokenSealer = {
  seal: (token) => Uint8Array.from(Buffer.from(token, 'utf8'), (byte) => byte ^ 0x5a),
  open: (sealed) => Buffer.from(Uint8Array.from(sealed, (byte) => byte ^ 0x5a)).toString('utf8'),
};

export const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
export const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['contacts:read', 'contacts:write', 'items:read', 'items:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'ledger:write', 'files:read', 'documents:send']) };
export const context = (actor: Actor, channel: CommandContext['channel'] = 'api', now = '2026-05-20T10:00:00Z'): CommandContext => ({ actor, channel, organizationId: ORG, now: new Date(now) });

export function setup(options: { renderer?: InvoiceRenderer; failRender?: boolean; failMail?: string; inquiryMail?: { sendBudgetMs: number; clock: () => number }; fxSource?: FxRateSource; extraction?: ExtractionJob; /** The setting of the organization, stored before the first command (ADR-0056); absent: not decided. */ extractionSetting?: { readonly url: string; readonly model: string } | 'off' } = {}) {
  const ledger = new InMemoryLedgerRepository();
  const filings = new InMemoryFilingRepository();
  const files = new InMemoryFileStore();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const countries = new CountryRegistry();
  countries.register(austria);
  const entryState = async (entryId: string): Promise<PaymentState | 'gone'> => {
    const entry = await ledger.getEntry(entryId);
    if (entry === undefined) return 'gone';
    if (entry.status === 'draft') return 'draft';
    const all = await ledger.listEntries({ limit: 1000 });
    return all.some((candidate) => candidate.reversesEntryId === entryId && candidate.status === 'posted') ? 'reversed' : 'posted';
  };
  // A file has left MARIE when it was downloaded, exported, sent or fetched by an agent (a view does not count).
  const leftMarie = async (fileId: string) => {
    const hit = accessLog.entries.find((entry) => entry.fileId === fileId && (entry.kind !== 'view' || entry.actorType === 'agent'));
    return hit === undefined ? null : { at: hit.occurredAt, kind: hit.actorType === 'agent' ? 'agent' : hit.kind };
  };
  const stores = createInMemoryInvoicing({ entryState, constraints: austria.invoiceRules.numbering(), leftMarie, archivedIsDocument: (archivedInvoiceId) => isImportedDocument(imports)(archivedInvoiceId) });
  ledger.useInvoiceNotes(stores.invoiceNoteTexts);
  ledger.addReversalGuard(async (entry) => {
    const blocked = await stores.paymentReversalBlocker(entry.id);
    if (blocked !== undefined) throw new LedgerError(blocked.code, blocked.message);
  });
  const banks = new InMemoryBankAccountRepository();
  const receipts = new InMemoryReceiptRepository(ledger);
  // What the in-memory bank store needs to know of the entries, which live in the ledger and the invoice store.
  const bankLinks: BankLinkEnvironment = {
    entryStatus: entryState,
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
        const document = await stores.documents.get(documentId);
        return { kind: 'invoice' as const, id: documentId, number: document?.number ?? null, ...(document?.contactId != null && { contactId: document.contactId }) };
      }
      const receiptId = lines.find((line) => line.receiptId !== undefined)?.receiptId;
      return receiptId === undefined ? null : { kind: 'receipt' as const, id: receiptId };
    },
    entryDocuments: async (entryId) => {
      const documents: LinkDocument[] = [];
      const seen = new Set<string>();
      for (const line of (await ledger.getEntry(entryId))?.lines ?? []) {
        if (line.documentId !== undefined && !seen.has(line.documentId)) {
          seen.add(line.documentId);
          documents.push({ kind: 'invoice', id: line.documentId, number: (await stores.documents.get(line.documentId))?.number ?? null });
        }
        if (line.receiptId !== undefined && !seen.has(line.receiptId)) {
          seen.add(line.receiptId);
          const receipt = await receipts.get(line.receiptId);
          documents.push({ kind: 'receipt', id: line.receiptId, documentNumber: receipt?.documentNumber ?? null, supplierName: receipt?.supplierName ?? null });
        }
      }
      return documents;
    },
    entriesOnAccount: async (ledgerAccountId) => {
      const found = [];
      for (const summary of await ledger.listEntries({ limit: 1000 })) {
        const entry = await ledger.getEntry(summary.id);
        if (entry === undefined) continue;
        const moved = entry.lines.filter((line) => line.accountId === ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
        if (moved === 0) continue;
        found.push({ id: entry.id, sequenceNo: entry.sequenceNo, entryDate: entry.entryDate, description: entry.description, sourceType: entry.sourceType, reversesEntryId: entry.reversesEntryId, moved });
      }
      return found;
    },
    linkableDocuments: async (entryId) => {
      const documents: LinkableDocument[] = [];
      const seen = new Set<string>();
      for (const line of (await ledger.getEntry(entryId))?.lines ?? []) {
        if (line.documentId !== undefined && !seen.has(line.documentId)) {
          seen.add(line.documentId);
          const document = await stores.documents.get(line.documentId);
          const contact = document?.contactId == null ? undefined : await stores.contacts.get(document.contactId);
          documents.push({ kind: 'invoice', id: line.documentId, number: document?.number ?? null, name: contact?.name ?? null });
        }
        if (line.receiptId !== undefined && !seen.has(line.receiptId)) {
          seen.add(line.receiptId);
          const receipt = await receipts.get(line.receiptId);
          documents.push({ kind: 'receipt', id: line.receiptId, documentNumber: receipt?.documentNumber ?? null, supplierName: receipt?.supplierName ?? null, paymentReference: receipt?.paymentHints.reference ?? null, iban: receipt?.paymentHints.iban ?? null });
        }
      }
      return documents;
    },
  };
  const statements = new InMemoryBankStatementRepository(bankLinks);
  const imports = new InMemoryImportRepository();
  const members = new InMemoryMemberStore({ members: [OWNER_MEMBER], auditEvents: () => audit.events(ORG) });
  const inquiries = new InMemoryInquiryStore({ members: () => members.members });
  const fetchKeys = new InMemoryBankFetchKeyRepository();
  const ersteConnect = new InMemoryErsteConnectRepository();
  const extractionSettings = new InMemoryExtractionSettingRepository();
  const extractionTokens = new InMemoryExtractionTokenRepository();
  if (options.extractionSetting === 'off') void extractionSettings.save({ state: 'off', url: null, model: null, trustedNetwork: false });
  else if (options.extractionSetting !== undefined) void extractionSettings.save({ state: 'ollama', url: options.extractionSetting.url, model: options.extractionSetting.model, trustedNetwork: false });
  const connections = new InMemoryBankConnectionRepository();
  const agentUploads = new InMemoryAgentUploadStore();
  const agentDownloads = new InMemoryAgentUploadStore();
  const storeEntries = [
    [AGENT_UPLOAD_STORE, agentUploads],
    [AGENT_DOWNLOAD_STORE, agentDownloads],
    [LEDGER_STORE, ledger],
    [FILING_STORE, filings],
    [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
    [BANK_ACCOUNT_STORE, banks],
    [BANK_STATEMENT_STORE, statements],
    [IMPORT_STORE, imports],
    [RECEIPT_STORE, receipts],
    [FX_RATE_STORE, new InMemoryFxRateRepository()],
    [VAT_CARRY_OVER_STORE, new InMemoryVatCarryOverRepository()],
    [ASSET_STORE, new InMemoryAssetRepository()],
    [VEHICLE_STORE, new InMemoryVehicleRepository()],
    ...(options.fxSource === undefined ? [] : [[FX_RATE_SOURCE, options.fxSource] as const]),
    [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'AT', baseCurrency: 'EUR' })],
    [ORGANIZATION_SETUP_STORE, new InMemoryOrganizationSetupRepository()],
    [BANK_FETCH_KEY_STORE, fetchKeys],
    [BANK_ERSTE_CONNECT_STORE, ersteConnect],
    [BANK_SETTING_STORE, new InMemoryBankSettingRepository()],
    [DOCUMENT_AVAILABLE_HOOK, documentAvailableHook(countries)],
    [EXTRACTION_SETTING_STORE, extractionSettings],
    [EXTRACTION_TOKEN_STORE, extractionTokens],
    [BANK_CONNECTION_STORE, connections],
    [ORGANIZATION_PROFILE_STORE, stores.profiles],
    [CONTACT_STORE, stores.contacts],
    [ITEM_STORE, stores.items],
    [DOCUMENT_LAYOUT_STORE, stores.layouts],
    [FONT_STORE, stores.fonts],
    [DOCUMENT_STORE, stores.documents],
    [MAIL_SETTINGS_STORE, stores.mailSettings],
    [ARCHIVED_INVOICE_STORE, stores.archive],
    [MEMBER_STORE, members],
    [INQUIRY_STORE, inquiries],
    [FILE_STORE, files],
    [FILE_ACCESS_LOG, accessLog],
    [
      FILE_LOCATOR,
      {
        locate: async (fileId: string) => {
          for (const document of await stores.documents.list({ limit: 100 })) {
            for (const revision of await stores.documents.revisions(document.id)) {
              const file = await stores.documents.getFile(document.id, revision.revision);
              if (file?.id === fileId) return { ...file, owner: { kind: 'document' as const, id: document.id } };
            }
          }
          const archived = stores.archive.locate(fileId);
          if (archived !== undefined) return { ...archived.file, owner: { kind: 'archived_invoice' as const, id: archived.archivedInvoiceId } };
          // the file of an uploaded bank statement
          return statements.locateFile(fileId);
        },
      },
    ],
  ] as const;
  // As the database unit of work does: what is to follow the commit (a job) runs when the work has succeeded, and is dropped when it fails.
  const unitOfWork: UnitOfWork = {
    run: async (_context, work) => {
      const hooks = new CommitHookList();
      let result;
      try {
        result = await work({ audit, pending, tx: new StoreRegistryHandle([...storeEntries, [COMMIT_HOOKS, hooks]]), newId: () => crypto.randomUUID(), actAs: () => undefined });
      } catch (error) {
        hooks.rolledBack();
        throw error;
      }
      hooks.committed();
      return result;
    },
  };
  const registry = new CommandRegistry();
  registerLedgerCommands(registry, countries);
  registerTaxProfileCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerVehicleCommands(registry, vehicleCostBand);
  registerBookingCommands(registry, countries);
  registerFxRateCommands(registry);
  registerReceiptCommands(registry, countries, { readStructured: structuredReader, ownIdentity: ownIdentityOf, knownContacts: knownContactsOf, tokenSealer: testTokenSealer, ...(options.extraction !== undefined && { extraction: options.extraction }) });
  registerBankStatementCommands(registry, countries);
  registerBankMatchingCommands(registry, countries);
  registerBankReceiptSuggestCommands(registry, countries);
  registerBankEntrySuggestCommands(registry, countries);
  registerBankStrongProposalCommands(registry, countries);
  registerBankAutoBookCommands(registry, countries);
  registerBankSettingsCommands(registry);
  registerBankTransferCommands(registry, countries);
  registerBankSeriesProposalCommands(registry, countries);
  registerOverviewCommands(registry, countries);
  registerMoneyFlowCommand(registry);
  registerMonitorCommands(registry, countries);
  registerRecapitulativeStatementCommands(registry, countries);
  registerImportCommands(registry, countries, { closeExtras });
  registerVatReturnCommands(registry, countries);
  registerJournalReversePreviewCommands(registry);
  registerJournalDocumentsCommands(registry);
  registerSetupCommands(registry);
  registerAgentUploadCommands(registry, { baseUrl: () => 'https://marie.test' });
  registerAgentDownloadCommands(registry, { baseUrl: () => 'https://marie.test' });
  // Mail: what would have been sent is kept here; the password is "sealed" by a stand-in that is plainly not the password.
  const mailbox: MailMessage[] = [];
  const sender: MailSender = {
    send: async (message) => {
      if (options.failMail !== undefined) throw new Error(options.failMail);
      mailbox.push(message);
      return { messageId: message.messageId };
    },
  };
  registerMemberCommands(registry, { baseUrl: () => 'https://marie.test', mail: { sender } });
  registerInquiryCommands(registry, { baseUrl: () => 'https://marie.test', mail: { sender }, ...options.inquiryMail });
  registerInvoicingCommands(registry, countries, {
    renderer: options.renderer ?? (options.failRender === true ? { render: async () => Promise.reject(new Error('the renderer broke')) } : einvoiceRenderer),
    mail: {
      sender,
      sealer: { seal: (password, organizationId) => Buffer.from(`sealed:${organizationId}:${Buffer.from(password).toString('hex')}`) },
    },
  });
  const executor = new CommandExecutor({ registry, unitOfWork });
  options.extraction?.attach({ executor, files });
  return { agentUploads, agentDownloads, members, inquiries, ledger, filings, banks, fetchKeys, extractionSettings, extractionTokens, connections, imports, statements, receipts, files, accessLog, audit, mailbox, registry, stores, executor };
}
export type Env = ReturnType<typeof setup>;

export const run = async (env: Env, name: string, input: unknown, actor: Actor = user, now?: string) => {
  const result = await env.executor.execute(name, input, context(actor, 'api', now));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
export const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

export const PROFILE = {
  legalName: 'Muster Fotografie e.U.',
  addressLine1: 'Beispielgasse 1',
  postalCode: '5020',
  city: 'Salzburg',
  country: 'AT',
  vatId: 'ATU12345678',
  taxNumber: '91 123/4567',
  email: 'office@muster.example',
  iban: 'AT611904300234573201',
  bic: 'BKAUATWW',
  bankAccountHolder: 'Muster Fotografie e.U.',
  defaultPaymentDays: 14,
};

