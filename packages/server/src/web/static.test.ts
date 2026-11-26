import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaticHandler, relativeStaticPath } from './static.js';

describe('static path safety (pure)', () => {
  it('maps URL paths below the root', () => {
    expect(relativeStaticPath('/')).toBe('');
    expect(relativeStaticPath('/index.html')).toBe('index.html');
    expect(relativeStaticPath('/assets/app-1a2b.js')).toBe('assets/app-1a2b.js');
    expect(relativeStaticPath('/inbox/')).toBe('inbox');
    expect(relativeStaticPath('/a//b')).toBe('a/b');
  });

  it('refuses traversal, encoded traversal, backslashes, NUL bytes and dotfiles', () => {
    for (const path of ['/../etc/passwd', '/a/../../b', '/%2e%2e/secret', '/%2E%2E%2Fsecret', '/a\\b', '/a%00b', '/.env', '/a/.git/config', '/%2e/x', '/..%5csecret', '/%zz']) {
      expect(relativeStaticPath(path), path).toBeUndefined();
    }
  });
});

describe('static file serving', () => {
  let directory: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'marie-static-'));
    const root = join(directory, 'web');
    await mkdir(join(root, 'assets'), { recursive: true });
    await mkdir(join(root, 'folder'));
    await writeFile(join(root, 'index.html'), '<!doctype html><title>app</title>');
    await writeFile(join(root, 'assets', 'app-1.js'), 'console.log(1)');
    await writeFile(join(root, '.secret'), 'hidden');
    await writeFile(join(directory, 'outside.txt'), 'outside');
    await symlink(join(directory, 'outside.txt'), join(root, 'link.txt'));
    await symlink(directory, join(root, 'linked-dir'));
    const handler = await createStaticHandler({ root, secure: () => false });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  const get = (path: string, init?: RequestInit) => fetch(base + path, init);
  const raw = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const url = new URL(base);
      const req = request({ host: url.hostname, port: url.port, path, method: 'GET' }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on('error', reject);
      req.end();
    });

  it('serves files with their type, security headers and cache rules', async () => {
    const page = await get('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-cache');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await page.text()).toContain('<title>app</title>');
    const asset = await get('/assets/app-1.js');
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(asset.headers.get('cache-control')).toContain('immutable');
  });

  it('falls back to index.html for a route of the app, but a missing file with an extension is a 404', async () => {
    expect(await (await get('/receipts/inbox')).text()).toContain('<title>app</title>');
    expect(await (await get('/folder')).text()).toContain('<title>app</title>'); // a directory is never listed
    expect((await get('/assets/missing.js')).status).toBe(404);
  });

  it('refuses dotfiles, traversal, and symbolic links that leave the root', async () => {
    expect((await get('/.secret')).status).toBe(400);
    // The path is sent as it is (fetch would normalise it): nothing outside the root comes back.
    for (const path of ['/../outside.txt', '/%2e%2e/outside.txt', '/a/..%2foutside.txt', '/..%5coutside.txt']) {
      const answer = await raw(path);
      expect(answer.status, path).not.toBe(200);
      expect(answer.body, path).not.toContain('outside');
    }
    expect((await get('/link.txt')).status).toBe(404);
    expect((await get('/linked-dir/outside.txt')).status).toBe(404);
  });

  it('allows GET and HEAD only', async () => {
    expect((await get('/', { method: 'HEAD' })).status).toBe(200);
    const post = await get('/', { method: 'POST', body: 'x' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
  });
});
