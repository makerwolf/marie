/**
 * The job that reads a document with a local model (ADR-0030 section 3, ADR-0056) or reads the text of a document by rules (ADR-0060), owned by the server
 * process. The text of a document (the text layer of a PDF, or for a scan, a photo and a PDF without text the text recognition of ADR-0059) is read once, beside the model, and serves both the rules and the extractor's check of the model's values; the two readings are merged per field (ADR-0060 slices 3 and 4); when the model fails, the values
 * of the rules are stored instead, if they are useful (first reading only). Two lanes, one document at a time in each, in the order they were asked for: a reading by rules never waits behind a model reading (a model needs
 * minutes, the rules milliseconds) and a change of the setting (`drop`) never drops it (it does not depend on the setting). The queues are in memory, so after a restart a waiting receipt is simply still in the inbox and can be read by hand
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
import { lineSubjectsOf, networkOfHost, PAUSING_FAILURE_CODES, type ExtractionPort, type ExtractionRequest, type ModelExtractionRequest, type ModelFailureCode, type PausingFailureCode, type ProbeFailure, type ProbeResult, type ProviderCheckRequest, type ProviderCheckResult, type RulesExtractionRequest, type UsageCounts } from '@marie/receipts';
import type { DocumentRange, ExtractOptions, PdfTextEvidence, Prediction, TextSource } from '@marie/extraction';
import { ExternalCallError, ExternalCallGate, externalCalls } from './external-calls.js';
import { isolatedOcr, isolatedPdf } from './pdf-isolation.js';

/** The document handed to an extractor: the first file and the further files of the same document, in order (ADR-0065). */
export interface JobFile {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  /** A PDF only: the pages of the file that belong to the document (ADR-0066); absent: all. */
  readonly pages?: PageWindow;
  readonly further?: readonly { readonly bytes: Uint8Array; readonly mimeType: string; readonly pages?: PageWindow }[];
}

/** The pages of a PDF that a document takes (1-based, inclusive). */
export interface PageWindow {
  readonly from: number;
  readonly to: number;
}

/** What the job needs of an extractor (`@marie/extraction` `OllamaVisionExtractor` fits it). */
export interface JobExtractor {
  /** The version string of prompt, schema and post-processing; stored with every run. */
  readonly version: string;
  /** `options.text`: the text of the document, read once by the job beside the model (a text layer or a recognition); absent: the extractor reads it itself. */
  extract(file: JobFile, options?: ExtractOptions): Promise<Prediction>;
  /** The reading with what the provider reported for it (an OpenAI-compatible provider). Absent: `extract` and no counts. */
  extractWithUsage?(file: JobFile, options?: ExtractOptions): Promise<{ readonly prediction: Prediction; readonly usage: ProviderUsage }>;
  /** The second step (ADR-0057 section 3): one candidate id or null per subject. Absent: no assigning (a test extractor). `onUsage` gets what an OpenAI-compatible provider reported for the call. */
  assign?(subjects: readonly (string | null)[], candidates: readonly { readonly id: string; readonly name: string; readonly examples?: string | null }[], hint?: string | null, onUsage?: (usage: ProviderUsage) => void): Promise<(string | null)[]>;
  /** The version of the assigning step; stored with the pipeline version of a run that went through it. */
  readonly assignVersion?: string;
  describe?(): Readonly<Record<string, unknown>>;
}

/** What an OpenAI-compatible provider reported for one call; a count it did not report is null. */
export interface ProviderUsage {
  readonly promptTokens: number | null;
  readonly cachedTokens: number | null;
  readonly completionTokens: number | null;
  readonly reasoningTokens: number | null;
}

/** The sum of two counts; null only when neither was reported. */
const plus = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** The usage an error carries (an answer that was billed and gave no result), without a dependency on the extractor package at start. */
const usageOfError = (error: unknown): ProviderUsage | undefined => {
  const usage = error instanceof Error ? (error as { usage?: unknown }).usage : undefined;
  return usage !== null && typeof usage === 'object' ? (usage as ProviderUsage) : undefined;
};

export interface ExtractionJobOptions {
  /** Server log; only counts and codes are written to it. */
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
  /**
   * Builds the extractor for an address and a model. Default: `@marie/extraction` (loaded at first use: a PDF library and a native canvas) with the
   * private network mode and the isolated PDF reader. Tests hand in their own.
   */
  readonly extractorFor?: (url: string, model: string) => JobExtractor | Promise<JobExtractor>;
  /** Builds the extractor for a request to an OpenAI-compatible provider (the request carries the opened token). Default: `@marie/extraction` with the network of the setting and the isolated PDF reader. Tests hand in their own. */
  readonly openAiExtractorFor?: (request: ModelExtractionRequest) => JobExtractor | Promise<JobExtractor>;
  /** The folder with the model files of the text recognition for scans and photos (ADR-0059). Absent, or without the files: there is none. */
  readonly ocrDirectory?: string | undefined;
  /** The gate of calls to other servers that run inside a transaction (the probe is one). Default: the gate of the process. */
  readonly gate?: ExternalCallGate;
  /** How long a probe may take at most, milliseconds. Default 5000. */
  readonly probeTimeoutMs?: number;
  /** Extractors kept at most (one per address and model); the oldest goes first. Default 8. */
  readonly maxExtractors?: number;
  /** Reads the text and its layout of a PDF for the rules (`pages`: only these pages of the file, numbered from 1 in the answer, ADR-0066). Default: the isolated PDF process (docs/spikes/0039). Tests hand in their own. */
  readonly pdfText?: (bytes: Uint8Array, pages?: PageWindow) => Promise<PdfTextEvidence>;
  /**
   * Reads the text of a scan or photo, or of a PDF without a text layer, by text recognition (ADR-0059, ADR-0060 slice 4). Default: the isolated child process
   * with the model files of `ocrDirectory`. Tests hand in their own; with it the text recognition counts as there.
   */
  /** `pages`: the pages (1-based) of a PDF to read; absent: the selection of three (the first two and the last). */
  readonly ocrText?: (bytes: Uint8Array, mimeType: string, pages?: readonly number[]) => Promise<PdfTextEvidence>;
}

