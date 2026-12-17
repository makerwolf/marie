/**
 * What MARIE reads from a font file a person uploads (ADR-0050 slice 6): whether it is a static TrueType or OpenType font that can be embedded as a
 * subset, which scripts and tabular figures it has, and whether it has the characters every document needs. MARIE reads the technical embedding flags
 * of the file (OS/2 `fsType`) and nothing else: whether a licence allows the use in documents is the person's question.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { FontScript } from './fonts.js';

const require = createRequire(import.meta.url);

/** The part of a parsed font that the checks read (fontkit's object has more); tests hand fabricated ones to `checkParsedFont`. */
export interface FontkitFont {
  hasGlyphForCodePoint(codePoint: number): boolean;
  glyphForCodePoint(codePoint: number): { readonly advanceWidth: number; readonly path?: { readonly commands: readonly unknown[] } | undefined };
  readonly availableFeatures: readonly string[];
  readonly variationAxes?: Readonly<Record<string, unknown>> | undefined;
  readonly familyName?: string | undefined;
  readonly 'OS/2'?: { readonly fsType?: Readonly<Record<string, boolean>> | number | undefined } | undefined;
  readonly unitsPerEm?: number | undefined;
}
const fontkit = require('fontkit') as { create(buffer: Buffer): FontkitFont | { readonly fonts?: unknown } };

/** The largest file of one font style (the limit of the upload). */
export const MAX_FONT_FILE_BYTES = 5 * 1024 * 1024;

/** The characters a document needs from every font file: printable ASCII, the German letters and the sign for euro, section and degree, the typographic dashes, quotes and the ellipsis, and the no-break space. */
export const REQUIRED_FONT_CHARACTERS: string = (() => {
  let ascii = '';
  for (let code = 0x20; code <= 0x7e; code += 1) ascii += String.fromCharCode(code);
  return `${ascii}ÄÖÜäöüß€§°–„“”’… `;
})();

export type FontFileProblemCode =
  | 'font_unreadable'
  | 'font_variable'
  | 'font_collection'
  | 'font_embedding_restricted'
  | 'font_bitmap_only'
  | 'font_no_subsetting'
  | 'font_characters_missing';

/**
 * Why the embedding flags (OS/2 `fsType`) of a font stop MARIE, or undefined. MARIE embeds a subset of the font in every PDF:
 * bit 0x0200 (bitmap embedding only) and 0x0100 (no subsetting) rule that out, and bit 0x0002 (restricted licence embedding) with neither
 * 0x0004 (preview and print) nor 0x0008 (editable) forbids embedding. 0 (installable) and 0x0004 or 0x0008 pass.
 */
export function embeddingProblem(fsType: number): Extract<FontFileProblemCode, 'font_embedding_restricted' | 'font_bitmap_only' | 'font_no_subsetting'> | undefined {
  if ((fsType & 0x0200) !== 0) return 'font_bitmap_only';
  if ((fsType & 0x0100) !== 0) return 'font_no_subsetting';
  if ((fsType & 0x0002) !== 0 && (fsType & 0x000c) === 0) return 'font_embedding_restricted';
  return undefined;
}

export interface FontFileInfo {
  readonly familyName: string | null;
  readonly scripts: readonly FontScript[];
  readonly tabularFigures: boolean;
  /** The OS/2 `fsType` value (0 when the font has no OS/2 table). */
  readonly fsType: number;
}

export type FontFileCheck =
  | { readonly ok: true; readonly info: FontFileInfo }
  | { readonly ok: false; readonly code: FontFileProblemCode; /** `font_characters_missing`: some of the characters the font lacks (at most 12). */ readonly missing?: string | undefined };

const SCRIPT_SAMPLES: Readonly<Record<FontScript, string>> = {
  latin: 'AaBbZz',
  'latin-ext': 'ŁłČčŞşİıŐőŽžĞğ€ßÄäÖöÜü',
  greek: 'αβγ',
  cyrillic: 'абв',
};
const SCRIPTS = ['latin', 'latin-ext', 'greek', 'cyrillic'] as const satisfies readonly FontScript[];

const codePointsOf = (text: string): number[] => [...text].map((char) => char.codePointAt(0) as number);
const hasAll = (font: FontkitFont, text: string): boolean => codePointsOf(text).every((code) => font.hasGlyphForCodePoint(code));

/** The `fsType` number of a parsed font: fontkit hands the flags as an object (bit 1 restricted, 2 preview and print, 3 editable, 8 no subsetting, 9 bitmap only). */
function fsTypeOf(font: FontkitFont): number {
  const raw = font['OS/2']?.fsType;
  if (typeof raw === 'number') return raw;
  if (raw === undefined) return 0;
  return (raw['noEmbedding'] === true ? 0x2 : 0) | (raw['viewOnly'] === true ? 0x4 : 0) | (raw['editable'] === true ? 0x8 : 0) | (raw['noSubsetting'] === true ? 0x100 : 0) | (raw['bitmapOnly'] === true ? 0x200 : 0);
}

function isTabular(font: FontkitFont): boolean {
  if (font.availableFeatures.includes('tnum')) return true;
  const widths = [...'0123456789'].map((char) => font.glyphForCodePoint(char.codePointAt(0) as number).advanceWidth);
  return new Set(widths).size === 1;
}

