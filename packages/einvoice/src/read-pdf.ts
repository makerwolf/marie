/**
 * The embedded files of a PDF (ZUGFeRD, Factur-X, XRechnung hybrids), read
 * with pdfjs-dist (legacy build, no canvas needed for attachments).
 *
 * A PDF is hostile input: an embedded stream can inflate a thousandfold, and
 * `getAttachmentContent` inflates it before this code sees a byte. The server
 * therefore calls this function in a single-use child process with a memory
 * limit (`@marie/isolate`, docs/spikes/0039). The limits below apply to what
 * comes out; they do not bound the memory used on the way.
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface PdfAttachment {
  readonly name: string;
  readonly bytes: Uint8Array;
}

const PREFERRED = ['factur-x.xml', 'zugferd-invoice.xml', 'xrechnung.xml'];

/** A PDF with more XML attachments than this is not an invoice with an attached invoice; the rest are not looked at. */
const MAX_XML_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Preferred names first (in that order), then every other `.xml`, each group in file order. */
export function orderNames<T extends { readonly name: string }>(attachments: readonly T[]): T[] {
  const rank = (name: string): number => {
    const index = PREFERRED.indexOf(name.toLowerCase());
    return index >= 0 ? index : PREFERRED.length;
  };
  return attachments
    .filter((a) => a.name.toLowerCase().endsWith('.xml'))
    .map((a, order) => ({ a, order }))
    .sort((x, y) => rank(x.a.name) - rank(y.a.name) || x.order - y.order)
    .map(({ a }) => a);
}

/** The XML attachments of a PDF in reading order; an empty list for a PDF without any, an encrypted or a broken one. Never throws. */
export async function readPdfAttachments(bytes: Uint8Array): Promise<PdfAttachment[]> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
  });
  try {
    const document = await task.promise;
    // Attachments come as a map of id to metadata (this does not inflate anything); the bytes are fetched one by one, only for XML files.
    const listed = await document.getAttachments();
    const candidates = orderNames(
      [...(listed ?? new Map()).entries()].map(([id, meta]) => ({
        id,
        name: meta.filename || id,
      })),
    );
    if (candidates.length === 0) return [];
    const found: PdfAttachment[] = [];
    let totalBytes = 0;
    for (const { id, name } of candidates.slice(0, MAX_XML_ATTACHMENTS)) {
      const content = await document.getAttachmentContent(id);
      if (!(content instanceof Uint8Array)) continue;
      if (content.byteLength > MAX_ATTACHMENT_BYTES) continue;
      if (totalBytes + content.byteLength > MAX_TOTAL_ATTACHMENT_BYTES) break;
      totalBytes += content.byteLength;
      found.push({ name, bytes: content });
    }
    return found;
  } catch {
    return [];
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
