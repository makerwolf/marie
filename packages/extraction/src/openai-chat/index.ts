/**
 * `openai-vision`: page images to a vision model behind an OpenAI-compatible API (ADR-0063), the same prompts, schema,
 * conversion and confidence as `ollama-vision`. The pages go as data URLs (never an external URL); the answer is
 * validated and scored by MARIE's own code. The token goes into the client's header only.
 */
import type { ExtractOptions, Extractor, ExtractorInput } from '../input.js';
import { PredictionSchema, type Prediction } from '../schema.js';
import type { OcrPort } from '../ocr/index.js';
import { inProcessPdf, type PdfProcessor } from '../ollama-vision/pdf-port.js';
import { buildEvidence, withConfidence, type TextEvidence } from '../ollama-vision/confidence.js';
import { convert } from '../ollama-vision/convert.js';
import { taxNoteOf } from '../ollama-vision/tax-note.js';
import { DEFAULT_RENDER, prepareImage, renderDocument, type RenderedPages } from '../ollama-vision/render.js';
import { extractorVersion, INTERMEDIATE_JSON_SCHEMA, IntermediateSchema, POSTPROCESS_VERSION, PROMPT_VERSION, PROMPTS, SCHEMA_VERSION, userPrompt } from '../ollama-vision/spec.js';
import { OpenAiChatError, OpenAiClient, withUsage, type ChatUsage, type OpenAiNetwork } from './client.js';
import { applyAssignAnswer, ASSIGN_TIMEOUT_MS_OPENAI as ASSIGN_TIMEOUT_MS, ASSIGN_VERSION, ASSIGN_SYSTEM_PROMPT, assignSchema, assignUserPrompt, planAssign, readAssignAnswer, type AssignCandidate } from '../ollama-vision/assign.js';

export { OpenAiChatError, OpenAiClient, isPublicAddress, withUsage, type ChatUsage as ModelUsage, type OpenAiErrorCode, type OpenAiNetwork } from './client.js';

export interface OpenAiVisionOptions {
  readonly baseUrl: string;
  readonly model: string;
  /** The bearer token; never put into an error, a description or a result. */
  readonly token?: string;
  /** `public` (https, the filtered lookup), `private` or `loopback` (http allowed). */
  readonly network: OpenAiNetwork;
  /** Aborted: the requests of the client are closed (the check of a provider that ran out of time). */
  readonly signal?: AbortSignal;
  /** Sent as `reasoning_effort` only when set. The right value differs per model (ADR-0063 section 2). */
  readonly reasoningEffort?: string;
  readonly maxPages?: number;
  readonly maxLongSide?: number;
  /** Per document, milliseconds, retries included. */
  readonly timeoutMs?: number;
  /** Reasoning tokens count against it. */
  readonly maxTokens?: number;
  readonly seed?: number;
  readonly promptVersion?: string;
  readonly pdf?: PdfProcessor;
  readonly ocr?: OcrPort;
  /** For tests: the DNS resolver and the wait between retries of the client. */
  readonly resolve?: ConstructorParameters<typeof OpenAiClient>[0]['resolve'];
  readonly sleep?: (ms: number) => Promise<void>;
}

export const OPENAI_DEFAULTS = {
  maxPages: DEFAULT_RENDER.maxPages,
  maxLongSide: DEFAULT_RENDER.maxLongSide,
  timeoutMs: 180_000,
  maxTokens: 4_096,
  seed: 42,
} as const;

export interface OpenAiReading {
  readonly prediction: Prediction;
  readonly usage: ChatUsage;
  /** Requests made for the answer (more than one after a retry). */
  readonly attempts: number;
}

export interface OpenAiVisionExtractor extends Extractor {
  prepare(): Promise<void>;
  extractWithUsage(file: ExtractorInput, options?: ExtractOptions): Promise<OpenAiReading>;
  /**
   * The second step (ADR-0057 section 3) with the same client and model: one text-only call for all subjects of a receipt, one candidate id or null per subject. `onUsage` gets what the provider
   * reported, also for a call whose answer was no use (the error carries it too).
   */
  assign(subjects: readonly (string | null)[], candidates: readonly AssignCandidate[], hint?: string | null, onUsage?: (usage: ChatUsage) => void): Promise<(string | null)[]>;
  readonly assignVersion: string;
  describe(): Record<string, unknown>;
}

/** The schema of the Ollama `format` with `additionalProperties: false` on every object, as a strict `json_schema` needs it. */
function strictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (schema === null || typeof schema !== 'object') return schema;
  const copy = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, strictSchema(v)]));
  return copy['type'] === 'object' ? { ...copy, additionalProperties: false } : copy;
}
const STRICT_SCHEMA = strictSchema(INTERMEDIATE_JSON_SCHEMA);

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

const dataUrl = (image: Buffer): string => `data:${image[0] === 0xff && image[1] === 0xd8 ? 'image/jpeg' : 'image/png'};base64,${image.toString('base64')}`;

