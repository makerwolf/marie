/**
 * A layout as a file to pass on (ADR-0050, slice 6): the format of `layout.export` and `layout.import`.
 *
 * One UTF-8 JSON file, named `<layout name>.marie-layout.json`:
 *
 *     {
 *       "format": "marie-layout",            // fixed
 *       "formatVersion": 1,                  // this version; a file of another version is refused (`layout_file_unsupported`)
 *       "exportedAt": "2026-12-11T10:00:00.000Z",
 *       "name": "Briefkopf Blau",            // the layout's name (the importer may take another)
 *       "layout": { "schemaVersion": 1, ... },   // the layout data as `layout.get` shows it
 *       "files": {                           // every key optional; an image file is PNG or JPEG
 *         "logo": { "mimeType": "image/png", "contentBase64": "...", "sha256": "<hex of the bytes>" },
 *         "letterPaper": { ... }, "letterPaperFollowing": { ... },
 *         "extraImages": { "<extra id>": { ... } }
 *       },
 *       "fonts": { "font:Hausschrift": { "name": "Hausschrift", "styles": ["regular", "bold"] } }
 *     }
 *
 * What is NOT in the file: any id or other datum of the organization (no organization id, layout id, profile, contact or person), and the files of own
 * fonts. Whether a font file may be passed on is a matter of its licence, which MARIE does not know, so the file only names the font: in the layout data
 * `type.baseFont` / `type.headingFont` stand as `font:<name>` and `fonts` lists the name and the styles the font had. The importing organization uses its own
 * font of exactly that name when it has one, else the base font becomes `inter` and the heading font is dropped (it follows the base font).
 *
 * The file is untrusted input: the media type stated for an image is not believed (the content decides, as at an upload), every embedded file goes through the
 * check of an upload of its purpose, its sha256 must match, and the layout data goes through `checkLayout` of the importing organization.
 */
import { LAYOUT_RANGES, OWN_FONT_PREFIX } from '@marie/einvoice';
import { decodeBase64, encodeBase64, sha256Hex } from '@marie/files';
import { z } from 'zod';
import { InvoicingError } from './errors.js';

export const LAYOUT_FILE_FORMAT = 'marie-layout';
export const LAYOUT_FILE_VERSION = 1;
/** The largest layout file (the JSON text): a logo, two letter papers and twelve extra images fit, coded as base64. */
export const MAX_LAYOUT_FILE_BYTES = 25 * 1024 * 1024;
/** The ending of the file name. */
export const LAYOUT_FILE_SUFFIX = '.marie-layout.json';
/** The reference a layout file uses for an own font: `font:<name>`. */
export const FONT_NAME_PREFIX = 'font:';

