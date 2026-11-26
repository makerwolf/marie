/**
 * Vite plugin: renders the PNG icons of the app from the SVG marks in `public/` at build time (resvg, no browser, no
 * network). The SVGs are the source of truth and are checked in; the PNGs are build output and are not.
 */
import { readFile } from 'node:fs/promises';
import { Resvg } from '@resvg/resvg-js';
import type { Plugin } from 'vite';

interface IconSpec {
  readonly file: string;
  readonly source: string;
  readonly size: number;
}

export const ICONS: readonly IconSpec[] = [
  { file: 'icons/icon-192.png', source: 'mark.svg', size: 192 },
  { file: 'icons/icon-512.png', source: 'mark.svg', size: 512 },
  { file: 'icons/icon-maskable-512.png', source: 'mark-maskable.svg', size: 512 },
  { file: 'icons/apple-touch-icon.png', source: 'mark-maskable.svg', size: 180 },
];

export function render(svg: string, size: number): Uint8Array {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

export function iconsPlugin(publicDir: string): Plugin {
  return {
    name: 'marie-icons',
    apply: 'build',
    async generateBundle() {
      const sources = new Map<string, string>();
      for (const icon of ICONS) {
        if (!sources.has(icon.source)) sources.set(icon.source, await readFile(`${publicDir}/${icon.source}`, 'utf8'));
        this.emitFile({ type: 'asset', fileName: icon.file, source: render(sources.get(icon.source) as string, icon.size) });
      }
    },
  };
}