export function createOpenAiVision(options: OpenAiVisionOptions): OpenAiVisionExtractor {
  if (options.model.trim() === '') throw new Error('No model given.');
  const client = new OpenAiClient({
    baseUrl: options.baseUrl,
    network: options.network,
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const maxPages = options.maxPages ?? OPENAI_DEFAULTS.maxPages;
  const maxLongSide = options.maxLongSide ?? OPENAI_DEFAULTS.maxLongSide;
  const timeoutMs = options.timeoutMs ?? OPENAI_DEFAULTS.timeoutMs;
  const maxTokens = options.maxTokens ?? OPENAI_DEFAULTS.maxTokens;
  const seed = options.seed ?? OPENAI_DEFAULTS.seed;
  const promptVersion = options.promptVersion ?? PROMPT_VERSION;
  const reasoningEffort = options.reasoningEffort === undefined || options.reasoningEffort === '' ? undefined : options.reasoningEffort;
  const pdfProcessor = options.pdf ?? inProcessPdf;
  const ocr = options.ocr;
  const systemPrompt = PROMPTS[promptVersion];
  if (systemPrompt === undefined) throw new Error(`unknown prompt version "${promptVersion}" (available: ${Object.keys(PROMPTS).join(', ')})`);
  if (!(maxPages >= 1) || !(maxLongSide >= 64) || !(timeoutMs > 0) || !(maxTokens >= 1)) throw new Error('invalid openai-vision options');

  const extractor: OpenAiVisionExtractor = {
    id: `openai-vision:${options.model}`,
    version: 'openai-' + extractorVersion(promptVersion) + (ocr === undefined ? '' : `-ocr:${ocr.version}`),
    location: options.network === 'public' ? 'cloud' : 'local',
    assignVersion: ASSIGN_VERSION,

    async assign(subjects, candidates, hint, onUsage) {
      const plan = planAssign(subjects, candidates, hint);
      const { asked, listed, said } = plan;
      if (asked.length === 0 || listed.length === 0) return plan.result;
      const reply = await client.chat(
        {
          model: options.model,
          messages: [
            { role: 'system', content: ASSIGN_SYSTEM_PROMPT },
            { role: 'user', content: assignUserPrompt(asked.map((entry) => entry.text), listed, said === '' ? null : said) },
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'category_assignment', schema: strictSchema(assignSchema(asked.length, listed.length)), strict: true } },
          temperature: 0,
          seed,
          max_tokens: maxTokens,
          ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
        },
        ASSIGN_TIMEOUT_MS,
      ).catch((error: unknown) => {
        if (error instanceof OpenAiChatError && error.usage !== undefined) onUsage?.(error.usage);
        throw error;
      });
      onUsage?.(reply.usage);
      let answers: (number | null)[];
      try {
        answers = readAssignAnswer(reply.content, asked.length, listed.length);
      } catch {
        throw withUsage(new OpenAiChatError('not_json', 'the assigning answer is not the expected JSON'), reply.usage);
      }
      return applyAssignAnswer(plan, answers);
    },

    async prepare() {
      const models = await client.models();
      if (!models.includes(options.model)) throw new OpenAiChatError('model_unavailable', `the model "${options.model}" is not in the list of the server (${models.length} models listed)`);
    },

    describe() {
      return {
        model: options.model,
        baseUrl: client.url.origin + client.url.pathname.replace(/\/+$/, ''),
        host: client.host,
        network: client.network,
        reasoningEffort: reasoningEffort ?? 'not sent',
        promptVersion,
        schemaVersion: SCHEMA_VERSION,
        postprocessVersion: POSTPROCESS_VERSION,
        ocr: ocr?.version ?? null,
        options: { temperature: 0, seed, max_tokens: maxTokens, response_format: 'json_schema (strict)', stream: false },
        render: { maxPages, maxLongSide },
        timeoutMs,
      };
    },

    async extract(file, extra) {
      return (await extractor.extractWithUsage(file, extra)).prediction;
    },

    async extractWithUsage(file: ExtractorInput, extra?: ExtractOptions): Promise<OpenAiReading> {
      let pages: RenderedPages;
      let evidence: TextEvidence | null = null;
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
      let usage: ChatUsage;
      let attempts: number;
      let ocrSettled = recognised === undefined;
      try {
        const reply = await client.chat(
          {
            model: options.model,
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [{ type: 'text', text: userPrompt(pages.images.length, pages) }, ...pages.images.map((image) => ({ type: 'image_url', image_url: { url: dataUrl(image) } }))],
              },
            ],
            response_format: { type: 'json_schema', json_schema: { name: 'receipt_reading', schema: STRICT_SCHEMA, strict: true } },
            temperature: 0,
            seed,
            max_tokens: maxTokens,
            ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
          },
          timeoutMs,
        );
        usage = reply.usage;
        attempts = reply.attempts;
        let json: unknown;
        try {
          json = parseModelJson(reply.content);
        } catch {
          throw withUsage(new OpenAiChatError('not_json', 'the model output is not valid JSON'), usage);
        }
        const intermediate = IntermediateSchema.safeParse(json);
        if (!intermediate.success) {
          throw withUsage(new OpenAiChatError('not_json', 'the model output does not match the schema: ' + intermediate.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')), usage);
        }
        intermediateData = intermediate.data;
        if (recognised !== undefined) {
          evidence = await recognised;
          ocrSettled = true;
        }
      } finally {
        if (!ocrSettled && ocrAbort !== undefined) {
          ocrAbort.abort();
          await recognised;
        }
      }
      const converted = convert(intermediateData);
      const prediction = withConfidence(converted, evidence);
      const taxNote = evidence?.source !== 'text_layer' ? null : taxNoteOf(evidence.upper);
      return {
        prediction: PredictionSchema.parse(taxNote === null ? prediction : { ...prediction, fields: { ...prediction.fields, taxNote: { value: taxNote, confidence: 1, reasons: ['grounded'] } } }),
        usage,
        attempts,
      };
    },
  };
  return extractor;
}
