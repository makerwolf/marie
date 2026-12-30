import { registerBankAutoBookCommands, registerBankTransferCommands, registerBankSettingsCommands, registerBankConnectionCommands, registerBankFetchCommands, registerBankFetchKeyCommands, registerErsteConnectCommands, registerBankImportCommands, registerBankMatchingCommands, registerBankReceiptSuggestCommands, registerBankEntrySuggestCommands, registerBankStrongProposalCommands, registerBankSeriesProposalCommands, registerBankStatementCommands, type BankConnectionCommandOptions } from '@marie/bank';
import { CommandRegistry, CountryRegistry, registerAgentCommands } from '@marie/core';
import { austria, vehicleCostBand } from '@marie/country-at';
import { drawInvoice, readEInvoice, renderIssuedInvoice, renderTablePdf } from '@marie/einvoice';
import { ORGANIZATION_PROFILE_STORE, registerInvoicingCommands, type InvoiceRenderer, type MailCommandOptions } from '@marie/invoicing';
import { registerAnnualReportCommands, registerAssetCommands, type RegisterPdfRenderer, registerBankAccountCommands, registerBookingCommands, registerFxRateCommands, registerImportCommands, registerLedgerCommands, registerOpeningCommands, registerTaxProfileCommands, registerVatReturnCommands, registerVehicleCommands } from '@marie/ledger';
import { isolatedPdf, readPdfAttachmentsIsolated } from './pdf-isolation.js';
import { knownContactsOf, ownIdentityOf } from './receipt-identity.js';
import { registerAgentDownloadCommands } from './agent-downloads.js';
import { registerAgentUploadCommands } from './agent-uploads.js';
import { registerImportDraftCommands, type CompanyFetchOptions } from './import-draft-commands.js';
import type { ImportDraftService } from './import-draft-service.js';
import type { ImportFetchJob } from './import-fetch-job.js';
import type { ImportRunJob } from './import-run-job.js';
import { registerCalculatorCommands } from './calculator/commands.js';
import type { CalculatorJob } from './calculator/job.js';
import { registerBookingFileCommands } from './booking-file/commands.js';
import { registerHandoverCommands } from './handover/commands.js';
import { registerJournalDocumentsCommands } from './journal-documents.js';
import { registerJournalReversePreviewCommands } from './journal-reverse-preview.js';
import { registerInquiryCommands } from './inquiries.js';
import { closeExtras } from './year-close-items.js';
import { registerMemberCommands } from './members.js';
import { registerMonitorCommands } from './monitors.js';
import { registerRecapitulativeStatementCommands } from './recapitulative-statement.js';
import { registerOverviewCommands } from './overview.js';
import { registerMoneyFlowCommand } from './money-flow.js';
import { registerSetupCommands } from './setup.js';
import { registerReceiptCommands, type ReceiptCommandOptions } from '@marie/receipts';

/** The number of pages of a PDF, counted in the isolated PDF process (ADR-0066); undefined for another type or a file that cannot be opened. */
const pdfPageCount: NonNullable<ReceiptCommandOptions['pageCount']> = async (bytes, mimeType) => {
  if (mimeType !== 'application/pdf') return undefined;
  try {
    return (await isolatedPdf.render(bytes, { maxPages: 1, maxLongSide: 100, pages: [] })).totalPages;
  } catch {
    return undefined;
  }
};

/** The real renderer: the printed layout of @marie/einvoice with the EN 16931 data embedded when the document has it. */
export const einvoiceRenderer: InvoiceRenderer = { render: (input) => renderIssuedInvoice(input), draw: (input) => Promise.resolve(drawInvoice(input)) };

/** The real renderer of the asset register: the table layout of @marie/einvoice. */
export const registerPdfRenderer: RegisterPdfRenderer = { render: (document) => renderTablePdf({ ...document, producer: 'MARIE' }) };

/**
 * The real reader of structured e-invoices for `receipt.capture` (ADR-0029): CII, UBL and ebInterface, as XML or attached to a PDF.
 * A PDF is opened in a child process with a memory limit (docs/spikes/0039); when that fails the file counts as "no e-invoice".
 */
export const structuredReader: NonNullable<ReceiptCommandOptions['readStructured']> = async (bytes, mimeType) => {
  const result = await readEInvoice(bytes, mimeType, { readPdfAttachments: readPdfAttachmentsIsolated });
  return result.found ? result.invoice : undefined;
};

/** The VAT id of the organization's profile, to compare with the buyer of a received e-invoice. */
const ownVatId: NonNullable<ReceiptCommandOptions['ownVatId']> = async (context) => (await context.tx.get(ORGANIZATION_PROFILE_STORE).current())?.vatId ?? null;

