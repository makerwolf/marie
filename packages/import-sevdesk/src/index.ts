import { DEFAULT_MAX_FILE_BYTES } from '@marie/files';
import { inspectFiles, loadExport } from './export-reader.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';

export * from './allocate.js';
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
}

/** Reads the export directory, looks at its files and builds the plan. Writes nothing, touches no database. */
export async function planFromDirectory(exportDir: string, options: PlanFromDirectoryOptions): Promise<ImportPlan> {
  const data = await loadExport(exportDir);
  const checks = await inspectFiles(exportDir, data.voucherFiles, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  return buildPlan(data, checks, options);
}
