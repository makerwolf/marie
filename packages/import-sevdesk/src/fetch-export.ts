/**
 * The fetch of an export from the old system (ADR-0022, section 6, and ADR-0024, section 3): read-only, `GET` only, against the API of
 * the old system, and the seal (`manifest.json`) written last. One implementation: `scripts/sevdesk-export.mjs` (the command line) and
 * the server (`import_draft.fetch_export`) both call `fetchExport`. It has no global state; everything it needs is in its options.
 *
 * Rules that hold in the code, not in the configuration:
 *  - The host is fixed (`SEVDESK_API_BASE`). Nothing sets it from the environment or from input; a test injects `fetch`.
 *  - Every request is `GET` with `redirect: 'error'`. The token goes into the `Authorization` header and nowhere else: not into a URL,
 *    a message, a log line, an error, the progress, the manifest or a file.
 *  - An error of `fetch` is never passed on (its text may hold the request); it becomes a code (`FetchExportErrorCode`).
 *  - A run that ends early writes no manifest, so an incomplete export never looks sealed. With `removeOnFailure` it also deletes what
 *    it wrote.
 *
 * What it keeps in memory: the objects of the resource being fetched and, until the files are done, the vouchers and the invoices (their
 * ids and ids of documents say which files to fetch). Nothing is cached anywhere else.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { isSafeRelativePath } from './manifest.js';

/** The only host this module talks to. */
export const SEVDESK_API_BASE = 'https://my.sevdesk.de/api/v1';
export const FETCH_MANIFEST_VERSION = 1;
export const FETCH_MANIFEST_NAME = 'manifest.json';
/** The `scriptVersion` of a manifest written by the server. */
export const SERVER_FETCH_VERSION = 'marie-server-1';

const PAGE = 100;
const RATE_LIMIT_ATTEMPTS = 6;
const FIRST_BACKOFF_MS = 30_000;

export type FetchExportErrorCode =
  | 'import_fetch_unauthorized'
  | 'import_fetch_rate_limited'
  | 'import_fetch_network'
  | 'import_fetch_unexpected_response'
  | 'import_fetch_disk'
  | 'import_fetch_cancelled';

const MESSAGES: Record<FetchExportErrorCode, string> = {
  import_fetch_unauthorized: 'The old system did not accept the token.',
  import_fetch_rate_limited: 'The old system kept refusing requests (rate limit).',
  import_fetch_network: 'The old system could not be reached.',
  import_fetch_unexpected_response: 'The old system answered in a way this import does not understand.',
  import_fetch_disk: 'The export could not be written to the import folder.',
  import_fetch_cancelled: 'The fetch was cancelled.',
};

/** A fetch that did not complete. The message is fixed text per code: it never holds the token, a path or a value of the account. */
export class FetchExportError extends Error {
  readonly code: FetchExportErrorCode;
  /** What was gathered before the failure (structure only); for the command line, which writes it next to the partial export. */
  summary: FetchSummary | undefined;
  constructor(code: FetchExportErrorCode) {
    super(MESSAGES[code]);
    this.name = 'FetchExportError';
    this.code = code;
  }
}

export interface FetchProgress {
  /** The name of the resource being fetched (a fixed name such as `vouchers`), `files` while the files are fetched, null at the start and the end. */
  readonly resource: string | null;
  readonly resourcesDone: number;
  readonly resourcesTotal: number;
  readonly filesDone: number;
  /** Known when the resources are done; null before. */
  readonly filesTotal: number | null;
}

export interface ResourceEntry {
  endpoint: string;
  params?: Record<string, unknown>;
  httpStatus: number;
  count?: number;
  totalReportedByCountAll?: number;
  errorResponseKeys?: string[];
  fallbackPerParentUsed?: boolean;
  parentsWithoutPositions?: number;
  parentsWithoutPositionsAfterFallback?: number;
  undocumentedEndpoint?: boolean;
  analysis?: unknown;
}