export interface CommandRegistryOptions extends ReceiptCommandOptions {
  /** Replaces the renderer (a test makes it fail to see that nothing is issued). */
  readonly renderer?: InvoiceRenderer;
  /** The mail transport and the sealer of the mail password; without it sending fails clearly (tools that only read, imports). */
  readonly mail?: MailCommandOptions;
  /** The address the app is reached at, for the link of an invitation (the port is known late, so it is read per call). */
  readonly publicBaseUrl?: () => string;
  /** The automatic bank fetch (ADR-0032): the provider factory for the key of an organization, the sealers and the gate; without it, or without the key of the organization, the commands of `bank_connection` are refused with `bank_fetch_off` (except `list` and `end`). */
  readonly bankConnection?: BankConnectionCommandOptions;
  /** The plan service of the import draft (needs the import folder, MARIE_IMPORT_DIR); without it the commands of the import draft are refused, except the one that reads the draft. */
  readonly importDraft?: ImportDraftService;
  /** The job that runs the import from the draft (the server process owns it); without it `import_draft.start_run` is refused. */
  readonly importRun?: ImportRunJob;
  /** The job that fetches an export from the old system with a token; without it `import_draft.fetch_export` is refused. */
  readonly importFetch?: ImportFetchJob;
  /** The job that asks a model for the calculator (ADR-0079); without it calculations are filled in by hand. */
  readonly calculator?: CalculatorJob;
  /** For tests only: the network of the fetch of the company data (the host is fixed in the fetch module). It needs no import folder. */
  readonly companyFetch?: CompanyFetchOptions;
}

/**
 * The country modules and the command registry of this installation: every
 * ledger command, every receipt command and every invoicing command, with the
 * country modules they resolve through the registry. This is the one place
 * that knows both the country module and the ledger.
 */
export function createCommandRegistry(options: CommandRegistryOptions = {}): { readonly countries: CountryRegistry; readonly registry: CommandRegistry } {
  const countries = new CountryRegistry();
  countries.register(austria);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry, countries);
  registerAnnualReportCommands(registry, countries, { pdf: registerPdfRenderer });
  registerTaxProfileCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerOpeningCommands(registry, countries);
  registerVehicleCommands(registry, vehicleCostBand);
  registerAssetCommands(registry, countries, { registerPdf: registerPdfRenderer });
  registerBankStatementCommands(registry, countries, options);
  registerBankMatchingCommands(registry, countries);
  registerBankReceiptSuggestCommands(registry, countries);
  registerBankEntrySuggestCommands(registry, countries);
  registerBankStrongProposalCommands(registry, countries);
  registerBankAutoBookCommands(registry, countries);
  registerBankSettingsCommands(registry);
  registerBankTransferCommands(registry, countries);
  registerBankSeriesProposalCommands(registry, countries);
  registerBankImportCommands(registry);
  registerBankConnectionCommands(registry, options.bankConnection);
  registerBankFetchCommands(registry, countries, options.bankConnection);
  registerBankFetchKeyCommands(registry, options.bankConnection);
  registerErsteConnectCommands(registry, options.bankConnection);
  registerBookingCommands(registry, countries);
  registerFxRateCommands(registry);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries, { readStructured: structuredReader, ownVatId: ownVatId, ownIdentity: ownIdentityOf, knownContacts: knownContactsOf, pageCount: pdfPageCount, ...options });
  registerInvoicingCommands(registry, countries, { renderer: options.renderer ?? einvoiceRenderer, ...(options.maxFileBytes !== undefined && { maxFileBytes: options.maxFileBytes }), ...(options.mail !== undefined && { mail: options.mail }) });
  registerCalculatorCommands(registry, options.calculator, options);
  registerImportCommands(registry, countries, { closeExtras });
  registerImportDraftCommands(registry, options.importDraft, options.importRun, options.importFetch, options.companyFetch);
  registerOverviewCommands(registry, countries);
  registerMoneyFlowCommand(registry);
  registerMonitorCommands(registry, countries);
  registerRecapitulativeStatementCommands(registry, countries);
  registerJournalReversePreviewCommands(registry);
  registerJournalDocumentsCommands(registry);
  registerSetupCommands(registry);
  registerAgentCommands(registry);
  registerAgentUploadCommands(registry, { ...(options.publicBaseUrl !== undefined && { baseUrl: options.publicBaseUrl }) });
  registerAgentDownloadCommands(registry, { ...(options.publicBaseUrl !== undefined && { baseUrl: options.publicBaseUrl }) });
  registerInquiryCommands(registry, { ...(options.publicBaseUrl !== undefined && { baseUrl: options.publicBaseUrl }), ...(options.mail !== undefined && { mail: options.mail }) });
  registerHandoverCommands(registry, countries, { version: process.env['MARIE_VERSION'] });
  registerBookingFileCommands(registry, countries);
  registerMemberCommands(registry, { ...(options.publicBaseUrl !== undefined && { baseUrl: options.publicBaseUrl }), ...(options.mail !== undefined && { mail: options.mail }) });
  const problems = registry.problems();
  if (problems.length > 0) throw new Error(`The command registry is inconsistent:\n${problems.join('\n')}`);
  return { countries, registry };
}
