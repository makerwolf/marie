/**
 * Exports the booked receipts of a running MARIE into a private bench data set (ADR-0063, stage B). It acts like a signed-in browser session
 * and uses read commands only (`receipt.list`, `receipt.get`) and the file download. Truth is the receipt as booked: what the receipt does
 * not hold is unlabelled, never "absent". Nothing here returns or prints a value of a receipt: the summary holds counts only.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pdfPageCount } from '@marie/extraction';
import { networkOf } from '../extractors/openai-vision.js';
import { ManifestSchema, type ManifestEntry, type ManifestInput } from '../dataset.js';
import { FIELD_NAMES, TruthFileSchema, type FieldName, type TaxLine, type TruthFile } from '../schema.js';
import { assertOutputIgnored, insideDirectory } from '../sevdesk/guard.js';
import { defaultTextLayerLength, MIN_TEXT_CHARACTERS } from '../sevdesk/import.js';

export const COOKIE_VARIABLE = 'MARIE_EXPORT_COOKIE';
export const SESSION_COOKIE_SECURE = '__Host-marie_session';
export const SESSION_COOKIE_PLAIN = 'marie_session';

export class ExportError extends Error {
  override readonly name = 'ExportError';
}

export const SKIP_REASONS = ['no_file', 'several_pages', 'pages_of_a_file', 'file_type_unsupported', 'no_supplier_name', 'no_issue_date', 'no_currency', 'no_gross', 'file_unavailable', 'receipt_unavailable'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** The parts of `receipt.get` this export reads. Everything else the server sends is ignored. */
interface ReceiptFile { readonly id: string; readonly mimeType: string; readonly role?: string; readonly pageFrom?: number | null; readonly pageTo?: number | null }
interface ReceiptLine { readonly net: number; readonly tax: number; readonly rateBpSnapshot: number | null; readonly paymentDifference?: boolean }
interface ReceiptData {
  readonly id: string;
  readonly status: string;
  readonly kind: string;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly currency: string | null;
  readonly netTotal: number | null;
  readonly taxTotal: number | null;
  readonly grossTotal: number | null;
  readonly files: readonly ReceiptFile[];
  readonly lines: readonly ReceiptLine[];
  readonly extraction: { readonly method: string; readonly outcome?: string } | null;
}

export interface ExportOptions {
  readonly server: string;
  readonly outDir: string;
  /** The value of the session cookie (or `name=value`); from the environment, never written anywhere. */
  readonly cookie: string;
  readonly from?: string;
  readonly to?: string;
  readonly limit?: number;
  readonly direction?: 'expense' | 'income' | 'all';
  readonly allowHosts?: readonly string[];
  readonly replace?: boolean;
  readonly isIgnored: (probePath: string) => boolean;
  /** `YYYY-MM-DD`, the version of the manifest; injectable for tests. */
  readonly today?: string;
  /** Number of pages of a PDF; null when unreadable. Injectable for tests. */
  readonly pageCount?: (bytes: Uint8Array) => Promise<number | null>;
  /** Number of non-blank characters of the text layer; null when unreadable. Injectable for tests. */
  readonly textLayerLength?: (bytes: Uint8Array) => Promise<number | null>;
  readonly fetch?: typeof fetch;
}

export interface ExportSummary {
  readonly exported: number;
  readonly skipped: Readonly<Record<string, number>>;
  readonly tags: Readonly<Record<string, number>>;
}

/** https for any host; http only for a loopback or private address. Returns the origin. */
export function serverOrigin(server: string): URL {
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    throw new ExportError('--server is not a valid URL');
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && networkOf(url.origin) !== 'public') return url;
  throw new ExportError('--server must be https, or http for a loopback or private address only');
}

/** The `Cookie` header value: the session cookie by the name the server uses on that transport. The value is never part of a message. */
export function cookieHeader(raw: string, url: URL): string {
  const trimmed = raw.trim();
  const equals = trimmed.indexOf('=');
  const named = equals > 0 && [SESSION_COOKIE_SECURE, SESSION_COOKIE_PLAIN].includes(trimmed.slice(0, equals));
  const name = named ? trimmed.slice(0, equals) : url.protocol === 'https:' ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN;
  const value = named ? trimmed.slice(equals + 1) : trimmed;
  if (value === '' || !/^[A-Za-z0-9._~+/=-]+$/.test(value)) throw new ExportError(`${COOKIE_VARIABLE} is empty or is not the value of a session cookie`);
  return `${name}=${value}`;
}

const MIME_EXTENSION: Readonly<Record<string, string>> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };

