import { DEFAULT_MAX_FILE_BYTES } from '@marie/files';
import { applyBankMapping, buildBankMappingTemplate, checkAccountsUsedBy, parseBankMapping, summarizeCheckAccounts, type BankMappingFile } from './bank-mapping.js';
import { inspectFiles, loadExport } from './export-reader.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';

export * from './allocate.js';
export * from './bank-mapping.js';
export * from './decimal.js';
export * from './export-reader.js';
export * from './manifest.js';
export * from './plan.js';
export * from './reasons.js';
export * from './report.js';
export * from './runner.js';
export * from './totals.js';

export interface PlanFromDirectoryOptions extends PlanOptions {
  /** Largest file a receipt takes, in bytes. Default as for captured receipts. */
  readonly maxFileBytes?: number;
  /**
   * The content of a bank mapping file, parsed (ADR-0022, section 5). Checked against the export and the plan; a bad one
   * throws `BankMappingError`. Without it the plan has no bank accounts and the old bank transactions are not imported.
   */
  readonly bankMapping?: unknown;
}

/** Reads the export directory, looks at its files and builds the plan. Writes nothing, touches no database. */
export async function planFromDirectory(exportDir: string, options: PlanFromDirectoryOptions): Promise<ImportPlan> {
  const data = await loadExport(exportDir);
  const checks = await inspectFiles(exportDir, data.voucherFiles, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  const plan = buildPlan(data, checks, options);
  if (options.bankMapping === undefined) return plan;
  const mapping = parseBankMapping(options.bankMapping, summarizeCheckAccounts(data, options.cutover), {
    until: options.cutover,
    closedThroughYear: options.closedThroughYear,
    usedByPayments: checkAccountsUsedBy(plan),
  });
  return applyBankMapping(plan, mapping);
}

/** The template of a bank mapping for an export directory: every check account, nothing decided. */
export async function bankMappingTemplateFromDirectory(exportDir: string, until: string): Promise<BankMappingFile> {
  return buildBankMappingTemplate(await loadExport(exportDir), until);
}
