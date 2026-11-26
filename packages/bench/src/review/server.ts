/**
 * The local review server. It serves real business documents, so it is
 * deliberately narrow: loopback only, Host/Origin/token checks, files only by
 * document id through the manifest, strict response headers, no request log.
 * It cannot protect against other processes or browser extensions of the same
 * user, which can reach any loopback port (see docs/spikes/0008-bench-review-notes.md).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { loadDataset, mimeTypeOf, SPLITS, type Dataset, type DatasetDocument, type Split } from '../dataset.js';
import type { TruthFile } from '../schema.js';
import { assertOutputIgnored } from '../sevdesk/guard.js';
import { pdfPageCount, renderPdfPage } from '../extractors/ollama-vision/render.js';
import { AmountsInputSchema, buildTruth, consistencyHints, FormInputSchema, storedAmounts, toFormInput, type FieldErrors } from './form.js';
import { renderPage } from './page.js';
import { buildQueue, readFlaggedIds, type QueueKind } from './queue.js';
import { EXCLUDE_REASONS, readAllReviews, writeReview, type Review } from './store.js';
import { summarise } from './summary.js';

export const LOOPBACK_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1_000_000;
const DISCARD_LIMIT_BYTES = 20_000_000;
/** Longer side of a rendered PDF page in pixels: sharp enough to zoom into a till receipt. */
export const DEFAULT_PAGE_LONG_SIDE = 2400;
/** Rendered pages are kept in memory only, with these bounds (never on disk). */
const PAGE_CACHE_ENTRIES = 12;
const PAGE_CACHE_BYTES = 96_000_000;

export interface ReviewServerOptions {
  readonly datasetDirectory: string;
  /** 0 picks a free port (tests). */
  readonly port?: number;
  /** Only loopback is accepted. */
  readonly host?: string;
  readonly reviewer: string;
  readonly queue?: QueueKind;
  readonly split?: Split | 'all';
  readonly perTag?: number;
  readonly seed?: string;
  readonly includeReviewed?: boolean;
  /** Injectable for tests. */
  readonly now?: () => Date;
  /** Longer side in pixels of a PDF page shown in the viewer; default 2400. */
  readonly pageLongSide?: number;
  /** Fixed token for tests; default: random per start. */
  readonly token?: string;
  /**
   * Tells whether git ignores a path. A `private` data set is refused unless this
   * says its folder is ignored; without it, private data sets are always refused.
   */
  readonly isIgnored?: (probePath: string) => boolean;
}

export interface RunningReviewServer {
  readonly server: Server;
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly queueLength: number;
  close(): Promise<void>;
}

export class ReviewServerError extends Error {
  override readonly name = 'ReviewServerError';
}

const SaveBodySchema = z.strictObject({
  status: z.enum(['verified', 'excluded']),
  excludeReason: z.enum(EXCLUDE_REASONS).optional(),
  note: z.string().max(5000).optional(),
  fields: FormInputSchema.optional(),
  amounts: AmountsInputSchema.optional(),
});
const CheckBodySchema = z.strictObject({ fields: FormInputSchema.optional(), amounts: AmountsInputSchema.optional() });

