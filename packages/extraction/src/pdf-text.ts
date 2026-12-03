import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const DEFAULT_MAX_PDF_PAGES = 20;

export interface PdfTextOptions {
  readonly maxPages?: number;
}

interface PositionedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/** Group positioned pdfjs text items from one page into top-to-bottom, left-to-right text lines. */
export function textLinesFromItems(rawItems: readonly unknown[]): string[] {
  const items: PositionedText[] = [];
  for (const item of rawItems) {
    if (item === null || typeof item !== 'object' || !('str' in item) || !('transform' in item)) continue;
    const str = (item as { str: unknown }).str;
    if (typeof str !== 'string' || str.trim() === '') continue;
    const transform = (item as { transform: number[] }).transform;
    items.push({ text: str, x: transform[4] ?? 0, y: transform[5] ?? 0 });
  }
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: string[] = [];
  let current: PositionedText[] = [];
  const flush = (): void => {
    if (current.length > 0) lines.push(current.sort((a, b) => a.x - b.x).map((i) => i.text.trim()).join('  '));
    current = [];
  };
  for (const item of items) {
    const first = current[0];
    if (first !== undefined && Math.abs(first.y - item.y) > 2) flush();
    current.push(item);
  }
  flush();
  return lines;
}

/** Text lines of up to `maxPages` pages (default 20), top to bottom, left to right. */
export async function extractTextLines(bytes: Uint8Array, options?: PdfTextOptions): Promise<string[]> {
  const maxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_PDF_PAGES);
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise.catch(async (error: unknown) => {
    await task.destroy().catch(() => undefined);
    throw error;
  });
  const lines: string[] = [];
  try {
    const count = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        lines.push(...textLinesFromItems(content.items));
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }
  return lines;
}
