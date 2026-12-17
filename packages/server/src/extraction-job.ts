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
import { lineSubjectsOf, type ExtractionPort, type ExtractionRequest, type ModelExtractionRequest, type ModelFailureCode, type ProbeFailure, type ProbeResult, type RulesExtractionRequest } from '@marie/receipts';
import type { ExtractOptions, PdfTextEvidence, Prediction, TextSource } from '@marie/extraction';
import { ExternalCallError, ExternalCallGate, externalCalls } from './external-calls.js';
import { isolatedOcr, isolatedPdf } from './pdf-isolation.js';

/** What the job needs of an extractor (`@marie/extraction` `OllamaVisionExtractor` fits it). */
export interface JobExtractor {
  /** The version string of prompt, schema and post-processing; stored with every run. */
  readonly version: string;
  /** `options.text`: the text of the document, read once by the job beside the model (a text layer or a recognition); absent: the extractor reads it itself. */
  extract(file: { readonly bytes: Uint8Array; readonly mimeType: string }, options?: ExtractOptions): Promise<Prediction>;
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
  /** Reads the text and its layout of a PDF for the rules. Default: the isolated PDF process (docs/spikes/0039). Tests hand in their own. */
  readonly pdfText?: (bytes: Uint8Array) => Promise<PdfTextEvidence>;
  /**
   * Reads the text of a scan or photo, or of a PDF without a text layer, by text recognition (ADR-0059, ADR-0060 slice 4). Default: the isolated child process
   * with the model files of `ocrDirectory`. Tests hand in their own; with it the text recognition counts as there.
   */
  readonly ocrText?: (bytes: Uint8Array, mimeType: string) => Promise<PdfTextEvidence>;
}

/** The text of a document and where it came from. */
interface TextRead {
  readonly source: TextSource;
  readonly evidence: PdfTextEvidence;
}

/** Why no text could be had: the PDF could not be opened, the recognition failed, or there is none (a photo without the model files). */
type TextFailure = 'pdf' | 'recognition' | 'unavailable';

/** Pages the text recognition reads: as many as the model sees. */
const OCR_PAGES = 3;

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

/** The fields of a reading by rules that make it worth storing (ADR-0060): the same test for a reading without a model and for one next to a model that failed. A copy of `rulesUseful` of `@marie/extraction` (this file does not load that package at start); a test holds them together. */
export function rulesUseful(fields: object): boolean {
  return ['gross', 'issueDate', 'documentNumber', 'supplierVatId'].some((name) => (fields as Record<string, { value?: unknown } | undefined>)[name]?.value != null);
}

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
  readonly #queue: ModelExtractionRequest[] = [];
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

  /** Resolves when both queues are empty and nothing works (tests wait for it). */
  async idle(): Promise<void> {
    while (this.#working || this.#rulesWorking || this.#queue.length > 0 || this.#rulesQueue.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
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
  async #textOf(bytes: Uint8Array, mimeType: string): Promise<TextRead | TextFailure> {
    const { hasUsableText } = await import('@marie/extraction');
    let layer: PdfTextEvidence | undefined;
    if (mimeType === 'application/pdf') {
      try {
        layer = await (this.#options.pdfText ?? ((data: Uint8Array) => isolatedPdf.text(data)))(bytes);
      } catch {
        return 'pdf';
      }
      if (hasUsableText(layer.layout)) return { source: 'text_layer', evidence: layer };
    }
    if (!(await this.textRecognition())) return layer === undefined ? 'unavailable' : { source: 'text_layer', evidence: layer };
    try {
      const recognise = this.#options.ocrText ?? (async (data: Uint8Array, type: string) => (await this.#ocr()).read({ bytes: data, mimeType: type, maxPages: OCR_PAGES }));
      return { source: 'ocr', evidence: await recognise(bytes, mimeType) };
    } catch {
      return 'recognition';
    }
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
    const bytes = await files.read(request.organizationId, request.storageKey).catch(() => undefined);
    if (bytes === undefined) {
      this.#log('[extraction] rules: the file could not be read');
      return;
    }
    let prediction: Prediction;
    let version: string;
    try {
      const text = await this.#textOf(bytes, request.mimeType);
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
  async #assign(extractor: JobExtractor, subjects: readonly (string | null)[], request: ModelExtractionRequest): Promise<{ tried: boolean; categories: (string | null)[] }> {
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
    // The reading of the text by rules (ADR-0060 slices 3 and 4): the text is read beside the model, the rules run after its call, and a failing model still leaves them.
    let rules: { prediction: Prediction; version: string; jointBase: string } | undefined;
    // The merge of the two readings; absent when the rules read nothing or the merge failed (the model then stands alone, as before).
    let jointVersion: string | undefined;
    let text: Promise<TextRead | TextFailure> | undefined;
    try {
      const bytes = await files.read(request.organizationId, request.storageKey).catch(() => undefined);
      if (bytes === undefined) result = { status: 'failed', failure: 'file_unreadable' };
      else {
        // One reading of the text per document: the same promise goes to the rules and to the extractor's check of the model's values.
        text = this.#textOf(bytes, request.mimeType);
        const handed = text.then((read) => (typeof read === 'string' ? null : { source: read.source, lines: read.evidence.lines, layout: read.evidence.layout }));
        extractor = await this.#extractorFor(request.url, request.model);
        let prediction = await extractor.extract({ bytes, mimeType: request.mimeType }, { text: handed });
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
    const store = async (outcome: typeof result) =>
      executor.execute(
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
          modelFailure: failure,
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