/** Structure only: counts, statuses, field names. This is what `summary.json` holds. */
export interface FetchSummary {
  generatedAt: string;
  allFiles: boolean;
  resources: Record<string, ResourceEntry>;
  probes: Record<string, unknown>;
  files: Record<string, unknown>;
  notes: string[];
  bookkeepingSystemVersion?: unknown;
  nextCustomerNumberEndpoint?: unknown;
  nextCustomerNumber?: unknown;
  http?: { methodsUsed: string[]; hosts: string[]; requestCount: number; statusCounts: Record<string, number>; rateLimitHeadersSeen?: Record<string, string> };
  failed?: string;
}

export interface ManifestEntryInput {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly fetchedAt: string;
  readonly requestPath: string | null;
}

/** Same ordering the verifier requires: by UTF-16 code units, not by locale. */
const byPath = (a: { readonly path: string }, b: { readonly path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * The manifest of an export. Pure: `files` are copied and sorted by path. `requestPath` is the API path only (no host, no query string),
 * null where no request made the file.
 */
export function buildManifest(input: { readonly files: readonly ManifestEntryInput[]; readonly scriptVersion: string; readonly createdAt: string }) {
  return {
    manifestVersion: FETCH_MANIFEST_VERSION,
    sourceSystem: 'sevdesk' as const,
    scriptVersion: input.scriptVersion,
    createdAt: input.createdAt,
    files: input.files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, fetchedAt: f.fetchedAt, requestPath: f.requestPath })).sort(byPath),
  };
}

/** The bytes of manifest.json for a manifest object. */
export function serializeManifest(manifest: ReturnType<typeof buildManifest>): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export interface FetchExportOptions {
  /** The token of the account. Sent only as the `Authorization` header. */
  readonly token: string;
  /** The directory the files and the manifest are written to; it is created. */
  readonly outDirectory: string;
  /** The network. The module never uses the global one by itself. */
  readonly fetch: typeof fetch;
  readonly clock?: () => Date;
  /** Wait before every request (default 350 ms). */
  readonly delayMs?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FetchProgress) => void;
  /** All files of vouchers and of non-draft invoices, orders and credit notes (default: a few, for research). */
  readonly allFiles?: boolean;
  /** `scriptVersion` of the manifest. */
  readonly scriptVersion?: string;
  /** Delete the output directory when the fetch fails or is cancelled (default false: the command line keeps what it has). */
  readonly removeOnFailure?: boolean;
  /** An essential resource that the old system refuses or that is not JSON fails the fetch (default true). */
  readonly failOnMissingEssential?: boolean;
  /** Free text lines for a person at a terminal; the server passes none. May name endpoints, never values. */
  readonly log?: (line: string) => void;
  /** Structure-only analysis of a resource, stored in its summary entry (the command line adds field statistics). */
  readonly analyze?: (input: { readonly name: string; readonly objects: readonly Record<string, any>[]; readonly objectName: string | null }) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** For tests: a sleep that does not wait. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface FetchExportResult {
  readonly manifest: ReturnType<typeof buildManifest>;
  readonly summary: FetchSummary;
  /** Files in the directory that this run did not write (a reused directory); the import refuses such an export. */
  readonly unlistedFiles: number;
}

const ESSENTIAL = ['vouchers', 'voucherPositions', 'invoices', 'invoicePositions', 'checkAccounts', 'checkAccountTransactions', 'undocumented_CheckAccountTransactionLog'] as const;

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const CORE: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
  ['contacts', '/Contact', { depth: 1, embed: 'category' }, 'Contact'],
  ['contactAddresses', '/ContactAddress', {}, 'ContactAddress'],
  ['communicationWays', '/CommunicationWay', {}, 'CommunicationWay'],
  ['communicationWayKeys', '/CommunicationWayKey', {}, 'CommunicationWayKey'],
  ['accountingContacts', '/AccountingContact', {}, 'AccountingContact'],
  ['contactCustomFields', '/ContactCustomField', {}, 'ContactCustomField'],
  ['contactCustomFieldSettings', '/ContactCustomFieldSetting', {}, 'ContactCustomFieldSetting'],
  ['parts', '/Part', {}, 'Part'],
  ['invoices', '/Invoice', {}, 'Invoice'],
  ['orders', '/Order', {}, 'Order'],
  ['creditNotes', '/CreditNote', {}, 'CreditNote'],
  ['vouchers', '/Voucher', {}, 'Voucher'],
  ['checkAccounts', '/CheckAccount', {}, 'CheckAccount'],
  ['checkAccountTransactions', '/CheckAccountTransaction', {}, 'CheckAccountTransaction'],
  ['privateTransactionRules', '/PrivateTransactionRule', {}, 'PrivateTransactionRule'],
  ['tags', '/Tag', {}, 'Tag'],
  ['tagRelations', '/TagRelation', {}, 'TagRelation'],
];

