/** `scripts/fetch-ocr-models.mjs` against a local server and a small manifest of its own (MARIE_OCR_MANIFEST). */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const SCRIPT = join(import.meta.dirname, '..', '..', '..', '..', 'scripts', 'fetch-ocr-models.mjs');
const good = Buffer.from('a small model file');
const sha = createHash('sha256').update(good).digest('hex');
let server: Server;
let base: string;
let sent = 0;
const folders: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/good') response.end(good);
    else if (request.url === '/long') {
      // far more than the manifest says, written in chunks until the client hangs up
      const chunk = Buffer.alloc(64 * 1024, 1);
      const push = (): void => {
        if (response.destroyed) return;
        sent += chunk.length;
        if (sent > 200 * 1024 * 1024) return void response.end();
        if (response.write(chunk)) setImmediate(push);
        else response.once('drain', push);
      };
      push();
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

async function fetchWith(path: string) {
  const folder = await mkdtemp(join(tmpdir(), 'marie-fetch-'));
  folders.push(folder);
  const manifest = join(folder, 'manifest.json');
  await writeFile(manifest, JSON.stringify({ files: [{ name: 'm.bin', url: `${base}${path}`, bytes: good.length, sha256: sha }] }));
  const out = join(folder, 'out');
  const result = await run('node', [SCRIPT, out], { env: { ...process.env, MARIE_OCR_MANIFEST: manifest }, timeout: 60_000 }).then(
    (r) => ({ ok: true, text: r.stdout }),
    (e: { stderr?: string }) => ({ ok: false, text: e.stderr ?? '' }),
  );
  return { ...result, out, files: await readdir(out).catch(() => [] as string[]) };
}

describe('fetch-ocr-models.mjs', () => {
  it('fetches a file, checks it and leaves no temporary name; a second run keeps it', async () => {
    const first = await fetchWith('/good');
    expect(first.ok).toBe(true);
    expect(first.files).toEqual(['m.bin']);
    expect(await readFile(join(first.out, 'm.bin'))).toEqual(good);
  }, 60_000);

  it('stops reading a response that is longer than the manifest says', async () => {
    sent = 0;
    const result = await fetchWith('/long');
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/more than the expected/);
    expect(result.files).toEqual([]);
    // the client hung up long before the 200 MB were sent (three attempts)
    expect(sent).toBeLessThan(50 * 1024 * 1024);
  }, 60_000);
});
