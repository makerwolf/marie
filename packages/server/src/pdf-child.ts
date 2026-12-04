/**
 * The child process that parses PDFs (docs/spikes/0039): started by `pdf-isolation.ts` with `fork`, one task per process, with
 * a memory limit enforced from outside. It composes the PDF functions of `@marie/einvoice` and `@marie/extraction`; each module
 * is loaded only by the task that needs it, so a task pays for its own start-up only.
 */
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
  text: async (payload: BytesPayload & { readonly maxPages?: number }) => {
    const { readPdfText } = await import('@marie/extraction');
    return readPdfText(payload.bytes, payload.maxPages === undefined ? undefined : { maxPages: payload.maxPages });
  },
  /** PNG images of the first pages. */
  render: async (payload: BytesPayload & { readonly maxPages: number; readonly maxLongSide: number }) => {
    const { renderPdf } = await import('@marie/extraction');
    return renderPdf(payload.bytes, { maxPages: payload.maxPages, maxLongSide: payload.maxLongSide });
  },
});
