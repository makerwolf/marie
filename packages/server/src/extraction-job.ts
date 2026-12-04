/**
 * The job that reads a document with a local model (ADR-0030 section 3), owned by the server process. One document at a time, in the order
 * they were asked for; the queue is in memory, so after a restart a waiting receipt is simply still in the inbox and can be read by hand
 * (`receipt.extract`). The job reads the bytes from the file store, runs the extractor and stores the result through
 * `receipt.store_extraction` as the person who asked, channel `job`, with the scopes of receipts only.
 *
 * What it keeps in memory: which receipts wait or work (a set of ids). What it writes to the log: counts and codes, never a value of the
 * document and never the text of an error of the provider (it can quote the document). A failed run is stored with a code.
 */
import type { CommandExecutor } from '@marie/core';
import type { FileStore } from '@marie/files';
import type { ExtractionPort, ExtractionRequest, ModelFailureCode } from '@marie/receipts';
import type { Prediction } from '@marie/extraction';
import type { ExtractionSetting } from './web/config.js';
import { isolatedPdf } from './pdf-isolation.js';

/** What the job needs of an extractor (`@marie/extraction` `OllamaVisionExtractor` fits it). */
export interface JobExtractor {
  /** The version string of prompt, schema and post-processing; stored with every run. */
  readonly version: string;
  extract(file: { readonly bytes: Uint8Array; readonly mimeType: string }): Promise<Prediction>;
  describe?(): Readonly<Record<string, unknown>>;
}

export interface ExtractionJobOptions {
  readonly provider: string;
  readonly model: string;
  readonly extractor: JobExtractor;
  /** Server log; only counts and codes are written to it. */
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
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

export class ExtractionJob implements ExtractionPort {
  readonly #options: ExtractionJobOptions;
  readonly #busy = new Set<string>();
  readonly #queue: ExtractionRequest[] = [];
  #working = false;
  #stopped = false;
  #drainPromise: Promise<void> | undefined;
  #executor: CommandExecutor | undefined;
  #files: FileStore | undefined;

  constructor(options: ExtractionJobOptions) {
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

  provider(): { readonly provider: string; readonly model: string } | undefined {
    return this.#stopped ? undefined : { provider: this.#options.provider, model: this.#options.model };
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

  async #process(request: ExtractionRequest): Promise<void> {
    const executor = this.#executor;
    const files = this.#files;
    if (executor === undefined || files === undefined) throw new Error('The extraction job has no executor.');
    const started = performance.now();
    let result: { status: 'read'; prediction: Prediction } | { status: 'failed'; failure: ModelFailureCode };
    try {
      const bytes = await files.read(request.organizationId, request.storageKey).catch(() => undefined);
      if (bytes === undefined) result = { status: 'failed', failure: 'file_unreadable' };
      else result = { status: 'read', prediction: await this.#options.extractor.extract({ bytes, mimeType: request.mimeType }) };
    } catch (error) {
      result = { status: 'failed', failure: classifyFailure(error) };
    }
    if (this.#stopped) return;
    const described = this.#options.extractor.describe?.() ?? {};
    const digest = typeof described['modelDigest'] === 'string' && described['modelDigest'] !== '' ? described['modelDigest'] : null;
    const store = async (outcome: typeof result) => {
      const clock = this.#options.clock ?? (() => new Date());
      return executor.execute(
        'receipt.store_extraction',
        {
          receiptId: request.receiptId,
          fileId: request.fileId,
          provider: this.#options.provider,
          model: this.#options.model,
          modelDigest: digest,
          pipelineVersion: this.#options.extractor.version,
          durationMs: Math.round(performance.now() - started),
          result: outcome,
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

export interface ExtractionStart {
  readonly job: ExtractionJob | undefined;
  /** The line the server prints at start. */
  readonly line: string;
  readonly warning: boolean;
}

/** True when the address of Ollama is this machine: a loopback literal or `localhost`. */
const onThisMachine = (origin: string): boolean => {
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '[::1]' || /^127\./.test(host);
  } catch {
    return false;
  }
};

/**
 * The job for a setting, or none. The extractor package (a PDF library and a native canvas) is loaded only when a provider is on. A setting that
 * the extractor refuses (an address that is neither loopback nor in a private network, a model named as a remote one) leaves the provider off and says why.
 */
export async function startExtraction(setting: ExtractionSetting, options: { readonly log?: (line: string) => void } = {}): Promise<ExtractionStart> {
  if (setting.state === 'off') return { job: undefined, line: 'Extraction: off (MARIE_EXTRACTION is not set; receipts are entered by hand or read from structured e-invoices)', warning: false };
  if (setting.state === 'invalid') return { job: undefined, line: `Extraction: off. ${setting.reason}`, warning: true };
  try {
    const { createOllamaVision } = await import('@marie/extraction');
    const extractor = createOllamaVision({ model: setting.model, network: 'private', pdf: isolatedPdf, ...(setting.url !== undefined && { baseUrl: setting.url }) });
    const where = (extractor.describe()['baseUrl'] as string | undefined) ?? 'the default address';
    return {
      job: new ExtractionJob({ provider: 'ollama', model: setting.model, extractor, ...(options.log !== undefined && { log: options.log }) }),
      line: onThisMachine(where)
        ? `Extraction: Ollama, model ${setting.model} at ${where} (local only; a document is read by it after it is captured)`
        : `Extraction: Ollama, model ${setting.model} at ${where} (not on this machine; documents travel there over plain HTTP)`,
      warning: false,
    };
  } catch (error) {
    // The text of a configuration error names the setting, not a document.
    return { job: undefined, line: `Extraction: off. The setting cannot be used: ${error instanceof Error ? error.message : 'unknown error'}`, warning: true };
  }
}