/** The text of a document and where it came from. */
interface TextRead {
  readonly source: TextSource;
  readonly evidence: PdfTextEvidence;
}

/** Why no text could be had: the PDF could not be opened, the recognition failed, or there is none (a photo without the model files). */
type TextFailure = 'pdf' | 'recognition' | 'unavailable';

/** Pages the text recognition reads: as many as the model sees; of a longer document the first two and the last (ADR-0065 section 4). */
const OCR_PAGES = 3;

/** One file of a document of several, with its bytes. */
interface DocumentPart {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  /** A PDF only: the pages of the file that belong to the document (ADR-0066). */
  readonly pages?: PageWindow;
}

/** The pages a file of a request takes, for a PDF; absent: all. */
const windowOf = (range: { readonly pageFrom?: number | null | undefined; readonly pageTo?: number | null | undefined }, mimeType: string): { pages?: PageWindow } =>
  mimeType === 'application/pdf' && range.pageFrom != null && range.pageTo != null ? { pages: { from: range.pageFrom, to: range.pageTo } } : {};

const SCOPES: ReadonlySet<string> = new Set(['receipts:read', 'receipts:write']);

/** The ids of the further files a run read, for `receipt.store_extraction` (ADR-0065); nothing for a document of one file. */
const furtherIds = (request: ExtractionRequest): { furtherFileIds?: string[] } => (request.furtherPages !== undefined && request.furtherPages.length > 0 ? { furtherFileIds: request.furtherPages.map((page) => page.fileId) } : {});

const key = (organizationId: string, receiptId: string): string => `${organizationId}/${receiptId}`;

/** The code for what went wrong. The message is never stored or logged: an error of the provider can quote the document. */
export function classifyFailure(error: unknown): ModelFailureCode {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'OllamaTimeout') return 'timeout';
  if (name === 'OllamaRefusal') return 'provider_refused';
  if (name === 'ZodError') return 'invalid_output';
  if (name === 'OpenAiChatError') {
    switch ((error as { code?: unknown }).code) {
      case 'provider_auth':
      case 'model_unavailable':
      case 'provider_budget':
      case 'rate_limited':
      case 'request_too_large':
        return (error as { code: ModelFailureCode }).code;
      case 'timeout':
        return 'timeout';
      case 'provider_unavailable':
        return 'provider_unreachable';
      case 'answer_cut':
      case 'not_json':
        return 'invalid_output';
      case 'address_not_allowed':
        return 'provider_refused';
      default:
        return 'provider_error';
    }
  }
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

/** The fields of a reading by rules that make it worth storing (ADR-0060): the same test for a reading without a model and for one next to a model that failed. A copy of `rulesUseful` of `@marie/extraction` (this file does not load that package at start); a test holds them together. */
export function rulesUseful(fields: object): boolean {
  return ['gross', 'issueDate', 'documentNumber', 'supplierVatId'].some((name) => (fields as Record<string, { value?: unknown } | undefined>)[name]?.value != null);
}

/** Loads the extractor package (a PDF library and a native canvas) at the first document, not at start. */
async function defaultExtractorFor(url: string, model: string, ocrDirectory: string | undefined): Promise<JobExtractor> {
  const { createOllamaVision, OCR_VERSION } = await import('@marie/extraction');
  return createOllamaVision({ model, baseUrl: url, network: 'private', pdf: isolatedPdf, ...(ocrDirectory !== undefined && { ocr: isolatedOcr(ocrDirectory, OCR_VERSION) }) });
}

/** Loads the extractor package at the first document of an OpenAI-compatible provider; the token goes into the client only. */
async function defaultOpenAiExtractorFor(request: ModelExtractionRequest, ocrDirectory: string | undefined): Promise<JobExtractor> {
  const { createOpenAiVision, OCR_VERSION } = await import('@marie/extraction');
  const openai = request.openai;
  if (openai === undefined) throw new Error('no provider settings');
  return createOpenAiVision({
    baseUrl: request.url,
    model: request.model,
    network: openai.network,
    ...(openai.token === undefined ? {} : { token: openai.token }),
    ...(openai.reasoningEffort === null ? {} : { reasoningEffort: openai.reasoningEffort }),
    pdf: isolatedPdf,
    ...(ocrDirectory !== undefined && { ocr: isolatedOcr(ocrDirectory, OCR_VERSION) }),
  });
}

/** What a failed check says when no call could be made. */
const SKIPPED = { models: 'skipped', model: 'skipped', reading: 'skipped' } as const;

/** Models a probe looks at, at most (each costs one call). */
const PROBE_MODEL_LIMIT = 40;

