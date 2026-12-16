import type { Dataset } from '../dataset.js';
import type { Extractor } from '../extractor.js';
import { createOllamaVision, type OllamaVisionOptions } from '@marie/extraction';
import { createOracle } from './oracle.js';
import { createPdfTextBaseline } from './pdf-text-baseline.js';
import { createTextRulesExtractor, type TextRulesBenchOptions } from './text-rules.js';

export const EXTRACTOR_IDS = ['oracle', 'pdf-text-baseline', 'ollama-vision', 'text-rules'] as const;

/** Options only some extractors use. */
export interface ExtractorConfig {
  readonly ollama?: Partial<OllamaVisionOptions>;
  readonly textRules?: TextRulesBenchOptions;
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
    case 'text-rules': {
      const options = config.textRules ?? {};
      return createTextRulesExtractor(options.ownVat ?? [], options.companyName !== false);
    }
    default:
      throw new Error(`Unknown extractor "${id}". Available: ${EXTRACTOR_IDS.join(', ')}`);
  }
}
