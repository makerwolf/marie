/**
 * pdf.js, loaded only when a PDF is opened (it is the largest part of the app), run so that the server's content security
 * policy needs no relaxation: the worker is a file of this origin (`worker-src` falls back to `script-src 'self'`), no
 * `eval` (`isEvalSupported: false`), no WebAssembly (`useWasm: false`: the JBIG2 and JPEG 2000 decoders run as JavaScript),
 * fonts are drawn as glyph paths instead of through `FontFace` (`disableFontFace`), and the font, character-map and decoder
 * data are fetched from `/pdfjs/` on this origin (see build/pdfjs-assets.ts). Nothing is requested from anywhere else.
 *
 * A PDF can carry JavaScript (an OpenAction, form and annotation actions). MARIE never runs it: scripting is switched off
 * explicitly (`enableScripting: false`), the sandbox that would run it (`quickjs-eval`) is not shipped, and the page is only
 * drawn onto a canvas, with no annotation layer, no form layer and no link service that could open an address. An e2e test
 * opens a PDF with an OpenAction and proves that nothing runs and nothing is requested.
 *
 * Without WebAssembly, pdf.js cannot use ICC colour profiles: such colours are drawn from the alternate colour space,
 * which is the normal pdf.js behaviour without wasm (a slight colour difference on some CMYK files).
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface OpenPdf {
  readonly doc: PDFDocumentProxy;
  /** Ends the worker and frees the document. */
  readonly destroy: () => Promise<void>;
}

export type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

const DATA = '/pdfjs/';

/** The options that make pdf.js safe and quiet under the content security policy; a test pins them. */
export const PDF_OPTIONS = {
  disableFontFace: true,
  isEvalSupported: false,
  enableScripting: false,
  useWasm: false,
  cMapUrl: `${DATA}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${DATA}standard_fonts/`,
  wasmUrl: `${DATA}wasm/`,
  useSystemFonts: false,
} as const;

export async function openPdf(bytes: ArrayBuffer): Promise<OpenPdf> {
  const pdfjs = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  // `slice`: pdf.js transfers the buffer to its worker; the page keeps its own copy until it is closed.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), ...PDF_OPTIONS });
  return { doc: await task.promise, destroy: () => task.destroy() };
}
