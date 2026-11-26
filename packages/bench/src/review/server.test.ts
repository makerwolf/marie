import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { OutputNotIgnoredError } from '../sevdesk/guard.js';
import { EXCLUDE_REASONS } from './store.js';
import { kit } from './derive.js';
import { formatAmount } from './form.js';
import { rateChipsOf, startReviewServer, type ReviewServerOptions, type RunningReviewServer } from './server.js';
import { copySyntheticSet } from './test-support.js';

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  text: string;
  json: () => any;
}

function send(running: RunningReviewServer, method: string, path: string, options: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    const req = request({ host: '127.0.0.1', port: running.port, method, path, headers: { ...options.headers, ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString('utf8'), json: () => JSON.parse(body.toString('utf8')) });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const CLOCK = new Date('2026-11-25T12:34:56.000Z');
let running: RunningReviewServer | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(options: Partial<ReviewServerOptions> = {}, privateSet = false): Promise<{ dir: string; server: RunningReviewServer; get: (path: string) => Promise<Reply>; post: (path: string, body: unknown, headers?: Record<string, string>) => Promise<Reply> }> {
  const dir = options.datasetDirectory ?? (await copySyntheticSet({ privateSet }));
  const server = await startReviewServer({ datasetDirectory: dir, reviewer: 'Tester', now: () => CLOCK, token: 'test-token', isIgnored: () => true, ...options });
  running = server;
  const good = { Host: `127.0.0.1:${server.port}`, Origin: `http://127.0.0.1:${server.port}`, 'X-Marie-Token': 'test-token', 'Content-Type': 'application/json' };
  return {
    dir,
    server,
    get: (path) => send(server, 'GET', path, { headers: { Host: good.Host } }),
    post: (path, body, headers) => send(server, 'POST', path, { headers: { ...good, ...headers }, body }),
  };
}

const sha = async (path: string): Promise<string> => createHash('sha256').update(await readFile(path)).digest('hex');

describe('startup', () => {
  it('binds to 127.0.0.1 only and refuses another address', async () => {
    const { server } = await start();
    expect((server.server.address() as { address: string }).address).toBe('127.0.0.1');
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
    await expect(startReviewServer({ datasetDirectory: await copySyntheticSet(), reviewer: 'x', host: '0.0.0.0' })).rejects.toThrow(/only 127.0.0.1/);
    await expect(startReviewServer({ datasetDirectory: await copySyntheticSet(), reviewer: 'x', host: '::' })).rejects.toThrow(/refusing to bind/);
  });
  it('refuses a private data set that git does not ignore, accepts one it ignores', async () => {
    const dir = await copySyntheticSet({ privateSet: true });
    await expect(startReviewServer({ datasetDirectory: dir, reviewer: 'x' })).rejects.toThrow(OutputNotIgnoredError);
    await expect(startReviewServer({ datasetDirectory: dir, reviewer: 'x', isIgnored: () => false })).rejects.toThrow(OutputNotIgnoredError);
    await start({ datasetDirectory: dir });
  });
  it('lets a synthetic data set start without the git check', async () => {
    await start({ isIgnored: () => false });
  });
});

describe('request checks', () => {
  it('rejects a wrong Host header (DNS rebinding) on every route', async () => {
    const { server } = await start();
    for (const host of ['evil.example', `evil.example:${server.port}`, '127.0.0.1', `127.0.0.1:${server.port + 1}`, `localhost:${server.port + 1}`]) {
      for (const path of ['/', '/api/state', '/api/doc/plain-1', '/api/file/plain-1', '/api/page/plain-1/1']) {
        expect((await send(server, 'GET', path, { headers: { Host: host } })).status).toBe(403);
      }
    }
    expect((await send(server, 'GET', '/api/state', { headers: { Host: `localhost:${server.port}` } })).status).toBe(200);
  });
  it('rejects other methods', async () => {
    const { server } = await start();
    for (const method of ['PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      expect((await send(server, method, '/api/state', { headers: { Host: `127.0.0.1:${server.port}` } })).status).toBe(405);
    }
  });
  it('rejects cross-site fetches by fetch metadata', async () => {
    const { server } = await start();
    const host = `127.0.0.1:${server.port}`;
    expect((await send(server, 'GET', '/api/file/plain-1', { headers: { Host: host, 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await send(server, 'GET', '/api/file/plain-1', { headers: { Host: host, 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200);
    expect((await send(server, 'GET', '/', { headers: { Host: host, 'Sec-Fetch-Site': 'none' } })).status).toBe(200);
  });
  it('requires a matching Origin, the token and JSON for state-changing requests, and writes nothing otherwise', async () => {
    const { dir, server, post } = await start();
    const body = { status: 'excluded', excludeReason: 'duplicate' };
    const host = `127.0.0.1:${server.port}`;
    const base: Record<string, string> = { Host: host, Origin: `http://${host}`, 'X-Marie-Token': 'test-token', 'Content-Type': 'application/json' };
    const attempts: [string, Record<string, string>, number][] = [
      ['no Origin', { Origin: '' }, 403],
      ['foreign Origin', { Origin: 'http://evil.example' }, 403],
      ['Origin of another port', { Origin: `http://127.0.0.1:${server.port + 1}` }, 403],
      ['Origin https', { Origin: `https://${host}` }, 403],
      ['no token', { 'X-Marie-Token': '' }, 403],
      ['wrong token', { 'X-Marie-Token': 'test-tokex' }, 403],
      ['longer token', { 'X-Marie-Token': 'test-token-and-more' }, 403],
      ['form content type', { 'Content-Type': 'application/x-www-form-urlencoded' }, 415],
    ];
    for (const [label, change, status] of attempts) {
      const headers = { ...base, ...change };
      for (const key of Object.keys(headers)) if (headers[key] === '') delete headers[key];
      expect([label, (await send(server, 'POST', '/api/review/plain-1', { headers, body })).status]).toEqual([label, status]);
      expect([label, (await send(server, 'POST', '/api/check/plain-1', { headers, body: {} })).status]).toEqual([label, status]);
    }
    await expect(readdir(join(dir, 'reviews'))).rejects.toThrow();
    expect((await post('/api/review/plain-1', body)).status).toBe(200);
  });
  it('rejects bad bodies', async () => {
    const { server, post } = await start();
    expect((await post('/api/review/plain-1', 'not json')).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'maybe' })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'excluded' })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'verified', excludeReason: 'duplicate' })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'verified', fields: { unknownField: { state: 'value' } } })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'verified', extra: 1 })).status).toBe(400);
    expect((await post('/api/review/plain-1', JSON.stringify({ note: 'x'.repeat(1_100_000) }))).status).toBe(413);
    expect((await send(server, 'GET', '/api/review/plain-1', { headers: { Host: `127.0.0.1:${server.port}` } })).status).toBe(405);
  });
});

