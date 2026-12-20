/**
 * `ollama-vision`: page images to a local vision-language model through
 * Ollama, schema-constrained JSON out, interpretation and confidence in code.
 * See docs/spikes/0009-ollama-extractor-notes.md.
 */
import type { ExtractOptions, Extractor, ExtractorInput } from '../input.js';
import { PredictionSchema, type Prediction } from '../schema.js';
import type { OcrPort } from '../ocr/index.js';
import { inProcessPdf, type PdfProcessor } from './pdf-port.js';
import { buildEvidence, withConfidence, type TextEvidence } from './confidence.js';
import { assertNotCloudModelName, DEFAULT_OLLAMA_URL, OllamaClient, OllamaError, verifyLocalModel, type OllamaNetwork, type VerifiedModel } from './client.js';
import { assignCategories, ASSIGN_VERSION, type AssignCandidate } from './assign.js';
import { convert } from './convert.js';
import { taxNoteOf } from './tax-note.js';
import { DEFAULT_RENDER, prepareImage, renderDocument, type RenderedPages } from './render.js';
import { extractorVersion, INTERMEDIATE_JSON_SCHEMA, IntermediateSchema, POSTPROCESS_VERSION, PROMPT_VERSION, PROMPTS, SCHEMA_VERSION, userPrompt } from './spec.js';

export { DEFAULT_OLLAMA_URL } from './client.js';
export { OllamaClient, hasRemoteMarker, isPrivateAddress } from './client.js';

export interface OllamaVisionOptions {
  readonly model: string;
  readonly baseUrl?: string;
  /** Where the Ollama may be: `loopback` (default, this machine only) or `private` (also the local network). */
  readonly network?: OllamaNetwork;
  readonly maxPages?: number;
  readonly maxLongSide?: number;
  /** Per document, milliseconds. */
  readonly timeoutMs?: number;
  readonly numCtx?: number;
  readonly numPredict?: number;
  readonly seed?: number;
  readonly keepAlive?: string;
  /** Prompt version (spec.ts `PROMPTS`); default: the current one. Older versions exist to measure a prompt change on its own. */
  readonly promptVersion?: string;
  /** Where PDFs are opened and rendered; default: pdfjs in this process. The server passes a child-process variant. */
  readonly pdf?: PdfProcessor;
  /** Reads the text of scans and photos to check the values of the model against (ADR-0059); absent: such a document stays unchecked. */
  readonly ocr?: OcrPort;
}

export const OLLAMA_DEFAULTS = {
  maxPages: DEFAULT_RENDER.maxPages,
  maxLongSide: DEFAULT_RENDER.maxLongSide,
  timeoutMs: 180_000,
  numCtx: 16_384,
  numPredict: 2_048,
  seed: 42,
  keepAlive: '10m',
} as const;

function parseModelJson(content: string): unknown {
  const trimmed = content.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('not JSON');
  }
}

export interface OllamaVisionExtractor extends Extractor {
  prepare(): Promise<void>;
  /** The second step (ADR-0057 section 3): one candidate id or null per subject; one text-only call. Throws what the client throws. */
  assign(subjects: readonly (string | null)[], candidates: readonly AssignCandidate[], hint?: string | null): Promise<(string | null)[]>;
  /** The version of the assigning step; part of what a stored run was made with. */
  readonly assignVersion: string;
  describe(): Record<string, unknown>;
}