/** Magic numbers of a TrueType (0x00010000, `true`) and an OpenType (`OTTO`) font; `ttcf` is a collection. */
function containerOf(bytes: Uint8Array): 'font' | 'collection' | 'other' {
  if (bytes.length < 12) return 'other';
  const tag = String.fromCharCode(bytes[0] as number, bytes[1] as number, bytes[2] as number, bytes[3] as number);
  if (tag === 'ttcf') return 'collection';
  if (tag === 'OTTO' || tag === 'true' || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return 'font';
  return 'other';
}

function parse(bytes: Uint8Array): FontkitFont | undefined {
  try {
    const font = fontkit.create(Buffer.from(bytes));
    return 'hasGlyphForCodePoint' in font ? font : undefined;
  } catch {
    return undefined;
  }
}

/** Reads one font file: refuses what MARIE cannot embed and measures the rest. Pure: the same bytes give the same answer. */
export function checkFontFile(bytes: Uint8Array): FontFileCheck {
  const container = containerOf(bytes);
  if (container === 'collection') return { ok: false, code: 'font_collection' };
  if (container === 'other') return { ok: false, code: 'font_unreadable' };
  const font = parse(bytes);
  if (font === undefined) return { ok: false, code: 'font_unreadable' };
  try {
    const result = checkParsedFont(font);
    // PDFKit embeds a subset of the font: a file that reads but cannot be embedded would fail only when a document is drawn, so it is embedded on trial.
    return result.ok && !embedsOnTrial(font, bytes) ? { ok: false, code: 'font_unreadable' } : result;
  } catch {
    // fontkit reads the tables lazily: a damaged file shows only when a table is used.
    return { ok: false, code: 'font_unreadable' };
  }
}

/** What the throw-away document of the trial draws: the letters and signs every document needs, with umlauts, the euro sign and digits. */
const TRIAL_TEXT = 'Rechnung Ää Öö Üü ß € 0123456789 Hg';

/**
 * Embeds the font in a small throw-away PDF/A document as PDFKit does for an invoice (subset, encoding, font descriptor) and finishes it, so a file whose
 * tables read but whose glyph data or `head`, `post` or `OS/2` tables are damaged is refused now and not when an invoice is drawn. In the installed PDFKit
 * (0.21) and fontkit (3) the subset is encoded synchronously while the document ends, so the trial is synchronous and an error is thrown here, in the
 * caller's tick: nothing is left running.
 */
function embedsOnTrial(font: FontkitFont, bytes: Uint8Array): boolean {
  if (!(typeof font.unitsPerEm === 'number' && font.unitsPerEm > 0)) return false;
  try {
    // fontkit reads a glyph whose location lies outside the glyph table as an empty one and embeds it: letters without an outline are as unusable as a failed embedding
    if (!['H', 'o', '0'].every((char) => (font.glyphForCodePoint(char.codePointAt(0) as number).path?.commands.length ?? 0) > 0)) return false;
    const document = new PDFDocument({ size: 'A5', pdfVersion: '1.7', subset: 'PDF/A-3b', tagged: false, autoFirstPage: true });
    // the pages are not kept: the data events are only drained
    document.on('data', () => undefined);
    document.on('error', () => undefined);
    document.registerFont('trial', Buffer.from(bytes));
    document.font('trial').fontSize(10).text(TRIAL_TEXT, 20, 20);
    document.end();
    return true;
  } catch {
    return false;
  }
}

/** The checks on a parsed font, in the order a person should fix them: variable, embedding flags, required characters. */
export function checkParsedFont(font: FontkitFont): FontFileCheck {
  if (Object.keys(font.variationAxes ?? {}).length > 0) return { ok: false, code: 'font_variable' };
  const fsType = fsTypeOf(font);
  const problem = embeddingProblem(fsType);
  if (problem !== undefined) return { ok: false, code: problem };
  const missing = [...REQUIRED_FONT_CHARACTERS].filter((char) => !font.hasGlyphForCodePoint(char.codePointAt(0) as number));
  if (missing.length > 0) return { ok: false, code: 'font_characters_missing', missing: [...new Set(missing)].slice(0, 12).join('') };
  return {
    ok: true,
    info: { familyName: font.familyName ?? null, scripts: SCRIPTS.filter((script) => hasAll(font, SCRIPT_SAMPLES[script])), tabularFigures: isTabular(font), fsType },
  };
}

/** What several files of one font (its styles) have in common: the scripts every file covers, and tabular figures only when every file has them. */
export function combineFontInfo(infos: readonly FontFileInfo[]): { readonly scripts: readonly FontScript[]; readonly tabularFigures: boolean } {
  return { scripts: SCRIPTS.filter((script) => infos.every((info) => info.scripts.includes(script))), tabularFigures: infos.every((info) => info.tabularFigures) };
}

/**
 * Tells whether a font file has a glyph for every character of a text, for the renderer's fallback (a run with a missing character is drawn in Inter).
 * Control characters and invisible format characters are ignored. Parses lazily and only once.
 */
export function glyphChecker(load: () => Uint8Array): (text: string) => boolean {
  let font: FontkitFont | undefined;
  const ignored = (code: number): boolean => code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xad || (code >= 0x200b && code <= 0x200f) || code === 0xfeff || (code >= 0xfe00 && code <= 0xfe0f);
  return (text) => {
    font ??= parse(load());
    if (font === undefined) return true;
    const loaded = font;
    try {
      return codePointsOf(text).every((code) => ignored(code) || loaded.hasGlyphForCodePoint(code));
    } catch {
      return true;
    }
  };
}
