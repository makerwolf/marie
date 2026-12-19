import type { Dataset } from '../dataset.js';
import type { Extractor } from '../extractor.js';
import { createOllamaVision, type OcrPort, type OllamaVisionOptions } from '@marie/extraction';
import { createJointExtractor } from './joint.js';
import { createOpenAiVisionExtractor, type OpenAiBenchOptions } from './openai-vision.js';
import { createOracle } from './oracle.js';
import { createPdfTextBaseline } from './pdf-text-baseline.js';
import { createTextRulesExtractor, readDocumentText, type TextRulesBenchOptions } from './text-rules.js';

export const EXTRACTOR_IDS = ['oracle', 'pdf-text-baseline', 'ollama-vision', 'openai-vision', 'text-rules', 'joint'] as const;

/** Options only some extractors use. */
export interface ExtractorConfig {
  readonly ollama?: Partial<OllamaVisionOptions>;
  /** `openai-vision` (and `joint` with `reader: 'openai'`); the token comes from the caller's environment. */
  readonly openai?: OpenAiBenchOptions;
  /** `joint`: which model reader is merged with the rules. Default `ollama`. */
  readonly reader?: 'ollama' | 'openai';
  readonly textRules?: TextRulesBenchOptions;
  /** The text recognition: `text-rules` reads documents without usable text through it; `joint` recognises each document once and shares it (ADR-0060 slice 4). */
  readonly ocr?: OcrPort;
}

export function createExtractor(id: string, dataset: Dataset, config: ExtractorConfig = {}): Extractor {
  switch (id) {
    case 'oracle':
      return createOracle(dataset);
    case 'pdf-text-baseline':
      return createPdfTextBaseline();
    case 'ollama-vision': {
      const { model, network, ...rest } = config.ollama ?? {};
      if (network !== undefined && network !== 'loopback') {
        throw new Error('ollama-vision in @marie/bench only runs locally with network: "loopback".');
      }
      if (model === undefined) throw new Error('ollama-vision needs --model <tag>, for example --model qwen3-vl:8b-instruct');
      return createOllamaVision({ ...rest, model, network: 'loopback' });
    }
    case 'openai-vision':
      return createOpenAiVisionExtractor({ ...config.openai, ...(config.ocr === undefined ? {} : { ocr: config.ocr }) });
    case 'text-rules': {
      const options = config.textRules ?? {};
      return createTextRulesExtractor(options.ownVat ?? [], options.companyName !== false, config.ocr);
    }
    case 'joint':
      // the rules and the model of the same options as each alone, merged field by field as the server does
      return createJointExtractor(createExtractor(config.reader === 'openai' ? 'openai-vision' : 'ollama-vision', dataset, config), createExtractor('text-rules', dataset, config), (file) => readDocumentText(file, config.ocr));
    default:
      throw new Error(`Unknown extractor "${id}". Available: ${EXTRACTOR_IDS.join(', ')}`);
  }
}
