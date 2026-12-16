/**
 * The job that reads a document with a local model (ADR-0030 section 3, ADR-0056), owned by the server process. One document at a time, in the order
 * they were asked for; the queue is in memory, so after a restart a waiting receipt is simply still in the inbox and can be read by hand
 * (`receipt.extract`, `receipt.extract_inbox`). The job reads the bytes from the file store, runs the extractor and stores the result through
 * `receipt.store_extraction` as the person who asked, channel `job`, with the scopes of receipts only.
 *
 * Which Ollama and which model read is the setting of the organization (ADR-0056): a request carries the address and the model of that setting at the
 * time it was asked for. The job builds one extractor per address and model and keeps the few it built (a map, never one per request). When the
 * setting of an organization changes, `drop` removes the requests of it that still wait; the one being read finishes.
 *
 * What it keeps in memory: which receipts wait or work (a set of ids). What it writes to the log: counts and codes, never a value of the
 * document and never the text of an error of the provider (it can quote the document). A failed run is stored with a code.
 */
import type { CommandExecutor } from '@marie/core';
import type { FileStore } from '@marie/files';
import { lineSubjectsOf, type ExtractionPort, type ExtractionRequest, type ModelFailureCode, type ProbeFailure, type ProbeResult } from '@marie/receipts';
import type { Prediction } from '@marie/extraction';
import { ExternalCallError, ExternalCallGate, externalCalls } from './external-calls.js';
import { isolatedOcr, isolatedPdf } from './pdf-isolation.js';

/** What the job needs of an extractor (`@marie/extraction` `OllamaVisionExtractor` fits it). */
export interface JobExtractor {
  /** The version string of prompt, schema and post-processing; stored with every run. */
  readonly version: string;
  extract(file: { readonly bytes: Uint8Array; readonly mimeType: string }): Promise<Prediction>;
  /** The second step (ADR-0057 section 3): one candidate id or null per subject. Absent: no assigning (a test extractor). */
  assign?(subjects: readonly (string | null)[], candidates: readonly { readonly id: string; readonly name: string; readonly examples?: string | null }[], hint?: string | null): Promise<(string | null)[]>;
  /** The version of the assigning step; stored with the pipeline version of a run that went through it. */
  readonly assignVersion?: string;
  describe?(): Readonly<Record<string, unknown>>;
}

export interface ExtractionJobOptions {
  /** Server log; only counts and codes are written to it. */
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
  /**
   * Builds the extractor for an address and a model. Default: `@marie/extraction` (loaded at first use: a PDF library and a native canvas) with the
   * private network mode and the isolated PDF reader. Tests hand in their own.
   */
  readonly extractorFor?: (url: string, model: string) => JobExtractor | Promise<JobExtractor>;
  /** The folder with the model files of the text recognition for scans and photos (ADR-0059). Absent, or without the files: there is none. */
  readonly ocrDirectory?: string | undefined;
  /** The gate of calls to other servers that run inside a transaction (the probe is one). Default: the gate of the process. */
  readonly gate?: ExternalCallGate;
  /** How long a probe may take at most, milliseconds. Default 5000. */
  readonly probeTimeoutMs?: number;
  /** Extractors kept at most (one per address and model); the oldest goes first. Default 8. */
  readonly maxExtractors?: number;
}

const SCOPES: ReadonlySet<string> = new Set(['receipts:read', 'receipts:write']);

const key = (organizationId: string, receiptId: string): string => `${organizationId}/${receiptId}`;

/** The code for what went wrong. The message is never stored or logged: an error of the provider can quote the document. */
export function classifyFailure(error: unknown): ModelFailureCode {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'OllamaTimeout') return 'timeout';
  if (name === 'OllamaRefusal') return 'provider_refused';
  if (name === 'ZodError') return 'invalid_output';
  if (name === 'OllamaError') {
    if (message.startsWith('model output')) return 'invalid_output';
    if (message.startsWith('Ollama request failed')) return 'provider_unreachable';
    return 'provider_error';
  }
  return 'extraction_error';
}