export function createOllamaVision(options: OllamaVisionOptions): OllamaVisionExtractor {
  // Both checks run at construction: a bad configuration never reaches a document.
  assertNotCloudModelName(options.model);
  const client = new OllamaClient(options.baseUrl ?? DEFAULT_OLLAMA_URL, options.network ?? 'loopback');
  const maxPages = options.maxPages ?? OLLAMA_DEFAULTS.maxPages;
  const maxLongSide = options.maxLongSide ?? OLLAMA_DEFAULTS.maxLongSide;
  const timeoutMs = options.timeoutMs ?? OLLAMA_DEFAULTS.timeoutMs;
  const numCtx = options.numCtx ?? OLLAMA_DEFAULTS.numCtx;
  const numPredict = options.numPredict ?? OLLAMA_DEFAULTS.numPredict;
  const seed = options.seed ?? OLLAMA_DEFAULTS.seed;
  const keepAlive = options.keepAlive ?? OLLAMA_DEFAULTS.keepAlive;
  const promptVersion = options.promptVersion ?? PROMPT_VERSION;
  const pdfProcessor = options.pdf ?? inProcessPdf;
  const ocr = options.ocr;
  const systemPrompt = PROMPTS[promptVersion];
  if (systemPrompt === undefined) throw new Error(`unknown prompt version "${promptVersion}" (available: ${Object.keys(PROMPTS).join(', ')})`);
  if (!(maxPages >= 1) || !(maxLongSide >= 64) || !(timeoutMs > 0)) throw new Error('invalid ollama-vision options');

  let verification: Promise<VerifiedModel> | undefined;
  // A failed check is not kept: a long-lived server must be able to try again once Ollama is up or the model is installed.
  const verified = (): Promise<VerifiedModel> =>
    (verification ??= verifyLocalModel(client, options.model).catch((error: unknown) => {
      verification = undefined;
      throw error;
    }));
  let verifiedModel: VerifiedModel | undefined;

  const extractor: OllamaVisionExtractor = {
    id: `ollama-vision:${options.model}`,
    version: extractorVersion(promptVersion) + (ocr === undefined ? '' : `-ocr:${ocr.version}`),
    location: 'local',
    assignVersion: ASSIGN_VERSION,

    async assign(subjects, candidates, hint) {
      const model = await verified();
      verifiedModel = model;
      return assignCategories(client, model, subjects, candidates, { seed, keepAlive, hint: hint ?? null });
    },

    async prepare() {
      verifiedModel = await verified();
    },

    describe() {
      return {
        model: options.model,
        modelTag: verifiedModel?.tag ?? null,
        modelDigest: verifiedModel?.digest ?? null,
        ollamaVersion: verifiedModel?.ollamaVersion ?? null,
        baseUrl: client.url.origin,
        network: client.network,
        promptVersion,
        schemaVersion: SCHEMA_VERSION,
        postprocessVersion: POSTPROCESS_VERSION,
        ocr: ocr?.version ?? null,
        options: { temperature: 0, seed, num_ctx: numCtx, num_predict: numPredict, think: verifiedModel?.sendThinkFalse === true ? false : 'not sent', keep_alive: keepAlive },
        render: { maxPages, maxLongSide },
        timeoutMs,
      };
    },

    async extract(file: ExtractorInput, extra?: ExtractOptions): Promise<Prediction> {
      const model = await verified();
      verifiedModel = model;
      let pages: RenderedPages;
      let evidence: TextEvidence | null = null;
      // The caller read the text already (the job: once, for the rules and for this check): it is awaited after the model's call, a failure of it is no text.
      const handed = extra?.text;
      // A document of several files (ADR-0065): its pages are counted through; the text is read by the caller only (`handed`), the extractor reads none itself.
      const several = (file.further !== undefined && file.further.length > 0) || file.pages !== undefined;
      if (several) {
        pages = await renderDocument([file, ...(file.further ?? [])], { maxPages, maxLongSide }, pdfProcessor);
      } else if (file.mimeType === 'application/pdf') {
        pages = await pdfProcessor.render(file.bytes, { maxPages, maxLongSide });
        if (handed === undefined) {
          try {
            const text = await pdfProcessor.text(file.bytes);
            evidence = buildEvidence(text.lines, text.layout);
          } catch {
            evidence = null;
          }
        }
      } else if (file.mimeType === 'image/jpeg' || file.mimeType === 'image/png') {
        pages = await prepareImage(file.bytes, { maxPages, maxLongSide });
      } else {
        throw new Error(`unsupported file type ${file.mimeType}`);
      }
      // A scan or photo has no text of its own: the text recognition reads it while the model works. It never fails a run.
      const ocrAbort = handed === undefined && !several && evidence === null && ocr !== undefined ? new AbortController() : undefined;
      const recognised =
        handed !== undefined
          ? handed.then(
              (text) => (text === null ? null : buildEvidence(text.lines, text.layout, text.source)),
              () => null,
            )
          : ocrAbort === undefined || ocr === undefined
            ? undefined
            : ocr.read({ bytes: file.bytes, mimeType: file.mimeType, maxPages }, ocrAbort.signal).then(
                (text) => buildEvidence(text.lines, text.layout, 'ocr'),
                () => null,
              );
      let intermediateData: ReturnType<typeof IntermediateSchema.parse>;
      let ocrSettled = recognised === undefined;
      try {
        const reply = await client.chat(
          {
            model: model.tag,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt(pages.images.length, pages), images: pages.images.map((b) => b.toString('base64')) },
            ],
            format: INTERMEDIATE_JSON_SCHEMA,
            ...(model.sendThinkFalse ? { think: false } : {}),
            options: { temperature: 0, seed, num_ctx: numCtx, num_predict: numPredict },
            keep_alive: keepAlive,
          },
          timeoutMs,
        );
        if (reply.doneReason === 'length') throw new OllamaError('model output was cut off (token limit)');
        let json: unknown;
        try {
          json = parseModelJson(reply.content);
        } catch {
          throw new OllamaError('model output is not valid JSON');
        }
        const intermediate = IntermediateSchema.safeParse(json);
        if (!intermediate.success) {
          throw new OllamaError('model output does not match the schema: ' + intermediate.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        }
        intermediateData = intermediate.data;
        if (recognised !== undefined) {
          evidence = await recognised;
          ocrSettled = true;
        }
      } finally {
        if (!ocrSettled && ocrAbort !== undefined) {
          ocrAbort.abort();
          // Wait for the aborted OCR worker to exit so no detached child outlives a failed extraction.
          await recognised;
        }
      }
      const converted = convert(intermediateData);
      const prediction = withConfidence(converted, evidence);
      // A note of the text layer, found in code; the model is not asked (ADR-0057 "A tax note on the document").
      const taxNote = evidence?.source !== 'text_layer' ? null : taxNoteOf(evidence.upper);
      return PredictionSchema.parse(taxNote === null ? prediction : { ...prediction, fields: { ...prediction.fields, taxNote: { value: taxNote, confidence: 1, reasons: ['grounded'] } } });
    },
  };
  return extractor;
}
