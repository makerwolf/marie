/** What MARIE reads from an uploaded font file (ADR-0050 slice 6). The files are the shipped TTFs; what a real file cannot show is a fabricated table value. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REQUIRED_FONT_CHARACTERS, checkFontFile, checkParsedFont, combineFontInfo, embeddingProblem, glyphChecker, LAYOUT_FONTS, ownFontFace, type FontkitFont } from './index.js';

const file = (font: keyof typeof LAYOUT_FONTS, face: 'regular' | 'bold' = 'regular') => new Uint8Array(readFileSync(LAYOUT_FONTS[font].files[face]));

/** A parsed font made of values: every glyph unless `lacks` names them. */
function fabricated(over: Partial<FontkitFont> & { lacks?: string } = {}): FontkitFont {
  const { lacks = '', ...rest } = over;
  return {
    hasGlyphForCodePoint: (code) => !lacks.includes(String.fromCodePoint(code)),
    glyphForCodePoint: () => ({ advanceWidth: 500 }),
    availableFeatures: [],
    variationAxes: {},
    'OS/2': { fsType: {} },
    ...rest,
  };
}

describe('the embedding flags (fsType)', () => {
  it('lets an installable font and the preview-and-print and editable levels pass', () => {
    for (const fsType of [0x0000, 0x0004, 0x0008, 0x000c, 0x0006]) expect(embeddingProblem(fsType), String(fsType)).toBeUndefined();
  });

  it('refuses restricted licence embedding, subsetting that is forbidden and bitmap-only embedding', () => {
    expect(embeddingProblem(0x0002)).toBe('font_embedding_restricted');
    expect(embeddingProblem(0x0100)).toBe('font_no_subsetting');
    expect(embeddingProblem(0x0108)).toBe('font_no_subsetting');
    expect(embeddingProblem(0x0200)).toBe('font_bitmap_only');
    expect(embeddingProblem(0x0204)).toBe('font_bitmap_only');
  });
});

describe('a font file', () => {
  it('is read, measured and accepted when it is a static font with the required characters', () => {
    const result = checkFontFile(file('lora'));
    expect(result).toMatchObject({ ok: true, info: { familyName: 'Lora', fsType: 0, tabularFigures: true } });
    expect(result.ok && result.info.scripts).toEqual(expect.arrayContaining(['latin', 'latin-ext', 'cyrillic']));
    // the shipped table was measured over four faces; the first one alone agrees with it
    const plex = checkFontFile(file('ibm-plex-sans-condensed'));
    expect(plex.ok && plex.info.scripts).toEqual(['latin', 'latin-ext']);
  });

  it('has every required character in each shipped file', () => {
    for (const id of ['inter', 'source-sans-3', 'source-serif-4', 'lora', 'ibm-plex-sans-condensed', 'ibm-plex-mono'] as const) {
      expect(checkFontFile(file(id)).ok, id).toBe(true);
    }
    expect(REQUIRED_FONT_CHARACTERS).toContain('€');
    expect(REQUIRED_FONT_CHARACTERS).toContain(' ');
  });

  it('is refused when it is no font, empty, a collection or damaged', () => {
    expect(checkFontFile(new Uint8Array(0))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(new TextEncoder().encode('This is not a font file at all.'))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(new Uint8Array([0x74, 0x74, 0x63, 0x66, 0, 2, 0, 0, 0, 0, 0, 1, 0, 0, 0, 12]))).toMatchObject({ ok: false, code: 'font_collection' });
    expect(checkFontFile(file('lora').subarray(0, 300))).toMatchObject({ ok: false, code: 'font_unreadable' });
  });

  it('is refused for a variable font, for the flags and for a missing character (decided from table values)', () => {
    expect(checkParsedFont(fabricated({ variationAxes: { wght: { min: 100, max: 900 } } }))).toEqual({ ok: false, code: 'font_variable' });
    expect(checkParsedFont(fabricated({ 'OS/2': { fsType: { noEmbedding: true } } }))).toEqual({ ok: false, code: 'font_embedding_restricted' });
    expect(checkParsedFont(fabricated({ 'OS/2': { fsType: { noEmbedding: true, editable: true } } })).ok).toBe(true);
    expect(checkParsedFont(fabricated({ 'OS/2': { fsType: { noSubsetting: true } } }))).toEqual({ ok: false, code: 'font_no_subsetting' });
    expect(checkParsedFont(fabricated({ 'OS/2': { fsType: { bitmapOnly: true } } }))).toEqual({ ok: false, code: 'font_bitmap_only' });
    expect(checkParsedFont(fabricated({ 'OS/2': { fsType: 0x0200 } }))).toEqual({ ok: false, code: 'font_bitmap_only' });
    expect(checkParsedFont(fabricated({ lacks: '\u00a0€ß' }))).toEqual({ ok: false, code: 'font_characters_missing', missing: 'ß€\u00a0' });
    // a font with no letters at all (a symbol font) misses everything: the list stops at twelve
    const symbols = checkParsedFont(fabricated({ lacks: REQUIRED_FONT_CHARACTERS }));
    expect(symbols).toMatchObject({ ok: false, code: 'font_characters_missing' });
    expect(symbols.ok === false && [...(symbols.missing ?? '')]).toHaveLength(12);
  });
});

