/**
 * PDFs are hostile input (docs/ARCHITECTURE.md 8, docs/spikes/0039). The server never parses one in its own process: every
 * call starts a fresh child (`pdf-child.ts`) whose memory, time and result size are limited from outside by `@marie/isolate`.
 *
 * `MARIE_PDF_MEMORY_MB` sets the memory limit of one child (default 512, 64 to 8192). The text recognition of scans and photos (ADR-0059) runs the
 * same way with a limit of its own, `MARIE_OCR_MEMORY_MB`: its networks need more.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner, DEFAULT_MEMORY_LIMIT_BYTES, IsolateError, type Runner } from '@marie/isolate';
import type { PdfAttachment } from '@marie/einvoice';
import type { OcrPort, PdfProcessor, PdfTextEvidence, RenderedPages } from '@marie/extraction';

/** The compiled child entry next to this file; from the source (tests under vitest) it is the build in `dist`. */
export function pdfChildEntry(): string {
  const here = fileURLToPath(import.meta.url);
  return here.endsWith('.ts') ? join(dirname(here), '..', 'dist', 'pdf-child.js') : join(dirname(here), 'pdf-child.js');
}

/** The memory limit of one child in bytes, from `MARIE_PDF_MEMORY_MB`; a value that is not a number in range counts as unset. */
export function pdfMemoryLimitBytes(env: NodeJS.ProcessEnv = process.env): number {
  return megabytesOf(env['MARIE_PDF_MEMORY_MB'], 64) ?? DEFAULT_MEMORY_LIMIT_BYTES;
}

/** The memory limit of the child that reads a scan or photo, from `MARIE_OCR_MEMORY_MB` (512 to 8192). */
export function ocrMemoryLimitBytes(env: NodeJS.ProcessEnv = process.env): number {
  return megabytesOf(env['MARIE_OCR_MEMORY_MB'], 512) ?? OCR_MEMORY_LIMIT_BYTES;
}

function megabytesOf(text: string | undefined, least: number): number | undefined {
  const megabytes = Number(text);
  return Number.isFinite(megabytes) && megabytes >= least && megabytes <= 8192 ? Math.floor(megabytes * 1024 * 1024) : undefined;
}

const OCR_MEMORY_LIMIT_BYTES = 1280 * 1024 * 1024;
/** A page takes 2 to 3 s on a fast laptop; a small server may need many times that for three pages. */
const OCR_TIMEOUT_MS = 180_000;

let runner: Runner | undefined;

/** The runner of this process, created at first use. */
export function pdfRunner(): Runner {
  return (runner ??= createRunner({ entry: pdfChildEntry(), memoryLimitBytes: pdfMemoryLimitBytes() }));
}

/** For shutdown: kills running children and refuses new work. Later calls start a fresh runner (tests). */
export async function stopPdfIsolation(): Promise<void> {
  const current = runner;
  runner = undefined;
  await current?.stop();
}

/** The reason is logged by its code only: never a file name or content. */
function warn(error: unknown): void {
  console.warn(`[pdf] a PDF could not be read in isolation (${error instanceof IsolateError ? error.code : 'unexpected error'})`);
}

/**
 * The attachments of a PDF, read in a child process. Throws when isolation fails (after one warning); `readEInvoice` then
 * answers "no e-invoice", as for a file without one.
 */
export async function readPdfAttachmentsIsolated(bytes: Uint8Array): Promise<readonly PdfAttachment[]> {
  try {
    return await pdfRunner().run<PdfAttachment[]>('attachments', { bytes });
  } catch (error) {
    warn(error);
    throw error;
  }
}

/** The PDF port of the vision extractor, in a child process. An error is a failed extraction. */
export const isolatedPdf: PdfProcessor = {
  render: (bytes, options): Promise<RenderedPages> => pdfRunner().run('render', { bytes, maxPages: options.maxPages, maxLongSide: options.maxLongSide, ...(options.pages !== undefined && { pages: options.pages }) }),
  text: (bytes, options): Promise<PdfTextEvidence> => pdfRunner().run('text', { bytes, ...(options?.maxPages !== undefined && { maxPages: options.maxPages }), ...(options?.pages !== undefined && { pages: options.pages }) }),
};

/** The text recognition of the vision extractor, in a child process. An error leaves the document unchecked; it never fails a run. */
export function isolatedOcr(folder: string, version: string): OcrPort {
  return {
    version,
    read: async (document, signal): Promise<PdfTextEvidence> => {
      try {
        return await pdfRunner().run('ocr', { ...document, folder }, { memoryLimitBytes: ocrMemoryLimitBytes(), timeoutMs: OCR_TIMEOUT_MS, signal });
      } catch (error) {
        // An abort from the extractor (e.g. Ollama failed) is expected cleanup, not an OCR fault.
        if (!(error instanceof IsolateError && error.code === 'aborted')) {
          // the code only: never a file name or content
          console.warn(`[ocr] a document could not be read by the text recognition (${error instanceof IsolateError ? error.code : 'unexpected error'})`);
        }
        throw error;
      }
    },
  };
}
