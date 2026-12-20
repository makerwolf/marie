/**
 * What the vision extractor needs of a PDF, as a port: page images and text
 * evidence. The default runs pdfjs in this process (tests, the bench); the
 * server passes a variant that runs the same functions in a single-use child
 * process with a memory limit (a PDF is hostile input; docs/spikes/0039).
 */
import { DEFAULT_MAX_PDF_PAGES, textLinesFromItems } from '../pdf-text.js';
import { buildLines, layoutItemsFromContent, type LayoutLine } from './layout.js';
import { openPdf, renderPdf, type RenderOptions, type RenderedPages } from './render.js';

export interface PdfTextEvidence {
  /** Text lines of the first pages, top to bottom (see `textLinesFromItems`). */
  readonly lines: string[];
  /** The same text with positions (see `buildLines`). */
  readonly layout: LayoutLine[];
  /** The number of pages of the PDF (the text of the first pages only is read); absent for a text that did not come from a PDF. */
  readonly pageCount?: number;
}

export interface PdfProcessor {
  /** PNG images of the pages `selectPages` names (`options.pages`: exactly these) and the number of pages. Throws when the PDF cannot be opened. */
  render(bytes: Uint8Array, options: RenderOptions): Promise<RenderedPages>;
  /**
   * Text lines and layout of up to `maxPages` pages (default 20). Throws when the PDF cannot be opened. `pages`: only these pages of the file (1-based, inclusive; ADR-0066):
   * the page numbers of the layout then count from the first of them and `pageCount` is the size of the range.
   */
  text(bytes: Uint8Array, options?: { readonly maxPages?: number; readonly pages?: { readonly from: number; readonly to: number } }): Promise<PdfTextEvidence>;
}

/** Text lines and layout of up to `maxPages` pages from one pass over the document. */
export async function readPdfText(bytes: Uint8Array, options?: { readonly maxPages?: number; readonly pages?: { readonly from: number; readonly to: number } }): Promise<PdfTextEvidence> {
  const maxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_PDF_PAGES);
  const { pdf, destroy } = await openPdf(bytes);
  try {
    const lines: string[] = [];
    const layout: LayoutLine[] = [];
    // A range names pages of the file; the numbers of the layout count from its first page (ADR-0066).
    const first = Math.max(1, options?.pages?.from ?? 1);
    const last = Math.min(pdf.numPages, options?.pages?.to ?? pdf.numPages);
    const count = Math.min(last, first + maxPages - 1);
    for (let n = first; n <= count; n++) {
      const page = await pdf.getPage(n);
      try {
        const content = await page.getTextContent();
        lines.push(...textLinesFromItems(content.items));
        layout.push(...buildLines(layoutItemsFromContent(content.items), n - first + 1));
      } finally {
        page.cleanup();
      }
    }
    return { lines, layout, pageCount: options?.pages === undefined ? pdf.numPages : Math.max(0, last - first + 1) };
  } finally {
    await destroy();
  }
}

/** The default: pdfjs in this process. */
export const inProcessPdf: PdfProcessor = {
  render: (bytes, options) => renderPdf(bytes, options),
  text: (bytes, options) => readPdfText(bytes, options),
};
