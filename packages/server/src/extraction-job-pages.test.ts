/**
 * A document of several files read by the job (ADR-0065 section 4): the bytes of all pages, the text joined with the pages counted through, recognition for at most three
 * pages over the whole, the source of the whole, a part that cannot be read, and what is handed to the model and to `receipt.store_extraction`. The job runs over a fake
 * executor and a fake file store; the recognition is handed in.
 */
import type { PdfTextEvidence } from '@marie/extraction';
import { layoutFromStrings } from '@marie/extraction/testing';
import { describe, expect, it } from 'vitest';
import { ExtractionJob, type JobExtractor } from './extraction-job.js';
import type { ExtractionRequest } from '@marie/receipts';

const own = { vatIds: [], ibans: [], names: [] };
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const GROSS_LINES = (total: string): PdfTextEvidence => ({ lines: ['Rechnung', 'Datum: 21.07.2026', `Gesamtbetrag  ${total}`], layout: layoutFromStrings(['Rechnung', 'Datum: 21.07.2026', `Gesamtbetrag  ${total}`]) });

function harness(options: { blobs: Record<string, string>; ocr?: (bytes: Uint8Array, mimeType: string, pages?: readonly number[]) => Promise<PdfTextEvidence>; pdfText?: (bytes: Uint8Array, pages?: { from: number; to: number }) => Promise<PdfTextEvidence>; extractor?: JobExtractor }) {
  const stored: Record<string, any>[] = [];
  const lines: string[] = [];
  const job = new ExtractionJob({
    log: (line) => lines.push(line),
    ocrText: options.ocr ?? (async () => ({ lines: [], layout: [] })),
    ...(options.pdfText !== undefined && { pdfText: options.pdfText }),
    ...(options.extractor !== undefined && { extractorFor: () => options.extractor as JobExtractor }),
  });
  job.attach({
    executor: {
      execute: async (name: string, input: Record<string, any>) => {
        if (name === 'receipt.store_extraction') stored.push(input);
        return { status: 'executed', output: { outcome: 'applied', fieldsStored: 1 } };
      },
    } as never,
    files: {
      read: async (_organizationId: string, key: string) => {
        const blob = options.blobs[key];
        if (blob === undefined) throw new Error('missing');
        return bytesOf(blob);
      },
    } as never,
  });
  return { job, stored, lines };
}

const base = { organizationId: 'org', receiptId: 'r1', fileId: 'f1', storageKey: 'k1', mimeType: 'image/jpeg', userId: 'u', own } as const;
const further = (...kinds: ('image/jpeg' | 'application/pdf')[]) => kinds.map((mimeType, index) => ({ fileId: `f${index + 2}`, storageKey: `k${index + 2}`, mimeType }));

async function runRules(h: ReturnType<typeof harness>, request: Partial<ExtractionRequest> & { furtherPages?: ReturnType<typeof further> }): Promise<void> {
  h.job.reserve('org', 'r1');
  h.job.start({ ...base, kind: 'rules', ...request } as ExtractionRequest);
  await h.job.idle();
}