describe('documents only by id', () => {
  it('serves a document with its content type and refuses anything that is not a manifest id', async () => {
    const { dir, get } = await start();
    const file = await get('/api/file/plain-1');
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.body.equals(await readFile(join(dir, 'documents', 'plain-1.pdf')))).toBe(true);
    await writeFile(join(dir, 'secret.txt'), 'secret');
    for (const path of [
      '/api/file/..%2Fmanifest.json', '/api/file/../manifest.json', '/api/file/%2e%2e%2fsecret.txt', '/api/file/documents/plain-1.pdf',
      '/api/file/plain-1.pdf', '/api/file/%2Fetc%2Fpasswd', '/api/file/plain-1%00', '/api/file/%ZZ', '/api/file/', '/api/file', '/api/doc/..%2Ftruth%2Fplain-1.json',
      '/manifest.json', '/documents/plain-1.pdf', '/truth/plain-1.json', '/secret.txt', '/reviews/plain-1.json',
    ]) {
      const reply = await get(path);
      expect([path, reply.status, reply.text.includes('secret')]).toEqual([path, 404, false]);
    }
  });
  it('serves images with their type', async () => {
    const dir = await copySyntheticSet();
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    await writeFile(join(dir, 'documents', 'photo.png'), png);
    await writeFile(join(dir, 'truth', 'photo.json'), await readFile(join(dir, 'truth', 'plain-1.json')));
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    manifest.documents.push({ id: 'photo', file: 'documents/photo.png', truth: 'truth/photo.json', tags: ['photo'], split: 'dev' });
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
    const { get } = await start({ datasetDirectory: dir });
    const reply = await get('/api/file/photo');
    expect(reply.headers['content-type']).toBe('image/png');
    expect(reply.body.equals(png)).toBe(true);
  });
});

