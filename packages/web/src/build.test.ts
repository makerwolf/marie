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
import { PDF_OPTIONS } from './features/receipts/viewer/pdf';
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
  // The page Belegerkennung: the default address of Ollama on this machine, shown as text and used as the field's start value (ADR-0056).
  /^http:\/\/127\.0\.0\.1:11434$/u,
  // The same page: the address of the host from inside Docker Desktop, named in a sentence only.
  /^http:\/\/host\.docker\.internal:11434$/u,
  // ProseMirror (the rich-text field): a documentation link inside an error message.
  /^https:\/\/prosemirror\.net\/docs\//u,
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

  it('ships exactly the pdf.js data files the viewer can use, with their licences, and no WebAssembly and no script sandbox', async () => {
    const shipped = (await files(join(out, 'pdfjs'))).map((file) => file.slice(join(out, 'pdfjs').length + 1)).sort();
    const directories = new Set(shipped.map((name) => name.split('/')[0]));
    expect([...directories].sort()).toEqual(['cmaps', 'standard_fonts', 'wasm']);
    // The decoders as JavaScript, plus the licence files of everything bundled with them (kept: their terms ask for it).
    expect(shipped.filter((name) => name.startsWith('wasm/'))).toEqual([
      'wasm/LICENSE_JBIG2',
      'wasm/LICENSE_OPENJPEG',
      'wasm/LICENSE_PDFJS_JBIG2',
      'wasm/LICENSE_PDFJS_OPENJPEG',
      'wasm/LICENSE_PDFJS_QCMS',
      'wasm/LICENSE_PDFJS_QUICKJS',
      'wasm/LICENSE_QCMS',
      'wasm/LICENSE_QUICKJS',
      'wasm/jbig2_nowasm_fallback.js',
      'wasm/openjpeg_nowasm_fallback.js',
    ]);
    expect(shipped.filter((name) => name.startsWith('standard_fonts/'))).toEqual(
      [
        'FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb', 'FoxitSerif.pfb', 'FoxitSerifBold.pfb',
        'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb', 'LICENSE_FOXIT', 'LICENSE_LIBERATION', 'LiberationSans-Bold.ttf',
        'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf',
      ].map((name) => `standard_fonts/${name}`),
    );
    expect(shipped.filter((name) => name.startsWith('cmaps/')).every((name) => /^cmaps\/(LICENSE|[A-Za-z0-9-]+\.bcmap)$/u.test(name))).toBe(true);
    expect(shipped.filter((name) => name.startsWith('cmaps/')).length).toBeGreaterThan(100);
    // No module that needs 'wasm-unsafe-eval', and not the sandbox that runs the JavaScript inside PDFs.
    expect(shipped.filter((name) => /\.wasm$|quickjs-eval|\.icc$/u.test(name))).toEqual([]);
    expect((await files(out)).filter((file) => /\.wasm$/u.test(file))).toEqual([]);
  });

  it('opens PDFs with scripting, eval and WebAssembly switched off, and asks for nothing but its own data', () => {
    expect(PDF_OPTIONS).toMatchObject({ enableScripting: false, isEvalSupported: false, useWasm: false, disableFontFace: true, useSystemFonts: false });
    for (const key of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl'] as const) expect(PDF_OPTIONS[key], key).toMatch(/^\/pdfjs\//u);
  });

  it('keeps pdf.js, the QR code and the settings and review screens out of the first file', async () => {
    const html = await readFile(join(out, 'index.html'), 'utf8');
    const entry = /<script[^>]+src="\/(assets\/[^"]+\.js)"/u.exec(html)?.[1] ?? '';
    expect(entry).not.toBe('');
    const entryText = await readFile(join(out, entry), 'utf8');
    const chunks = (await files(join(out, 'assets'))).filter((file) => /\.m?js$/u.test(file));
    const withText = await Promise.all(chunks.map(async (file) => ({ file, text: await readFile(file, 'utf8') })));
    const holding = (needle: string): string[] => withText.filter((chunk) => chunk.text.includes(needle)).map((chunk) => chunk.file.slice(out.length + 1));
    // Each of these strings belongs to one library or screen: it must be in a file of its own, never in the entry.
    for (const needle of ['code length overflow', 'Invalid PDF structure', 'settings-sessions']) {
      const found = holding(needle);
      expect(found.length, `${needle} is bundled`).toBeGreaterThan(0);
      expect(found, `${needle} must not be in the first file`).not.toContain(entry);
    }
    // A budget with some room (it was 628 kB before the split); a screen or library that creeps back in shows up here.
    // 660 kB since 2026-12-13: the list filter bar (ADR-0053) is shared by the lists of the first file.
    expect(entryText.length).toBeLessThan(660_000);
    // The preloads of index.html are the first file's own imports: they must not pull in the lazy parts either.
    for (const match of html.matchAll(/rel="modulepreload"[^>]*href="\/(assets\/[^"]+)"/gu)) {
      const text = await readFile(join(out, match[1] as string), 'utf8');
      expect(text).not.toContain('code length overflow');
      expect(text).not.toContain('Invalid PDF structure');
    }
  });
});
