import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { OutputNotIgnoredError } from '../sevdesk/guard.js';
import { breakdownOf, cookieHeader, ExportError, formatSummary, runExport, serverOrigin } from './export.js';

const SECRET = 'S3CRETsessionValue123';
const PDF = Buffer.from('%PDF-1.4 invented');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

interface Invented {
  id: string;
  fileMime?: string | null;
  over?: Record<string, unknown>;
  bytes?: Buffer;
}

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (net: number, tax: number, rateBpSnapshot: number | null) => ({ position: 1, description: 'x', accountId: null, taxCodeKey: null, net, tax, rateBpSnapshot });

function receipt(r: Invented): Record<string, unknown> {
  const mime = r.fileMime === undefined ? 'application/pdf' : r.fileMime;
  return {
    id: r.id,
    status: 'booked',
    kind: 'invoice',
    direction: 'expense',
    supplierName: 'Erfundene Firma GmbH',
    supplierVatId: 'ATU12345675',
    documentNumber: 'R-1',
    issueDate: '2025-03-01',
    currency: 'EUR',
    netTotal: 10000,
    taxTotal: 2000,
    grossTotal: 12000,
    files: mime === null ? [] : [{ id: `f-${r.id}`, mimeType: mime }],
    lines: [line(10000, 2000, 2000)],
    extraction: null,
    ...r.over,
  };
}

interface Mock { server: Server; url: string; requests: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] }

