/**
 * `text-rules`: the reader of PDF text by rules (ADR-0060), as an extractor of the benchmark. It needs to
 * know what is the organization's own, so that the own VAT id is not taken for the supplier's: given by
 * `--own-vat`, or taken from the set itself (`--own-vat-from-set`).
 */
import { hasUsableText, readByRules, readPdfText, TEXT_RULES_VERSION, vatIdsInText, type OcrPort, type PdfTextEvidence, type TextOfDocument } from '@marie/extraction';
import { readFile } from 'node:fs/promises';
import type { Dataset, Split } from '../dataset.js';
import type { Extractor, ExtractorInput } from '../extractor.js';
import type { Prediction } from '../schema.js';

export interface TextRulesBenchOptions {
  /** VAT ids of the organization; repeatable on the command line. */
  readonly ownVat?: readonly string[];
  /** Read the supplier's name from a company legal form (default true). */
  readonly companyName?: boolean;
}

/** The VAT id found in the most PDFs of the split, or none. Documents that cannot be read count for nothing. */
export async function mostCommonVatId(dataset: Dataset, split: Split | 'all'): Promise<string | undefined> {
  const counts = new Map<string, number>();
  for (const document of dataset.documents) {
    if ((split !== 'all' && document.entry.split !== split) || !document.filePath.toLowerCase().endsWith('.pdf')) continue;
    try {
      const evidence = await readPdfText(new Uint8Array(await readFile(document.filePath)));
      for (const id of new Set(vatIdsInText(evidence.layout.map((line) => line.text).join('\n')))) counts.set(id, (counts.get(id) ?? 0) + 1);
    } catch {
      // a PDF that cannot be read has no id to count
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The text of a document and where it came from (the same decision as the server's job: a text layer, else the recognition for a PDF without text and for an image). */
export async function readDocumentText(file: ExtractorInput, ocr: OcrPort | undefined): Promise<TextOfDocument | null> {
  let layer: PdfTextEvidence | undefined;
  if (file.mimeType === 'application/pdf') {
    try {
      layer = await readPdfText(file.bytes);
    } catch {
      return null;
    }
    if (hasUsableText(layer.layout)) return { source: 'text_layer', lines: layer.lines, layout: layer.layout };
  }
  if (ocr === undefined) return layer === undefined ? null : { source: 'text_layer', lines: layer.lines, layout: layer.layout };
  try {
    const text = await ocr.read({ bytes: file.bytes, mimeType: file.mimeType, maxPages: OCR_PAGES });
    return { source: 'ocr', lines: text.lines, layout: text.layout };
  } catch {
    return null;
  }
}

/** Pages the recognition reads: as many as the model sees (the server's number). */
const OCR_PAGES = 3;

/**
 * The rules over the text of a PDF; with `ocr` also over the recognised text of a scan, a photo and a PDF without text. A document whose text cannot be had gives no
 * statement. Handed a text by the joint extractor, it reads none itself, so that a document is recognised once.
 */
export function createTextRulesExtractor(own: readonly string[], companyName: boolean, ocr?: OcrPort): Extractor {
  const identity = { vatIds: [...own], ibans: [], names: [] };
  return {
    id: 'text-rules',
    version: ocr === undefined ? TEXT_RULES_VERSION : `${TEXT_RULES_VERSION}-ocr:${ocr.version}`,
    location: 'local',
    describe: () => ({ rulesVersion: TEXT_RULES_VERSION, companyName, ocr: ocr?.version ?? null }),
    async extract(file, options): Promise<Prediction> {
      const text = await (options?.text ?? readDocumentText(file, ocr)).catch(() => null);
      return text === null ? { fields: {} } : readByRules({ lines: [...text.lines], layout: [...text.layout] }, identity, { companyName, source: text.source });
    },
  };
}