/** The code for a failed probe. Never the text of the error. */
export function classifyProbeFailure(error: unknown): ProbeFailure {
  if (error instanceof ExternalCallError) return error.code === 'busy' ? 'busy' : 'timeout';
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'OllamaRefusal') return 'address_not_allowed';
  if (name === 'OllamaTimeout') return 'timeout';
  if (name === 'OllamaError' && message.startsWith('Ollama request failed')) return 'unreachable';
  return 'provider_error';
}

/** True when the address of Ollama is this machine: a loopback literal or `localhost`. */
export const onThisMachine = (origin: string): boolean => {
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '[::1]' || host === '127.0.0.1';
  } catch {
    return false;
  }
};

/** The pipeline version stored with a run that failed before an extractor existed (no file, or an address the extractor refused). */
const UNREAD_PIPELINE = 'unread';

/** Loads the extractor package (a PDF library and a native canvas) at the first document, not at start. */
async function defaultExtractorFor(url: string, model: string, ocrDirectory: string | undefined): Promise<JobExtractor> {
  const { createOllamaVision, OCR_VERSION } = await import('@marie/extraction');
  return createOllamaVision({ model, baseUrl: url, network: 'private', pdf: isolatedPdf, ...(ocrDirectory !== undefined && { ocr: isolatedOcr(ocrDirectory, OCR_VERSION) }) });
}

/** Models a probe looks at, at most (each costs one call). */
const PROBE_MODEL_LIMIT = 40;

export class ExtractionJob implements ExtractionPort {
  readonly #options: ExtractionJobOptions;
  readonly #busy = new Set<string>();
  readonly #queue: ExtractionRequest[] = [];
  #working = false;
  #stopped = false;
  #drainPromise: Promise<void> | undefined;
  #executor: CommandExecutor | undefined;
  #files: FileStore | undefined;
  #ocrPresent: Promise<boolean> | undefined;
  /** The extractors built so far, by address and model; the same object serves every request for that pair. */
  readonly #extractors = new Map<string, Promise<JobExtractor>>();

  constructor(options: ExtractionJobOptions = {}) {
    this.#options = options;
  }

  /** The executor and the file store exist only after the registry that holds the commands of this job; they are handed over here. */
  attach(parts: { readonly executor: CommandExecutor; readonly files: FileStore }): void {
    this.#executor = parts.executor;
    this.#files = parts.files;
  }

