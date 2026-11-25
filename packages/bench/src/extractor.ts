import type { Prediction } from './schema.js';

export type ExtractorLocation = 'local' | 'cloud';

export interface ExtractorInput {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

/** A pipeline variant under test. Cloud extractors only ever see synthetic data sets (see run.ts). */
export interface Extractor {
  readonly id: string;
  readonly version: string;
  readonly location: ExtractorLocation;
  extract(file: ExtractorInput): Promise<Prediction>;
}
