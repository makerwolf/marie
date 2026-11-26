/**
 * Vite plugin: the data files pdf.js loads at run time (character maps, standard fonts, JavaScript image decoders) are
 * served from this origin under `/pdfjs/`, so the viewer needs no request to another site. Build: they are emitted into
 * the output; dev: a middleware serves them from node_modules.
 *
 * Only what the viewer can use under the server's content security policy is shipped (script-src 'self', no
 * 'wasm-unsafe-eval'): the three directories below, and from `wasm/` only the JavaScript fallbacks of the JBIG2 and
 * JPEG 2000 decoders and the licence files. The `.wasm` modules cannot be compiled under that policy (`useWasm: false` in
 * `src/features/receipts/viewer/pdf.ts` makes pdf.js use the fallbacks), and `quickjs-eval.*` is the sandbox that runs the
 * JavaScript inside PDFs, which MARIE never enables. Shipping neither keeps the payload small and the question "can a PDF
 * run code here?" answered by absence. The build test lists the shipped files exactly.
 */
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import type { Plugin } from 'vite';

/** The directories of the package that are served, and which of their files. */
export const PDFJS_SHIPPED: Readonly<Record<string, (name: string) => boolean>> = {
  cmaps: () => true,
  standard_fonts: () => true,
  // The decoders as JavaScript, and the licence files of everything that was bundled with them (kept, as their terms ask).
  wasm: (name) => /_nowasm_fallback\.js$/u.test(name) || /^LICENSE/u.test(name),
};

function packageRoot(): string {
  return dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
}

/** Every shipped file as `directory/name`, from the installed package. */
export async function shippedPdfjsFiles(root = packageRoot()): Promise<string[]> {
  const found: string[] = [];
  for (const [directory, allowed] of Object.entries(PDFJS_SHIPPED)) {
    for (const name of await readdir(join(root, directory))) if (allowed(name)) found.push(`${directory}/${name}`);
  }
  return found.sort();
}

export function pdfjsAssetsPlugin(): Plugin {
  const root = packageRoot();
  return {
    name: 'marie-pdfjs-assets',
    async generateBundle() {
      for (const file of await shippedPdfjsFiles(root)) {
        this.emitFile({ type: 'asset', fileName: `pdfjs/${file}`, source: await readFile(join(root, file)) });
      }
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const match = /^\/pdfjs\/([a-z_]+)\/([^/?#]+)/u.exec(req.url ?? '');
        const allowed = match === null ? undefined : PDFJS_SHIPPED[match[1] as string];
        if (match === null || allowed === undefined) return next();
        const name = decodeURIComponent(match[2] as string);
        if (!allowed(name)) return next();
        const path = normalize(join(root, match[1] as string, name));
        if (!path.startsWith(join(root, match[1] as string))) return next();
        try {
          const bytes = await readFile(path);
          res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
          res.end(bytes);
        } catch {
          next();
        }
      });
    },
  };
}
