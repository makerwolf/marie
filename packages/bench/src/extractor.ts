import type { ExtractOptions, ExtractorInput as BaseExtractorInput, ModelUsage } from '@marie/extraction';
import type { Prediction } from './schema.js';

export type { ModelUsage };

export type ExtractorLocation = 'local' | 'cloud';

export interface ExtractorInput extends BaseExtractorInput {
  readonly path: string;
}

/** A pipeline variant under test. Cloud extractors only ever see synthetic data sets (see run.ts). */
export interface Extractor {
  readonly id: string;
  readonly version: string;
  readonly location: ExtractorLocation;
  /** The host name a non-local extractor sends documents to (lower case, no port). A private data set may be sent only to a host its manifest names (`allowedHosts`). */
  readonly host?: string;
  /** `options.text`: the text of the document, read once by the caller (the joint extractor); absent: the extractor reads it itself. */
  extract(file: ExtractorInput, options?: ExtractOptions): Promise<Prediction>;
  /**
   * Optional. When present the runner calls it instead of `extract` and records `usage` (the token counts of a model
   * behind an API) with the document; `null` where the extractor has none. An extractor without it is unchanged.
   */
  extractWithUsage?(file: ExtractorInput, options?: ExtractOptions): Promise<{ readonly prediction: Prediction; readonly usage: ModelUsage | null }>;
  /**
   * Optional. Called once by the runner before the first document (after the
   * privacy guard); a rejection aborts the run. For checks that must not be
   * repeated per document, such as "is this model really local".
   */
  prepare?(): Promise<void>;
  /** Optional. Called after the run; recorded in the result file (model digest, options ...). Must hold no document content. */
  describe?(): Readonly<Record<string, unknown>>;
}