export class ExtractionJob implements ExtractionPort {
  readonly #options: ExtractionJobOptions;
  readonly #busy = new Set<string>();
  readonly #queue: ModelExtractionRequest[] = [];
  /** Questions of the calculator (ADR-0079): in the same lane, because two models at once overload a small machine, but before receipts that wait, because here a person is waiting. */
  readonly #first: (() => Promise<void>)[] = [];
  /** The lane of the rules: one at a time, apart from the model's. */
  readonly #rulesQueue: RulesExtractionRequest[] = [];
  #working = false;
  #rulesWorking = false;
  #stopped = false;
  #drainPromise: Promise<void> | undefined;
  #rulesDrainPromise: Promise<void> | undefined;
  #executor: CommandExecutor | undefined;
  #files: FileStore | undefined;
  #ocrPresent: Promise<boolean> | undefined;
  /** The extractors built so far, by address and model (for an OpenAI-compatible provider also by organization, reasoning effort and the time the token was stored); the same object serves every request for that key. */
  readonly #extractors = new Map<string, Promise<JobExtractor>>();
  /**
   * The model lane of an organization paused after `provider_auth`, `model_unavailable` or `provider_budget` (ADR-0063 point 5). In this process's memory on purpose: a restart lifts it,
   * the next reading finds the cause again with one request. It is not stored, so it is not shared between several servers of one installation.
   */
  readonly #pauses = new Map<string, { code: PausingFailureCode; since: string }>();
  /** Counts the lifts of an organization (a save, a token, a passed check): a failure that began before one does not pause the lane afterwards. */
  readonly #epochs = new Map<string, number>();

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
    // The calculator's questions are rows of the database and are asked after the next start.
    this.#first.splice(0);
    const queued = [...this.#queue.splice(0), ...this.#rulesQueue.splice(0)];
    for (const item of queued) this.release(item.organizationId, item.receiptId);
    const draining = Promise.all([this.#drainPromise, this.#rulesDrainPromise]);
    if (this.#drainPromise === undefined && this.#rulesDrainPromise === undefined) return;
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

  /** The extractor for a request: built at first use, then reused; at most `maxExtractors` are kept. */
  #extractorFor(request: ModelExtractionRequest): Promise<JobExtractor> {
    const openai = request.provider === 'openai_compatible' ? request.openai : undefined;
    const id =
      openai === undefined
        ? `${request.url}\n${request.model}`
        : `openai\n${request.organizationId}\n${request.url}\n${request.model}\n${openai.reasoningEffort ?? ''}\n${openai.tokenSetAt ?? 'none'}`;
    const known = this.#extractors.get(id);
    if (known !== undefined) return known;
    const recognition = async (): Promise<string | undefined> => ((await this.textRecognition()) ? this.#options.ocrDirectory : undefined);
    const build =
      openai === undefined
        ? () => (this.#options.extractorFor ?? (async (to: string, tag: string) => defaultExtractorFor(to, tag, await recognition())))(request.url, request.model)
        : async () => (this.#options.openAiExtractorFor ?? (async (asked: ModelExtractionRequest) => defaultOpenAiExtractorFor(asked, await recognition())))(request);
    const created = Promise.resolve().then(build);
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
    if (this.#options.ocrText !== undefined) return Promise.resolve(true);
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
      const names = await (this.#options.gate ?? externalCalls).run(timeoutMs, async (signal) => {
        const client = new OllamaClient(url, 'private', signal);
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

  paused(organizationId: string): { readonly code: PausingFailureCode; readonly since: string } | null {
    return this.#pauses.get(organizationId) ?? null;
  }

  /** Lifts the pause of the model lane of the organization (a save of the setting, a token, a check that passed) and makes failures that began before it count for nothing. */
  liftPause(organizationId: string): void {
    this.#epochs.set(organizationId, (this.#epochs.get(organizationId) ?? 0) + 1);
    if (this.#pauses.delete(organizationId)) this.#log('[extraction] the model lane is no longer paused');
  }

  /**
   * One check of an OpenAI-compatible provider (ADR-0063): list, model, one reading of a small invented page. It runs inside the transaction of a command, so it takes a slot of the gate for
   * calls to other servers (`busy` when none is free) and gives up after a minute. Never throws: a failure is a code. A check that passes lifts the pause.
   */
  async checkProvider(request: ProviderCheckRequest): Promise<ProviderCheckResult> {
    let network: ProviderCheckResult['network'] = 'public';
    try {
      network = networkOfHost(new URL(request.url).hostname, request.trustedNetwork);
      const { runProviderCheck } = await import('@marie/extraction');
      const report = await (this.#options.gate ?? externalCalls).run(60_000, (signal) =>
        runProviderCheck({
          signal,
          baseUrl: request.url,
          network,
          token: request.token,
          model: request.model,
          ...(request.reasoningEffort === null ? {} : { reasoningEffort: request.reasoningEffort }),
          preferredIds: request.preferredIds,
          ...(this.#options.probeTimeoutMs === undefined ? {} : { listTimeoutMs: this.#options.probeTimeoutMs, readTimeoutMs: this.#options.probeTimeoutMs }),
        }),
      );
      if (report.status === 'ok') this.liftPause(request.organizationId);
      return {
        ...report,
        usage: report.usage === null ? null : { prompt: report.usage.promptTokens, cached: report.usage.cachedTokens, completion: report.usage.completionTokens, reasoning: report.usage.reasoningTokens },
        network,
      };
    } catch (error) {
      const reason = error instanceof ExternalCallError ? (error.code === 'busy' ? 'busy' : 'timeout') : 'provider_error';
      return { status: 'failed', reason, steps: { ...SKIPPED, models: reason }, models: [], modelListed: null, usage: null, network };
    }
  }

  /** The setting of the organization changed: the requests of it that still wait for the model go, their receipts stay in the inbox. The one being read finishes. The rules do not depend on the setting: their requests stay. */
  drop(organizationId: string): void {
    const kept: ModelExtractionRequest[] = [];
    let dropped = 0;
    for (const item of this.#queue.splice(0)) {
      if (item.organizationId === organizationId) {
        this.release(item.organizationId, item.receiptId);
        dropped += 1;
      } else kept.push(item);
    }
    this.#queue.push(...kept);
    // an extractor of the organization holds its token: it goes with the setting (a new one is built at the next request)
    for (const id of [...this.#extractors.keys()]) if (id.startsWith(`openai\n${organizationId}\n`)) this.#extractors.delete(id);
    this.#epochs.set(organizationId, (this.#epochs.get(organizationId) ?? 0) + 1);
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

  /** Queues a reserved receipt in the lane of its kind; returns at once. Call it after the transaction of the command has committed. */
  start(request: ExtractionRequest): void {
    if (!this.#busy.has(key(request.organizationId, request.receiptId))) return;
    // A command that reserved before `stop()` and commits after it: nothing is started, and the receipt is not left reserved (a lane that is stopped never drains).
    if (this.#stopped) {
      this.release(request.organizationId, request.receiptId);
      return;
    }
    if (request.kind === 'rules') {
      this.#rulesQueue.push(request);
      void this.#drainRules();
    } else {
      this.#queue.push(request);
      void this.#drain();
    }
  }

  /** Runs work that needs the model before every receipt that waits, after the one being read. The work handles its own failures. */
  runFirst(work: () => Promise<void>): void {
    if (this.#stopped) return;
    this.#first.push(work);
    void this.#drain();
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  /** Resolves when both queues are empty and nothing works (tests wait for it). */
  async idle(): Promise<void> {
    while (this.#working || this.#rulesWorking || this.#first.length > 0 || this.#queue.length > 0 || this.#rulesQueue.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  #drainRules(): Promise<void> {
    if (this.#rulesWorking) return this.#rulesDrainPromise ?? Promise.resolve();
    this.#rulesWorking = true;
    const run = (async () => {
      try {
        for (let request = this.#rulesQueue.shift(); request !== undefined && !this.#stopped; request = this.#rulesQueue.shift()) {
          try {
            await this.#processRules(request);
          } catch {
            this.#log('[extraction] a reading by rules could not be stored');
          } finally {
            this.release(request.organizationId, request.receiptId);
          }
        }
      } finally {
        this.#rulesWorking = false;
        this.#rulesDrainPromise = undefined;
      }
    })();
    this.#rulesDrainPromise = run;
    return run;
  }

  /**
   * The text of a document, read once: the text layer of a PDF through the isolated PDF process; for a PDF without usable text and for a JPEG or PNG the text
   * recognition in its own child process, when its model files are there (ADR-0060 slice 4). A PDF with text that gave nothing useful is never recognised. Never
   * throws: a failure is a code, so that the caller says what happened (in a log line, never a value of the document).
   */
  async #textOf(bytes: Uint8Array, mimeType: string, window?: PageWindow, preLayer?: PdfTextEvidence): Promise<TextRead | TextFailure> {
    const { hasUsableText } = await import('@marie/extraction');
    let layer: PdfTextEvidence | undefined = preLayer;
    if (mimeType === 'application/pdf') {
      if (layer === undefined) {
        try {
          layer = await this.#pdfLayer(bytes, window);
        } catch {
          return 'pdf';
        }
      }
      if (hasUsableText(layer.layout)) return { source: 'text_layer', evidence: layer };
    }
    if (!(await this.textRecognition())) return layer === undefined ? 'unavailable' : { source: 'text_layer', evidence: layer };
    try {
      return { source: 'ocr', evidence: await this.#recognise(bytes, mimeType, undefined, window) };
    } catch {
      return 'recognition';
    }
  }

  /** The text layer of a PDF through the isolated PDF process; `window`: only these pages of the file, numbered from 1 (ADR-0066). */
  #pdfLayer(bytes: Uint8Array, window?: PageWindow): Promise<PdfTextEvidence> {
    const read = this.#options.pdfText ?? ((data: Uint8Array, pages?: PageWindow) => isolatedPdf.text(data, pages === undefined ? undefined : { pages }));
    return window === undefined ? read(bytes) : read(bytes, window);
  }

  /**
   * The text recognition of one file. `pages`: exactly these pages of a PDF (1-based, counted from the first page of `window` when there is one), else the selection of three
   * (the first two and the last, of the window). A window names pages of the file; the text that comes back counts from the first page of the window.
   */
  async #recognise(bytes: Uint8Array, mimeType: string, pages?: readonly number[], window?: PageWindow): Promise<PdfTextEvidence> {
    if (window !== undefined && mimeType === 'application/pdf') {
      const count = window.to - window.from + 1;
      const { selectPages } = await import('@marie/extraction');
      const absolute = (pages ?? selectPages(count, OCR_PAGES)).map((n) => n + window.from - 1);
      const read = await this.#recogniseRaw(bytes, mimeType, absolute);
      return { ...read, layout: read.layout.map((line) => ({ ...line, page: line.page - window.from + 1 })), pageCount: count };
    }
    return this.#recogniseRaw(bytes, mimeType, pages);
  }

  async #recogniseRaw(bytes: Uint8Array, mimeType: string, pages?: readonly number[]): Promise<PdfTextEvidence> {
    if (this.#options.ocrText !== undefined) return pages === undefined ? this.#options.ocrText(bytes, mimeType) : this.#options.ocrText(bytes, mimeType, pages);
    return (await this.#ocr()).read({ bytes, mimeType, maxPages: OCR_PAGES, ...(pages !== undefined && { pages }) });
  }

  /**
   * The text of a document of several files (ADR-0065 section 4): the pages are counted through; the text layer of each PDF, else the recognition of the
   * pages the selection of three names (the first two and the last of the whole document). If any part was recognised the whole counts as recognised text.
   * A part that cannot be read is left out (a log line with a code); when none can be read the result is the code of the first failure.
   */
  async #textOfDocument(parts: readonly DocumentPart[], preLayer?: PdfTextEvidence): Promise<TextRead | TextFailure> {
    if (parts.length === 1) return this.#textOf((parts[0] as DocumentPart).bytes, (parts[0] as DocumentPart).mimeType, (parts[0] as DocumentPart).pages, preLayer);
    const { hasUsableText, selectPages } = await import('@marie/extraction');
    const recognition = await this.textRecognition();
    type Slot = { part: DocumentPart; layer?: PdfTextEvidence; pageCount: number; needsRecognition: boolean; failed?: TextFailure };
    const slots: Slot[] = [];
    for (const part of parts) {
      if (part.mimeType === 'application/pdf') {
        let layer: PdfTextEvidence;
        try {
          layer = await this.#pdfLayer(part.bytes, part.pages);
        } catch {
          slots.push({ part, pageCount: 0, needsRecognition: false, failed: 'pdf' });
          continue;
        }
        const pageCount = layer.pageCount ?? Math.max(1, ...layer.layout.map((line) => line.page));
        slots.push({ part, layer, pageCount, needsRecognition: !hasUsableText(layer.layout) && recognition });
      } else {
        slots.push({ part, pageCount: 1, needsRecognition: true, ...(recognition ? {} : { failed: 'unavailable' as const }) });
      }
    }
    const total = slots.reduce((sum, slot) => sum + slot.pageCount, 0);
    const wanted = selectPages(total, OCR_PAGES);
    const lines: string[] = [];
    const layout: PdfTextEvidence['layout'][number][] = [];
    let recognised = false;
    let first: TextFailure | undefined;
    let offset = 0;
    for (const slot of slots) {
      const range = wanted.filter((n) => n > offset && n <= offset + slot.pageCount).map((n) => n - offset);
      let evidence: PdfTextEvidence | undefined;
      if (slot.failed !== undefined) first ??= slot.failed;
      else if (slot.needsRecognition) {
        // a page the selection does not name is not read; a part without one is no failure
        if (range.length > 0) {
          try {
            evidence = await this.#recognise(slot.part.bytes, slot.part.mimeType, slot.part.mimeType === 'application/pdf' ? range : undefined, slot.part.pages);
            recognised = true;
          } catch {
            first ??= 'recognition';
          }
        }
      } else evidence = slot.layer;
      if (evidence !== undefined) {
        lines.push(...evidence.lines);
        layout.push(...evidence.layout.map((line) => ({ ...line, page: line.page + offset })));
      }
      offset += slot.pageCount;
    }
    if (lines.length === 0 && layout.length === 0) return first ?? 'unavailable';
    if (first !== undefined) this.#log(`[extraction] a part of the document could not be read (${first})`);
    return { source: recognised ? 'ocr' : 'text_layer', evidence: { lines, layout, pageCount: total } };
  }

  /** The bytes of the first file and of the further pages, each with the pages of it that belong to the receipt; undefined when one of them is missing. */
  async #bytesOf(request: ExtractionRequest): Promise<{ first: Uint8Array; firstPages?: PageWindow; further: DocumentPart[] } | undefined> {
    const files = this.#files;
    if (files === undefined) return undefined;
    const first = await files.read(request.organizationId, request.storageKey).catch(() => undefined);
    if (first === undefined) return undefined;
    const further: DocumentPart[] = [];
    for (const page of request.furtherPages ?? []) {
      const bytes = await files.read(request.organizationId, page.storageKey).catch(() => undefined);
      if (bytes === undefined) return undefined;
      further.push({ bytes, mimeType: page.mimeType, ...windowOf(page, page.mimeType) });
    }
    return { first, ...(windowOf(request, request.mimeType).pages !== undefined && { firstPages: windowOf(request, request.mimeType).pages as PageWindow }), further };
  }

  /**
   * Whether the file holds several documents (ADR-0066 section 4): the rules look at the text layer of every page of a PDF that stands alone (one file, no range, no second reading, not asked
   * to read it as one document). Returns the ranges when there are two or more, and the text layer it read so that the reading does not read it again. Never throws.
   */
  async #documentsOf(request: ExtractionRequest, read: { first: Uint8Array; firstPages?: PageWindow; further: DocumentPart[] }): Promise<{ ranges?: DocumentRange[]; layer?: PdfTextEvidence }> {
    if (request.mimeType !== 'application/pdf' || read.further.length > 0 || read.firstPages !== undefined || request.asOneDocument === true || request.replaces !== undefined) return {};
    try {
      const layer = await this.#pdfLayer(read.first);
      const { detectDocuments, hasUsableText } = await import('@marie/extraction');
      if (!hasUsableText(layer.layout)) return { layer };
      const ranges = detectDocuments(layer.layout, layer.pageCount ?? Math.max(1, ...layer.layout.map((line) => line.page)));
      return { layer, ...(ranges !== undefined && { ranges }) };
    } catch {
      return {};
    }
  }

  /** Stores the proposal of a file with several documents: a run of the rules without values, the receipt stays in the inbox (ADR-0066 section 4). */
  async #storeProposal(request: ExtractionRequest, ranges: readonly DocumentRange[], started: number): Promise<void> {
    const executor = this.#executor;
    if (executor === undefined) throw new Error('The extraction job has no executor.');
    const { TEXT_RULES_VERSION } = await import('@marie/extraction');
    const clock = this.#options.clock ?? (() => new Date());
    const stored = await executor.execute(
      'receipt.store_extraction',
      {
        receiptId: request.receiptId,
        fileId: request.fileId,
        method: 'rules',
        pipelineVersion: TEXT_RULES_VERSION,
        durationMs: Math.round(performance.now() - started),
        result: { status: 'read', prediction: { fields: {} } },
        documentRanges: ranges.map((range) => ({ pageFrom: range.pageFrom, pageTo: range.pageTo })),
      },
      { actor: { type: 'user', id: request.userId, scopes: SCOPES }, channel: 'job', organizationId: request.organizationId, now: clock() },
    );
    this.#log(stored.status === 'executed' ? `[extraction] ${ranges.length} documents found in one file; proposal stored` : '[extraction] a proposal of several documents was refused by the command layer');
  }

  /** The text recognition in its child process (built at first use). */
  async #ocr(): Promise<{ read(document: { bytes: Uint8Array; mimeType: string; maxPages: number }): Promise<PdfTextEvidence> }> {
    const folder = this.#options.ocrDirectory;
    if (folder === undefined) throw new Error('no model files');
    const { OCR_VERSION } = await import('@marie/extraction');
    return isolatedOcr(folder, OCR_VERSION);
  }

  /**
   * One reading by the rules of the text of a document: the prediction, the version of a run of the rules alone, and the version of the rules in a joint run. The
   * recognition's version is part of the first; in the second it stands in the version of the extractor already (and the whole would not fit 100 characters).
   */
  async #rulesOf(text: TextRead, own: RulesExtractionRequest['own']): Promise<{ prediction: Prediction; version: string; jointBase: string }> {
    const { readByRules, TEXT_RULES_VERSION, OCR_VERSION } = await import('@marie/extraction');
    const prediction = readByRules(text.evidence, own, { source: text.source });
    return text.source === 'text_layer'
      ? { prediction, version: TEXT_RULES_VERSION, jointBase: TEXT_RULES_VERSION }
      : { prediction, version: `${TEXT_RULES_VERSION}-ocr:${OCR_VERSION}`, jointBase: `${TEXT_RULES_VERSION}-ocr` };
  }

  /**
   * One reading by rules (ADR-0060): the text layer through the isolated PDF process, or for a scan or photo the text recognition (slice 4); no network, no
   * model, no assigning. A file that cannot be read, a PDF without text and no model files, a recognition that fails and a reading that found none of gross,
   * document date, document number and supplier VAT id leave the receipt in the inbox and store no run (a count in the log, never a value). The reader's guess of
   * the supplier name goes to the command as a search key only.
   */
  async #processRules(request: RulesExtractionRequest): Promise<void> {
    const executor = this.#executor;
    const files = this.#files;
    if (executor === undefined || files === undefined) throw new Error('The extraction job has no executor.');
    const started = performance.now();
    const read = await this.#bytesOf(request);
    if (read === undefined) {
      this.#log('[extraction] rules: the file could not be read');
      return;
    }
    let prediction: Prediction;
    let version: string;
    try {
      const found = await this.#documentsOf(request, read);
      if (found.ranges !== undefined) {
        if (!this.#stopped) await this.#storeProposal(request, found.ranges, started);
        return;
      }
      const text = await this.#textOfDocument([{ bytes: read.first, mimeType: request.mimeType, ...(read.firstPages !== undefined && { pages: read.firstPages }) }, ...read.further], found.layer);
      if (typeof text === 'string') {
        this.#log(text === 'pdf' ? '[extraction] rules: the PDF could not be read' : text === 'recognition' ? '[extraction] rules: the text recognition could not read the document' : '[extraction] rules: no text recognition for this document');
        return;
      }
      ({ prediction, version } = await this.#rulesOf(text, request.own));
    } catch {
      this.#log('[extraction] rules: the PDF could not be read');
      return;
    }
    const { supplierName, ...fields } = prediction.fields;
    if (!rulesUseful(fields)) {
      this.#log('[extraction] rules: nothing useful read');
      return;
    }
    if (this.#stopped) return;
    const clock = this.#options.clock ?? (() => new Date());
    const stored = await executor.execute(
      'receipt.store_extraction',
      {
        receiptId: request.receiptId,
        fileId: request.fileId,
        method: 'rules',
        pipelineVersion: version,
        durationMs: Math.round(performance.now() - started),
        result: { status: 'read', prediction: { fields } },
        ...furtherIds(request),
        ...(request.replaces !== undefined && { replaces: request.replaces }),
        // the model lane is paused: the run says why no model read (ADR-0063 point 5)
        ...(request.modelFailure !== undefined && { modelFailure: request.modelFailure }),
        ...(typeof supplierName?.value === 'string' && supplierName.value.trim() !== '' && { supplierNameGuess: supplierName.value.trim().slice(0, 300) }),
      },
      { actor: { type: 'user', id: request.userId, scopes: SCOPES }, channel: 'job', organizationId: request.organizationId, now: clock() },
    );
    this.#log(stored.status === 'executed' ? `[extraction] rules run stored (${(stored.output as { outcome: string }).outcome})` : '[extraction] a reading by rules was refused by the command layer');
  }

  #drain(): Promise<void> {
    if (this.#working) return this.#drainPromise ?? Promise.resolve();
    this.#working = true;
    const run = (async () => {
      try {
        while (!this.#stopped) {
          const work = this.#first.shift();
          if (work !== undefined) {
            await work().catch(() => this.#log('[extraction] a question of the calculator ended with an error'));
            continue;
          }
          const request = this.#queue.shift();
          if (request === undefined) break;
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
  async #assign(extractor: JobExtractor, subjects: readonly (string | null)[], request: ModelExtractionRequest, onUsage: (usage: ProviderUsage) => void): Promise<{ tried: boolean; categories: (string | null)[] }> {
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
    return { tried: true, categories: await extractor.assign(subjects, list, hint, onUsage) };
  }

  /**
   * The rules over the text of the document, for the run next to the model (ADR-0060 slices 3 and 4): after the model's call, so that a recognition runs beside it.
   * Never throws: a text that could not be read, or one without fields, gives undefined (the model reads alone; a scan is no fault).
   */
  async #readByRules(text: Promise<TextRead | TextFailure>, request: ModelExtractionRequest): Promise<{ prediction: Prediction; version: string; jointBase: string } | undefined> {
    try {
      const read = await text;
      if (typeof read === 'string') {
        if (read === 'pdf') this.#log('[extraction] rules next to the model: the PDF could not be read');
        else if (read === 'recognition') this.#log('[extraction] rules next to the model: the text recognition could not read the document');
        return undefined;
      }
      const rules = await this.#rulesOf(read, request.own);
      // no text: no fields, and nothing to say
      return Object.keys(rules.prediction.fields).length === 0 ? undefined : rules;
    } catch {
      this.#log('[extraction] rules next to the model: the document could not be read');
      return undefined;
    }
  }

  async #process(request: ModelExtractionRequest): Promise<void> {
    const executor = this.#executor;
    const files = this.#files;
    if (executor === undefined || files === undefined) throw new Error('The extraction job has no executor.');
    const started = performance.now();
    let result: { status: 'read'; prediction: Prediction; categories?: (string | null)[] } | { status: 'failed'; failure: ModelFailureCode };
    let assignTried = false;
    let assignFailed = false;
    let extractor: JobExtractor | undefined;
    // What an OpenAI-compatible provider reported, reading and assigning together (ADR-0063 point 6); undefined: nothing was reported.
    let usage: ProviderUsage | undefined;
    const addUsage = (reported: ProviderUsage | undefined): void => {
      if (reported === undefined) return;
      usage = { promptTokens: plus(usage?.promptTokens ?? null, reported.promptTokens), cachedTokens: plus(usage?.cachedTokens ?? null, reported.cachedTokens), completionTokens: plus(usage?.completionTokens ?? null, reported.completionTokens), reasoningTokens: plus(usage?.reasoningTokens ?? null, reported.reasoningTokens) };
    };
    const openAi = request.provider === 'openai_compatible';
    const epochAtStart = this.#epochs.get(request.organizationId) ?? 0;
    // The lane is paused (a failure of another request, or the request waited behind it): nothing goes to the provider, the rules read and the run says why.
    const pausedAtStart = openAi ? this.#pauses.get(request.organizationId) : undefined;
    // The reading of the text by rules (ADR-0060 slices 3 and 4): the text is read beside the model, the rules run after its call, and a failing model still leaves them.
    let rules: { prediction: Prediction; version: string; jointBase: string } | undefined;
    // The merge of the two readings; absent when the rules read nothing or the merge failed (the model then stands alone, as before).
    let jointVersion: string | undefined;
    let text: Promise<TextRead | TextFailure> | undefined;
    try {
      const read = await this.#bytesOf(request);
      if (read === undefined) result = { status: 'failed', failure: 'file_unreadable' };
      else {
        const bytes = read.first;
        const further = read.further;
        // Several documents in one file (ADR-0066): the proposal goes to the person and the model is not asked, so nothing of the file leaves the server for it.
        const found = await this.#documentsOf(request, read);
        if (found.ranges !== undefined) {
          if (!this.#stopped) await this.#storeProposal(request, found.ranges, started);
          return;
        }
        // One reading of the text per document: the same promise goes to the rules and to the extractor's check of the model's values.
        text = this.#textOfDocument([{ bytes, mimeType: request.mimeType, ...(read.firstPages !== undefined && { pages: read.firstPages }) }, ...further], found.layer);
        if (pausedAtStart !== undefined) {
          result = { status: 'failed', failure: pausedAtStart.code };
          rules = await this.#readByRules(text, request);
        } else {
        const handed = text.then((read) => (typeof read === 'string' ? null : { source: read.source, lines: read.evidence.lines, layout: read.evidence.layout }));
        extractor = await this.#extractorFor(request);
        const file: JobFile = { bytes, mimeType: request.mimeType, ...(read.firstPages !== undefined && { pages: read.firstPages }), ...(further.length > 0 && { further }) };
        let prediction: Prediction;
        if (extractor.extractWithUsage !== undefined) {
          const reading = await extractor.extractWithUsage(file, { text: handed });
          prediction = reading.prediction;
          addUsage(reading.usage);
        } else prediction = await extractor.extract(file, { text: handed });
        rules = await this.#readByRules(text, request);
        if (rules !== undefined) {
          try {
            const { mergeReadings, JOINT_VERSION } = await import('@marie/extraction');
            prediction = mergeReadings(rules.prediction, prediction);
            jointVersion = `${rules.jointBase}-${JOINT_VERSION}`;
          } catch {
            this.#log('[extraction] the two readings could not be merged; the model stands alone');
          }
        }
        result = { status: 'read', prediction };
        // The second step (ADR-0057 section 3): what was bought to a category of the organization, on the merged lines. It never fails the run: the receipt is stored without categories.
        const subjects = lineSubjectsOf(prediction);
        if (extractor.assign !== undefined && subjects.length > 0) {
          try {
            const assigned = await this.#assign(extractor, subjects, request, addUsage);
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
      }
    } catch (error) {
      const failure = classifyFailure(error);
      result = { status: 'failed', failure };
      addUsage(usageOfError(error));
      // After a dead token, a model that is gone or a spent cap nothing more is asked until a person looks (a lift since this request began says it is out of date).
      if (openAi && (PAUSING_FAILURE_CODES as readonly string[]).includes(failure) && (this.#epochs.get(request.organizationId) ?? 0) === epochAtStart) {
        this.#pauses.set(request.organizationId, { code: failure as PausingFailureCode, since: (this.#options.clock ?? (() => new Date()))().toISOString() });
        this.#log(`[extraction] the model lane is paused (${failure})`);
      }
      jointVersion = undefined;
      // the rules over the text stay what a failing model leaves
      if (text !== undefined && rules === undefined) rules = await this.#readByRules(text, request);
    }
    if (this.#stopped) return;
    const clock = this.#options.clock ?? (() => new Date());
    const as = { actor: { type: 'user' as const, id: request.userId, scopes: SCOPES }, channel: 'job' as const, organizationId: request.organizationId, now: clock() };
    const described = extractor?.describe?.() ?? {};
    const digest = typeof described['modelDigest'] === 'string' && described['modelDigest'] !== '' ? described['modelDigest'] : null;
    // The guess of the rules for the supplier's name is a search key for the books, never a value (the command resolves it).
    const nameGuess = typeof rules?.prediction.fields.supplierName?.value === 'string' && rules.prediction.fields.supplierName.value.trim() !== '' ? rules.prediction.fields.supplierName.value.trim().slice(0, 300) : undefined;
    // Read at the time of storing: the assigning step adds to `usage` before that.
    const billed = openAi && usage !== undefined ? { providerHost: new URL(request.url).host, tokens: { prompt: usage.promptTokens, cached: usage.cachedTokens, completion: usage.completionTokens, reasoning: usage.reasoningTokens } } : {};
    const store = async (outcome: typeof result) =>
      executor.execute(
        'receipt.store_extraction',
        {
          receiptId: request.receiptId,
          fileId: request.fileId,
          provider: request.provider,
          model: request.model,
          modelDigest: digest,
          ...(openAi && { providerHost: new URL(request.url).host }),
          ...billed,
          pipelineVersion: extractor === undefined ? UNREAD_PIPELINE : assignTried ? `${extractor.version}-assign${extractor.assignVersion ?? '0'}` : extractor.version,
          durationMs: Math.round(performance.now() - started),
          result: outcome,
          ...furtherIds(request),
          ...(assignFailed && { assignFailed: true }),
          ...(request.replaces !== undefined && { replaces: request.replaces }),
          ...(outcome.status === 'read' && jointVersion !== undefined && { rulesVersion: jointVersion, ...(nameGuess !== undefined && { supplierNameGuess: nameGuess }) }),
        },
        as,
      );
    // The model failed on a first reading and the rules read something useful: the receipt gets the values of the rules, and the run says why the model did not read.
    const storeRulesInstead = async (failure: ModelFailureCode) => {
      if (rules === undefined || request.replaces !== undefined) return undefined;
      const { supplierName: _guess, ...fields } = rules.prediction.fields;
      if (!rulesUseful(fields)) return undefined;
      return executor.execute(
        'receipt.store_extraction',
        {
          receiptId: request.receiptId,
          fileId: request.fileId,
          method: 'rules',
          pipelineVersion: rules.version,
          durationMs: Math.round(performance.now() - started),
          result: { status: 'read', prediction: { fields } },
          ...furtherIds(request),
          modelFailure: failure,
          // The model that failed was billed all the same: the run keeps what it cost, so that the month shows it (ADR-0063 point 6).
          ...billed,
          ...(nameGuess !== undefined && { supplierNameGuess: nameGuess }),
        },
        as,
      );
    };
    // The values of the rules when they can be stored; else the failed run of the model, as before.
    const failedRun = async (failure: ModelFailureCode) => {
      const instead = await storeRulesInstead(failure);
      return instead !== undefined && instead.status === 'executed' ? instead : store({ status: 'failed', failure });
    };
    let stored;
    if (result.status === 'failed') stored = await failedRun(result.failure);
    else {
      stored = await store(result);
      // An answer the command cannot take (a value outside what a receipt can hold) is a failed run, not a lost one.
      if (stored.status === 'rejected') {
        result = { status: 'failed', failure: 'invalid_output' };
        stored = await failedRun('invalid_output');
      }
    }
    this.#log(
      stored.status === 'executed'
        ? `[extraction] run stored (${(stored.output as { outcome: string }).outcome}${result.status === 'failed' ? `, ${result.failure}` : ''})`
        : '[extraction] a run was refused by the command layer',
    );
  }
}
