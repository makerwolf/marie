import { resolve } from 'node:path';
import type { Dataset } from '../dataset.js';
import type { Extractor } from '../extractor.js';
import { predictionFromReceipt } from '../schema.js';

/** Returns the truth with confidence 1. It proves the harness: it must score 100 %. */
export function createOracle(dataset: Dataset): Extractor {
  const truthByPath = new Map(dataset.documents.map((d) => [resolve(d.filePath), d.truth]));
  return {
    id: 'oracle',
    version: '1',
    location: 'local',
    async extract(file) {
      const truth = truthByPath.get(resolve(file.path));
      if (truth === undefined) throw new Error('oracle: file is not part of the data set');
      return predictionFromReceipt(truth, 1);
    },
  };
}
