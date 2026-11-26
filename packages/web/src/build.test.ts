// @vitest-environment node
/**
 * The built app, checked as a build: it makes no request to any origin but its own, needs no inline script or style
 * (the server's content security policy allows none), and its manifest points at icons that exist.
 * Runs a real `vite build` into a temporary directory (a few seconds).
 */
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
let out = '';

async function files(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await files(path)));
    else found.push(path);
  }
  return found;
}

beforeAll(async () => {
  out = await mkdtemp(join(tmpdir(), 'marie-web-build-'));
  // Vitest runs with NODE_ENV=test; the build must be the production one (React's development build carries many documentation links).
  const before = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'production';
  try {
    await build({ root, configFile: join(root, 'vite.config.ts'), mode: 'production', logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  } finally {
    if (before === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = before;
  }
});

afterAll(async () => {
  if (out !== '') await rm(out, { recursive: true, force: true });
});

/**
 * Absolute URLs that appear in libraries as identifiers or documentation and are never requested:
 * XML namespaces (`createElementNS`), React's error-code link inside a message string, the base of a URL parser.
 */
const NOT_A_REQUEST: readonly RegExp[] = [
  /^https?:\/\/www\.w3\.org\//u,
  /^https:\/\/react\.dev\/errors\//u,
  /^http:\/\/localhost$/u,
  // pdf.js: XML namespaces of the XFA and XMP formats it can read, a licence header, examples and a template inside its
  // link-checking code. It requests none of them: it is given the bytes, and draws pages onto a canvas.
  /^https?:\/\/(www\.xfa\.org|ns\.adobe\.com|www\.apache\.org\/licenses|example\.com|foo\.bar)(\/|$)/u,
  /^https?:\/\/\$\{/u,
];

describe('the build output', () => {
  it('contains no absolute http(s) URL to another origin', async () => {
    const offenders: string[] = [];
    for (const file of await files(out)) {
      if (!['.html', '.js', '.mjs', '.css', '.webmanifest', '.svg', '.json', '.map'].includes(extname(file))) continue;
      const text = await readFile(file, 'utf8');
      for (const match of text.matchAll(/https?:\/\/[^\s"'`)\\<>]+/gu)) {
        if (!NOT_A_REQUEST.some((pattern) => pattern.test(match[0]))) offenders.push(`${file.slice(out.length)}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('has no protocol-relative URL either (//host/path in a src, href or url())', async () => {
    const html = await readFile(join(out, 'index.html'), 'utf8');
    expect(html).not.toMatch(/(?:src|href)=["']\/\//u);
    for (const file of (await files(out)).filter((path) => extname(path) === '.css')) expect(await readFile(file, 'utf8')).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//u);
  });

  it('index.html needs no inline script, no inline style and no inline handler (the content security policy allows none)', async () => {
    const html = await readFile(join(out, 'index.html'), 'utf8');
    for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gu)) {
      expect(script[1], 'every script has a src').toMatch(/\bsrc=/u);
      expect(script[2]?.trim(), 'and no body').toBe('');
    }
    expect(html).not.toMatch(/<style\b/u);
    expect(html).not.toMatch(/\sstyle=/u);
    expect(html).not.toMatch(/\son[a-z]+=/u);
  });

  it('loads its scripts and styles from its own origin, by path', async () => {
    const html = await readFile(join(out, 'index.html'), 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/gu)) expect(match[1], 'an absolute path of this origin or a fragment').toMatch(/^\/(?!\/)|^#/u);
  });

  it('the manifest has a name, colours, and icons that exist', async () => {
    const manifest = JSON.parse(await readFile(join(out, 'manifest.webmanifest'), 'utf8')) as { name: string; display: string; start_url: string; theme_color: string; background_color: string; icons: { src: string; sizes: string; type: string; purpose?: string }[] };
    expect(manifest).toMatchObject({ name: 'MARIE', display: 'standalone', start_url: '/' });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/iu);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/iu);
    expect(manifest.icons.some((icon) => icon.sizes === '192x192' && icon.type === 'image/png')).toBe(true);
    expect(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) expect((await stat(join(out, icon.src))).size, icon.src).toBeGreaterThan(100);
  });

  it('the PNG icons are real PNGs of the size they claim', async () => {
    for (const [file, size] of [['icons/icon-192.png', 192], ['icons/icon-512.png', 512], ['icons/icon-maskable-512.png', 512], ['icons/apple-touch-icon.png', 180]] as const) {
      const bytes = await readFile(join(out, file));
      expect(bytes.subarray(1, 4).toString('latin1'), file).toBe('PNG');
      expect(bytes.readUInt32BE(16), `${file} width`).toBe(size);
      expect(bytes.readUInt32BE(20), `${file} height`).toBe(size);
    }
  });

  it('has no service worker: nothing of the API is cached by the browser', async () => {
    const names = (await files(out)).map((file) => file.slice(out.length));
    expect(names.filter((name) => /(^|\/)(sw|service-worker|workbox)[^/]*\.js$/u.test(name))).toEqual([]);
    expect(await readFile(join(out, 'index.html'), 'utf8')).not.toMatch(/serviceWorker/u);
  });
});
