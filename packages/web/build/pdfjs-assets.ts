/**
 * Vite plugin: the data files pdf.js loads at run time (character maps, standard fonts, colour profile, image decoders)
 * are served from this origin under `/pdfjs/`, so the viewer needs no request to another site. Build: they are emitted into
 * the output; dev: a middleware serves them from node_modules. Only these four directories, nothing else of the package.
 */
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import type { Plugin } from 'vite';

const DIRECTORIES = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const;

function packageRoot(): string {
  return dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
}

export function pdfjsAssetsPlugin(): Plugin {
  const root = packageRoot();
  return {
    name: 'marie-pdfjs-assets',
    async generateBundle() {
      for (const directory of DIRECTORIES) {
        for (const name of await readdir(join(root, directory))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${directory}/${name}`, source: await readFile(join(root, directory, name)) });
        }
      }
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const match = /^\/pdfjs\/(cmaps|standard_fonts|wasm|iccs)\/([^/?#]+)/u.exec(req.url ?? '');
        if (match === null) return next();
        const path = normalize(join(root, match[1] as string, decodeURIComponent(match[2] as string)));
        if (!path.startsWith(join(root, match[1] as string))) return next();
        try {
          const bytes = await readFile(path);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(bytes);
        } catch {
          next();
        }
      });
    },
  };
}
