/**
 * Serves the built web app (a directory chosen by the operator) from the same origin as the API.
 *
 * Safe by construction: only GET and HEAD; the URL path is decoded once and refused if it contains a NUL byte, a
 * backslash, a `..` segment or a segment starting with a dot; the file must be a regular file whose real path (symbolic
 * links resolved) is inside the real root; a directory is never listed. A path without a file extension that does not
 * exist falls back to `index.html` (the single-page app's router); a missing file with an extension is a plain 404.
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, posix, resolve, sep } from 'node:path';
import { staticSecurityHeaders } from './security.js';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/**
 * The path below the root a URL path refers to (without a leading slash; `''` for the root), or undefined if the path
 * is not acceptable. Pure: no file system access.
 */
export function relativeStaticPath(urlPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || !decoded.startsWith('/')) return undefined;
  const segments = decoded.split('/').slice(1);
  // Dotfiles, `.` and `..` included.
  if (segments.some((segment) => segment.startsWith('.'))) return undefined;
  return posix.normalize(segments.join('/')).replace(/^\.$/u, '').replace(/\/+$/u, '');
}

export interface StaticOptions {
  /** The directory of the web build. */
  readonly root: string;
  readonly secure: (req: IncomingMessage) => boolean;
}

export type StaticHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

async function regularFileInside(realRoot: string, relative: string): Promise<{ path: string; size: number } | undefined> {
  const candidate = resolve(join(realRoot, relative));
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    return undefined;
  }
  if (real !== realRoot && !real.startsWith(realRoot + sep)) return undefined;
  const info = await stat(real);
  return info.isFile() ? { path: real, size: info.size } : undefined;
}

export async function createStaticHandler(options: StaticOptions): Promise<StaticHandler> {
  const realRoot = await realpath(resolve(options.root));
  if (!(await stat(realRoot)).isDirectory()) throw new Error(`The web directory ${options.root} is not a directory.`);

  return async (req, res) => {
    const method = req.method ?? 'GET';
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const send = (status: number, text: string): boolean => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...staticSecurityHeaders({ secure: options.secure(req) }) });
      res.end(method === 'HEAD' ? undefined : text);
      return true;
    };
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return send(405, 'Method not allowed');
    }
    const relative = relativeStaticPath(path);
    if (relative === undefined) return send(400, 'Bad request');

    let file = relative === '' ? undefined : await regularFileInside(realRoot, relative);
    let fallback = false;
    if (file === undefined && extname(relative) === '') {
      file = await regularFileInside(realRoot, 'index.html');
      fallback = file !== undefined;
    }
    if (file === undefined) return send(404, 'Not found');

    const type = TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream';
    const isEntry = fallback || file.path.endsWith(`${sep}index.html`);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': file.size,
      // Build output with hashed names under /assets/ never changes; the entry page must be re-checked.
      'Cache-Control': !isEntry && relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...staticSecurityHeaders({ secure: options.secure(req) }),
    });
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    await new Promise<void>((done) => {
      const stream = createReadStream(file.path);
      stream.on('error', () => {
        res.destroy();
        done();
      });
      res.on('close', done);
      stream.pipe(res);
    });
    return true;
  };
}
