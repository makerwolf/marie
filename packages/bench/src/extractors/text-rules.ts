/**
 * `text-rules`: the reader of PDF text by rules (ADR-0060), as an extractor of the benchmark. It needs to
 * know what is the organization's own, so that the own VAT id is not taken for the supplier's: given by
 * `--own-vat`, or taken from the set itself (`--own-vat-from-set`).
 */
import { createTextRules, readPdfText, vatIdsInText } from '@marie/extraction';
import { readFile } from 'node:fs/promises';
import type { Dataset, Split } from '../dataset.js';
import type { Extractor } from '../extractor.js';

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

export function createTextRulesExtractor(own: readonly string[], companyName: boolean): Extractor {
  return createTextRules({ own: { vatIds: own, ibans: [], names: [] }, companyName });
}
