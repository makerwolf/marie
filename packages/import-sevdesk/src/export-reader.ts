/**
 * Reading an export directory as `scripts/sevdesk-export.mjs` writes it: one JSON file per resource (`{total, objects}`)
 * and, under `files/`, `voucher-<voucher id>.<ext>`. This is the only part of the import that touches the file system
 * besides the runner reading file bytes. Nothing here prints or returns record values in a message: failures are
 * reported by resource name only.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { FileError, checkUpload } from '@marie/files';

/** Resource name to the file the export script writes it to. */
export const RESOURCE_FILES = {
  vouchers: 'vouchers.json',
  voucherPositions: 'voucherPositions.json',
  invoices: 'invoices.json',
  invoicePositions: 'invoicePositions.json',
  // the estimates of the old system (sevdesk `Order`, type AN) and their positions; not essential
  orders: 'orders.json',
  orderPositions: 'orderPositions.json',
  checkAccounts: 'checkAccounts.json',
  checkAccountTransactions: 'checkAccountTransactions.json',
  transactionLog: 'undocumented_CheckAccountTransactionLog.json',
  accountingTypes: 'undocumented_AccountingType.json',
  // the contacts of issued invoices and the units of their positions (ADR-0022, section 3); none of them is essential
  contacts: 'contacts.json',
  contactAddresses: 'contactAddresses.json',
  communicationWays: 'communicationWays.json',
  units: 'undocumented_Unity.json',
  // the parts of the old system become items (ADR-0036); not essential
  parts: 'parts.json',
  // the number series of the old system (spike notes 0017, "Number series taken over"); not essential
  sequences: 'undocumented_SevSequence.json',
} as const;
export type ResourceName = keyof typeof RESOURCE_FILES;
export const RESOURCE_NAMES = Object.keys(RESOURCE_FILES) as ResourceName[];

/**
 * Without these the import would silently produce something different from what sevdesk reported (no payments, no
 * positions): a run that applies a plan refuses to start when one is missing. The accounting types only give names.
 */
export const ESSENTIAL_RESOURCES: readonly ResourceName[] = ['vouchers', 'voucherPositions', 'invoices', 'invoicePositions', 'checkAccounts', 'checkAccountTransactions', 'transactionLog'];

/** Lists the export keeps that the import does not take over: the report names those that hold rows. */
export const KEPT_ONLY_RESOURCES = ['VatReport', 'Reminder', 'Letter', 'Discounts', 'Email', 'TextTemplate', 'Project', 'PartUnity', 'OrderLog'] as const;
export type KeptOnlyResource = (typeof KEPT_ONLY_RESOURCES)[number];

/**
 * Lists that an export of an earlier version does not have. They are read when they are there and are never counted as missing, so that such an export
 * imports exactly as before.
 */
export interface ExportExtras {
  /** `undefined`: the export has no list of assets of the old system (or it cannot be read). */
  readonly assets?: { readonly assets: readonly unknown[]; readonly positions: readonly unknown[] };
  /** The kinds of communication ways; `undefined`: the export has no such list. */
  readonly communicationWayKeys?: readonly unknown[];
  /** Rows per list that is kept and not taken over; only the lists with rows. */
  readonly keptOnly: Partial<Record<KeptOnlyResource, number>>;
}

export interface ExportData {
  readonly extras?: ExportExtras;
  readonly rows: Readonly<Record<ResourceName, readonly unknown[]>>;
  /** Resources whose file is not in the directory. */
  readonly missing: readonly ResourceName[];
  /** Resources whose file is there but not of the shape `{objects: [...]}` or `[...]`. */
  readonly unreadable: readonly ResourceName[];
  /** Voucher id to the name of its file under `files/`. */
  readonly voucherFiles: ReadonlyMap<string, string>;
  /** Invoice id to the name of its PDF under `files/` (`invoice-<id>.pdf`). */
  readonly invoiceFiles: ReadonlyMap<string, string>;
  /** Order id to the name of its PDF under `files/` (`order-<id>.pdf`). */
  readonly orderFiles: ReadonlyMap<string, string>;
}

/**
 * Reads a file of the export, but only a regular file that really lies inside the export directory. An unsealed export (no
 * `manifest.json`: a dry run, the draft preview) has nobody who checked its paths, and a symlink inside it could point at any file
 * the server can read. A failure has the same shape as a failed read (`ENOENT` stays `ENOENT`).
 */
