/**
 * Local text recognition (ADR-0059): the text of a scan or photo with its positions, read by two small neural networks (PaddleOCR PP-OCRv5,
 * Latin script) through the WebAssembly build of ONNX Runtime, on the processor of this machine. No connection is made.
 *
 * It answers in the shape of a PDF text layer (`PdfTextEvidence`), so the same rules check a value against it. It needs a few hundred MB while it
 * works; the server runs it in a single-use child process.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { PdfTextEvidence } from '../ollama-vision/pdf-port.js';
import { prepareImage, renderPdf } from '../ollama-vision/render.js';
import { charactersOf } from './decode.js';
import { loadOcrModel } from './models.js';
import type { Planes, Raster } from './raster.js';
import { readPage, type Networks, type Tensor } from './read-page.js';

export { OCR_VERSION, ocrModelsPresent } from './models.js';

/** The longer side of a page in pixels when it is given to the text recognition: more than the vision model gets, for small print. */
const PAGE_LONG_SIDE = 2400;

export interface OcrDocument {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly maxPages: number;
  /** Read exactly these pages of a PDF (1-based) instead of the selection of `maxPages` (ADR-0065: the job picks them over several files). */
  readonly pages?: readonly number[];
}

/** The text recognition as the extractor sees it. Throws when it cannot read; the extractor then goes on without it. */
export interface OcrPort {
  /** Part of the pipeline version of a run. */
  readonly version: string;
  read(document: OcrDocument, signal?: AbortSignal): Promise<PdfTextEvidence>;
}

/** Loads both networks from the folder of the model files. */
export async function loadNetworks(folder: string): Promise<Networks> {
  const ort = await import('onnxruntime-web/wasm');
  // More threads would need worker threads of the runtime; a page takes a few seconds with one.
  ort.env.wasm.numThreads = 1;
  const open = async (name: 'det.onnx' | 'rec.onnx') => {
    const session = await ort.InferenceSession.create(await loadOcrModel(folder, name), { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const input = session.inputNames[0] as string;
    const output = session.outputNames[0] as string;
    return async (planes: Planes): Promise<Tensor> => {
      const result = (await session.run({ [input]: new ort.Tensor('float32', planes.data, [1, 3, planes.height, planes.width]) }))[output];
      if (result === undefined) throw new Error('the model gave no output');
      return { data: result.data as Float32Array, dims: result.dims };
    };
  };
  const characters = charactersOf(new TextDecoder().decode(await loadOcrModel(folder, 'rec.yml')));
  return { detect: await open('det.onnx'), recognise: await open('rec.onnx'), characters };
}

async function rasterOf(image: Uint8Array): Promise<Raster> {
  const decoded = await loadImage(Buffer.from(image));
  const canvas = createCanvas(decoded.width, decoded.height);
  const context = canvas.getContext('2d');
  // a transparent PNG is black where nothing was drawn
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(decoded, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: pixels.data };
}

/** Text lines and positions of the first pages of a PDF, or of a JPEG or PNG. */
export async function recogniseDocument(document: OcrDocument, networks: Networks, signal?: AbortSignal): Promise<PdfTextEvidence> {
  if (signal?.aborted) throw new Error('aborted');
  const options = { maxPages: document.maxPages, maxLongSide: PAGE_LONG_SIDE, ...(document.pages !== undefined && { pages: document.pages }) };
  const pages = document.mimeType === 'application/pdf' ? await renderPdf(document.bytes, options) : await prepareImage(document.bytes, options);
  const layout: PdfTextEvidence['layout'] = [];
  for (const [index, image] of pages.images.entries()) {
    if (signal?.aborted) throw new Error('aborted');
    layout.push(...(await readPage(networks, await rasterOf(image), pages.pageNumbers[index] ?? index + 1, signal)).layout);
  }
  return { lines: layout.map((line) => line.text), layout, pageCount: pages.totalPages };
}

/** The text recognition in this process (tests, the benchmark). The networks are loaded at the first document and kept. */
export function inProcessOcr(folder: string, version: string): OcrPort {
  let networks: Promise<Networks> | undefined;
  return {
    version,
    read: async (document, signal) => {
      if (signal?.aborted) throw new Error('aborted');
      // a failed load is not kept: the next document tries again
      networks ??= loadNetworks(folder).catch((error: unknown) => {
        networks = undefined;
        throw error;
      });
      return recogniseDocument(document, await networks, signal);
    },
  };
}
