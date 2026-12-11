/**
 * The fonts a document layout can name (ADR-0050 section 5). Every face is one
 * static TrueType file with Latin and Latin Extended glyphs, because the PDF
 * renderer registers one file per face. The files come unchanged from the
 * `@expo-google-fonts/*` packages (the Google Fonts static builds, SIL OFL 1.1);
 * nothing is subset or renamed.
 *
 * `scripts` and `tabularFigures` were measured with fontkit over all four faces
 * of a font (src/fonts.test.ts measures them again and fails on a difference).
 */
import { createRequire } from 'node:module';
import { LAYOUT_FONT_IDS, type LayoutFontId } from './layout.js';

const require = createRequire(import.meta.url);

export interface LayoutFont {
  readonly id: LayoutFontId;
  /** The family name as people know it. */
  readonly label: string;
  readonly kind: 'sans' | 'serif' | 'condensed' | 'mono';
  /** Absolute paths. */
  readonly files: {
    readonly regular: string;
    readonly bold: string;
    readonly italic: string;
    readonly boldItalic: string;
  };
  readonly scripts: readonly ('latin' | 'latin-ext' | 'greek' | 'cyrillic')[];
  /** True when every face has the OpenType feature `tnum` or digits of one advance width. */
  readonly tabularFigures: boolean;
  readonly license: 'OFL-1.1';
}

function faces(pkg: string, prefix: string): LayoutFont['files'] {
  const file = (dir: string) => require.resolve(`@expo-google-fonts/${pkg}/${dir}/${prefix}_${dir}.ttf`);
  return {
    regular: file('400Regular'),
    bold: file('700Bold'),
    italic: file('400Regular_Italic'),
    boldItalic: file('700Bold_Italic'),
  };
}

export const LAYOUT_FONTS: Readonly<Record<LayoutFontId, LayoutFont>> = {
  inter: {
    id: 'inter',
    label: 'Inter',
    kind: 'sans',
    files: faces('inter', 'Inter'),
    scripts: ['latin', 'latin-ext', 'greek', 'cyrillic'],
    tabularFigures: true,
    license: 'OFL-1.1',
  },
  'source-sans-3': {
    id: 'source-sans-3',
    label: 'Source Sans 3',
    kind: 'sans',
    files: faces('source-sans-3', 'SourceSans3'),
    scripts: ['latin', 'latin-ext', 'greek', 'cyrillic'],
    // The upright faces have digits of one width; the regular italic does not.
    tabularFigures: false,
    license: 'OFL-1.1',
  },
  'source-serif-4': {
    id: 'source-serif-4',
    label: 'Source Serif 4',
    kind: 'serif',
    files: faces('source-serif-4', 'SourceSerif4'),
    scripts: ['latin', 'latin-ext', 'greek', 'cyrillic'],
    tabularFigures: true,
    license: 'OFL-1.1',
  },
  lora: {
    id: 'lora',
    label: 'Lora',
    kind: 'serif',
    files: faces('lora', 'Lora'),
    scripts: ['latin', 'latin-ext', 'cyrillic'],
    tabularFigures: true,
    license: 'OFL-1.1',
  },
  'ibm-plex-sans-condensed': {
    id: 'ibm-plex-sans-condensed',
    label: 'IBM Plex Sans Condensed',
    kind: 'condensed',
    files: faces('ibm-plex-sans-condensed', 'IBMPlexSansCondensed'),
    scripts: ['latin', 'latin-ext'],
    tabularFigures: true,
    license: 'OFL-1.1',
  },
  'ibm-plex-mono': {
    id: 'ibm-plex-mono',
    label: 'IBM Plex Mono',
    kind: 'mono',
    files: faces('ibm-plex-mono', 'IBMPlexMono'),
    scripts: ['latin', 'latin-ext', 'cyrillic'],
    tabularFigures: true,
    license: 'OFL-1.1',
  },
};

// Keeps the table and the list of ids in step.
for (const id of LAYOUT_FONT_IDS) {
  if (LAYOUT_FONTS[id]?.id !== id) throw new Error(`LAYOUT_FONTS has no entry for ${id}`);
}
