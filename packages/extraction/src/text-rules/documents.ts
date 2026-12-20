/**
 * Several documents in one PDF (ADR-0066 section 4): a marketplace hands over one file for an order that several sellers fulfilled, every seller's invoice after the other.
 * The rules look at the text of every page, never at the model's reading:
 *
 *  1. The page counter ("Seite 1 von 2", "Page 1 of 2", "Seite 1/2"): when every page of the file has one that agrees with its neighbours, a document starts where the
 *     counter says 1 and runs as many pages as it says.
 *  2. Else the document number by its label ("Rechnungsnummer"): when every page has one, a document starts where the number changes.
 *
 * A page without what the rule needs makes the rule say nothing. Fewer than two documents found: nothing. Pure over the layout lines (the text layer); no network, no model.
 */
import type { LayoutLine } from '../ollama-vision/layout.js';
import { DEFAULT_MAX_PDF_PAGES } from '../pdf-text.js';
import { createContext } from './context.js';
import { documentNumberOf } from './numbers.js';

/** The pages of one document in a file, 1-based and inclusive. */
export interface DocumentRange {
  readonly pageFrom: number;
  readonly pageTo: number;
}

/** "Seite 1 von 2", "Page 1 of 2", "Seite 1/2", "Blatt 1 / 2"; the word in front is what makes "1/2" a counter. */
const COUNTER = /(?:seite|page|blatt|pagina|pag\.?)\s*(\d{1,3})\s*(?:von|of|\/|de|di|sur)\s*(\d{1,3})(?!\d)/gi;

/** The one counter a page states, or undefined when it has none or two different ones. */
function counterOf(lines: readonly LayoutLine[]): { readonly n: number; readonly of: number } | undefined {
  const text = lines.map((line) => line.text).join('\n');
  const seen = new Map<string, { n: number; of: number }>();
  for (const match of text.matchAll(COUNTER)) {
    const n = Number(match[1]);
    const of = Number(match[2]);
    if (n >= 1 && of >= n) seen.set(`${n}/${of}`, { n, of });
  }
  return seen.size === 1 ? [...seen.values()][0] : undefined;
}

/** The ranges the counters give, `null` when they cannot be read for every page or do not agree, an array (one range is one document) otherwise. */
function byCounters(pages: readonly (readonly LayoutLine[])[]): DocumentRange[] | null {
  const counters = pages.map(counterOf);
  const total = pages.length;
  const ranges: DocumentRange[] = [];
  let page = 1;
  while (page <= total) {
    const start = counters[page - 1];
    if (start === undefined || start.n !== 1 || page + start.of - 1 > total) return null;
    for (let offset = 0; offset < start.of; offset++) {
      const here = counters[page - 1 + offset];
      if (here === undefined || here.n !== offset + 1 || here.of !== start.of) return null;
    }
    ranges.push({ pageFrom: page, pageTo: page + start.of - 1 });
    page += start.of;
  }
  return ranges;
}

/** The ranges the document numbers give: a document starts where the number changes. `null` when a page has none. */
function byNumbers(pages: readonly (readonly LayoutLine[])[]): DocumentRange[] | null {
  const numbers: string[] = [];
  for (const lines of pages) {
    const ctx = createContext(lines);
    const number = ctx === null ? undefined : documentNumberOf(ctx);
    if (number === undefined) return null;
    numbers.push(number.toLowerCase());
  }
  const ranges: DocumentRange[] = [];
  for (const [index, number] of numbers.entries()) {
    const last = ranges.at(-1);
    if (last !== undefined && numbers[index - 1] === number) ranges[ranges.length - 1] = { pageFrom: last.pageFrom, pageTo: index + 1 };
    else ranges.push({ pageFrom: index + 1, pageTo: index + 1 });
  }
  return ranges;
}

/**
 * The documents of a PDF with a text layer: two or more ranges that together cover every page, or undefined (one document, or not to be told). `layout` is the text of the
 * pages of the file (`page` 1-based) and `pageCount` the number of pages of the file; a file of which not every page was read (a longer one than the text reader takes) gives undefined.
 */
export function detectDocuments(layout: readonly LayoutLine[], pageCount: number): DocumentRange[] | undefined {
  // not every page of a longer file is read by the text reader: no proposal
  if (!Number.isInteger(pageCount) || pageCount < 2 || pageCount > DEFAULT_MAX_PDF_PAGES) return undefined;
  const pages: LayoutLine[][] = Array.from({ length: pageCount }, () => []);
  for (const line of layout) {
    if (line.page >= 1 && line.page <= pageCount) (pages[line.page - 1] as LayoutLine[]).push(line);
    else if (line.page > pageCount) return undefined;
  }
  const counted = byCounters(pages);
  const ranges = counted ?? byNumbers(pages);
  return ranges !== null && ranges.length >= 2 ? ranges : undefined;
}
