/**
 * The child process that parses PDFs and reads the text of scans (docs/spikes/0039, ADR-0059): started by `pdf-isolation.ts` with `fork`, one task per process, with
 * a memory limit enforced from outside. It composes the PDF functions of `@marie/einvoice` and `@marie/extraction`; each module
 * is loaded only by the task that needs it, so a task pays for its own start-up only.
 */
import type { OcrDocument } from '@marie/extraction';
import { runChild } from '@marie/isolate';

export interface BytesPayload {
  readonly bytes: Uint8Array;
}

runChild({
  /** The XML attachments of a PDF (ZUGFeRD, Factur-X, XRechnung). */
  attachments: async (payload: BytesPayload) => {
    const { readPdfAttachments } = await import('@marie/einvoice');
    return readPdfAttachments(payload.bytes);
  },
  /** Text lines and layout of the first pages. */
  text: async (payload: BytesPayload & { readonly maxPages?: number; readonly pages?: { readonly from: number; readonly to: number } }) => {
    const { readPdfText } = await import('@marie/extraction');
    return readPdfText(payload.bytes, payload.maxPages === undefined && payload.pages === undefined ? undefined : { ...(payload.maxPages !== undefined && { maxPages: payload.maxPages }), ...(payload.pages !== undefined && { pages: payload.pages }) });
  },
  /** PNG images of the selected pages (the first two and the last of a long document) or of exactly `pages`. */
  render: async (payload: BytesPayload & { readonly maxPages: number; readonly maxLongSide: number; readonly pages?: readonly number[] }) => {
    const { renderPdf } = await import('@marie/extraction');
    return renderPdf(payload.bytes, { maxPages: payload.maxPages, maxLongSide: payload.maxLongSide, ...(payload.pages !== undefined && { pages: payload.pages }) });
  },
  /** The text of a scan or photo, read by the local text recognition. `folder` holds its model files. */
  ocr: async (payload: OcrDocument & { readonly folder: string }) => {
    const { loadNetworks, recogniseDocument } = await import('@marie/extraction');
    return recogniseDocument(payload, await loadNetworks(payload.folder));
  },
});