export interface MappedReceipt {
  readonly truth: TruthFile;
  /** Tags that follow from the receipt itself (the file decides `digital_pdf`, `scan`, `photo`, `multi_page`). */
  readonly tags: readonly string[];
}

/** The breakdown per rate from the lines; null when a line has no rate or the lines do not add up to the gross. */
export function breakdownOf(lines: readonly ReceiptLine[], gross: number): TaxLine[] | null {
  // a payment difference is not part of the document
  lines = lines.filter((line) => line.paymentDifference !== true);
  if (lines.length === 0) return null;
  const byRate = new Map<number, { base: number; tax: number }>();
  for (const line of lines) {
    if (line.rateBpSnapshot === null || !Number.isInteger(line.net) || !Number.isInteger(line.tax)) return null;
    const entry = byRate.get(line.rateBpSnapshot) ?? { base: 0, tax: 0 };
    entry.base += line.net;
    entry.tax += line.tax;
    byRate.set(line.rateBpSnapshot, entry);
  }
  const result = [...byRate].sort(([a], [b]) => b - a).map(([rateBp, v]) => ({ rateBp, base: v.base, tax: v.tax }));
  return result.reduce((sum, l) => sum + l.base + l.tax, 0) === gross ? result : null;
}

const KIND_OF: Readonly<Record<string, 'invoice' | 'till_receipt' | 'credit_note'>> = { invoice: 'invoice', till_receipt: 'till_receipt', credit_note: 'credit_note' };

/** The truth of a booked receipt, or the reason it cannot be one. */
export function truthOf(receipt: ReceiptData): { truth: TruthFile; tags: string[] } | { skip: SkipReason } {
  const supplierName = receipt.supplierName?.trim() ?? '';
  if (supplierName === '') return { skip: 'no_supplier_name' };
  if (receipt.issueDate === null) return { skip: 'no_issue_date' };
  if (receipt.currency === null) return { skip: 'no_currency' };
  if (receipt.grossTotal === null) return { skip: 'no_gross' };
  const unlabelled = new Set<FieldName>(['supplierAddress', 'serviceDate', 'dueDate', 'lines']);
  const nonEmpty = (v: string | null | undefined): string | null => (v === null || v === undefined || v.trim() === '' ? null : v.trim());
  const vat = nonEmpty(receipt.supplierVatId);
  const number = nonEmpty(receipt.documentNumber);
  if (vat === null) unlabelled.add('supplierVatId');
  if (number === null) unlabelled.add('documentNumber');
  // the payment hints are what a person typed or the reading proposed, not a checked label: IBAN and reference stay unlabelled
  unlabelled.add('iban');
  unlabelled.add('paymentReference');
  const breakdown = breakdownOf(receipt.lines, receipt.grossTotal);
  if (breakdown === null) unlabelled.add('taxBreakdown');
  const net = receipt.netTotal ?? (breakdown === null ? null : breakdown.reduce((s, l) => s + l.base, 0));
  const tax = receipt.taxTotal ?? (breakdown === null ? null : breakdown.reduce((s, l) => s + l.tax, 0));
  if (net === null) unlabelled.add('net');
  if (tax === null) unlabelled.add('tax');
  const kind = KIND_OF[receipt.kind];
  if (kind === undefined) unlabelled.add('documentKind');
  const truth = TruthFileSchema.parse({
    supplierName,
    supplierVatId: vat,
    supplierAddress: null,
    documentNumber: number,
    issueDate: receipt.issueDate,
    serviceDate: null,
    dueDate: null,
    currency: receipt.currency,
    net,
    tax,
    gross: receipt.grossTotal,
    taxBreakdown: breakdown ?? [],
    iban: null,
    paymentReference: null,
    documentKind: kind ?? 'other',
    lines: null,
    unlabelled: FIELD_NAMES.filter((n) => unlabelled.has(n)),
  });
  const tags: string[] = [];
  if (breakdown !== null && breakdown.length > 1) tags.push('two_rates');
  if (kind === 'credit_note') tags.push('credit_note');
  if (kind === 'till_receipt') tags.push('till_receipt');
  if (receipt.extraction?.method === 'model') tags.push('read_by_model');
  return { truth, tags };
}

class Session {
  readonly #base: URL;
  readonly #cookie: string;
  readonly #fetch: typeof fetch;
  constructor(base: URL, cookie: string, fetchImpl: typeof fetch) {
    this.#base = base;
    this.#cookie = cookie;
    this.#fetch = fetchImpl;
  }

