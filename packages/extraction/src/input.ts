import type { LayoutLine } from './ollama-vision/layout.js';
import type { Prediction } from './schema.js';

/** The text of a document, with where it came from: the text layer of a PDF or the text recognition of a scan or photo. */
export interface TextOfDocument {
  readonly source: 'text_layer' | 'ocr';
  readonly lines: readonly string[];
  readonly layout: readonly LayoutLine[];
}

/** What a caller that has read the document's text already hands to an extractor, so that the text is read once (ADR-0060 slice 4). */
export interface ExtractOptions {
  /** The text of the document (null: none could be read). Awaited after the model's call, never before it. Absent: the extractor reads the text itself. */
  readonly text?: Promise<TextOfDocument | null>;
}

export type ExtractorLocation = 'local' | 'cloud';

export interface ExtractorInput {
  /** Where the file came from, when it came from a file. The extractor does not read it. */
  readonly path?: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  /** A PDF only: the pages of the file that belong to the document (1-based, inclusive); absent: all of them (ADR-0066). */
  readonly pages?: { readonly from: number; readonly to: number } | undefined;
  /** The further files of the same document, in order (ADR-0065): their pages follow the pages of `bytes`. */
  readonly further?: readonly { readonly bytes: Uint8Array; readonly mimeType: string; readonly pages?: { readonly from: number; readonly to: number } | undefined }[];
}

/** What an extractor looks like from outside (the benchmark's `Extractor` has the same shape). */
export interface Extractor {
  readonly id: string;
  readonly version: string;
  readonly location: ExtractorLocation;
  extract(file: ExtractorInput, options?: ExtractOptions): Promise<Prediction>;
  prepare?(): Promise<void>;
  describe?(): Readonly<Record<string, unknown>>;
}