  /** Stops accepting/starting new work and waits up to `timeoutMs` for an active extraction to finish cleanly. */
  async stop(timeoutMs = 10_000): Promise<void> {
    this.#stopped = true;
    const queued = this.#queue.splice(0);
    for (const item of queued) this.release(item.organizationId, item.receiptId);
    const draining = this.#drainPromise;
    if (draining === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      draining,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  #log(line: string): void {
    this.#options.log?.(line);
  }

  /** The extractor for an address and a model: built at first use, then reused; at most `maxExtractors` are kept. */
  #extractorFor(url: string, model: string): Promise<JobExtractor> {
    const id = `${url}\n${model}`;
    const known = this.#extractors.get(id);
    if (known !== undefined) return known;
    const build = this.#options.extractorFor ?? (async (to: string, tag: string) => defaultExtractorFor(to, tag, (await this.textRecognition()) ? this.#options.ocrDirectory : undefined));
    const created = Promise.resolve().then(() => build(url, model));
    // A configuration the extractor refuses is not kept: the next request tries again (the setting may have been corrected).
    created.catch(() => {
      if (this.#extractors.get(id) === created) this.#extractors.delete(id);
    });
    const limit = this.#options.maxExtractors ?? 8;
    while (this.#extractors.size >= limit) {
      const oldest = this.#extractors.keys().next().value;
      if (oldest === undefined) break;
      this.#extractors.delete(oldest);
    }
    this.#extractors.set(id, created);
    return created;
  }

  /** Whether scans and photos are read by the text recognition: its model files are there. Looked at once per process, so that every run of it says the same. */
  textRecognition(): Promise<boolean> {
    const folder = this.#options.ocrDirectory;
    return (this.#ocrPresent ??= folder === undefined ? Promise.resolve(false) : import('@marie/extraction').then(({ ocrModelsPresent }) => ocrModelsPresent(folder)));
  }

  /** The number of extractors kept (tests). */
  get extractorCount(): number {
    return this.#extractors.size;
  }

  /**
   * Asks the Ollama at `url` for its models that are local and can read images. It runs inside the transaction of a command, so it takes a slot of the
   * gate for calls to other servers (`busy` when none is free) and gives up after `probeTimeoutMs`. Never throws: a failure is a code.
   */
  async probe(url: string): Promise<ProbeResult> {
    const machine = onThisMachine(url);
    const timeoutMs = this.#options.probeTimeoutMs ?? 5000;
    try {
      const { OllamaClient, hasRemoteMarker } = await import('@marie/extraction');
      const client = new OllamaClient(url, 'private');
      const names = await (this.#options.gate ?? externalCalls).run(timeoutMs, async () => {
        await client.version(timeoutMs);
        const entries = (await client.tags(timeoutMs)).filter((entry) => !hasRemoteMarker(entry) && !/cloud/i.test(`${entry.name ?? ''} ${entry.model ?? ''}`));
        const shown = await Promise.all(
          entries.slice(0, PROBE_MODEL_LIMIT).map(async (entry) => {
            const name = entry.name ?? entry.model;
            if (name === undefined) return undefined;
            const detail = await client.show(name, timeoutMs).catch(() => null);
            return detail !== null && !hasRemoteMarker(detail) && (detail.capabilities ?? []).includes('vision') ? name : undefined;
          }),
        );
        return shown.filter((name): name is string => name !== undefined);
      });
      if (names.length === 0) return { status: 'failed', reason: 'no_vision_model', onThisMachine: machine };
      return { status: 'ok', onThisMachine: machine, models: names.map((name) => ({ name })) };
    } catch (error) {
      return { status: 'failed', reason: classifyProbeFailure(error), onThisMachine: machine };
    }
  }

  /** The setting of the organization changed: the requests of it that still wait go, their receipts stay in the inbox. The one being read finishes. */
  drop(organizationId: string): void {
    const kept: ExtractionRequest[] = [];
    let dropped = 0;
    for (const item of this.#queue.splice(0)) {
      if (item.organizationId === organizationId) {
        this.release(item.organizationId, item.receiptId);
        dropped += 1;
      } else kept.push(item);
    }
    this.#queue.push(...kept);
    if (dropped > 0) this.#log(`[extraction] ${dropped} waiting ${dropped === 1 ? 'read' : 'reads'} dropped (the setting changed)`);
  }

  isBusy(organizationId: string, receiptId: string): boolean {
    return this.#busy.has(key(organizationId, receiptId));
  }

  /** Takes the place of the receipt. Synchronous, so two commands cannot both get it. */
  reserve(organizationId: string, receiptId: string): boolean {
    if (this.#stopped || this.#busy.has(key(organizationId, receiptId))) return false;
    this.#busy.add(key(organizationId, receiptId));
    return true;
  }

  release(organizationId: string, receiptId: string): void {
    this.#busy.delete(key(organizationId, receiptId));
  }

  /** Queues a reserved receipt; returns at once. Call it after the transaction of the command has committed. */
  start(request: ExtractionRequest): void {
    if (!this.#busy.has(key(request.organizationId, request.receiptId))) return;
    this.#queue.push(request);
    void this.#drain();
  }

  /** Resolves when the queue is empty and nothing works (tests wait for it). */
  async idle(): Promise<void> {
    while (this.#working || this.#queue.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  #drain(): Promise<void> {
    if (this.#working) return this.#drainPromise ?? Promise.resolve();
    this.#working = true;
    const run = (async () => {
      try {
        for (let request = this.#queue.shift(); request !== undefined && !this.#stopped; request = this.#queue.shift()) {
          try {
            await this.#process(request);
          } catch {
            this.#log('[extraction] a run could not be stored');
          } finally {
            this.release(request.organizationId, request.receiptId);
          }
        }
      } finally {
        this.#working = false;
        this.#drainPromise = undefined;
      }
    })();
    this.#drainPromise = run;
    return run;
  }

  /** The candidates of the receipt's organization and direction (a read command, run as the person), then one call of the model. */
  /** `tried` is false when there was nothing to ask (no subject read and no hint of the person): no call of the model was made. */
  async #assign(extractor: JobExtractor, subjects: readonly (string | null)[], request: ExtractionRequest): Promise<{ tried: boolean; categories: (string | null)[] }> {
    const executor = this.#executor;
    if (executor === undefined || extractor.assign === undefined) throw new Error('no assigning');
    const clock = this.#options.clock ?? (() => new Date());
    const candidates = await executor.execute(
      'receipt.category_candidates',
      { receiptId: request.receiptId },
      { actor: { type: 'user', id: request.userId, scopes: SCOPES }, channel: 'job', organizationId: request.organizationId, now: clock() },
    );
    if (candidates.status !== 'executed') throw new Error('candidates refused');
    const output = candidates.output as { categories: { id: string; name: string; examples: string | null }[]; extractionHint: string | null };
    const list = output.categories;
    const hint = output.extractionHint === null || output.extractionHint.trim() === '' ? null : output.extractionHint;
    // the hint of the person is the subject of a row the model read none for, so a receipt with a hint is assigned even then
    if (list.length === 0 || (hint === null && subjects.every((subject) => subject === null))) return { tried: false, categories: subjects.map(() => null) };
    return { tried: true, categories: await extractor.assign(subjects, list, hint) };
  }

  async #process(request: ExtractionRequest): Promise<void> {
    const executor = this.#executor;
    const files = this.#files;
    if (executor === undefined || files === undefined) throw new Error('The extraction job has no executor.');
    const started = performance.now();
    let result: { status: 'read'; prediction: Prediction; categories?: (string | null)[] } | { status: 'failed'; failure: ModelFailureCode };
    let assignTried = false;
    let assignFailed = false;
    let extractor: JobExtractor | undefined;
    try {
      const bytes = await files.read(request.organizationId, request.storageKey).catch(() => undefined);
      if (bytes === undefined) result = { status: 'failed', failure: 'file_unreadable' };
      else {
        extractor = await this.#extractorFor(request.url, request.model);
        const prediction = await extractor.extract({ bytes, mimeType: request.mimeType });
        result = { status: 'read', prediction };
        // The second step (ADR-0057 section 3): what was bought to a category of the organization. It never fails the run: the receipt is stored without categories.
        const subjects = lineSubjectsOf(prediction);
        if (extractor.assign !== undefined && subjects.length > 0) {
          try {
            const assigned = await this.#assign(extractor, subjects, request);
            assignTried = assigned.tried;
            const categories = assigned.categories;
            if (categories.some((category) => category !== null)) result.categories = categories;
          } catch {
            // the code only: an error of the provider can quote the document
            assignTried = true;
            assignFailed = true;
          }
        }
      }
    } catch (error) {
      result = { status: 'failed', failure: classifyFailure(error) };
    }
    if (this.#stopped) return;
    const described = extractor?.describe?.() ?? {};
    const digest = typeof described['modelDigest'] === 'string' && described['modelDigest'] !== '' ? described['modelDigest'] : null;
    const store = async (outcome: typeof result) => {
      const clock = this.#options.clock ?? (() => new Date());
      return executor.execute(
        'receipt.store_extraction',
        {
          receiptId: request.receiptId,
          fileId: request.fileId,
          provider: 'ollama',
          model: request.model,
          modelDigest: digest,
          pipelineVersion: extractor === undefined ? UNREAD_PIPELINE : assignTried ? `${extractor.version}-assign${extractor.assignVersion ?? '0'}` : extractor.version,
          durationMs: Math.round(performance.now() - started),
          result: outcome,
          ...(assignFailed && { assignFailed: true }),
          ...(request.replaces !== undefined && { replaces: request.replaces }),
        },
        { actor: { type: 'user', id: request.userId, scopes: SCOPES }, channel: 'job', organizationId: request.organizationId, now: clock() },
      );
    };
    let stored = await store(result);
    // An answer the command cannot take (a value outside what a receipt can hold) is a failed run, not a lost one.
    if (stored.status === 'rejected' && result.status === 'read') {
      result = { status: 'failed', failure: 'invalid_output' };
      stored = await store(result);
    }
    this.#log(
      stored.status === 'executed'
        ? `[extraction] run stored (${(stored.output as { outcome: string }).outcome}${result.status === 'failed' ? `, ${result.failure}` : ''})`
        : '[extraction] a run was refused by the command layer',
    );
  }
}