  async #request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    // what the web client sends (`packages/web/src/api/client.ts`) and the server checks (`checkCrossSite`): the session cookie, `X-Marie-Request: 1` and the origin on a POST
    const headers: Record<string, string> = { Cookie: this.#cookie, Accept: method === 'GET' && path.startsWith('/api/files/') ? '*/*' : 'application/json' };
    if (method === 'POST') {
      headers['X-Marie-Request'] = '1';
      headers['Origin'] = this.#base.origin;
      headers['Content-Type'] = 'application/json';
    }
    let response: Response;
    try {
      response = await this.#fetch(new URL(path, this.#base), { method, headers, redirect: 'error', cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch {
      throw new ExportError(`${method} ${path.split('?')[0]}: the server could not be reached`);
    }
    return response;
  }

  /** The message names the status only: never the body, never the cookie. */
  #failed(path: string, response: Response): ExportError {
    const what = response.status === 401 ? ' (the session cookie is not accepted: sign in again and copy a fresh one)' : response.status === 403 ? ' (forbidden)' : '';
    return new ExportError(`${path.split('?')[0]} answered ${response.status}${what}`);
  }

  async command<T>(name: 'receipt.list' | 'receipt.get', input: unknown): Promise<T> {
    const response = await this.#request('POST', `/api/commands/${name}`, input);
    if (!response.ok) throw this.#failed(`/api/commands/${name}`, response);
    return (await response.json()) as T;
  }

  async baseCurrency(): Promise<string> {
    const response = await this.#request('GET', '/api/auth/session');
    if (!response.ok) throw this.#failed('/api/auth/session', response);
    const body = (await response.json()) as { organization?: { baseCurrency?: unknown } };
    const currency = body.organization?.baseCurrency;
    if (typeof currency !== 'string') throw new ExportError('the session does not name the base currency of the organization');
    return currency;
  }

  /** The bytes of a file; null when the server does not give it. */
  async file(id: string): Promise<Uint8Array | null> {
    const path = `/api/files/${encodeURIComponent(id)}?download=1`;
    const response = await this.#request('GET', path);
    if (response.status === 401) throw this.#failed(path, response);
    if (!response.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An id of the server goes into a file name and a URL: what is not one ends the export before anything is written. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
function assertSafeId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new ExportError('the server sent an id that is not one: nothing is written');
}

export async function runExport(options: ExportOptions): Promise<ExportSummary> {
  const base = serverOrigin(options.server);
  const cookie = cookieHeader(options.cookie, base);
  for (const [name, value] of [['--from', options.from], ['--to', options.to]] as const) {
    if (value !== undefined && !DATE.test(value)) throw new ExportError(`${name} must be a date YYYY-MM-DD`);
  }
  if (options.limit !== undefined && !(Number.isInteger(options.limit) && options.limit >= 1)) throw new ExportError('--limit must be a positive whole number');
  const outDir = resolve(options.outDir);
  assertOutputIgnored(outDir, options.isIgnored);
  let hasManifest = true;
  try {
    await readFile(join(outDir, 'manifest.json'));
  } catch {
    hasManifest = false;
  }
  if (hasManifest && options.replace !== true) throw new ExportError('the output directory already holds a manifest: use --replace to write it again');

  const session = new Session(base, cookie, options.fetch ?? fetch);
  const baseCurrency = await session.baseCurrency();
  const pageCount = options.pageCount ?? (async (bytes: Uint8Array) => pdfPageCount(bytes).catch(() => null));
  const textLength = options.textLayerLength ?? defaultTextLayerLength;
  const direction = options.direction ?? 'expense';

  const skipped: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  const skip = (reason: SkipReason): void => void (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const entries: ManifestEntry[] = [];
  const pending: { id: string; ext: string; bytes: Uint8Array; truth: TruthFile }[] = [];

  let afterId: string | undefined;
  collect: for (;;) {
    const page = await session.command<{ receipts: { id: string }[]; nextAfterId: string | null }>('receipt.list', {
      status: 'booked',
      limit: 100,
      order: 'oldest',
      dateField: 'issue',
      ...(direction === 'all' ? {} : { direction }),
      ...(options.from === undefined ? {} : { from: options.from }),
      ...(options.to === undefined ? {} : { to: options.to }),
      ...(afterId === undefined ? {} : { afterId }),
    });
    for (const row of page.receipts) {
      if (options.limit !== undefined && entries.length >= options.limit) break collect;
      let receipt: ReceiptData;
      try {
        receipt = await session.command<ReceiptData>('receipt.get', { id: row.id });
      } catch (error) {
        if (error instanceof ExportError && /answered 40[13]/.test(error.message)) throw error;
        skip('receipt_unavailable');
        continue;
      }
      if (receipt.status !== 'booked') { skip('receipt_unavailable'); continue; }
      // A case of the bench is one file: a receipt of several pages (ADR-0065) is left out; an attachment beside one page does not matter.
      const pages = receipt.files.filter((f) => f.role === undefined || f.role === 'page');
      if (receipt.files.length === 0) { skip('no_file'); continue; }
      if (pages.length > 1) { skip('several_pages'); continue; }
      // A receipt that holds some pages of a PDF (ADR-0066) is not a case of its own: its document is a part of a file.
      if (pages.some((f) => f.pageFrom != null)) { skip('pages_of_a_file'); continue; }
      const file = pages.find((f) => MIME_EXTENSION[f.mimeType] !== undefined);
      if (file === undefined) { skip('file_type_unsupported'); continue; }
      assertSafeId(receipt.id);
      assertSafeId(file.id);
      const mapped = truthOf(receipt);
      if ('skip' in mapped) { skip(mapped.skip); continue; }
      const bytes = await session.file(file.id);
      if (bytes === null) { skip('file_unavailable'); continue; }
      const tags: string[] = [];
      if (file.mimeType === 'application/pdf') {
        const length = await textLength(bytes);
        tags.push(length !== null && length >= MIN_TEXT_CHARACTERS ? 'digital_pdf' : 'scan');
        const pages = await pageCount(bytes);
        if (pages !== null && pages > 1) tags.push('multi_page');
      } else tags.push('photo');
      if (mapped.truth.currency !== baseCurrency) tags.push('foreign_currency');
      tags.push(...mapped.tags);
      const ext = MIME_EXTENSION[file.mimeType] as string;
      pending.push({ id: receipt.id, ext, bytes, truth: mapped.truth });
      entries.push({ id: receipt.id, file: `documents/${receipt.id}.${ext}`, truth: `truth/${receipt.id}.json`, tags: [...new Set(tags)].sort(), split: 'heldout' });
      for (const tag of new Set(tags)) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    }
    if (page.nextAfterId === null || page.receipts.length === 0) break;
    afterId = page.nextAfterId;
  }

  // The manifest and every path are checked before anything is removed or written.
  let manifest: ManifestInput | undefined;
  if (entries.length > 0) {
    manifest = {
      name: 'marie-export',
      version: options.today ?? new Date().toISOString().slice(0, 10),
      privacy: 'private',
      labelStatus: 'verified',
      ...(options.allowHosts === undefined || options.allowHosts.length === 0 ? {} : { allowedHosts: [...new Set(options.allowHosts)] }),
      documents: entries,
    };
    if (!ManifestSchema.safeParse(manifest).success) throw new ExportError('the manifest of this export is not valid (an --allow-host that is no host name, or an id the server sent twice): nothing is written');
  }
  const targets = pending.map((item) => {
    const document = join(outDir, 'documents', `${item.id}.${item.ext}`);
    const truth = join(outDir, 'truth', `${item.id}.json`);
    if (!insideDirectory(outDir, document) || !insideDirectory(outDir, truth)) throw new ExportError('a file would be written outside the output directory: nothing is written');
    return { ...item, document, truthPath: truth };
  });

  // nothing is written before everything was read: a failed session leaves no half-made set
  if (options.replace === true) {
    await rm(join(outDir, 'documents'), { recursive: true, force: true });
    await rm(join(outDir, 'truth'), { recursive: true, force: true });
    await rm(join(outDir, 'manifest.json'), { force: true });
  }
  await mkdir(join(outDir, 'documents'), { recursive: true });
  await mkdir(join(outDir, 'truth'), { recursive: true });
  for (const item of targets) {
    await writeFile(item.document, item.bytes);
    await writeFile(item.truthPath, JSON.stringify(item.truth, null, 2) + '\n');
  }
  if (manifest !== undefined) await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { exported: entries.length, skipped, tags: tagCounts };
}

/** Counts only: no names, numbers, amounts or file names. */
export function formatSummary(summary: ExportSummary): string {
  const lines = [`exported: ${summary.exported}`];
  const part = (title: string, counts: Readonly<Record<string, number>>): void => {
    const keys = Object.keys(counts).sort();
    lines.push(`${title}:${keys.length === 0 ? ' none' : ''}`);
    for (const key of keys) lines.push(`  ${key}: ${counts[key]}`);
  };
  part('skipped', summary.skipped);
  part('tags', summary.tags);
  return lines.join('\n') + '\n';
}
