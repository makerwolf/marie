/** Which pages of a long document are read (ADR-0065 section 4): the first `maxPages - 1` and the last one; one document of several files counts its pages through. */
import { createCanvas } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { userPrompt } from './spec.js';
import { pdfPageCount, renderDocument, renderPdf, selectPages, type RenderOptions, type RenderPort, type RenderedPages } from './render.js';

const OPTIONS: RenderOptions = { maxPages: 3, maxLongSide: 400 };

function jpeg(shade: number): Uint8Array {
  const canvas = createCanvas(50, 70);
  const context = canvas.getContext('2d');
  context.fillStyle = `rgb(${shade},${shade},${shade})`;
  context.fillRect(0, 0, 50, 70);
  return new Uint8Array(canvas.toBuffer('image/jpeg', 90));
}

describe('selectPages', () => {
  it('takes all pages of a document that fits', () => {
    expect(selectPages(1, 3)).toEqual([1]);
    expect(selectPages(3, 3)).toEqual([1, 2, 3]);
  });
  it('takes the first two and the last of a longer one', () => {
    expect(selectPages(4, 3)).toEqual([1, 2, 4]);
    expect(selectPages(7, 3)).toEqual([1, 2, 7]);
  });
  it('takes the first page when only one can be read', () => {
    expect(selectPages(7, 1)).toEqual([1]);
    expect(selectPages(1, 1)).toEqual([1]);
  });
  it('takes the first and the last when two can be read', () => {
    expect(selectPages(5, 2)).toEqual([1, 5]);
  });
});

describe('a PDF with more pages than can be read', () => {
  it('renders its first two and its last page', async () => {
    const bytes = new Uint8Array(await readFile(join(import.meta.dirname, '..', '..', '..', 'bench', 'fixtures', 'synthetic', 'documents', 'long-1.pdf')));
    const count = await pdfPageCount(bytes);
    const rendered = await renderPdf(bytes, { maxPages: 2, maxLongSide: 300 });
    expect(rendered.totalPages).toBe(count);
    expect(rendered.pageNumbers).toEqual(count <= 2 ? selectPages(count, 2) : [1, count]);
    expect(rendered.images).toHaveLength(rendered.pageNumbers.length);
    const exact = await renderPdf(bytes, { maxPages: 3, maxLongSide: 300, pages: [] });
    expect(exact).toMatchObject({ images: [], pageNumbers: [], totalPages: count });
  });
});

/** A port that knows PDFs by their first byte: that byte is the number of pages. It records the pages asked for. */
function fakePort(): { port: RenderPort; calls: { pages: number; asked: readonly number[] | undefined }[] } {
  const calls: { pages: number; asked: readonly number[] | undefined }[] = [];
  const port: RenderPort = {
    async render(bytes, options): Promise<RenderedPages> {
      const total = bytes[0] as number;
      calls.push({ pages: total, asked: options.pages });
      const pageNumbers = options.pages ?? selectPages(total, options.maxPages);
      return { images: pageNumbers.map((n) => Buffer.from(`pdf${total}-p${n}`)), totalPages: total, pageNumbers: [...pageNumbers] };
    },
  };
  return { port, calls };
}