/** The tax rates (basis points) of the page's quick-entry chips: the most frequent in the truth files, always with 0, ascending. */
export function rateChipsOf(truths: readonly { readonly taxBreakdown: readonly { readonly rateBp: number }[] }[], size = 4): number[] {
  const counts = new Map<number, number>();
  for (const truth of truths) for (const line of truth.taxBreakdown) counts.set(line.rateBp, (counts.get(line.rateBp) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([rate]) => rate);
  const top = ranked.filter((rate) => rate !== 0).slice(0, size - 1);
  return [0, ...top].sort((a, b) => a - b);
}

function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function startReviewServer(options: ReviewServerOptions): Promise<RunningReviewServer> {
  const host = options.host ?? LOOPBACK_HOST;
  if (host !== LOOPBACK_HOST) throw new ReviewServerError(`refusing to bind to ${host}: only ${LOOPBACK_HOST} is allowed`);

  const dataset: Dataset = await loadDataset(options.datasetDirectory, { labels: 'original' });
  if (dataset.manifest.privacy === 'private') {
    // Reviews are written into the data set folder: it must be a place git ignores.
    assertOutputIgnored(dataset.directory, options.isIgnored ?? (() => false));
  }
  const root = dataset.directory;
  const documents = new Map<string, DatasetDocument>(dataset.documents.map((d) => [d.entry.id, d]));
  const reviews = await readAllReviews(root);
  const planned = buildQueue(dataset, {
    ...(options.queue === undefined ? {} : { kind: options.queue }),
    ...(options.split === undefined ? {} : { split: options.split }),
    ...(options.perTag === undefined ? {} : { perTag: options.perTag }),
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    flagged: await readFlaggedIds(root),
  });
  const rateChips = rateChipsOf(dataset.documents.map((d) => d.truth));
  const token = options.token ?? randomBytes(24).toString('base64url');
  const now = options.now ?? ((): Date => new Date());
  const reviewer = options.reviewer.trim() === '' ? 'reviewer' : options.reviewer.trim();
  let savingQueue: Promise<unknown> = Promise.resolve();
  let port = 0;

  const pageLongSide = options.pageLongSide ?? DEFAULT_PAGE_LONG_SIDE;
  // In-memory only: rendered pages (small LRU by entries and bytes) and the page count per PDF (null: cannot be opened).
  const pageCache = new Map<string, Buffer>();
  let pageCacheBytes = 0;
  const pageRenders = new Map<string, Promise<Buffer>>();
  const pageCounts = new Map<string, Promise<number | null>>();

  function pagesOf(doc: DatasetDocument): Promise<number | null> {
    if (mimeTypeOf(doc.filePath) !== 'application/pdf') return Promise.resolve(1);
    let count = pageCounts.get(doc.entry.id);
    if (count === undefined) {
      count = readFile(doc.filePath).then((bytes) => pdfPageCount(bytes)).catch(() => null);
      pageCounts.set(doc.entry.id, count);
    }
    return count;
  }

  function renderedPage(doc: DatasetDocument, page: number): Promise<Buffer> {
    const key = `${doc.entry.id}\u0000${page}`;
    const cached = pageCache.get(key);
    if (cached !== undefined) {
      pageCache.delete(key);
      pageCache.set(key, cached); // most recently used last
      return Promise.resolve(cached);
    }
    let running = pageRenders.get(key);
    if (running === undefined) {
      running = readFile(doc.filePath)
        .then((bytes) => renderPdfPage(bytes, page, pageLongSide))
        .then((png) => {
          pageCache.set(key, png);
          pageCacheBytes += png.length;
          for (const [oldest, value] of pageCache) {
            if (pageCache.size <= PAGE_CACHE_ENTRIES && pageCacheBytes <= PAGE_CACHE_BYTES) break;
            if (oldest === key) break;
            pageCache.delete(oldest);
            pageCacheBytes -= value.length;
          }
          return png;
        })
        .finally(() => pageRenders.delete(key));
      pageRenders.set(key, running);
    }
    return running;
  }

  const allowedHosts = (): string[] => [`${LOOPBACK_HOST}:${port}`, `localhost:${port}`];

  function sendHeaders(res: ServerResponse, status: number, contentType: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      ...extra,
    });
  }
  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    sendHeaders(res, status, 'application/json; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
    res.end(JSON.stringify(body));
  }
  function sendText(res: ServerResponse, status: number, message: string): void {
    sendHeaders(res, status, 'text/plain; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
    res.end(message);
  }

  async function readBody(req: IncomingMessage): Promise<string | 'too-large'> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      // Keep reading (and discarding) an oversized body so the client gets its 413; give up on absurd sizes.
      if (size > DISCARD_LIMIT_BYTES) req.destroy();
      else if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
    }
    if (size > MAX_BODY_BYTES) return 'too-large';
    return Buffer.concat(chunks).toString('utf8');
  }

  const queueItems = (): { id: string; tags: readonly string[]; split: Split; status: Review['status'] | null }[] =>
    planned.map((id) => {
      const doc = documents.get(id) as DatasetDocument;
      return { id, tags: doc.entry.tags, split: doc.entry.split, status: reviews.get(id)?.status ?? null };
    });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 1. Method, Host (DNS rebinding), fetch metadata.
    if (req.method !== 'GET' && req.method !== 'POST') return sendText(res, 405, 'method not allowed');
    if (!allowedHosts().includes(req.headers.host ?? '')) return sendText(res, 403, 'forbidden');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return sendText(res, 403, 'forbidden');
    // 2. State-changing requests: Origin and token.
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin === undefined || !allowedHosts().some((h) => origin === `http://${h}`) || origin !== `http://${req.headers.host}`) {
        return sendText(res, 403, 'forbidden');
      }
      const sent = req.headers['x-marie-token'];
      if (typeof sent !== 'string' || !constantTimeEqual(sent, token)) return sendText(res, 403, 'forbidden');
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return sendText(res, 415, 'expected JSON');
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const path = url.pathname;

    if (req.method === 'GET' && path === '/') {
      const nonce = randomBytes(16).toString('base64');
      const csp = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "img-src 'self'",
        "frame-src 'self'",
        "object-src 'self'",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
      sendHeaders(res, 200, 'text/html; charset=utf-8', { 'Content-Security-Policy': csp });
      res.end(renderPage({ nonce, token }));
      return;
    }
    if (req.method === 'GET' && path === '/api/state') {
      return sendJson(res, 200, {
        dataset: { name: dataset.manifest.name, privacy: dataset.manifest.privacy, labelStatus: dataset.manifest.labelStatus },
        reviewer,
        includeReviewed: options.includeReviewed === true,
        queue: queueItems(),
        splits: SPLITS,
        rateChips,
      });
    }
    if (req.method === 'GET' && path === '/api/summary') return sendJson(res, 200, summarise(dataset, reviews));

    const pageMatch = /^\/api\/page\/([^/]+)\/([^/]+)$/.exec(path);
    if (pageMatch !== null) {
      if (req.method !== 'GET') return sendText(res, 405, 'method not allowed');
      let pageId: string;
      try {
        pageId = decodeURIComponent(pageMatch[1] as string);
      } catch {
        return sendText(res, 404, 'not found');
      }
      const pageDoc = documents.get(pageId);
      const pageNumber = /^[1-9]\d{0,3}$/.test(pageMatch[2] as string) ? Number(pageMatch[2]) : 0;
      if (pageDoc === undefined || pageNumber === 0 || mimeTypeOf(pageDoc.filePath) !== 'application/pdf') return sendText(res, 404, 'not found');
      const count = await pagesOf(pageDoc);
      if (count === null) return sendText(res, 422, 'cannot render');
      if (pageNumber > count) return sendText(res, 404, 'not found');
      let png: Buffer;
      try {
        png = await renderedPage(pageDoc, pageNumber);
      } catch {
        return sendText(res, 422, 'cannot render');
      }
      sendHeaders(res, 200, 'image/png', { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Content-Length': String(png.length), 'Content-Disposition': 'inline' });
      res.end(png);
      return;
    }

    const match = /^\/api\/(doc|file|check|review)\/([^/]+)$/.exec(path);
    if (match === null) return sendText(res, 404, 'not found');
    const [, kind, rawId] = match as unknown as [string, string, string];
    let id: string;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      return sendText(res, 404, 'not found');
    }
    // The only way from a client string to a file: a lookup in the manifest.
    const doc = documents.get(id);
    if (doc === undefined) return sendText(res, 404, 'not found');
    const wantsPost = kind === 'check' || kind === 'review';
    if (wantsPost !== (req.method === 'POST')) return sendText(res, 405, 'method not allowed');

    if (kind === 'file') {
      const bytes = await readFile(doc.filePath);
      const mime = mimeTypeOf(doc.filePath);
      sendHeaders(res, 200, mime, {
        'Content-Security-Policy': "frame-ancestors 'self'",
        'Content-Length': String(bytes.length),
        ...(mime === 'application/octet-stream' ? { 'Content-Disposition': 'attachment' } : { 'Content-Disposition': 'inline' }),
      });
      res.end(bytes);
      return;
    }
    const originalTruth: TruthFile = { ...doc.truth, ...(doc.unlabelled.length > 0 ? { unlabelled: [...doc.unlabelled] } : {}) };
    if (kind === 'doc') {
      const review = reviews.get(id);
      return sendJson(res, 200, {
        id,
        tags: doc.entry.tags,
        split: doc.entry.split,
        mime: mimeTypeOf(doc.filePath),
        /** Pages the viewer can show; null: a PDF that cannot be rendered (the page falls back to the browser's PDF viewer). */
        pages: await pagesOf(doc),
        original: toFormInput(originalTruth),
        current: toFormInput(review?.truth ?? originalTruth),
        amounts: { original: storedAmounts(originalTruth), current: storedAmounts(review?.truth ?? originalTruth, review?.derivedFields ?? []) },
        originalUnlabelled: doc.unlabelled,
        review: review === undefined ? null : { status: review.status, excludeReason: review.excludeReason ?? null, reviewer: review.reviewer, reviewedAt: review.reviewedAt, note: review.note ?? '', changedFields: review.changedFields },
      });
    }

    const body = await readBody(req);
    if (body === 'too-large') return sendText(res, 413, 'request too large');
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return sendText(res, 400, 'invalid JSON');
    }

    if (kind === 'check') {
      const parsed = CheckBodySchema.safeParse(json);
      if (!parsed.success) return sendText(res, 400, 'invalid request');
      const built = buildTruth(parsed.data.fields ?? {}, originalTruth, { requireCritical: true }, parsed.data.amounts);
      return sendJson(res, 200, built.ok ? { errors: {}, hints: consistencyHints(built.truth) } : { errors: built.errors satisfies FieldErrors, hints: [] });
    }

    // kind === 'review'
    const parsed = SaveBodySchema.safeParse(json);
    if (!parsed.success) return sendText(res, 400, 'invalid request');
    const { status, excludeReason, note, fields, amounts } = parsed.data;
    if ((status === 'excluded') !== (excludeReason !== undefined)) return sendText(res, 400, 'invalid request');
    let truth = originalTruth;
    let changedFields: Review['changedFields'] = [];
    let derived: string[] = [];
    if (status === 'verified') {
      const built = buildTruth(fields ?? {}, originalTruth, { requireCritical: true }, amounts);
      if (!built.ok) return sendJson(res, 422, { ok: false, errors: built.errors, hints: [] });
      truth = built.truth;
      changedFields = built.changedFields;
      derived = built.derivedFields;
    }
    const trimmedNote = note?.trim();
    const review: Review = {
      documentId: id,
      status,
      ...(excludeReason === undefined ? {} : { excludeReason }),
      reviewer,
      reviewedAt: now().toISOString(),
      truth,
      changedFields,
      ...(derived.length === 0 ? {} : { derivedFields: derived }),
      ...(trimmedNote === undefined || trimmedNote === '' ? {} : { note: trimmedNote }),
    };
    // One write at a time, so the history numbering cannot race.
    const write = savingQueue.then(() => writeReview(root, review));
    savingQueue = write.catch(() => undefined);
    await write;
    reviews.set(id, review);
    return sendJson(res, 200, { ok: true, changedFields, hints: status === 'verified' ? consistencyHints(truth) : [] });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      // Never put values or paths into an error response.
      if (!res.headersSent) sendText(res, 500, 'internal error');
      else res.end();
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port ?? 0, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  port = (server.address() as AddressInfo).port;
  return {
    server,
    url: `http://${LOOPBACK_HOST}:${port}/`,
    port,
    token,
    queueLength: planned.length,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  };
}
