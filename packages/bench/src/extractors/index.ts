import type { Dataset } from '../dataset.js';
import type { Extractor } from '../extractor.js';
import { createOracle } from './oracle.js';
import { createPdfTextBaseline } from './pdf-text-baseline.js';

export const EXTRACTOR_IDS = ['oracle', 'pdf-text-baseline'] as const;

export function createExtractor(id: string, dataset: Dataset): Extractor {
  switch (id) {
    case 'oracle':
      return createOracle(dataset);
    case 'pdf-text-baseline':
      return createPdfTextBaseline();
    default:
      throw new Error(`Unknown extractor "${id}". Available: ${EXTRACTOR_IDS.join(', ')}`);
  }
}