describe('page images of PDFs', () => {
  const PNG_SIGNATURE = '89504e470d0a1a0a';
  it('serves a rendered page as PNG by document id and page number, with the file route headers', async () => {
    const { get } = await start({ pageLongSide: 800 });
    const doc = (await get('/api/doc/plain-1')).json();
    expect(doc.pages).toBeGreaterThanOrEqual(1);
    const reply = await get('/api/page/plain-1/1');
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('image/png');
    expect(reply.body.subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(reply.headers['referrer-policy']).toBe('no-referrer');
    expect(reply.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(String(reply.headers['content-security-policy'])).toContain("default-src 'none'");
    const width = reply.body.readUInt32BE(16);
    const height = reply.body.readUInt32BE(20);
    expect(Math.max(width, height)).toBe(800);
    // a second request is served from the in-memory cache and is identical
    expect((await get('/api/page/plain-1/1')).body.equals(reply.body)).toBe(true);
  });
  it('shows every page of a multi-page PDF and refuses a page beyond the last', async () => {
    const { get } = await start({ pageLongSide: 600 });
    const state = (await get('/api/state')).json();
    let multi: { id: string; pages: number } | undefined;
    for (const item of state.queue as { id: string }[]) {
      const pages = (await get(`/api/doc/${item.id}`)).json().pages as number;
      if (pages > 1) {
        multi = { id: item.id, pages };
        break;
      }
    }
    expect(multi).toBeDefined();
    const { id, pages } = multi as { id: string; pages: number };
    expect((await get(`/api/page/${id}/${pages}`)).status).toBe(200);
    expect((await get(`/api/page/${id}/${pages + 1}`)).status).toBe(404);
  });
  it('answers 404 for an unknown id, a bad or out-of-range page number and non-PDF documents; never takes a path', async () => {
    const dir = await copySyntheticSet();
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    await writeFile(join(dir, 'documents', 'photo.png'), png);
    await writeFile(join(dir, 'truth', 'photo.json'), await readFile(join(dir, 'truth', 'plain-1.json')));
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    manifest.documents.push({ id: 'photo', file: 'documents/photo.png', truth: 'truth/photo.json', tags: ['photo'], split: 'dev' });
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
    const { get, post } = await start({ datasetDirectory: dir, pageLongSide: 500 });
    for (const path of [
      '/api/page/nothing/1', '/api/page/plain-1/0', '/api/page/plain-1/99', '/api/page/plain-1/-1', '/api/page/plain-1/1.5', '/api/page/plain-1/abc',
      '/api/page/plain-1/01', '/api/page/plain-1/', '/api/page/plain-1', '/api/page/..%2Fmanifest.json/1', '/api/page/plain-1.pdf/1', '/api/page/%ZZ/1', '/api/page/photo/1',
    ]) {
      expect([path, (await get(path)).status]).toEqual([path, 404]);
    }
    expect((await get('/api/doc/photo')).json().pages).toBe(1);
    expect((await post('/api/page/plain-1/1', {})).status).toBe(405);
  });
  it('checks the Host header and fetch metadata like every other route', async () => {
    const { server } = await start({ pageLongSide: 500 });
    for (const host of ['evil.example', `127.0.0.1:${server.port + 1}`]) {
      expect((await send(server, 'GET', '/api/page/plain-1/1', { headers: { Host: host } })).status).toBe(403);
    }
    const host = `127.0.0.1:${server.port}`;
    expect((await send(server, 'GET', '/api/page/plain-1/1', { headers: { Host: host, 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await send(server, 'GET', '/api/page/plain-1/1', { headers: { Host: host, 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200);
  });
  it('reports a PDF that cannot be rendered: pages null in the document info, 422 for its page, original still served', async () => {
    const dir = await copySyntheticSet();
    await writeFile(join(dir, 'documents', 'plain-3.pdf'), 'this is not a pdf');
    const { get } = await start({ datasetDirectory: dir, pageLongSide: 500 });
    expect((await get('/api/doc/plain-3')).json().pages).toBeNull();
    const reply = await get('/api/page/plain-3/1');
    expect(reply.status).toBe(422);
    expect(reply.text).toBe('cannot render');
    expect((await get('/api/file/plain-3')).status).toBe(200);
  });
  it('keeps no rendered page on disk', async () => {
    const { dir, get } = await start({ pageLongSide: 500 });
    await get('/api/page/plain-1/1');
    expect((await readdir(dir)).sort()).toEqual(['documents', 'manifest.json', 'truth']);
  });
});

describe('response headers and page', () => {
  it('sets the security headers on pages, data, files and errors', async () => {
    const { get } = await start();
    for (const path of ['/', '/api/state', '/api/doc/plain-1', '/api/file/plain-1', '/api/page/plain-1/1', '/api/page/plain-1/99', '/nothing']) {
      const reply = await get(path);
      expect([path, reply.headers['cache-control']]).toEqual([path, 'no-store']);
      expect(reply.headers['x-content-type-options']).toBe('nosniff');
      expect(reply.headers['referrer-policy']).toBe('no-referrer');
      expect(reply.headers['content-security-policy']).toBeDefined();
    }
  });
  it('serves a page whose CSP nonce matches, with no foreign URL and the token only in a meta tag', async () => {
    const { get } = await start();
    const page = await get('/');
    const csp = String(page.headers['content-security-policy']);
    const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1] as string;
    expect(nonce.length).toBeGreaterThan(10);
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    for (const directive of ["default-src 'none'", "img-src 'self'", "frame-src 'self'", "object-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    const html = page.text;
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain(`<style nonce="${nonce}">`);
    // every executable block carries the nonce; the only other script is a JSON data block
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1] as string);
    expect(scripts.filter((a) => !a.includes(`nonce="${nonce}"`))).toEqual([' type="application/json" id="config"']);
    expect([...html.matchAll(/<style\b([^>]*)>/g)].every((m) => (m[1] as string).includes(`nonce="${nonce}"`))).toBe(true);
    expect(html).not.toMatch(/\son[a-z]+=/i); // no inline event handler attributes
    expect(html).not.toMatch(/\sstyle=/i); // no inline style attributes (blocked by the CSP)
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/(?:src|href)=["']\/\//i);
    expect(html).toContain('<meta name="marie-token" content="test-token">');
    expect(html.split('test-token')).toHaveLength(2);
    expect(html).toContain('lang="de"');
    expect(html).toContain('Bestätigen und weiter');
    expect((await get('/')).headers['content-security-policy']).not.toBe(csp); // a fresh nonce per response
  });
  it('shows the token to nobody else: not in the data endpoints', async () => {
    const { get } = await start();
    for (const path of ['/api/state', '/api/doc/plain-1', '/api/summary']) expect((await get(path)).text).not.toContain('test-token');
  });
  it('uses a random token when none is given', async () => {
    const server = await startReviewServer({ datasetDirectory: await copySyntheticSet(), reviewer: 'x' });
    running = server;
    const other = await startReviewServer({ datasetDirectory: await copySyntheticSet(), reviewer: 'x' });
    expect(server.token.length).toBeGreaterThanOrEqual(24);
    expect(other.token).not.toBe(server.token);
    await other.close();
  });
});

describe('reviewing', () => {
  it('shows the original and the current form values for a document', async () => {
    const { get } = await start();
    const doc = (await get('/api/doc/plain-2')).json();
    expect(doc).toMatchObject({ id: 'plain-2', mime: 'application/pdf', review: null, originalUnlabelled: [] });
    expect(doc.current.supplierName).toEqual({ state: 'value', text: 'Zwirbeldruck e.U.' });
    expect(doc.current.gross.text).toBe('1522,34');
    expect(doc.current.issueDate.text).toBe('01.04.2026');
    expect(doc.current.taxBreakdown.rows).toEqual([{ rate: '20', base: '1268,62', tax: '253,72' }]);
    expect(doc.current).toEqual(doc.original);
  });
  it('saves a verified review with the corrected truth, leaving the original byte-identical', async () => {
    const { dir, get, post } = await start({}, true);
    const originalPath = join(dir, 'truth', 'plain-1.json');
    const before = await sha(originalPath);
    const manifestBefore = await sha(join(dir, 'manifest.json'));
    const truthBefore = JSON.parse(await readFile(originalPath, 'utf8'));
    const reply = await post('/api/review/plain-1', { status: 'verified', note: ' checked twice ', fields: { supplierName: { state: 'value', text: 'Neuer Name GmbH' }, gross: { state: 'value', text: '1.000,00' }, dueDate: { state: 'null' }, iban: { state: 'unchecked' } } });
    expect(reply.status).toBe(200);
    expect(reply.json()).toMatchObject({ ok: true, changedFields: expect.arrayContaining(['supplierName', 'gross', 'dueDate', 'iban']) });
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved).toMatchObject({
      documentId: 'plain-1', status: 'verified', reviewer: 'Tester', reviewedAt: '2026-11-25T12:34:56.000Z', note: 'checked twice',
      truth: { supplierName: 'Neuer Name GmbH', gross: 100000, dueDate: null, iban: truthBefore.iban, unlabelled: ['iban'] },
    });
    expect(saved.changedFields).toEqual(['supplierName', 'dueDate', 'gross', 'iban']);
    expect(saved).not.toHaveProperty('excludeReason');
    expect(Object.keys(saved)).toEqual(['documentId', 'status', 'reviewer', 'reviewedAt', 'truth', 'changedFields', 'note']);
    expect(await sha(originalPath)).toBe(before);
    expect(await sha(join(dir, 'manifest.json'))).toBe(manifestBefore);
    // and the page now shows the review
    const doc = (await get('/api/doc/plain-1')).json();
    expect(doc.review).toMatchObject({ status: 'verified', note: 'checked twice' });
    expect(doc.current.supplierName.text).toBe('Neuer Name GmbH');
    expect(doc.original.supplierName.text).toBe(truthBefore.supplierName);
    expect((await get('/api/state')).json().queue.find((q: { id: string }) => q.id === 'plain-1').status).toBe('verified');
    // a benchmark with reviewed labels sees it
    const reviewed = await loadDataset(dir, { labels: 'reviewed' });
    expect(reviewed.documents.find((d) => d.entry.id === 'plain-1')).toMatchObject({ verified: true, unlabelled: ['iban'] });
  });
  it('overwrites on a second save and keeps the first in history', async () => {
    const { dir, post } = await start();
    await post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: 'Eins' } } });
    await post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: 'Zwei' } } });
    expect(JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8')).truth.supplierName).toBe('Zwei');
    expect(await readdir(join(dir, 'reviews', 'history'))).toEqual(['plain-1.1.json']);
    expect(JSON.parse(await readFile(join(dir, 'reviews', 'history', 'plain-1.1.json'), 'utf8')).truth.supplierName).toBe('Eins');
  });
  it('handles concurrent saves of one document without losing history', async () => {
    const { dir, post } = await start();
    const names = ['A', 'B', 'C', 'D'];
    await Promise.all(names.map((n) => post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: n } } })));
    expect((await readdir(join(dir, 'reviews', 'history'))).sort()).toEqual(['plain-1.1.json', 'plain-1.2.json', 'plain-1.3.json']);
  });
  it('reports validation errors per field with 422 and writes nothing', async () => {
    const { dir, post } = await start();
    const reply = await post('/api/review/plain-1', {
      status: 'verified',
      fields: { gross: { state: 'value', text: 'abc' }, issueDate: { state: 'value', text: '32.01.2026' }, supplierName: { state: 'null' }, taxBreakdown: { state: 'unchecked' } },
    });
    expect(reply.status).toBe(422);
    expect(reply.json()).toEqual({
      ok: false,
      hints: [],
      errors: { supplierName: { code: 'notNullable' }, issueDate: { code: 'invalidDate' }, gross: { code: 'invalidAmount' }, taxBreakdown: { code: 'criticalUnchecked' } },
    });
    await expect(readdir(join(dir, 'reviews'))).rejects.toThrow();
  });
  const typedLine = (amount: string, mode: 'gross' | 'net', pair: { rate?: string; tax?: string }): Record<string, unknown> => ({
    amount, mode, rate: pair.rate ?? '', rateTyped: pair.rate !== undefined, tax: pair.tax ?? '', taxTyped: pair.tax !== undefined,
  });
  it('builds net, tax, gross and the breakdown from the amount lines and records what was calculated, itself', async () => {
    const { dir, post } = await start();
    const amounts = { checked: true, lines: [typedLine('4,00', 'gross', { rate: '20' })] };
    const reply = await post('/api/review/plain-1', { status: 'verified', amounts });
    expect(reply.status).toBe(200);
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved.truth).toMatchObject({ net: 333, tax: 67, gross: 400, taxBreakdown: [{ rateBp: 2000, base: 333, tax: 67 }] });
    expect(saved.derivedFields).toEqual(['net', 'tax', 'taxBreakdown[0].base', 'taxBreakdown[0].tax']);
    expect(saved.changedFields).toEqual(expect.arrayContaining(['net', 'tax', 'gross', 'taxBreakdown']));
    // a line typed with the tax: the rate is the calculated one
    await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [typedLine('100,00', 'net', { tax: '19,00' })] } });
    const second = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(second.truth.taxBreakdown).toEqual([{ rateBp: 1900, base: 10000, tax: 1900 }]);
    expect(second.derivedFields).toEqual(['gross', 'taxBreakdown[0].rateBp']);
  });
  it('takes no number from the page: texts of the calculated side are ignored, unknown keys refused', async () => {
    const { dir, post } = await start();
    const line = { ...typedLine('119,00', 'gross', { rate: '19' }), tax: '999,00', taxTyped: false };
    expect((await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [line] } })).status).toBe(200);
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved.truth.taxBreakdown).toEqual([{ rateBp: 1900, base: 10000, tax: 1900 }]);
    expect(saved.truth.gross).toBe(11900);
    expect((await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [line], totals: { gross: 1 } } })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'verified', derivedFields: ['net'] })).status).toBe(400);
    expect((await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [{ ...line, mode: 'both' }] } })).status).toBe(400);
  });
  it('several rates, a credit note and a zero rate', async () => {
    const { dir, post } = await start();
    await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [typedLine('-119,00', 'gross', { rate: '19' }), typedLine('-10,70', 'gross', { tax: '-0,70' }), typedLine('-5,00', 'net', { rate: '0' })] } });
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved.truth).toMatchObject({ net: -11500, tax: -1970, gross: -13470 });
    expect(saved.truth.taxBreakdown).toEqual([{ rateBp: 1900, base: -10000, tax: -1900 }, { rateBp: 700, base: -1000, tax: -70 }, { rateBp: 0, base: -500, tax: 0 }]);
  });
  it('a printed total that differs is stored as typed and shows up as a hint; the lines stay what they are', async () => {
    const { dir, post } = await start();
    const amounts = { checked: true, lines: [typedLine('4,00', 'gross', { rate: '20' })], override: { net: '', tax: '', gross: '4,01' } };
    const reply = await post('/api/review/plain-1', { status: 'verified', amounts });
    expect(reply.status).toBe(200);
    expect(reply.json().hints.map((h: { code: string }) => h.code)).toContain('netPlusTaxGross');
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved.truth).toMatchObject({ net: 333, tax: 67, gross: 401 });
    expect(saved.derivedFields).not.toContain('gross');
    expect((await post('/api/check/plain-1', { amounts: { ...amounts, override: { net: 'x', tax: '', gross: '' } } })).json().errors).toEqual({ net: { code: 'invalidAmount' } });
  });
  it('reports incomplete lines per field and needs one complete line; "not checked" stores all four as unlabelled', async () => {
    const { dir, post } = await start();
    const incomplete = await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [typedLine('4,00', 'gross', { rate: '20' }), typedLine('3,00', 'gross', {})] } });
    expect(incomplete.status).toBe(422);
    expect(incomplete.json().errors).toEqual({ taxBreakdown: { code: 'rateOrTax', row: 1, column: 'rate' } });
    const none = await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: [typedLine('', 'gross', {})] } });
    expect(none.json().errors).toEqual({ taxBreakdown: { code: 'noLine' } });
    const unchecked = await post('/api/review/plain-1', { status: 'verified', amounts: { checked: false, lines: [] } });
    expect(unchecked.status).toBe(422); // a verified review needs the booking-critical amounts
    expect(unchecked.json().errors).toEqual({ gross: { code: 'criticalUnchecked' }, taxBreakdown: { code: 'criticalUnchecked' } });
    await expect(readdir(join(dir, 'reviews'))).rejects.toThrow();
  });
  it('does not touch the amounts when the block is not sent, and leaves old reviews valid', async () => {
    const { dir, post } = await start();
    await post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: 'Eins' } } });
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
    expect(saved).not.toHaveProperty('derivedFields');
    expect(saved.changedFields).toEqual(['supplierName']);
  });
  it('the amount block reloads exactly what was saved: every synthetic document, both display modes, untouched save', async () => {
    const { dir, get, post } = await start();
    const ids = (JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { documents: { id: string }[] }).documents.map((d) => d.id);
    expect(ids.length).toBeGreaterThanOrEqual(20);
    for (const mode of ['gross', 'net'] as const) {
      for (const id of ids) {
        const doc = (await get(`/api/doc/${id}`)).json();
        const loaded = kit.linesFromStored(doc.amounts.current, mode);
        expect(loaded.override.open).toBe(false);
        const reply = await post(`/api/review/${id}`, { status: 'verified', amounts: { checked: true, lines: loaded.lines } });
        expect(reply.status).toBe(200);
        const original = JSON.parse(await readFile(join(dir, 'truth', `${id}.json`), 'utf8'));
        const saved = JSON.parse(await readFile(join(dir, 'reviews', `${id}.json`), 'utf8'));
        for (const key of ['net', 'tax', 'gross', 'taxBreakdown']) expect(saved.truth[key], `${id} ${mode} ${key}`).toEqual(original[key]);
        expect(saved.changedFields).toEqual([]);
        // and the saved review loads back to the same lines, so a second save is the same again
        const again = (await get(`/api/doc/${id}`)).json();
        expect(kit.linesFromStored(again.amounts.current, mode).lines.map((l) => [l.amount, l.rate])).toEqual(loaded.lines.map((l) => [l.amount, l.rate]));
      }
    }
  });
  it('a stored document whose totals differ from its rows reloads with the printed totals open, and saves them unchanged', async () => {
    const dir = await copySyntheticSet();
    const path = join(dir, 'truth', 'plain-1.json');
    const truth = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...truth, gross: truth.gross + 2, net: truth.net + 1, tax: null }, null, 2));
    const { get, post } = await start({ datasetDirectory: dir });
    for (const mode of ['gross', 'net'] as const) {
      const doc = (await get('/api/doc/plain-1')).json();
      const loaded = kit.linesFromStored(doc.amounts.current, mode);
      expect(loaded.override).toMatchObject({ open: true, gross: formatAmount(truth.gross + 2), net: formatAmount(truth.net + 1) });
      const { net, tax, gross } = loaded.override;
      expect((await post('/api/review/plain-1', { status: 'verified', amounts: { checked: true, lines: loaded.lines, override: { net, tax, gross } } })).status).toBe(200);
      const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-1.json'), 'utf8'));
      expect(saved.truth).toMatchObject({ gross: truth.gross + 2, net: truth.net + 1, tax: truth.tax, taxBreakdown: truth.taxBreakdown });
    }
  });
  it('offers the typed side of an earlier review back to the page and the most frequent rates', async () => {
    const { get, post } = await start();
    await post('/api/review/till-1', { status: 'verified', amounts: { checked: true, lines: [typedLine('43,04', 'gross', { tax: '3,91' })] } });
    const doc = (await get('/api/doc/till-1')).json();
    expect(doc.amounts.current.derivedFields).toEqual(['net', 'taxBreakdown[0].base', 'taxBreakdown[0].rateBp']);
    expect(kit.linesFromStored(doc.amounts.current, 'gross').lines[0]).toMatchObject({ rateTyped: false, taxTyped: true });
    expect(doc.amounts.original.derivedFields).toEqual([]);
    const chips = (await get('/api/state')).json().rateChips as number[];
    expect(chips).toContain(0);
    expect(chips.length).toBeLessThanOrEqual(4);
    expect([...chips].sort((a, b) => a - b)).toEqual(chips);
  });
  it('the rate chips are the most frequent rates, with 0 always, ascending', () => {
    const doc = (...rates: number[]): { taxBreakdown: { rateBp: number }[] } => ({ taxBreakdown: rates.map((rateBp) => ({ rateBp })) });
    expect(rateChipsOf([doc(2000), doc(2000, 1000), doc(700), doc(1900), doc(1900), doc(1000), doc(2000)])).toEqual([0, 1000, 1900, 2000]);
    expect(rateChipsOf([doc(2000), doc(0), doc(0), doc(1000)])).toEqual([0, 1000, 2000]);
    expect(rateChipsOf([])).toEqual([0]);
    expect(rateChipsOf([doc(100, 200, 300, 400, 500)])).toEqual([0, 100, 200, 300]);
  });
  it('saves an exclusion with its reason and the untouched original truth', async () => {
    const { dir, post } = await start();
    const reply = await post('/api/review/plain-4', { status: 'excluded', excludeReason: 'several_documents', note: 'two receipts', fields: { supplierName: { state: 'value', text: 'ignored' } } });
    expect(reply.status).toBe(200);
    const saved = JSON.parse(await readFile(join(dir, 'reviews', 'plain-4.json'), 'utf8'));
    expect(saved).toMatchObject({ status: 'excluded', excludeReason: 'several_documents', changedFields: [], note: 'two receipts' });
    expect(saved.truth).toEqual(JSON.parse(await readFile(join(dir, 'truth', 'plain-4.json'), 'utf8')));
    expect((await post('/api/review/plain-4', { status: 'excluded', excludeReason: 'because' })).status).toBe(400);
  });
  it('checks a form live: errors and consistency hints, never a block', async () => {
    const { dir, post } = await start();
    const hinted = await post('/api/check/plain-1', { fields: { net: { state: 'value', text: '1,00' } } });
    expect(hinted.status).toBe(200);
    expect(hinted.json().errors).toEqual({});
    expect(hinted.json().hints.map((h: { code: string }) => h.code)).toEqual(expect.arrayContaining(['baseSumNet', 'netPlusTaxGross']));
    // an inconsistent document can still be saved
    expect((await post('/api/review/plain-1', { status: 'verified', fields: { net: { state: 'value', text: '1,00' } } })).json().hints.length).toBeGreaterThan(0);
    expect((await post('/api/check/plain-1', { fields: { net: { state: 'value', text: 'x' } } })).json().errors).toEqual({ net: { code: 'invalidAmount' } });
    expect((await readdir(join(dir, 'reviews'))).sort()).toEqual(['history', 'plain-1.json']);
    expect((await post('/api/check/nothing', {})).status).toBe(404);
  });
  it('does not log values', async () => {
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array): boolean => (written.push(String(chunk)), true)) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => (written.push(String(chunk)), true)) as typeof process.stderr.write;
    try {
      const { post, get } = await start();
      await get('/api/doc/plain-1');
      await post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: 'Geheim GmbH' } } });
      await post('/api/review/plain-1', { status: 'verified', fields: { gross: { state: 'value', text: 'kaputt' } } });
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    expect(written.join('')).not.toContain('Geheim');
  });
});