describe('renderDocument', () => {
  it('takes the first two photos and the last of seven and decodes no other', async () => {
    const files = Array.from({ length: 7 }, (_, index) => ({ bytes: jpeg(index * 30), mimeType: 'image/jpeg' }));
    const rendered = await renderDocument(files, OPTIONS, fakePort().port);
    expect(rendered.totalPages).toBe(7);
    expect(rendered.pageNumbers).toEqual([1, 2, 7]);
    expect(rendered.images).toHaveLength(3);
  });

  it('gives one, two, three and four photos as all of them in order, and four as the first two and the last', async () => {
    for (const [count, expected] of [[1, [1]], [2, [1, 2]], [3, [1, 2, 3]], [4, [1, 2, 4]]] as const) {
      const files = Array.from({ length: count }, (_, index) => ({ bytes: jpeg(index * 40), mimeType: 'image/jpeg' }));
      const rendered = await renderDocument(files, OPTIONS, fakePort().port);
      expect(rendered.pageNumbers).toEqual(expected);
      expect(rendered.totalPages).toBe(count);
    }
  });

  it('counts a PDF page by page: two photos and a PDF of five pages give photo 1, photo 2 and page 5', async () => {
    const { port, calls } = fakePort();
    const rendered = await renderDocument([{ bytes: jpeg(10), mimeType: 'image/jpeg' }, { bytes: jpeg(90), mimeType: 'image/jpeg' }, { bytes: new Uint8Array([5]), mimeType: 'application/pdf' }], OPTIONS, port);
    expect(rendered.totalPages).toBe(7);
    expect(rendered.pageNumbers).toEqual([1, 2, 7]);
    expect(rendered.images).toHaveLength(3);
    expect(rendered.images[2]?.toString()).toBe('pdf5-p5');
    // the PDF was opened to count and again for its one page
    expect(calls).toEqual([{ pages: 5, asked: [] }, { pages: 5, asked: [5] }]);
  });

  it('reads only the pages of the range of a PDF (ADR-0066): pages 3 to 6 of a PDF of eight give four pages, counted from 1', async () => {
    const { port, calls } = fakePort();
    const rendered = await renderDocument([{ bytes: new Uint8Array([8]), mimeType: 'application/pdf', pages: { from: 3, to: 6 } }], OPTIONS, port);
    expect(rendered.totalPages).toBe(4);
    expect(rendered.pageNumbers).toEqual([1, 2, 4]);
    // the pages asked of the PDF are those of the file: 3, 4 and 6
    expect(calls.at(-1)).toEqual({ pages: 8, asked: [3, 4, 6] });
  });

  it('opens a PDF that holds no wanted page only to count it', async () => {
    const { port, calls } = fakePort();
    const rendered = await renderDocument(
      [{ bytes: jpeg(10), mimeType: 'image/jpeg' }, { bytes: jpeg(20), mimeType: 'image/jpeg' }, { bytes: new Uint8Array([4]), mimeType: 'application/pdf' }, { bytes: jpeg(30), mimeType: 'image/jpeg' }],
      OPTIONS,
      port,
    );
    expect(rendered.pageNumbers).toEqual([1, 2, 7]);
    expect(calls).toEqual([{ pages: 4, asked: [] }]);
  });

  it('takes the first page when one image can be given', async () => {
    const rendered = await renderDocument([{ bytes: jpeg(10), mimeType: 'image/jpeg' }, { bytes: new Uint8Array([3]), mimeType: 'application/pdf' }], { ...OPTIONS, maxPages: 1 }, fakePort().port);
    expect(rendered.pageNumbers).toEqual([1]);
  });

  it('refuses a file type it cannot read', async () => {
    await expect(renderDocument([{ bytes: new Uint8Array([1]), mimeType: 'text/plain' }], OPTIONS, fakePort().port)).rejects.toThrow(/unsupported/);
  });
});

describe('the prompt names the pages only when some are left out', () => {
  it('keeps the text of a document of up to three pages', () => {
    expect(userPrompt(1)).toBe('Extract the fields from this document page.');
    expect(userPrompt(3)).toBe('Extract the fields from this document. It has 3 pages, shown in order. Totals are usually on the last page shown.');
    expect(userPrompt(3, { totalPages: 3, pageNumbers: [1, 2, 3] })).toBe(userPrompt(3));
    expect(userPrompt(1, { totalPages: 1, pageNumbers: [1] })).toBe(userPrompt(1));
  });
  it('says which pages of how many are shown', () => {
    expect(userPrompt(3, { totalPages: 7, pageNumbers: [1, 2, 7] })).toContain('It has 7 pages; only pages 1, 2, 7 are shown');
    expect(userPrompt(1, { totalPages: 7, pageNumbers: [1] })).toContain('only page 1 is shown');
  });
});

describe('the vision extractor with several files', () => {
  it('sends the first two photos and the last of four, and says which pages of how many; a document of up to three pages gets the old request', async () => {
    const { createOllamaVision } = await import('./index.js');
    const { startMockOllama, VISION_MODEL } = await import('./mock-ollama.js');
    const mock = await startMockOllama({ ...VISION_MODEL, chat: '{}' });
    try {
      const { port } = fakePort();
      const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, network: 'private', pdf: { render: port.render, text: async () => ({ lines: [], layout: [] }) } });
      const photos = Array.from({ length: 4 }, (_, index) => ({ bytes: jpeg(index * 50), mimeType: 'image/jpeg' }));
      const chatsBefore = () => mock.requests.filter((request) => request.path === '/api/chat').length;
      const handed = { text: Promise.resolve(null) };
      await extractor.extract({ bytes: photos[0]!.bytes, mimeType: 'image/jpeg', further: photos.slice(1) }, handed).catch(() => undefined);
      await extractor.extract({ bytes: photos[0]!.bytes, mimeType: 'image/jpeg', further: photos.slice(1, 3) }, handed).catch(() => undefined);
      await extractor.extract({ bytes: photos[0]!.bytes, mimeType: 'image/jpeg' }, handed).catch(() => undefined);
      expect(chatsBefore()).toBe(3);
      const users = mock.requests.filter((request) => request.path === '/api/chat').map((request) => (request.body?.['messages'] as { role: string; content: string; images: string[] }[]).find((message) => message.role === 'user')!);
      expect(users[0]?.images).toHaveLength(3);
      expect(users[0]?.content).toContain('It has 4 pages; only pages 1, 2, 4 are shown');
      expect(users[1]?.images).toHaveLength(3);
      expect(users[1]?.content).toBe(userPrompt(3));
      expect(users[2]?.images).toHaveLength(1);
      expect(users[2]?.content).toBe(userPrompt(1));
    } finally {
      await mock.close();
    }
  });
});
