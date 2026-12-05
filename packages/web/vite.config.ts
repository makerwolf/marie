import react from '@vitejs/plugin-react';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { iconsPlugin } from './build/icons.ts';
import { pdfjsAssetsPlugin } from './build/pdfjs-assets.ts';

const publicDir = fileURLToPath(new URL('./public', import.meta.url));

/**
 * Production: `vite build` writes `dist/`, which `MARIE_WEB_DIR` points at; the server serves it from the same origin as the API.
 *
 * Development: `vite` serves the app on its own port and proxies `/api` to a running server, so the browser sees ONE
 * origin and the server's same-origin checks stay exactly as they are in production. The server must be told that
 * origin: start it with `MARIE_PUBLIC_ORIGIN=http://localhost:5173` (see docs/spikes/0019-web-shell-notes.md).
 */
export default defineConfig(({ mode }) => {
  // The repository's .env (as `pnpm server` reads it) and the process environment; only these two names are used here.
  const env = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), 'MARIE_');
  const api = env['MARIE_API_ORIGIN'] ?? `http://127.0.0.1:${env['MARIE_PORT'] ?? '3940'}`;
  return {
    // Readable class names: `Import_panel` for `Import.module.css`. Unique while no two *.module.css files share a base
    // name (checked by scripts/check-files.mjs).
    css: {
      modules: {
        generateScopedName: (name: string, filename: string) =>
          `${basename(filename.split('?')[0] ?? filename).replace(/\.module\.css$/, '')}_${name}`,
      },
    },
    plugins: [react(), iconsPlugin(publicDir), pdfjsAssetsPlugin()],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2023',
      // Nothing is inlined as a data: URI; the content security policy of the server stays simple.
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      // A module that is imported both statically and dynamically is not split off at all: that warning is an error here.
      rollupOptions: {
        onwarn(warning, warn) {
          if (warning.code === 'INEFFECTIVE_DYNAMIC_IMPORT') throw new Error(warning.message);
          warn(warning);
        },
      },
    },
    server: {
      host: 'localhost',
      port: 5173,
      strictPort: true,
      proxy: { '/api': { target: api, changeOrigin: false, xfwd: false } },
    },
    preview: { host: 'localhost', port: 4173, strictPort: true, proxy: { '/api': { target: api, changeOrigin: false } } },
  };
});