// positions: try the unfiltered list; fall back to per-parent filter if the API refuses or returns less
const POSITIONS: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ['invoicePositions', '/InvoicePos', 'invoices', 'invoice', 'Invoice'],
  ['orderPositions', '/OrderPos', 'orders', 'order', 'Order'],
  ['creditNotePositions', '/CreditNotePos', 'creditNotes', 'creditNote', 'CreditNote'],
  ['voucherPositions', '/VoucherPos', 'vouchers', 'voucher', 'Voucher'],
];

// UNDOCUMENTED collection GETs (not in the API description): probe once each
const UNDOCUMENTED = ['CostCentre', 'Unity', 'AccountingType', 'AccountDatev', 'SevClient', 'Category', 'TaxSet', 'TaxRule', 'PaymentMethod', 'Document', 'SevSequence', 'CheckAccountTransactionLog', 'Country', 'Currency', 'Asset', 'AssetPos', 'VatReport', 'Reminder', 'Letter', 'Discounts', 'Email', 'TextTemplate', 'Project', 'PartUnity', 'OrderLog'] as const;

/** Resources and probes that count as steps of the progress. */
const RESOURCES_TOTAL = CORE.length + POSITIONS.length + 1 + UNDOCUMENTED.length;

function sniff(buf: Buffer): string {
  const h = buf.subarray(0, 8);
  if (h.subarray(0, 4).toString() === '%PDF') return 'application/pdf';
  if (h[0] === 0x89 && h.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (h[0] === 0xff && h[1] === 0xd8) return 'image/jpeg';
  if (h.subarray(0, 3).toString() === 'GIF') return 'image/gif';
  if (h.subarray(0, 2).toString() === 'PK') return 'application/zip-or-office';
  if (buf.subarray(0, 5).toString() === '<?xml') return 'application/xml';
  return 'unknown';
}
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'application/xml': 'xml', 'application/zip-or-office': 'zip' };

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export interface SevdeskGetOptions {
  /** The token of the account. Sent only as the `Authorization` header. */
  readonly token: string;
  /** The network. The module never uses the global one by itself. */
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  /** Wait before every request (milliseconds). */
  readonly delayMs: number;
  /** Waits `ms` and throws `FetchExportError('import_fetch_cancelled')` when the run was cancelled meanwhile. */
  readonly wait: (ms: number) => Promise<void>;
  /** Tries per request when the old system answers 429 (default 6). With 1 a 429 is `import_fetch_rate_limited` at once. */
  readonly attempts?: number;
  /** Before each request is sent. */
  readonly onRequest?: () => void;
  /** After each answer (any status). */
  readonly onResponse?: (response: Response) => void;
  readonly log?: (line: string) => void;
}

const SAFE_REMOTE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_API_PATH = /^\/[A-Za-z0-9_./-]+$/;

/** Validates a remote sevdesk identifier before using it in an API URL or local file name. */
export function assertSafeRemoteId(value: unknown): string {
  const str = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!SAFE_REMOTE_ID.test(str)) throw new FetchExportError('import_fetch_unexpected_response');
  return str;
}

/**
 * The one way this module talks to the old system, for the export and for a single record alike: `GET` against the fixed host with
 * `redirect: 'error'`; the token only in the `Authorization` header; an error of `fetch` never passed on but made a code. A 429 waits
 * (`Retry-After` or a doubling pause) and tries again, a 5xx is tried twice more; a 401 is `import_fetch_unauthorized`. Returns the status and
 * the body parsed as JSON (undefined when it is not).
 */