const fileSchema = z.object({ mimeType: z.string().max(100), contentBase64: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type LayoutFileImage = z.output<typeof fileSchema>;

const layoutFileSchema = z
  .object({
    format: z.literal(LAYOUT_FILE_FORMAT),
    formatVersion: z.literal(LAYOUT_FILE_VERSION),
    exportedAt: z.string().max(40),
    name: z.string().trim().min(1).max(200),
    layout: z.record(z.string(), z.unknown()),
    files: z
      .object({
        logo: fileSchema.optional(),
        letterPaper: fileSchema.optional(),
        letterPaperFollowing: fileSchema.optional(),
        extraImages: z
          .record(z.string().max(100), fileSchema)
          .refine((map) => Object.keys(map).length <= LAYOUT_RANGES.extrasMax, {
            message: `At most ${LAYOUT_RANGES.extrasMax} extra images are allowed.`,
          })
          .optional(),
      })
      .strict(),
    fonts: z.record(z.string().max(300), z.object({ name: z.string().trim().min(1).max(200), styles: z.array(z.string().max(20)).max(4) }).strict()),
  })
  .strict();
export type LayoutFile = z.output<typeof layoutFileSchema>;

/** An image of a layout as the exporter has it. */
export interface ExportImage {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

/** The file name of an export: the layout's name without characters a file system dislikes, and the suffix. */
export function layoutFileName(name: string): string {
  const base = Array.from(name.normalize('NFC'))
    .map((char) => (char.codePointAt(0) as number < 0x20 || '/\\:*?"<>|'.includes(char) ? '_' : char))
    .join('')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return `${base === '' ? 'layout' : base}${LAYOUT_FILE_SUFFIX}`;
}

const asFile = (image: ExportImage): LayoutFileImage => ({ mimeType: image.mimeType, contentBase64: encodeBase64(image.bytes), sha256: sha256Hex(image.bytes) });

/**
 * The bytes of a layout file. `fontNames` maps `own:<id>` to the font's name and styles; an own font that has no record (cannot happen while a layout
 * names it) is replaced by `inter` in the file.
 */
export function buildLayoutFile(input: {
  readonly name: string;
  readonly layout: unknown;
  readonly exportedAt: string;
  readonly logo?: ExportImage | undefined;
  readonly letterPaper?: ExportImage | undefined;
  readonly letterPaperFollowing?: ExportImage | undefined;
  readonly extraImages: Readonly<Record<string, ExportImage>>;
  readonly fontNames: Readonly<Record<string, { readonly name: string; readonly styles: readonly string[] }>>;
}): Uint8Array {
  const data = structuredClone(input.layout) as { type?: { baseFont?: unknown; headingFont?: unknown } };
  const fonts: LayoutFile['fonts'] = {};
  const neutral = (ref: unknown): unknown => {
    if (typeof ref !== 'string' || !ref.startsWith(OWN_FONT_PREFIX)) return ref;
    const font = input.fontNames[ref];
    if (font === undefined) return 'inter';
    fonts[`${FONT_NAME_PREFIX}${font.name}`] = { name: font.name, styles: [...font.styles] };
    return `${FONT_NAME_PREFIX}${font.name}`;
  };
  if (data.type !== undefined) {
    data.type.baseFont = neutral(data.type.baseFont);
    if (data.type.headingFont !== undefined) data.type.headingFont = neutral(data.type.headingFont);
  }
  const file: LayoutFile = {
    format: LAYOUT_FILE_FORMAT,
    formatVersion: LAYOUT_FILE_VERSION,
    exportedAt: input.exportedAt,
    name: input.name,
    layout: data as Record<string, unknown>,
    files: {
      ...(input.logo !== undefined && { logo: asFile(input.logo) }),
      ...(input.letterPaper !== undefined && { letterPaper: asFile(input.letterPaper) }),
      ...(input.letterPaperFollowing !== undefined && { letterPaperFollowing: asFile(input.letterPaperFollowing) }),
      ...(Object.keys(input.extraImages).length > 0 && { extraImages: Object.fromEntries(Object.entries(input.extraImages).map(([extraId, image]) => [extraId, asFile(image)])) }),
    },
    fonts,
  };
  return new TextEncoder().encode(JSON.stringify(file, null, 2));
}

/** Reads the bytes of a layout file: refuses what is no JSON of this format (`layout_file_invalid`, `layout_file_unsupported`). Nothing of the files inside is checked yet. */
export function parseLayoutFile(bytes: Uint8Array): LayoutFile {
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
    value = JSON.parse(text);
  } catch {
    throw new InvoicingError('layout_file_invalid', 'The file is not a layout file: it is no readable JSON text (UTF-8).');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvoicingError('layout_file_invalid', 'The file is not a layout file: its content is no JSON object.');
  const head = value as { format?: unknown; formatVersion?: unknown };
  if (head.format !== LAYOUT_FILE_FORMAT) throw new InvoicingError('layout_file_unsupported', `The file is no MARIE layout file (format "${typeof head.format === 'string' ? head.format.slice(0, 40) : ''}").`);
  if (head.formatVersion !== LAYOUT_FILE_VERSION) {
    throw new InvoicingError('layout_file_unsupported', `This MARIE reads layout files of format version ${LAYOUT_FILE_VERSION}; the file has version ${typeof head.formatVersion === 'number' ? head.formatVersion : 'unknown'}.`);
  }
  const parsed = layoutFileSchema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new InvoicingError('layout_file_invalid', `The layout file does not have the expected shape (${first === undefined ? 'unknown' : `${first.path.join('.')}: ${first.message}`}).`);
  }
  return parsed.data;
}

/** Decodes an embedded file and checks its hash: the bytes the file says it has. `what` names the file in the message. */
export function embeddedBytes(file: LayoutFileImage, maxBytes: number, what: string): Uint8Array {
  const bytes = decodeBase64(file.contentBase64, maxBytes);
  if (sha256Hex(bytes) !== file.sha256) throw new InvoicingError('layout_file_invalid', `The image "${what}" in the file does not match its checksum: the file was changed or is damaged.`);
  return bytes;
}

/**
 * Turns the neutral font references of a layout file into the importing organization's: an own font of exactly the named name is used (`own:<id>`), else the
 * base font becomes `inter` and a heading font is dropped. Returns the layout data and the names that were replaced.
 */
export function resolveFonts(layout: Record<string, unknown>, fonts: LayoutFile['fonts'], ownByName: ReadonlyMap<string, string>): { layout: Record<string, unknown>; replacedFonts: string[] } {
  const data = structuredClone(layout) as { type?: { baseFont?: unknown; headingFont?: unknown } };
  const replaced: string[] = [];
  const nameOf = (ref: string): string => fonts[ref]?.name ?? ref.slice(FONT_NAME_PREFIX.length);
  const resolve = (ref: unknown): { kept: unknown } | undefined => {
    if (typeof ref !== 'string' || !ref.startsWith(FONT_NAME_PREFIX)) return { kept: ref };
    const name = nameOf(ref);
    const own = ownByName.get(name);
    if (own !== undefined) return { kept: `${OWN_FONT_PREFIX}${own}` };
    if (!replaced.includes(name)) replaced.push(name);
    return undefined;
  };
  if (data.type !== undefined && data.type !== null && typeof data.type === 'object' && !Array.isArray(data.type)) {
    const base = resolve(data.type.baseFont);
    data.type.baseFont = base === undefined ? 'inter' : base.kept;
    if (data.type.headingFont !== undefined) {
      const heading = resolve(data.type.headingFont);
      if (heading === undefined) delete data.type.headingFont;
      else data.type.headingFont = heading.kept;
    }
  }
  return { layout: data as Record<string, unknown>, replacedFonts: replaced };
}

/** The name for a new layout: `wanted`, with " (2)", " (3)" … appended while a layout of that name exists (compared without regard to case) or the name is the built-in one. */
export function freeLayoutName(wanted: string, taken: readonly string[], builtIn: string): string {
  const used = new Set([...taken, builtIn].map((name) => name.toLowerCase()));
  const full = wanted.trim().slice(0, 80).trim() || 'Layout';
  if (!used.has(full.toLowerCase())) return full;
  // the numbered names must stay within the 80 characters of a layout name, so the base is shorter
  const base = full.slice(0, 70).trim();
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