describe('the reading by rules of a document of several files', () => {
  it('joins the recognised text of two photos with the pages counted through and stores the further file ids', async () => {
    const calls: { text: string; pages: readonly number[] | undefined }[] = [];
    const h = harness({
      blobs: { k1: 'one', k2: 'two' },
      ocr: async (bytes, _type, pages) => {
        const text = new TextDecoder().decode(bytes);
        calls.push({ text, pages });
        return text === 'one' ? { lines: ['Kassenbon', 'Datum: 21.07.2026'], layout: layoutFromStrings(['Kassenbon', 'Datum: 21.07.2026'], 1) } : { lines: ['Gesamtbetrag  7,70'], layout: layoutFromStrings(['Gesamtbetrag  7,70'], 1) };
      },
    });
    await runRules(h, { furtherPages: further('image/jpeg') });
    expect(calls.map((call) => call.text)).toEqual(['one', 'two']);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]).toMatchObject({ method: 'rules', furtherFileIds: ['f2'], fileId: 'f1' });
    expect(h.stored[0]?.pipelineVersion).toMatch(/^text-rules-\d+-ocr:/);
    const fields = h.stored[0]?.result.prediction.fields;
    // the date is on the first photo, the total on the second: both are in the reading
    expect(fields.gross.value).toBe(770);
    expect(fields.issueDate.value).toBeTruthy();
  });

  it('numbers the lines of a later part after the pages of the earlier ones', async () => {
    const seen: number[][] = [];
    const spy: JobExtractor = {
      version: 'fake-1',
      extract: async (_file, options) => {
        const text = await options?.text;
        seen.push((text?.layout ?? []).map((line) => line.page));
        return { fields: {} } as never;
      },
    };
    // a PDF of two pages with a text layer (its lines are on page 1), then a photo: the photo is page 3
    const h = harness({ blobs: { k1: 'pdf', k2: 'photo' }, pdfText: async () => ({ ...GROSS_LINES('9,99'), pageCount: 2 }), ocr: async () => ({ lines: ['Seite'], layout: layoutFromStrings(['Seite'], 1) }), extractor: spy });
    h.job.reserve('org', 'r1');
    h.job.start({ ...base, mimeType: 'application/pdf', kind: 'model', provider: 'ollama', url: 'http://127.0.0.1:1', model: 'm', furtherPages: further('image/jpeg') } as ExtractionRequest);
    await h.job.idle();
    expect(seen).toEqual([[1, 1, 1, 3]]);
  });

  it('counts a mix of a PDF with a text layer and a photo as recognised text', async () => {
    const h = harness({ blobs: { k1: 'pdf', k2: 'photo' }, pdfText: async () => ({ ...GROSS_LINES('9,99'), pageCount: 1 }), ocr: async () => ({ lines: ['Hinweis'], layout: layoutFromStrings(['Hinweis'], 1) }) });
    await runRules(h, { mimeType: 'application/pdf', furtherPages: further('image/jpeg') });
    expect(h.stored[0]?.pipelineVersion).toMatch(/-ocr:/);
  });

  it('counts PDFs that all have a text layer as a text layer', async () => {
    let recognised = 0;
    const h = harness({ blobs: { k1: 'a', k2: 'b' }, pdfText: async () => ({ ...GROSS_LINES('9,99'), pageCount: 1 }), ocr: async () => { recognised += 1; return { lines: [], layout: [] }; } });
    await runRules(h, { mimeType: 'application/pdf', furtherPages: further('application/pdf') });
    expect(recognised).toBe(0);
    expect(h.stored[0]?.pipelineVersion).toMatch(/^text-rules-\d+$/);
  });

  it('recognises at most three pages of the whole: the first two photos and the last of five', async () => {
    const blobs = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i + 1}`, `p${i + 1}`]));
    const read: string[] = [];
    const h = harness({
      blobs,
      ocr: async (bytes) => {
        read.push(new TextDecoder().decode(bytes));
        return { lines: ['Gesamtbetrag  7,70'], layout: layoutFromStrings(['Gesamtbetrag  7,70'], 1) };
      },
    });
    await runRules(h, { furtherPages: further('image/jpeg', 'image/jpeg', 'image/jpeg', 'image/jpeg') });
    expect(read).toEqual(['p1', 'p2', 'p5']);
    expect(h.stored[0]?.furtherFileIds).toEqual(['f2', 'f3', 'f4', 'f5']);
  });

  it('asks the recognition for the selected pages of a scanned PDF only', async () => {
    const asked: (readonly number[] | undefined)[] = [];
    const h = harness({
      blobs: { k1: 'scan', k2: 'photo' },
      pdfText: async () => ({ lines: [], layout: [], pageCount: 5 }),
      ocr: async (_bytes, _type, pages) => {
        asked.push(pages);
        return { lines: ['Gesamtbetrag  7,70'], layout: layoutFromStrings(['Gesamtbetrag  7,70'], pages?.[0] ?? 1) };
      },
    });
    await runRules(h, { mimeType: 'application/pdf', furtherPages: further('image/jpeg') });
    // six pages: the PDF's first two and the photo (page 6)
    expect(asked).toEqual([[1, 2], undefined]);
  });

  it('leaves out a part that cannot be read, with a code in the log and no content', async () => {
    const h = harness({
      blobs: { k1: 'one', k2: 'two' },
      ocr: async (bytes) => {
        if (new TextDecoder().decode(bytes) === 'two') throw new Error('Secret content 1234');
        return { lines: ['Datum: 21.07.2026', 'Gesamtbetrag  7,70'], layout: layoutFromStrings(['Datum: 21.07.2026', 'Gesamtbetrag  7,70']) };
      },
    });
    await runRules(h, { furtherPages: further('image/jpeg') });
    expect(h.stored).toHaveLength(1);
    expect(h.lines).toContain('[extraction] a part of the document could not be read (recognition)');
    expect(h.lines.join('\n')).not.toMatch(/Secret|1234/);
  });

  it('reads nothing when every part fails, as for one file', async () => {
    const h = harness({
      blobs: { k1: 'one', k2: 'two' },
      ocr: async () => {
        throw new Error('no');
      },
    });
    await runRules(h, { furtherPages: further('image/jpeg') });
    expect(h.stored).toEqual([]);
    expect(h.lines).toContain('[extraction] rules: the text recognition could not read the document');
  });

  it('passes `replaces` of a second reading to the command', async () => {
    const h = harness({ blobs: { k1: 'one' }, ocr: async () => ({ lines: ['Datum: 21.07.2026', 'Gesamtbetrag  7,70'], layout: layoutFromStrings(['Datum: 21.07.2026', 'Gesamtbetrag  7,70']) }) });
    await runRules(h, { replaces: 'state-1' });
    expect(h.stored[0]).toMatchObject({ replaces: 'state-1' });
    expect(h.stored[0]).not.toHaveProperty('furtherFileIds');
  });
});

describe('the reading by a model of a document of several files', () => {
  const extractor = (seen: { further: number | undefined; mimeTypes: string[] }[]): JobExtractor => ({
    version: 'fake-1',
    extract: async (file) => {
      seen.push({ further: file.further?.length, mimeTypes: (file.further ?? []).map((part) => part.mimeType) });
      return { fields: {} } as never;
    },
  });
  const model = { ...base, kind: 'model', provider: 'ollama', url: 'http://127.0.0.1:1', model: 'm' } as const;

  it('hands the further files to the extractor and stores their ids; a document of one file gets none', async () => {
    const seen: { further: number | undefined; mimeTypes: string[] }[] = [];
    const h = harness({ blobs: { k1: 'one', k2: 'two' }, extractor: extractor(seen) });
    h.job.reserve('org', 'r1');
    h.job.start({ ...model, furtherPages: further('image/jpeg') } as ExtractionRequest);
    await h.job.idle();
    h.job.reserve('org', 'r1');
    h.job.start({ ...model } as ExtractionRequest);
    await h.job.idle();
    expect(seen).toEqual([{ further: 1, mimeTypes: ['image/jpeg'] }, { further: undefined, mimeTypes: [] }]);
    expect(h.stored[0]).toMatchObject({ furtherFileIds: ['f2'] });
    expect(h.stored[1]).not.toHaveProperty('furtherFileIds');
  });

  it('fails with file_unreadable when a further file is missing from the store', async () => {
    const h = harness({ blobs: { k1: 'one' }, extractor: extractor([]) });
    h.job.reserve('org', 'r1');
    h.job.start({ ...model, furtherPages: further('image/jpeg') } as ExtractionRequest);
    await h.job.idle();
    expect(h.stored[0]).toMatchObject({ result: { status: 'failed', failure: 'file_unreadable' }, furtherFileIds: ['f2'] });
  });
});

describe('one file with several documents (ADR-0066)', () => {
  const pdf = { ...base, mimeType: 'application/pdf' } as const;
  /** Page texts of invented invoices: `pages` is one array of lines per page. */
  const layerOf = (pages: string[][]): PdfTextEvidence => {
    const lines = pages.flat();
    return { lines, layout: pages.flatMap((page, index) => layoutFromStrings(page, index + 1)), pageCount: pages.length };
  };
  const twoInvoices = layerOf([
    ['Rechnung 1', 'Datum: 21.07.2026', 'Seite 1 von 2', 'Gesamtbetrag  10,00'],
    ['Rechnung 1', 'Seite 2 von 2', 'Gesamtbetrag  10,00'],
    ['Rechnung 2', 'Datum: 22.07.2026', 'Seite 1 von 1', 'Gesamtbetrag  20,00'],
  ]);

  it('stores a proposal and no values when the text layer holds several documents', async () => {
    const h = harness({ blobs: { k1: 'pdf' }, pdfText: async () => twoInvoices });
    await runRules(h, { ...pdf });
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]).toMatchObject({ method: 'rules', documentRanges: [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }], result: { status: 'read', prediction: { fields: {} } } });
  });

  it('reads the file as one document when asked to', async () => {
    const h = harness({ blobs: { k1: 'pdf' }, pdfText: async () => twoInvoices });
    await runRules(h, { ...pdf, asOneDocument: true });
    expect(h.stored.some((input) => 'documentRanges' in input)).toBe(false);
    expect(h.lines.join('\n')).not.toMatch(/documents found/);
  });

  it('looks for no documents in a file that has a range, and reads only its pages', async () => {
    const asked: ({ from: number; to: number } | undefined)[] = [];
    const h = harness({
      blobs: { k1: 'pdf' },
      pdfText: async (_bytes, pages) => {
        asked.push(pages);
        return layerOf([['Rechnung 2', 'Datum: 21.07.2026', 'Gesamtbetrag  20,00']]);
      },
    });
    await runRules(h, { ...pdf, pageFrom: 3, pageTo: 3 });
    expect(asked).toEqual([{ from: 3, to: 3 }]);
    expect(h.stored[0]).not.toHaveProperty('documentRanges');
  });

  it('looks for no documents in a second reading (replaces)', async () => {
    const h = harness({ blobs: { k1: 'pdf' }, pdfText: async () => twoInvoices });
    await runRules(h, { ...pdf, replaces: 'state' });
    expect(h.stored.some((input) => 'documentRanges' in input)).toBe(false);
    expect(h.lines.join('\n')).not.toMatch(/documents found/);
  });
});
