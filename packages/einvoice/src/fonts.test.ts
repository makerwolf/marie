import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { LAYOUT_FONTS } from './fonts.js';
import { LAYOUT_FONT_IDS } from './layout.js';

const require = createRequire(import.meta.url);
const fontkit = require('fontkit') as { openSync(path: string): FontkitFont };

interface FontkitFont {
  hasGlyphForCodePoint(codePoint: number): boolean;
  glyphForCodePoint(codePoint: number): { advanceWidth: number };
  readonly availableFeatures: readonly string[];
  readonly postscriptName: string;
}

const FACES = ['regular', 'bold', 'italic', 'boldItalic'] as const;
const SAMPLE = 'ŁłČčŞşİıŐőŽžĞğ€ßÄäÖöÜü';
const SCRIPT_SAMPLES = {
  latin: 'AaBbZz',
  'latin-ext': SAMPLE,
  greek: 'αβγ',
  cyrillic: 'абв',
} as const;

const has = (font: FontkitFont, text: string) => [...text].every((c) => font.hasGlyphForCodePoint(c.codePointAt(0)!));
const open = (path: string) => fontkit.openSync(path);

describe('layout fonts', () => {
  it('lists every font id', () => {
    expect(Object.keys(LAYOUT_FONTS).sort()).toEqual([...LAYOUT_FONT_IDS].sort());
  });

  for (const id of LAYOUT_FONT_IDS) {
    const entry = LAYOUT_FONTS[id];
    describe(entry.label, () => {
      it('has four existing absolute files that open with fontkit', () => {
        for (const face of FACES) {
          const path = entry.files[face];
          expect(path.startsWith('/') || /^[A-Za-z]:\\/.test(path)).toBe(true);
          expect(existsSync(path)).toBe(true);
          expect(open(path).postscriptName).toBeTruthy();
        }
      });

      it('has glyphs for Latin Extended, the euro sign and digits in every face', () => {
        for (const face of FACES) {
          const font = open(entry.files[face]);
          expect(has(font, SAMPLE), `${id} ${face}`).toBe(true);
          expect(has(font, '0123456789'), `${id} ${face}`).toBe(true);
        }
      });

      it('lists the scripts and tabular figures that were measured', () => {
        const fonts = FACES.map((face) => open(entry.files[face]));
        const scripts = (Object.keys(SCRIPT_SAMPLES) as (keyof typeof SCRIPT_SAMPLES)[]).filter((script) =>
          fonts.every((font) => has(font, SCRIPT_SAMPLES[script])),
        );
        expect([...entry.scripts]).toEqual(scripts);
        const tabular = fonts.every((font) => {
          if (font.availableFeatures.includes('tnum')) return true;
          const widths = [...'0123456789'].map((c) => font.glyphForCodePoint(c.codePointAt(0)!).advanceWidth);
          return new Set(widths).size === 1;
        });
        expect(entry.tabularFigures).toBe(tabular);
      });

      it('renders a PDF/A-3b document that embeds the font', async () => {
        const doc = new PDFDocument({ size: 'A4', pdfVersion: '1.7', subset: 'PDF/A-3b', tagged: false });
        const chunks: Buffer[] = [];
        const done = new Promise<Buffer>((resolve, reject) => {
          doc.on('data', (chunk: Buffer) => chunks.push(chunk));
          doc.on('end', () => resolve(Buffer.concat(chunks)));
          doc.on('error', reject);
        });
        for (const face of FACES) {
          doc.registerFont(face, entry.files[face]);
          doc.font(face).fontSize(10).text(`Łukasz Kovač, Yılmaz, Őri, € 1.234,56 ${face}`);
        }
        doc.end();
        const text = (await done).toString('latin1');
        expect(text.startsWith('%PDF-1.7')).toBe(true);
        expect(text).toContain('/FontFile2');
        expect((text.match(/\/Type \/FontDescriptor/g) ?? []).length).toBe(4);
      });
    });
  }
});
