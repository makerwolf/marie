/**
 * PDFs are parsed in a child process (docs/spikes/0039). These tests use the compiled child: they need `tsc -b` first, which
 * `pnpm check`, `pnpm test` and `pnpm test:db` all run before vitest.
 */
import { createDeflate } from 'node:zlib';
import { readPdfAttachments, renderHybridInvoice } from '@marie/einvoice';
import { domesticStandard, labelsDeAt } from '@marie/einvoice/samples';
import { createRunner, IsolateError } from '@marie/isolate';
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { isolatedPdf, pdfChildEntry, pdfMemoryLimitBytes, readPdfAttachmentsIsolated, stopPdfIsolation } from './pdf-isolation.js';

const MB = 1024 * 1024;

/** `megabytes` of spaces, deflated while they are produced, so that the test process never holds them. */
async function deflatedSpaces(megabytes: number): Promise<Buffer> {
  const stream = createDeflate({ level: 1 });
  const parts: Buffer[] = [];
  stream.on('data', (part: Buffer) => parts.push(part));
  const done = new Promise<void>((resolve, reject) => {
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const chunk = Buffer.alloc(MB, 0x20);
  for (let i = 0; i < megabytes; i++) {
    if (!stream.write(chunk)) await new Promise((resolve) => stream.once('drain', resolve));
  }
  stream.end();
  await done;
  return Buffer.concat(parts);
}

/** A one-page PDF; `attachment` is an embedded file, `content` the content stream of the page, both FlateDecode. */
function pdfWith(parts: { readonly attachment?: Buffer; readonly content?: Buffer }): Uint8Array {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let position = 0;
  const push = (part: string | Buffer): void => {
    const buffer = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    chunks.push(buffer);
    position += buffer.byteLength;
  };
  const object = (id: number, body: string, stream?: Buffer): void => {
    offsets[id] = position;
    push(`${id} 0 obj\n${body.replace('LENGTH', String(stream?.byteLength ?? 0))}\n`);
    if (stream !== undefined) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };
  push('%PDF-1.4\n');
  const names = parts.attachment === undefined ? '' : ' /Names << /EmbeddedFiles << /Names [(factur-x.xml) 5 0 R] >> >>';
  object(1, `<< /Type /Catalog /Pages 2 0 R${names} >>`);
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200]${parts.content === undefined ? '' : ' /Contents 4 0 R'} >>`);
  if (parts.content !== undefined) object(4, '<< /Filter /FlateDecode /Length LENGTH >>', parts.content);
  if (parts.attachment !== undefined) {
    object(5, '<< /Type /Filespec /F (factur-x.xml) /UF (factur-x.xml) /EF << /F 6 0 R >> >>');
    object(6, '<< /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode /Length LENGTH >>', parts.attachment);
  }
  const xref = position;
  const last = Math.max(...offsets.map((_, id) => id));
  push(`xref\n0 ${last + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= last; id++) push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 ${offsets[id] === undefined ? 'f' : 'n'} \n`);
  push(`trailer\n<< /Size ${last + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}

describe('PDF child process', () => {
  it('has been built (run tsc -b first)', () => {
    expect(existsSync(pdfChildEntry())).toBe(true);
  });

  it('reads the attachment of a real hybrid invoice as the in-process function does', async () => {
    const pdf = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const inProcess = await readPdfAttachments(pdf);
    const isolated = await readPdfAttachmentsIsolated(pdf);
    expect(inProcess.length).toBeGreaterThan(0);
    expect(isolated.map((a) => a.name)).toEqual(inProcess.map((a) => a.name));
    expect(isolated.map((a) => Buffer.from(a.bytes).toString('utf8'))).toEqual(inProcess.map((a) => Buffer.from(a.bytes).toString('utf8')));
  });

  it('renders pages and reads text of a PDF', async () => {
    const pdf = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const rendered = await isolatedPdf.render(pdf, { maxPages: 1, maxLongSide: 300 });
    expect(rendered.totalPages).toBe(1);
    expect(Buffer.isBuffer(rendered.images[0])).toBe(true);
    expect(rendered.images[0]?.subarray(1, 4).toString('latin1')).toBe('PNG');
    const text = await isolatedPdf.text(pdf);
    expect(text.lines.join('\n')).toContain(domesticStandard.number);
    expect(text.layout.length).toBeGreaterThan(0);
  });

  it('reports a PDF that cannot be opened as a failed task', async () => {
    await expect(isolatedPdf.render(new Uint8Array([1, 2, 3]), { maxPages: 1, maxLongSide: 300 })).rejects.toMatchObject({ code: 'task_failed' });
    expect(await readPdfAttachmentsIsolated(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  describe('against a decompression bomb', () => {
    const runner = createRunner({ entry: pdfChildEntry(), memoryLimitBytes: 128 * MB });

    async function codeOf(promise: Promise<unknown>): Promise<string> {
      try {
        await promise;
      } catch (error) {
        if (error instanceof IsolateError) return error.code;
        throw error;
      }
      return 'resolved';
    }

    it('stops an embedded file of 512 MB inflated from a small stream, and the test process does not grow', async () => {
      const bomb = pdfWith({ attachment: await deflatedSpaces(512) });
      expect(bomb.byteLength).toBeLessThan(4 * MB);
      const before = process.memoryUsage().rss;
      expect(await codeOf(runner.run('attachments', { bytes: bomb }))).toBe('memory_limit');
      expect(process.memoryUsage().rss - before).toBeLessThan(200 * MB);
    }, 60_000);

    it('stops a page content stream of 512 MB, for text and for rendering', async () => {
      const bomb = pdfWith({ content: await deflatedSpaces(512) });
      const before = process.memoryUsage().rss;
      expect(await codeOf(runner.run('text', { bytes: bomb }))).toBe('memory_limit');
      expect(await codeOf(runner.run('render', { bytes: bomb, maxPages: 1, maxLongSide: 300 }))).toBe('memory_limit');
      expect(process.memoryUsage().rss - before).toBeLessThan(200 * MB);
    }, 60_000);
  });

  it('reads the memory limit from MARIE_PDF_MEMORY_MB', () => {
    expect(pdfMemoryLimitBytes({})).toBe(512 * MB);
    expect(pdfMemoryLimitBytes({ MARIE_PDF_MEMORY_MB: '256' })).toBe(256 * MB);
    expect(pdfMemoryLimitBytes({ MARIE_PDF_MEMORY_MB: '3' })).toBe(512 * MB);
    expect(pdfMemoryLimitBytes({ MARIE_PDF_MEMORY_MB: 'lots' })).toBe(512 * MB);
  });

  it('stops: waiting and later calls are refused', async () => {
    await stopPdfIsolation();
    // A runner is created again at the next use, so the other tests of this process are not affected.
    expect(await readPdfAttachmentsIsolated(new Uint8Array([1]))).toEqual([]);
    await stopPdfIsolation();
  });
});