export async function sevdeskGet(o: SevdeskGetOptions, path: string, params: Record<string, unknown> = {}): Promise<{ status: number; json: Json }> {
  if (!SAFE_API_PATH.test(path) || path.includes('..') || path.includes('//')) {
    throw new FetchExportError('import_fetch_unexpected_response');
  }
  const base = new URL(SEVDESK_API_BASE);
  const url = new URL(SEVDESK_API_BASE + path);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, String(value));
  if (url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname}/`)) {
    throw new FetchExportError('import_fetch_unexpected_response');
  }
  const attempts = o.attempts ?? RATE_LIMIT_ATTEMPTS;
  let backoff = FIRST_BACKOFF_MS;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await o.wait(o.delayMs);
    o.onRequest?.();
    let res: Response;
    let buf: Buffer;
    try {
      res = await o.fetch(url.toString(), {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: o.token, Accept: 'application/json', 'User-Agent': 'MARIE read-only migration export' },
        ...(o.signal !== undefined && { signal: o.signal }),
      });
      o.onResponse?.(res);
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;
        o.log?.(`  429 on ${path}; backing off ${Math.round(waitMs / 1000)}s (attempt ${attempt + 1})`);
        await o.wait(waitMs);
        backoff *= 2;
        continue;
      }
      if (res.status >= 500 && attempt < 2 && attempt < attempts - 1) {
        await o.wait(3000 * (attempt + 1));
        continue;
      }
      buf = Buffer.from(await res.arrayBuffer());
    } catch (error) {
      // the text of this error may hold the request: it is not passed on
      if (error instanceof FetchExportError) throw error;
      if (o.signal?.aborted === true) throw new FetchExportError('import_fetch_cancelled');
      throw new FetchExportError('import_fetch_network');
    }
    if (res.status === 401) throw new FetchExportError('import_fetch_unauthorized');
    let json: Json;
    try {
      json = JSON.parse(buf.toString('utf8'));
    } catch {
      json = undefined;
    }
    return { status: res.status, json };
  }
  throw new FetchExportError('import_fetch_rate_limited');
}

/** A relative path of a file below the directory: the paths this module writes are fixed patterns, never taken from a response. */
async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(join(dir, entry.name), `${rel}/`)));
    else out.push(rel);
  }
  return out;
}

/**
 * Fetches the export into `outDirectory` and seals it with `manifest.json`. Throws `FetchExportError`; any other error is a bug of this
 * module. Never reads anything from the environment or the file system but the directory it writes.
 */
export async function fetchExport(options: FetchExportOptions): Promise<FetchExportResult> {
  const run = new Run(options);
  try {
    return await run.execute();
  } catch (error) {
    const failure = error instanceof FetchExportError ? error : undefined;
    if (failure !== undefined) failure.summary = run.summary;
    if (options.removeOnFailure === true) await rm(options.outDirectory, { recursive: true, force: true }).catch(() => undefined);
    // an abort that surfaced as another error (a socket closed by the abort) is still a cancellation
    if (failure === undefined && options.signal?.aborted === true) throw new FetchExportError('import_fetch_cancelled');
    throw error;
  }
}

class Run {
  readonly summary: FetchSummary;
  readonly #o: FetchExportOptions;
  readonly #written = new Map<string, ManifestEntryInput>();
  readonly #data: Record<string, Json[]> = {};
  /** Resources of which a part could not be fetched (a position list the old system refused for some parent). */
  readonly #incomplete = new Set<string>();
  readonly #requestLog: number[] = [];
  readonly #rateHeaders: Record<string, string> = {};
  readonly #delay: number;
  readonly #allFiles: boolean;
  #requestCount = 0;
  #resourcesDone = 0;
  #filesDone = 0;
  #filesTotal: number | null = null;
  #current: string | null = null;

  constructor(options: FetchExportOptions) {
    this.#o = options;
    this.#delay = options.delayMs ?? 350;
    this.#allFiles = options.allFiles === true;
    this.summary = { generatedAt: this.#now(), allFiles: this.#allFiles, resources: {}, probes: {}, files: {}, notes: [] };
  }

  #now(): string {
    return (this.#o.clock?.() ?? new Date()).toISOString();
  }

  #log(line: string): void {
    this.#o.log?.(line);
  }

  #progress(): void {
    this.#o.onProgress?.({ resource: this.#current, resourcesDone: this.#resourcesDone, resourcesTotal: RESOURCES_TOTAL, filesDone: this.#filesDone, filesTotal: this.#filesTotal });
  }

  #checkCancelled(): void {
    if (this.#o.signal?.aborted === true) throw new FetchExportError('import_fetch_cancelled');
  }

  async #sleep(ms: number): Promise<void> {
    await (this.#o.sleep ?? defaultSleep)(ms, this.#o.signal);
    this.#checkCancelled();
  }

  /** The only network primitive of the run: `sevdeskGet` with what the run keeps (the count, the rate-limit headers, the status counts). */
  #get(path: string, params: Record<string, unknown> = {}): Promise<{ status: number; json: Json }> {
    return sevdeskGet(
      {
        token: this.#o.token,
        fetch: this.#o.fetch,
        delayMs: this.#delay,
        wait: (ms) => this.#sleep(ms),
        onRequest: () => void (this.#requestCount += 1),
        onResponse: (res) => {
          for (const [key, value] of res.headers) if (/ratelimit|retry-after|^x-rate/i.test(key)) this.#rateHeaders[key] = value;
          this.#requestLog.push(res.status);
        },
        log: (line) => this.#log(line),
        ...(this.#o.signal !== undefined && { signal: this.#o.signal }),
      },
      path,
      params,
    );
  }

  /** Writes bytes under the output directory and records them (the hash of exactly the bytes written). */
  async #write(relPath: string, bytes: Buffer | string, requestPath: string | null): Promise<void> {
    if (!isSafeRelativePath(relPath)) throw new FetchExportError('import_fetch_unexpected_response');
    const root = resolve(this.#o.outDirectory);
    const target = resolve(root, relPath);
    if (!target.startsWith(root + sep)) throw new FetchExportError('import_fetch_unexpected_response');
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    try {
      await writeFile(target, buf);
    } catch {
      throw new FetchExportError('import_fetch_disk');
    }
    this.#written.set(relPath, { path: relPath, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), fetchedAt: this.#now(), requestPath });
  }

  /** API path of a request: the path of the base plus `path`; no host, no query string. */
  #apiPath(path: string): string {
    return new URL(SEVDESK_API_BASE).pathname + path;
  }

  #save(name: string, data: unknown, requestPath: string | null): Promise<void> {
    return this.#write(name, JSON.stringify(data), requestPath === null ? null : this.#apiPath(requestPath));
  }

  /** Page through a list endpoint. */
  async #fetchAll(path: string, params: Record<string, unknown> = {}): Promise<{ status: number; objects: Json[]; total: number | null; errorKeys?: string[] }> {
    const objects: Json[] = [];
    let total: number | null = null;
    let offset = 0;
    const seenFirst = new Set<unknown>();
    for (let page = 0; page < 2000; page += 1) {
      const r = await this.#get(path, { ...params, limit: PAGE, offset, countAll: 'true' });
      if (r.status !== 200) return { status: r.status, objects, total, errorKeys: r.json && typeof r.json === 'object' ? Object.keys(r.json) : [] };
      // a 200 that is not JSON would be written as an empty resource: that is not what the old system said
      if (r.json === undefined || r.json === null || typeof r.json !== 'object') throw new FetchExportError('import_fetch_unexpected_response');
      const j = r.json;
      if (page === 0 && j.total !== undefined) total = Number(j.total);
      const arr: Json[] = Array.isArray(j.objects) ? j.objects : j.objects ? [j.objects] : [];
      if (arr.length > 0 && arr[0]?.id !== undefined) {
        if (seenFirst.has(arr[0].id)) break; // endpoint ignored offset
        seenFirst.add(arr[0].id);
      }
      objects.push(...arr);
      if (arr.length < PAGE) break;
      offset += PAGE;
    }
    return { status: 200, objects, total };
  }

  async #resource(name: string, path: string, params: Record<string, unknown>, objectName: string | null): Promise<{ status: number; objects: Json[]; total: number | null }> {
    this.#current = name;
    this.#progress();
    const r = await this.#fetchAll(path, params);
    const entry: ResourceEntry = { endpoint: path, httpStatus: r.status };
    if (Object.keys(params).length > 0) entry.params = params;
    if (r.status === 200) {
      entry.count = r.objects.length;
      if (r.total !== null) entry.totalReportedByCountAll = r.total;
      await this.#save(`${name}.json`, { total: r.total, objects: r.objects }, path);
      this.#data[name] = r.objects;
      const analysis = this.#o.analyze?.({ name, objects: r.objects, objectName });
      if (analysis !== undefined) entry.analysis = analysis;
    } else {
      entry.errorResponseKeys = r.errorKeys ?? [];
    }
    this.summary.resources[name] = entry;
    this.#log(`${name.padEnd(26)} GET ${path}  http=${r.status}  count=${entry.count ?? '-'}${r.total !== null ? ` total=${r.total}` : ''}`);
    this.#resourcesDone += 1;
    this.#progress();
    return r;
  }

  async execute(): Promise<FetchExportResult> {
    const o = this.#o;
    this.#checkCancelled();
    try {
      await mkdir(join(o.outDirectory, 'files'), { recursive: true });
      await rm(join(o.outDirectory, FETCH_MANIFEST_NAME), { force: true }); // a manifest of an earlier run must not seal this one
    } catch {
      throw new FetchExportError('import_fetch_disk');
    }
    this.#log(`sevdesk read-only export; all-files=${this.#allFiles}`);
    this.#progress();

    const version = await this.#get('/Tools/bookkeepingSystemVersion');
    this.summary.bookkeepingSystemVersion = version.status === 200 ? (version.json?.objects?.version ?? null) : `http ${version.status}`;
    this.#log(`bookkeepingSystemVersion ${version.status} ${String(this.summary.bookkeepingSystemVersion)}`);

    for (const [name, path, params, objectName] of CORE) await this.#resource(name, path, params, objectName);

    for (const [name, path, parentName, parentKey, parentObj] of POSITIONS) {
      const r = await this.#resource(name, path, {}, null);
      const parents = this.#data[parentName] ?? [];
      const havingParents = new Set((this.#data[name] ?? []).map((p) => String(p[parentKey]?.id)));
      const missing = parents.filter((p) => !havingParents.has(String(p.id)));
      const entry = this.summary.resources[name] as ResourceEntry;
      if (parents.length > 0 && (r.status !== 200 || missing.length > 0)) {
        this.#log(`  ${name}: unfiltered list covers ${parents.length - missing.length}/${parents.length} parents; fetching rest per parent`);
        const extra: Json[] = r.status === 200 ? [...(this.#data[name] ?? [])] : [];
        for (const p of missing) {
          const rr = await this.#fetchAll(path, { [`${parentKey}[id]`]: p.id, [`${parentKey}[objectName]`]: parentObj });
          if (rr.status === 200) extra.push(...rr.objects);
          else this.#incomplete.add(name);
        }
        await this.#save(`${name}.json`, { total: extra.length, objects: extra }, path);
        this.#data[name] = extra;
        entry.count = extra.length;
        entry.fallbackPerParentUsed = true;
        entry.parentsWithoutPositionsAfterFallback = parents.filter((p) => !extra.some((x) => String(x[parentKey]?.id) === String(p.id))).length;
        const analysis = this.#o.analyze?.({ name, objects: extra, objectName: null });
        if (analysis !== undefined) entry.analysis = analysis;
      } else if (parents.length > 0) {
        entry.parentsWithoutPositions = missing.length;
      }
    }

    // booking accounts / tax rules via the documented ReceiptGuidance
    await this.#resource('receiptGuidanceAllAccounts', '/ReceiptGuidance/forAllAccounts', {}, null);

    // documented single GET
    const next = await this.#get('/Contact/Factory/getNextCustomerNumber');
    this.summary.nextCustomerNumberEndpoint = { httpStatus: next.status, responseKeys: next.json && typeof next.json === 'object' ? Object.keys(next.json) : [] };
    if (next.status === 200) await this.#save('nextCustomerNumber.json', next.json, '/Contact/Factory/getNextCustomerNumber');

    for (const endpoint of UNDOCUMENTED) {
      this.#current = `undocumented_${endpoint}`;
      this.#progress();
      const r = await this.#get(`/${endpoint}`, { limit: 1, countAll: 'true' });
      const probe: Record<string, unknown> = { httpStatus: r.status };
      this.summary.probes[endpoint] = probe;
      if (r.status === 200) {
        const full = await this.#resource(`undocumented_${endpoint}`, `/${endpoint}`, {}, endpoint);
        probe['count'] = full.objects.length;
        (this.summary.resources[`undocumented_${endpoint}`] as ResourceEntry).undocumentedEndpoint = true;
      } else {
        this.#log(`probe /${endpoint}: http=${r.status}`);
        this.#resourcesDone += 1;
        this.#progress();
      }
    }

    if (o.failOnMissingEssential !== false) {
      for (const name of ESSENTIAL) if (this.#data[name] === undefined || this.#incomplete.has(name)) throw new FetchExportError('import_fetch_unexpected_response');
    }

    // probe: how is a document marked paid? Only the structure of the answer is kept.
    const paidInvoice = (this.#data['invoices'] ?? []).find((i) => String(i.status) === '1000');
    if (paidInvoice !== undefined) {
      const paidId = assertSafeRemoteId(paidInvoice.id);
      const r = await this.#get(`/Invoice/${paidId}/getIsPartiallyPaid`);
      this.summary.probes['invoiceGetIsPartiallyPaid'] = { httpStatus: r.status, responseKeys: r.json && typeof r.json === 'object' ? Object.keys(r.json) : [], objectsType: kindOf(r.json?.objects) };
    }
    const voucherProbe = await this.#get('/Voucher', { limit: 1, embed: 'document' });
    const firstVoucher = voucherProbe.json?.objects?.[0];
    this.summary.probes['voucherEmbedDocument'] = {
      httpStatus: voucherProbe.status,
      documentKeys: firstVoucher?.document && typeof firstVoucher.document === 'object' ? Object.keys(firstVoucher.document).sort() : null,
    };

    await this.#exportFiles();

    this.#current = null;
    this.summary.http = {
      methodsUsed: ['GET'],
      hosts: [new URL(SEVDESK_API_BASE).host],
      requestCount: this.#requestCount,
      statusCounts: this.#requestLog.reduce<Record<string, number>>((counts, status) => ({ ...counts, [status]: (counts[status] ?? 0) + 1 }), {}),
      rateLimitHeadersSeen: this.#rateHeaders,
    };
    await this.#write('summary.json', JSON.stringify(this.summary, null, 2), null);
    const manifest = buildManifest({ files: [...this.#written.values()], scriptVersion: o.scriptVersion ?? SERVER_FETCH_VERSION, createdAt: this.#now() });
    try {
      await writeFile(join(o.outDirectory, FETCH_MANIFEST_NAME), serializeManifest(manifest));
    } catch {
      throw new FetchExportError('import_fetch_disk');
    }
    let unlistedFiles = 0;
    try {
      unlistedFiles = (await listFiles(o.outDirectory)).filter((f) => f !== FETCH_MANIFEST_NAME && !f.endsWith('.DS_Store') && !this.#written.has(f)).length;
    } catch {
      throw new FetchExportError('import_fetch_disk');
    }
    this.#progress();
    return { manifest, summary: this.summary, unlistedFiles };
  }

  /** Voucher files: voucher.document.id -> UNDOCUMENTED GET /Document/{id}/download (JSON with base64 content). */
  async #voucherFiles(list: Json[]): Promise<Record<string, unknown>> {
    const st = { vouchersWithDocument: list.length, requested: list.length, ok: 0, failedStatuses: {} as Record<string, number>, emptyContent: 0, totalBytes: 0, minBytes: null as number | null, maxBytes: 0, sniffedTypes: {} as Record<string, number>, declaredMimeTypes: {} as Record<string, number>, responseShape: 'json{filename,mimetype,base64Encoded,content}' };
    for (const v of list) {
      const voucherId = assertSafeRemoteId(v.id);
      const documentId = assertSafeRemoteId(v.document.id);
      const docPath = `/Document/${documentId}/download`;
      const r = await this.#get(docPath);
      const o = r.json?.objects;
      if (r.status === 200 && o?.content) {
        const buf = Buffer.from(o.content, o.base64Encoded === false ? 'utf8' : 'base64');
        const type = sniff(buf);
        await this.#write(`files/voucher-${voucherId}.${EXT[type] ?? 'bin'}`, buf, this.#apiPath(docPath));
        st.ok += 1;
        st.totalBytes += buf.length;
        st.maxBytes = Math.max(st.maxBytes, buf.length);
        st.minBytes = st.minBytes === null ? buf.length : Math.min(st.minBytes, buf.length);
        st.sniffedTypes[type] = (st.sniffedTypes[type] ?? 0) + 1;
        const declared = String(o.mimetype ?? 'null');
        st.declaredMimeTypes[declared] = (st.declaredMimeTypes[declared] ?? 0) + 1;
      } else if (r.status === 200) {
        st.emptyContent += 1;
      } else {
        st.failedStatuses[r.status] = (st.failedStatuses[r.status] ?? 0) + 1;
      }
      this.#filesDone += 1;
      this.#progress();
    }
    return st;
  }

  async #exportFiles(): Promise<void> {
    this.#log('\n--- files ---');
    const f = this.summary.files;
    const vouchers = this.#data['vouchers'] ?? [];
    const withDoc = vouchers.filter((v) => v.document?.id).sort((a, b) => String(b.create).localeCompare(String(a.create)));
    const voucherPick = this.#allFiles ? withDoc : withDoc.slice(0, 5);

    // PDFs of invoices / orders / credit notes (non-draft only; preventSendBy so nothing is marked as sent)
    const pdfKinds: ReadonlyArray<readonly [string, string, string, number]> = [
      ['invoice', 'invoices', '/Invoice', 3],
      ['order', 'orders', '/Order', 0],
      ['creditNote', 'creditNotes', '/CreditNote', 0],
    ];
    const pdfPicks = pdfKinds
      .filter(([, , , sample]) => this.#allFiles || sample !== 0)
      .map(([label, res, path, sample]) => {
        const list = [...(this.#data[res] ?? [])].filter((x) => Number(x.status) >= 200).sort((a, b) => String(b.create).localeCompare(String(a.create)));
        return { label, path, list, pick: this.#allFiles ? list : list.slice(0, sample) };
      });
    this.#filesTotal = voucherPick.length + pdfPicks.reduce((sum, p) => sum + p.pick.length, 0);
    this.#current = 'files';
    this.#progress();

    f['vouchers'] = { totalVouchers: vouchers.length, vouchersWithDocumentRef: withDoc.length, ...(await this.#voucherFiles(voucherPick)) };
    this.#log(`voucher files ${JSON.stringify(f['vouchers'])}`);

    for (const { label, path, list, pick } of pdfPicks) {
      const st = { eligibleNonDraft: list.length, requested: pick.length, ok: 0, failedStatuses: {} as Record<string, number>, totalBytes: 0, mimeTypes: {} as Record<string, number>, pdfMagicOk: 0 };
      for (const d of pick) {
        const docId = assertSafeRemoteId(d.id);
        const pdfPath = `${path}/${docId}/getPdf`;
        const r = await this.#get(pdfPath, { preventSendBy: 'true' });
        const o = r.json?.objects;
        if (r.status === 200 && o?.content) {
          const buf = Buffer.from(o.content, o.base64encoded === false ? 'utf8' : 'base64');
          await this.#write(`files/${label}-${docId}.pdf`, buf, this.#apiPath(pdfPath));
          st.ok += 1;
          st.totalBytes += buf.length;
          const mime = String(o.mimetype ?? o.mimeType ?? 'unknown');
          st.mimeTypes[mime] = (st.mimeTypes[mime] ?? 0) + 1;
          if (buf.subarray(0, 4).toString() === '%PDF') st.pdfMagicOk += 1;
        } else {
          st.failedStatuses[r.status] = (st.failedStatuses[r.status] ?? 0) + 1;
        }
        this.#filesDone += 1;
        this.#progress();
      }
      f[`${label}Pdfs`] = st;
      this.#log(`${label} pdfs ${JSON.stringify(st)}`);
    }
  }
}

function kindOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