describe('queue and summary over HTTP', () => {
  it('lists the planned queue in order with review status, default flagged first', async () => {
    const dir = await copySyntheticSet();
    await writeFile(join(dir, 'import-report.json'), JSON.stringify({ suspicious: [{ id: 'till-1', reasons: ['zero_gross'] }, { id: 'plain-2', reasons: [] }] }));
    const { get, post } = await start({ datasetDirectory: dir, perTag: 1 });
    const queue = (await get('/api/state')).json().queue as { id: string; status: string | null }[];
    expect(queue.slice(0, 2).map((q) => q.id)).toEqual(['till-1', 'plain-2']);
    expect(queue.every((q) => q.status === null)).toBe(true);
    await post('/api/review/till-1', { status: 'verified' });
    expect((await get('/api/state')).json().queue[0].status).toBe('verified');
    // restart: the review is still counted; the queue is unchanged
    await running?.close();
    const again = await start({ datasetDirectory: dir, perTag: 1 });
    const after = (await again.get('/api/state')).json().queue as { id: string; status: string | null }[];
    expect(after.map((q) => q.id)).toEqual(queue.map((q) => q.id));
    expect(after[0]?.status).toBe('verified');
  });
  it('honours --queue, --split and --include-reviewed in the state', async () => {
    const { get } = await start({ queue: 'all', split: 'heldout', includeReviewed: true });
    const state = (await get('/api/state')).json();
    expect(state.includeReviewed).toBe(true);
    expect(state.queue).toHaveLength(6);
    expect(state.queue.every((q: { split: string }) => q.split === 'heldout')).toBe(true);
  });
  it('summarises verified share, corrections per field and exclusions', async () => {
    const dir = await copySyntheticSet();
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    const tagOf = (id: string): string[] => manifest.documents.find((d: { id: string }) => d.id === id).tags;
    const { get, post } = await start({ datasetDirectory: dir });
    await post('/api/review/plain-1', { status: 'verified', fields: { supplierName: { state: 'value', text: 'Neu' }, iban: { state: 'null' } } });
    await post('/api/review/plain-2', { status: 'verified' });
    await post('/api/review/plain-3', { status: 'excluded', excludeReason: 'duplicate' });
    await post('/api/review/plain-4', { status: 'excluded', excludeReason: 'unreadable' });
    await post('/api/review/plain-4', { status: 'excluded', excludeReason: 'duplicate' });
    const s = (await get('/api/summary')).json();
    expect(s).toMatchObject({ total: 20, verified: 2, excluded: 2, verifiedShare: 0.1 });
    expect(s.corrections.supplierName).toEqual({ checked: 2, corrected: 1, errorRate: 0.5, filledIn: 0 });
    expect(s.corrections.iban).toEqual({ checked: 2, corrected: 1, errorRate: 0.5, filledIn: 0 });
    expect(s.corrections.gross).toEqual({ checked: 2, corrected: 0, errorRate: 0, filledIn: 0 });
    expect(s.exclusions).toEqual({ duplicate: 2, not_a_receipt: 0, unreadable: 0, several_documents: 0, other: 0 });
    expect(Object.keys(s.exclusions)).toEqual([...EXCLUDE_REASONS]);
    expect(s.byTag.digital_pdf).toEqual({ total: 20, verified: 2, excluded: 2 });
    expect(s.bySplit.dev.total + s.bySplit.heldout.total).toBe(20);
    expect(s.bySplit.dev.verified + s.bySplit.heldout.verified).toBe(2);
    expect(tagOf('plain-1')).toContain('digital_pdf');
  });
  it('counts unlabelled fields filled in separately from corrections', async () => {
    const { get, post } = await start({}, true);
    await post('/api/review/plain-2', { status: 'verified', fields: { supplierAddress: { state: 'value', text: 'Neue Gasse 1' }, dueDate: { state: 'unchecked' } } });
    const s = (await get('/api/summary')).json();
    expect(s.corrections.supplierAddress).toEqual({ checked: 0, corrected: 0, errorRate: null, filledIn: 1 });
    expect(s.corrections.dueDate).toEqual({ checked: 0, corrected: 0, errorRate: null, filledIn: 0 });
    expect(s.corrections.supplierName.checked).toBe(1);
    const doc = (await get('/api/doc/plain-2')).json();
    expect(doc.originalUnlabelled).toEqual(['supplierAddress', 'dueDate', 'lines']);
  });
  it('ignores a reviews folder it cannot parse? no: it refuses to start', async () => {
    const dir = await copySyntheticSet();
    await mkdir(join(dir, 'reviews'));
    await writeFile(join(dir, 'reviews', 'plain-1.json'), '{"broken"');
    await expect(startReviewServer({ datasetDirectory: dir, reviewer: 'x' })).rejects.toThrow(/not valid JSON/);
  });
});