async function start(receipts: Invented[], options: { pageSize?: number; unknown?: string[] } = {}): Promise<Mock> {
  const requests: Mock['requests'] = [];
  const byId = new Map(receipts.map((r) => [r.id, r]));
  const listed = [...receipts.map((r) => r.id), ...(options.unknown ?? [])];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      const json = (value: unknown): void => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const url = req.url ?? '';
      if (url === '/api/auth/session') return json({ organization: { baseCurrency: 'EUR' } });
      if (url === '/api/commands/receipt.list') {
        const input = JSON.parse(body) as { afterId?: string };
        const size = options.pageSize ?? 100;
        const start = input.afterId === undefined ? 0 : listed.indexOf(input.afterId) + 1;
        const page = listed.slice(start, start + size);
        return json({ receipts: page.map((id) => ({ id })), nextAfterId: start + size < listed.length ? (page[page.length - 1] as string) : null });
      }
      if (url === '/api/commands/receipt.get') {
        const found = byId.get((JSON.parse(body) as { id: string }).id);
        if (found === undefined) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"Erfundene Firma GmbH"}}'); return; }
        return json(receipt(found));
      }
      const file = /^\/api\/files\/f-([\w-]+)\?download=1$/.exec(url);
      if (file !== null) {
        const found = byId.get(file[1] as string);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(found?.bytes ?? (found?.fileMime === 'image/png' ? PNG : PDF));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${address.port}`, requests };
}

let mock: Mock | undefined;
afterEach(async () => {
  if (mock !== undefined) await new Promise<void>((done) => mock?.server.close(() => done()));
  mock = undefined;
});

const out = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), 'marie-export-')), 'set');
const base = { cookie: SECRET, isIgnored: () => true, today: '2026-12-20', pageCount: async () => 1, textLayerLength: async () => 500 };

describe('mapping to truth', () => {
  it('writes the file, the truth and the manifest of a receipt with one rate', async () => {
    mock = await start([{ id: uuid(1) }]);
    const outDir = await out();
    const summary = await runExport({ ...base, server: mock.url, outDir, allowHosts: ['inference.example.com'] });
    expect(summary).toEqual({ exported: 1, skipped: {}, tags: { digital_pdf: 1 } });
    expect(await readFile(join(outDir, 'documents', `${uuid(1)}.pdf`))).toEqual(PDF);
    const truth = JSON.parse(await readFile(join(outDir, 'truth', `${uuid(1)}.json`), 'utf8'));
    expect(truth).toMatchObject({ supplierName: 'Erfundene Firma GmbH', supplierVatId: 'ATU12345675', documentNumber: 'R-1', issueDate: '2025-03-01', currency: 'EUR', net: 10000, tax: 2000, gross: 12000, documentKind: 'invoice', taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2000 }] });
    expect(truth.unlabelled).toEqual(['supplierAddress', 'serviceDate', 'dueDate', 'iban', 'paymentReference', 'lines']);
    const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'marie-export', version: '2026-12-20', privacy: 'private', labelStatus: 'verified', allowedHosts: ['inference.example.com'] });
    expect(manifest.documents).toEqual([{ id: uuid(1), file: `documents/${uuid(1)}.pdf`, truth: `truth/${uuid(1)}.json`, tags: ['digital_pdf'], split: 'heldout' }]);
    // the set loads as a data set
    expect((await loadDataset(outDir)).documents).toHaveLength(1);
  });

  it('groups two rates and tags them; a line without a rate leaves the breakdown unlabelled', async () => {
    mock = await start([
      { id: uuid(1), over: { netTotal: 11000, taxTotal: 2100, grossTotal: 13100, lines: [line(10000, 2000, 2000), line(1000, 100, 1000), line(0, 0, 2000)].map((l, i) => ({ ...l, rateBpSnapshot: [2000, 1000, 2000][i] })) } },
      { id: uuid(2), over: { lines: [line(10000, 2000, null)] } },
    ]);
    const outDir = await out();
    const summary = await runExport({ ...base, server: mock.url, outDir });
    expect(summary.tags['two_rates']).toBe(1);
    const two = JSON.parse(await readFile(join(outDir, 'truth', `${uuid(1)}.json`), 'utf8'));
    expect(two.taxBreakdown).toEqual([{ rateBp: 2000, base: 10000, tax: 2000 }, { rateBp: 1000, base: 1000, tax: 100 }]);
    expect(two.unlabelled).not.toContain('taxBreakdown');
    const unknown = JSON.parse(await readFile(join(outDir, 'truth', `${uuid(2)}.json`), 'utf8'));
    expect(unknown.taxBreakdown).toEqual([]);
    expect(unknown.unlabelled).toContain('taxBreakdown');
  });

  it('tags a foreign currency, a credit note, a model reading, a scan, a photo and several pages; a missing VAT id is unlabelled', async () => {
    mock = await start([
      { id: uuid(1), over: { currency: 'USD', supplierVatId: null, kind: 'credit_note', extraction: { method: 'model', outcome: 'applied' } } },
      { id: uuid(2), fileMime: 'image/png' },
      { id: uuid(3) },
    ]);
    const outDir = await out();
    let n = 0;
    const summary = await runExport({ ...base, server: mock.url, outDir, textLayerLength: async () => (++n === 1 ? 3 : 500), pageCount: async () => 3 });
    expect(summary.tags).toEqual({ credit_note: 1, digital_pdf: 1, foreign_currency: 1, multi_page: 2, photo: 1, read_by_model: 1, scan: 1 });
    const truth = JSON.parse(await readFile(join(outDir, 'truth', `${uuid(1)}.json`), 'utf8'));
    expect(truth.supplierVatId).toBeNull();
    expect(truth.unlabelled).toContain('supplierVatId');
    expect(truth.documentKind).toBe('credit_note');
    expect(await readFile(join(outDir, 'documents', `${uuid(2)}.png`))).toEqual(PNG);
  });

  it('breakdownOf refuses lines that do not add up to the gross', () => {
    expect(breakdownOf([line(100, 20, 2000)], 121)).toBeNull();
    expect(breakdownOf([], 0)).toBeNull();
  });
});

describe('skips', () => {
  it('counts what it leaves out per reason, keeps the others and asks only for booked receipts of the direction', async () => {
    mock = await start([
      { id: uuid(1) },
      { id: uuid(2), fileMime: null },
      { id: uuid(3), fileMime: 'application/zip' },
      { id: uuid(4), over: { supplierName: null } },
      { id: uuid(5), over: { issueDate: null } },
      { id: uuid(6), over: { grossTotal: null } },
      { id: uuid(7), over: { currency: null } },
      { id: uuid(8), over: { status: 'ready' } },
    ]);
    const summary = await runExport({ ...base, server: mock.url, outDir: await out(), from: '2025-01-01', to: '2025-12-31' });
    expect(summary.exported).toBe(1);
    expect(summary.skipped).toEqual({ no_file: 1, file_type_unsupported: 1, no_supplier_name: 1, no_issue_date: 1, no_gross: 1, no_currency: 1, receipt_unavailable: 1 });
    const list = JSON.parse((mock.requests.find((r) => r.url === '/api/commands/receipt.list') as { body: string }).body);
    expect(list).toMatchObject({ status: 'booked', direction: 'expense', from: '2025-01-01', to: '2025-12-31' });
  });

  it('follows the pages and stops at --limit', async () => {
    mock = await start([1, 2, 3, 4, 5].map((n) => ({ id: uuid(n) })), { pageSize: 2 });
    expect((await runExport({ ...base, server: mock.url, outDir: await out() })).exported).toBe(5);
    expect((await runExport({ ...base, server: mock.url, outDir: await out(), limit: 3 })).exported).toBe(3);
  });

  it('asks for both directions with --direction all', async () => {
    mock = await start([{ id: uuid(1) }]);
    await runExport({ ...base, server: mock.url, outDir: await out(), direction: 'all' });
    const list = JSON.parse((mock.requests.find((r) => r.url === '/api/commands/receipt.list') as { body: string }).body);
    expect(list).not.toHaveProperty('direction');
  });
});

describe('the session cookie', () => {
  it('is sent as the Cookie header only, with the headers the web client sends, and read commands only', async () => {
    mock = await start([{ id: uuid(1) }]);
    const outDir = await out();
    const summary = await runExport({ ...base, server: mock.url, outDir });
    const text = formatSummary(summary);
    expect(text).not.toContain(SECRET);
    for (const request of mock.requests) {
      expect(request.headers.cookie).toBe(`marie_session=${SECRET}`);
      expect(request.url).not.toContain(SECRET);
      expect(request.body).not.toContain(SECRET);
      if (request.method === 'POST') {
        expect(request.headers['x-marie-request']).toBe('1');
        expect(request.headers.origin).toBe(mock.url);
        expect(request.url).toMatch(/^\/api\/commands\/receipt\.(list|get)$/);
      } else expect(request.url).toMatch(/^\/api\/(auth\/session|files\/[\w-]+\?download=1)$/);
    }
    // nothing on disk holds it
    const files: string[] = [];
    for (const dir of ['documents', 'truth', '.']) for (const name of await readdir(join(outDir, dir))) files.push(join(outDir, dir, name));
    for (const file of files) if (!(await readdir(file).then(() => true, () => false))) expect((await readFile(file)).toString('latin1')).not.toContain(SECRET);
  });

  it('is named by the transport and never in an error', async () => {
    expect(cookieHeader('abc', new URL('https://marie.example'))).toBe('__Host-marie_session=abc');
    expect(cookieHeader('marie_session=abc', new URL('https://marie.example'))).toBe('marie_session=abc');
    for (const bad of ['', '  ', 'a b', 'x;y=z', `${SECRET}\r\nX: y`]) {
      try {
        cookieHeader(bad, new URL('http://127.0.0.1'));
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ExportError);
        expect((error as Error).message).not.toContain(bad.trim() === '' ? '\u0000' : bad.trim());
      }
    }
  });

  it('a refused session says the status and nothing of the body or the cookie', async () => {
    const server = createServer((_req, res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"Erfundene Firma GmbH"}}'); });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      await runExport({ ...base, server: url, outDir: await out() });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toContain('401');
      expect((error as Error).message).not.toContain(SECRET);
      expect((error as Error).message).not.toContain('Erfundene');
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it('a receipt the server does not have is counted, and its error text is kept nowhere', async () => {
    mock = await start([{ id: uuid(1) }], { unknown: [uuid(9)] });
    const outDir = await out();
    const summary = await runExport({ ...base, server: mock.url, outDir });
    expect(summary).toMatchObject({ exported: 1, skipped: { receipt_unavailable: 1 } });
    expect(formatSummary(summary)).not.toContain('Erfundene');
  });
});

describe('guards', () => {
  it('refuses an output directory that is not git-ignored, before any request', async () => {
    mock = await start([{ id: uuid(1) }]);
    await expect(runExport({ ...base, server: mock.url, outDir: await out(), isIgnored: () => false })).rejects.toThrow(OutputNotIgnoredError);
    expect(mock.requests).toEqual([]);
  });

  it('refuses plain http to a public host and a malformed server, before any request', async () => {
    expect(() => serverOrigin('http://marie.example.com')).toThrow(/https/);
    expect(() => serverOrigin('http://8.8.8.8:3940')).toThrow(/https/);
    expect(() => serverOrigin('ftp://marie.example.com')).toThrow(ExportError);
    expect(() => serverOrigin('nonsense')).toThrow(ExportError);
    expect(serverOrigin('https://marie.example.com').origin).toBe('https://marie.example.com');
    expect(serverOrigin('http://127.0.0.1:3940').protocol).toBe('http:');
    expect(serverOrigin('http://192.168.1.5:3940').protocol).toBe('http:');
    await expect(runExport({ ...base, server: 'http://marie.example.com', outDir: await out() })).rejects.toThrow(/https/);
  });

  it('refuses a directory that already holds a manifest unless --replace, which writes the set again', async () => {
    mock = await start([{ id: uuid(1) }]);
    const outDir = await out();
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'manifest.json'), '{}');
    await expect(runExport({ ...base, server: mock.url, outDir })).rejects.toThrow(/--replace/);
    expect(mock.requests).toEqual([]);
    await runExport({ ...base, server: mock.url, outDir, replace: true });
    expect((await loadDataset(outDir)).documents).toHaveLength(1);
  });

  it('writes nothing at all when the server sends an id that is not one', async () => {
    for (const hostile of [{ id: uuid(2), over: { id: '../../pwn' } }, { id: uuid(2), over: { files: [{ id: '../../api/commands/receipt.list', mimeType: 'application/pdf' }] } }]) {
      mock = await start([{ id: uuid(1) }, hostile]);
      const outDir = await out();
      await expect(runExport({ ...base, server: mock.url, outDir })).rejects.toThrow(/not one/);
      await expect(readdir(outDir)).rejects.toThrow(/ENOENT/);
      expect(mock.requests.some((r) => r.url.includes('..'))).toBe(false);
      await new Promise<void>((done) => mock?.server.close(() => done()));
      mock = undefined;
    }
  });

  it('keeps the set it replaces when the new manifest is not valid', async () => {
    mock = await start([{ id: uuid(1) }]);
    const outDir = await out();
    await runExport({ ...base, server: mock.url, outDir });
    await expect(runExport({ ...base, server: mock.url, outDir, replace: true, allowHosts: ['https://not-a-host-name'] })).rejects.toThrow(/manifest/);
    expect((await loadDataset(outDir)).documents).toHaveLength(1);
  });

  it('does not send the cookie over plain http to a name that begins like an address', () => {
    expect(() => serverOrigin('http://10.example.com')).toThrow(/https/);
    expect(() => serverOrigin('http://127.0.0.1.nip.io:3940')).toThrow(/https/);
  });

  it('prints counts only', () => {
    const text = formatSummary({ exported: 2, skipped: { no_file: 1 }, tags: { digital_pdf: 2 } });
    expect(text).toBe('exported: 2\nskipped:\n  no_file: 1\ntags:\n  digital_pdf: 2\n');
  });
});
