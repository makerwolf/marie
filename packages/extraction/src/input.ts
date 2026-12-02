import type { Prediction } from './schema.js';

export type ExtractorLocation = 'local' | 'cloud';

export interface ExtractorInput {
  /** Where the file came from, when it came from a file. The extractor does not read it. */
  readonly path?: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

/** What an extractor looks like from outside (the benchmark's `Extractor` has the same shape). */
export interface Extractor {
  readonly id: string;
  readonly version: string;
  readonly location: ExtractorLocation;
  extract(file: ExtractorInput): Promise<Prediction>;
  prepare?(): Promise<void>;
  describe?(): Readonly<Record<string, unknown>>;
}