async function readInside(exportDir: string, ...parts: string[]): Promise<Buffer> {
  const path = join(exportDir, ...parts);
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw Object.assign(new Error('export_file_is_symlink'), { code: 'EMARIE_OUTSIDE' });
  const root = await realpath(exportDir);
  const real = await realpath(path);
  if (!real.startsWith(root.endsWith(sep) ? root : root + sep)) throw Object.assign(new Error('export_file_outside_directory'), { code: 'EMARIE_OUTSIDE' });
  return readFile(real);
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

/** The objects of a probed list, or `undefined` when the file is not there or is not of the shape. */
async function readOptional(exportDir: string, resource: string, prefix = 'undocumented_'): Promise<unknown[] | undefined> {
  try {
    const parsed: unknown = JSON.parse((await readInside(exportDir, `${prefix}${resource}.json`)).toString('utf8'));
    const objects = Array.isArray(parsed) ? parsed : (parsed as { objects?: unknown } | null)?.objects;
    return Array.isArray(objects) ? objects : undefined;
  } catch {
    return undefined;
  }
}

async function loadExtras(exportDir: string): Promise<ExportExtras> {
  const assets = await readOptional(exportDir, 'Asset');
  const keptOnly: Partial<Record<KeptOnlyResource, number>> = {};
  for (const resource of KEPT_ONLY_RESOURCES) {
    const rows = await readOptional(exportDir, resource);
    if (rows !== undefined && rows.length > 0) keptOnly[resource] = rows.length;
  }
  const communicationWayKeys = await readOptional(exportDir, 'communicationWayKeys', '');
  return { keptOnly, ...(communicationWayKeys !== undefined && { communicationWayKeys }), ...(assets !== undefined && { assets: { assets, positions: (await readOptional(exportDir, 'AssetPos')) ?? [] } }) };
}

export async function loadExport(exportDir: string): Promise<ExportData> {
  const rows = {} as Record<ResourceName, unknown[]>;
  const missing: ResourceName[] = [];
  const unreadable: ResourceName[] = [];
  for (const name of RESOURCE_NAMES) {
    rows[name] = [];
    let text: string;
    try {
      text = (await readInside(exportDir, RESOURCE_FILES[name])).toString('utf8');
    } catch (error) {
      if (isMissing(error)) missing.push(name);
      else unreadable.push(name);
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const objects = Array.isArray(parsed) ? parsed : (parsed as { objects?: unknown } | null)?.objects;
      if (Array.isArray(objects)) rows[name] = objects;
      else unreadable.push(name);
    } catch {
      unreadable.push(name);
    }
  }

  const voucherFiles = new Map<string, string>();
  const invoiceFiles = new Map<string, string>();
  const orderFiles = new Map<string, string>();
  try {
    for (const entry of await readdir(join(exportDir, 'files'))) {
      const match = /^voucher-([^./\\]+)\.[A-Za-z0-9]+$/.exec(entry);
      if (match?.[1] !== undefined && !voucherFiles.has(match[1])) voucherFiles.set(match[1], entry);
      const invoice = /^invoice-([^./\\]+)\.[A-Za-z0-9]+$/.exec(entry);
      if (invoice?.[1] !== undefined && !invoiceFiles.has(invoice[1])) invoiceFiles.set(invoice[1], entry);
      const order = /^order-([^./\\]+)\.[A-Za-z0-9]+$/.exec(entry);
      if (order?.[1] !== undefined && !orderFiles.has(order[1])) orderFiles.set(order[1], entry);
    }
  } catch {
    // no files folder: every voucher is imported without a file and counted so
  }
  return { rows, missing, unreadable, voucherFiles, invoiceFiles, orderFiles, extras: await loadExtras(exportDir) };
}

export type FileCheck =
  | { readonly ok: true; readonly sha256: string; readonly size: number; readonly mimeType: string }
  | { readonly ok: false; readonly reason: 'file_empty' | 'file_type_unsupported' | 'file_too_large' | 'file_unreadable' };

/** Type from the first bytes (never from the name), size, SHA-256. */
export function checkFileBytes(bytes: Uint8Array, maxBytes: number): FileCheck {
  try {
    const mimeType = checkUpload(bytes, { maxBytes });
    return { ok: true, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, mimeType };
  } catch (error) {
    const code = error instanceof FileError ? error.code : undefined;
    return { ok: false, reason: code === 'empty_file' ? 'file_empty' : code === 'file_too_large' ? 'file_too_large' : 'file_type_unsupported' };
  }
}

/**
 * Looks at every voucher file once (`keyPrefix`: the key of the result, for the PDFs of invoices `invoice:`). The result is what the plan needs to decide which vouchers get a file; the bytes
 * are read again when the file is stored.
 */
export async function inspectFiles(exportDir: string, files: ReadonlyMap<string, string>, maxBytes: number, keyPrefix = ''): Promise<Map<string, FileCheck>> {
  const checks = new Map<string, FileCheck>();
  for (const [id, name] of files) {
    const key = `${keyPrefix}${id}`;
    let bytes: Uint8Array;
    try {
      bytes = await readInside(exportDir, 'files', name);
    } catch {
      checks.set(key, { ok: false, reason: 'file_unreadable' });
      continue;
    }
    checks.set(key, checkFileBytes(bytes, maxBytes));
  }
  return checks;
}

export async function readVoucherFile(exportDir: string, fileName: string): Promise<Uint8Array> {
  return readInside(exportDir, 'files', fileName);
}

/** The transaction file of the export, as it is: the bank statement import (format sevdesk) reads it itself. */
export async function readTransactionFile(exportDir: string): Promise<Uint8Array> {
  return readInside(exportDir, RESOURCE_FILES.checkAccountTransactions);
}
