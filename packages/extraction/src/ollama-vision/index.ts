/**
 * `ollama-vision`: page images to a local vision-language model through
 * Ollama, schema-constrained JSON out, interpretation and confidence in code.
 * See docs/spikes/0009-ollama-extractor-notes.md.
 */
import type { Extractor, ExtractorInput } from '../input.js';
import { PredictionSchema, type Prediction } from '../schema.js';
import { DEFAULT_MAX_PDF_PAGES, textLinesFromItems } from '../pdf-text.js';
import { buildLines, layoutItemsFromContent, type LayoutLine } from './layout.js';
import { buildEvidence, withConfidence, type TextEvidence } from './confidence.js';
import { assertNotCloudModelName, DEFAULT_OLLAMA_URL, OllamaClient, OllamaError, verifyLocalModel, type OllamaNetwork, type VerifiedModel } from './client.js';
import { convert } from './convert.js';
import { DEFAULT_RENDER, openPdf, prepareImage, renderPdfPageOf, type RenderedPages } from './render.js';
import { extractorVersion, INTERMEDIATE_JSON_SCHEMA, IntermediateSchema, POSTPROCESS_VERSION, PROMPT_VERSION, PROMPTS, SCHEMA_VERSION, userPrompt } from './spec.js';

export { DEFAULT_OLLAMA_URL } from './client.js';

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
    version: extractorVersion(promptVersion),
    location: 'local',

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
        options: { temperature: 0, seed, num_ctx: numCtx, num_predict: numPredict, think: verifiedModel?.sendThinkFalse === true ? false : 'not sent', keep_alive: keepAlive },
        render: { maxPages, maxLongSide },
        timeoutMs,
      };
    },

    async extract(file: ExtractorInput): Promise<Prediction> {
      const model = await verified();
      verifiedModel = model;
      let pages: RenderedPages;
      let evidence: TextEvidence | null = null;
      if (file.mimeType === 'application/pdf') {
        const { pdf, destroy } = await openPdf(file.bytes);
        try {
          const images: Buffer[] = [];
          const renderCount = Math.min(pdf.numPages, maxPages);
          for (let n = 1; n <= renderCount; n++) {
            images.push(await renderPdfPageOf(pdf, n, maxLongSide));
          }
          pages = { images, totalPages: pdf.numPages };
          try {
            const textCount = Math.min(pdf.numPages, DEFAULT_MAX_PDF_PAGES);
            const lines: string[] = [];
            const layout: LayoutLine[] = [];
            for (let n = 1; n <= textCount; n++) {
              const page = await pdf.getPage(n);
              try {
                const content = await page.getTextContent();
                lines.push(...textLinesFromItems(content.items));
                layout.push(...buildLines(layoutItemsFromContent(content.items), n));
              } finally {
                page.cleanup();
              }
            }
            evidence = buildEvidence(lines, layout);
          } catch {
            evidence = null;
          }
        } finally {
          await destroy();
        }
      } else if (file.mimeType === 'image/jpeg' || file.mimeType === 'image/png') {
        pages = await prepareImage(file.bytes, { maxPages, maxLongSide });
      } else {
        throw new Error(`unsupported file type ${file.mimeType}`);
      }
      const reply = await client.chat(
        {
          model: model.tag,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt(pages.images.length), images: pages.images.map((b) => b.toString('base64')) },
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
      const converted = convert(intermediate.data);
      const prediction = withConfidence(converted, evidence);
      return PredictionSchema.parse(prediction);
    },
  };
  return extractor;
}
