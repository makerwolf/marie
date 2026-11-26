/**
 * pdf.js, loaded only when a PDF is opened (it is the largest part of the app), run so that the server's content security
 * policy needs no relaxation: the worker is a file of this origin (`worker-src` falls back to `script-src 'self'`), no
 * `eval` (`isEvalSupported: false`), fonts are drawn as glyph paths instead of through `FontFace` (`disableFontFace`), and
 * the font, character-map, colour-profile and decoder data are fetched from `/pdfjs/` on this origin (see vite.config.ts).
 * Nothing is requested from anywhere else.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface OpenPdf {
  readonly doc: PDFDocumentProxy;
  /** Ends the worker and frees the document. */
  readonly destroy: () => Promise<void>;
}

export type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

const DATA = '/pdfjs/';

export async function openPdf(bytes: ArrayBuffer): Promise<OpenPdf> {
  const pdfjs = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  // `slice`: pdf.js transfers the buffer to its worker; the page keeps its own copy until it is closed.
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes.slice(0)),
    disableFontFace: true,
    cMapUrl: `${DATA}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${DATA}standard_fonts/`,
    wasmUrl: `${DATA}wasm/`,
    iccUrl: `${DATA}iccs/`,
    useSystemFonts: false,
  });
  return { doc: await task.promise, destroy: () => task.destroy() };
}
