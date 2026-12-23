import { DEFAULT_MAX_FILE_BYTES } from '@marie/files';
import { applyAccountMapping, accountCombinations, parseAccountMapping, type OpenYearCountry } from './account-mapping.js';
import { applyInvoiceMapping, invoiceCombinations, parseInvoiceMapping } from './invoice-mapping.js';
import { applyBankMapping, buildBankMappingTemplate, checkAccountsUsedBy, parseBankMapping, summarizeCheckAccounts, type BankMappingFile } from './bank-mapping.js';
import { inspectFiles, loadExport } from './export-reader.js';
import { buildPlan, PlanOptionsError, type ImportPlan, type PlanOptions } from './plan.js';

export * from './runner-archive.js';
export * from './asset-details.js';
export * from './runner-assets.js';
export * from './archive-plan.js';
export * from './account-mapping.js';
export * from './account-mapping-fill.js';
export * from './account-proposals.js';
export * from './allocate.js';
export * from './bank-mapping.js';
export * from './company.js';
export * from './company-fetch.js';
export * from './contacts.js';
export * from './items.js';
export * from './decimal.js';
export * from './decisions.js';
export * from './exceptions.js';
export * from './estimates.js';
export * from './export-reader.js';
export * from './fetch-export.js';
export * from './invoice-mapping.js';
export * from './manifest.js';
export { accountMappingContext, accountMappingPositions, invoiceMappingContext, noContext, CONTEXT_TOP, CONTEXT_TEXT_LENGTH, POSITIONS_LIMIT, type CombinationContext, type CombinationPosition, type CombinationPositions, type FrequentText } from './mapping-context.js';
export * from './number-series.js';
export * from './open-invoices.js';
export * from './plan.js';
export * from './runner-contact-persons.js';
export * from './runner-titles.js';
export * from './titles.js';
export * from './provenance.js';
export * from './receipt-series.js';
export * from './reasons.js';
export * from './report.js';
export * from './runner.js';
export * from './settlements.js';
export * from './standard-accounts.js';
export { STANDARD_ACCOUNTS_AT } from './standard-accounts-at.data.js';
export * from './tax-profile-coverage.js';
export { applyOpenReceipts } from './runner-open.js';
export { applyOpenInvoices } from './runner-invoices.js';
export { applySettlements } from './runner-settlements.js';
export * from './totals.js';
export * from './vat-payment.js';
export { applyTaxOfficePayments } from './runner-tax-office.js';

export interface PlanFromDirectoryOptions extends PlanOptions {
  /** Largest file a receipt takes, in bytes. Default as for captured receipts. */
  readonly maxFileBytes?: number;
  /**
   * The content of a bank mapping file, parsed (ADR-0022, section 5). Checked against the export and the plan; a bad one
   * throws `BankMappingError`. Without it the plan has no bank accounts and the old bank transactions are not imported.
   */
  readonly bankMapping?: unknown;
  /**
   * The content of an account mapping file, parsed (ADR-0022, section 3). Checked against the combinations the expense vouchers
   * of open years use and against `openYearCountry`; a bad one throws `AccountMappingError`. Needs `openYearCountry`.
   * Without it open years are counted, as before.
   */
  readonly accountMapping?: unknown;
  /**
   * The content of an invoice mapping file, parsed (ADR-0022, section 3): category and tax code per combination of tax type and rate of the
   * issued invoices of open years. A bad one throws `InvoiceMappingError`. Needs `openYearCountry`. Without it issued invoices of open years
   * are counted, as before. The plan is made; nothing is applied.
   */
  readonly invoiceMapping?: unknown;
  /** What the plan for open years needs from the country (a port: this package knows no country). */
  readonly openYearCountry?: OpenYearCountry;
}

/** Reads the export directory, looks at its files and builds the plan. Writes nothing, touches no database. */
export async function planFromDirectory(exportDir: string, options: PlanFromDirectoryOptions): Promise<ImportPlan> {
  const data = await loadExport(exportDir);
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const checks = await inspectFiles(exportDir, data.voucherFiles, maxBytes);
  for (const [key, check] of await inspectFiles(exportDir, data.invoiceFiles, maxBytes, 'invoice:')) checks.set(key, check);
  for (const [key, check] of await inspectFiles(exportDir, data.orderFiles, maxBytes, 'order:')) checks.set(key, check);
  let plan = buildPlan(data, checks, options);
  if (options.bankMapping !== undefined) {
    const mapping = parseBankMapping(options.bankMapping, summarizeCheckAccounts(data, options.cutover), {
      until: options.cutover,
      closedThroughYear: options.closedThroughYear,
      usedByPayments: checkAccountsUsedBy(plan),
    });
    plan = applyBankMapping(plan, mapping);
  }
  if (options.accountMapping !== undefined) {
    if (options.openYearCountry === undefined) throw new PlanOptionsError('An account mapping needs a country for the plan of open years.');
    const mapping = parseAccountMapping(options.accountMapping, accountCombinations(plan, options.openYearCountry), options.openYearCountry, { until: options.cutover, closedThroughYear: options.closedThroughYear });
    plan = applyAccountMapping(plan, mapping, options.openYearCountry);
  }
  if (options.invoiceMapping !== undefined) {
    if (options.openYearCountry === undefined) throw new PlanOptionsError('An invoice mapping needs a country for the plan of open years.');
    const mapping = parseInvoiceMapping(options.invoiceMapping, invoiceCombinations(plan, options.openYearCountry), options.openYearCountry, { until: options.cutover, closedThroughYear: options.closedThroughYear });
    plan = applyInvoiceMapping(plan, mapping, options.openYearCountry);
  }
  return plan;
}

/** The template of a bank mapping for an export directory: every check account, nothing decided. */
export async function bankMappingTemplateFromDirectory(exportDir: string, until: string): Promise<BankMappingFile> {
  return buildBankMappingTemplate(await loadExport(exportDir), until);
}