describe('what several files of one font share', () => {
  it('keeps the scripts of every file and tabular figures only when all have them', () => {
    const a = { familyName: null, scripts: ['latin', 'latin-ext', 'greek'] as const, tabularFigures: true, fsType: 0 };
    const b = { familyName: null, scripts: ['latin', 'latin-ext'] as const, tabularFigures: false, fsType: 0 };
    expect(combineFontInfo([a, b])).toEqual({ scripts: ['latin', 'latin-ext'], tabularFigures: false });
  });

  it('falls back to the regular file of the same font: bold italic to bold, then italic, then regular', () => {
    expect(ownFontFace({ regular: 'r' }, 'bold')).toBe('r');
    expect(ownFontFace({ regular: 'r', bold: 'b' }, 'boldItalic')).toBe('b');
    expect(ownFontFace({ regular: 'r', italic: 'i' }, 'boldItalic')).toBe('i');
    expect(ownFontFace({ regular: 'r', italic: 'i', bold: 'b', boldItalic: 'bi' }, 'boldItalic')).toBe('bi');
    expect(ownFontFace({ regular: 'r' }, 'italic')).toBe('r');
  });
});

describe('the glyph check of the renderer', () => {
  it('finds a character a font lacks, ignores control characters and parses only once', () => {
    let loads = 0;
    const covers = glyphChecker(() => (loads += 1, file('ibm-plex-sans-condensed')));
    expect(covers('Rechnung Nr. 2026-001 €')).toBe(true);
    expect(covers('line one\nline two​')).toBe(true);
    expect(covers('Ωmega αβγ')).toBe(false);
    expect(loads).toBe(1);
  });
});

/** The font file with one table changed: `rename` gives the table another tag (it is then missing), `fill` overwrites the table's bytes. */
function withTable(bytes: Uint8Array, tag: string, change: { rename: string } | { fill: number }): Uint8Array {
  const copy = new Uint8Array(bytes);
  const view = new DataView(copy.buffer);
  const count = view.getUint16(4);
  for (let i = 0; i < count; i += 1) {
    const entry = 12 + 16 * i;
    if (String.fromCharCode(...copy.subarray(entry, entry + 4)) !== tag) continue;
    if ('rename' in change) copy.set(new TextEncoder().encode(change.rename), entry);
    else copy.fill(change.fill, view.getUint32(entry + 8), view.getUint32(entry + 8) + view.getUint32(entry + 12));
    return copy;
  }
  throw new Error(`no table ${tag}`);
}

describe('the trial embedding of an uploaded font', () => {
  it('refuses a file with a damaged glyph or location table, or without head or post', () => {
    const lora = file('lora');
    expect(checkFontFile(lora).ok).toBe(true);
    expect(checkFontFile(withTable(lora, 'glyf', { fill: 0xff }))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(withTable(lora, 'loca', { fill: 0x7f }))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(withTable(lora, 'head', { rename: 'hexd' }))).toMatchObject({ ok: false, code: 'font_unreadable' });
    expect(checkFontFile(withTable(lora, 'post', { rename: 'pust' }))).toMatchObject({ ok: false, code: 'font_unreadable' });
  });
});
