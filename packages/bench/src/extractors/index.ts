import type { Dataset } from '../dataset.js';
import type { Extractor } from '../extractor.js';
import { createOllamaVision, type OllamaVisionOptions } from './ollama-vision/index.js';
import { createOracle } from './oracle.js';
import { createPdfTextBaseline } from './pdf-text-baseline.js';

export const EXTRACTOR_IDS = ['oracle', 'pdf-text-baseline', 'ollama-vision'] as const;

/** Options only some extractors use. */
export interface ExtractorConfig {
  readonly ollama?: Partial<OllamaVisionOptions>;
}

export function createExtractor(id: string, dataset: Dataset, config: ExtractorConfig = {}): Extractor {
  switch (id) {
    case 'oracle':
      return createOracle(dataset);
    case 'pdf-text-baseline':
      return createPdfTextBaseline();
    case 'ollama-vision': {
      const { model, ...rest } = config.ollama ?? {};
      if (model === undefined) throw new Error('ollama-vision needs --model <tag>, for example --model qwen3-vl:8b-instruct');
      return createOllamaVision({ model, ...rest });
    }
    default:
      throw new Error(`Unknown extractor "${id}". Available: ${EXTRACTOR_IDS.join(', ')}`);
  }
}
