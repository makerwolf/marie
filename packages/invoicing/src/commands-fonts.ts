/**
 * Own fonts of the organization (ADR-0050, slice 6): the font files a person uploads, checked and measured, for layouts to name as `own:<id>`.
 *
 * The files are stored with `organization_logo.store` (`purpose: "font"`), which changes nothing; `font.create` reads them, refuses what MARIE cannot embed and
 * writes the record. MARIE reads the technical embedding flags of a file only: that a licence allows the use in documents is the person's statement
 * (`licenceConfirmed`), recorded with who made it and when. A record is never changed (another file is another font); `font.delete` marks it deleted and is
 * refused while the current version of a layout that is not deleted names it. The files are kept: an issued document names them in its frozen layout.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { MAX_FONT_FILE_BYTES, OWN_FONT_PREFIX, checkFontFile, combineFontInfo, type FontFileInfo, type FontFileProblemCode, type FontStyle } from '@marie/einvoice';
import { z } from 'zod';
import { storedFileOf } from './engine.js';
import { InvoicingError } from './errors.js';
import { DOCUMENT_LAYOUT_STORE, FONT_STORE, type FontRecord, type FrozenFontFiles } from './layouts.js';
import { ORGANIZATION_PROFILE_STORE } from './repository.js';
import { actorOutput, id } from './schemas.js';

const FONT_TYPES = new Set(['font/ttf', 'font/otf']);
const STYLES = ['regular', 'bold', 'italic', 'boldItalic'] as const;
const STYLE_LABEL: Record<FontStyle, string> = { regular: 'regular', bold: 'bold', italic: 'italic', boldItalic: 'bold italic' };

/** The id of a font as a layout names it. */
export const ownFontRef = (fontId: string): string => `${OWN_FONT_PREFIX}${fontId}`;

/** The styles a font has files for. */
export const stylesOf = (files: FrozenFontFiles): FontStyle[] => STYLES.filter((style) => files[style] !== undefined);

/** The own fonts a layout (any data) names, as `own:<id>` (base and heading font). */
export function ownFontRefsOf(layout: unknown): string[] {
  const type = (layout as { type?: { baseFont?: unknown; headingFont?: unknown } } | null | undefined)?.type;
  return [...new Set([type?.baseFont, type?.headingFont].filter((value): value is string => typeof value === 'string' && value.startsWith(OWN_FONT_PREFIX)))];
}

/** What `checkLayout` needs to know of the own fonts that are not deleted. */
export async function ownFontsForCheck(context: HandlerContext): Promise<Record<string, { readonly styles: readonly FontStyle[] }>> {
  const fonts = await context.tx.get(FONT_STORE).list();
  return Object.fromEntries(fonts.map((font) => [ownFontRef(font.id), { styles: stylesOf(font.files) }]));
}

const fontOutput = z.object({
  id,
  name: z.string(),
  /** The stored file of each style; null: no file, the regular one is drawn instead. */
  files: z.object({ regular: id, bold: id.nullable(), italic: id.nullable(), boldItalic: id.nullable() }),
  /** The styles that have a file. */
  styles: z.array(z.enum(STYLES)),
  /** What every file covers: latin, latin-ext, greek, cyrillic. */
  scripts: z.array(z.string()),
  tabularFigures: z.boolean(),
  /** The OS/2 `fsType` embedding flags of the regular file, as read at upload. */
  fsType: z.int(),
  licenceConfirmedBy: actorOutput,
  licenceConfirmedAt: z.string(),
  createdAt: z.string(),
  /** The layouts (not deleted) whose current version names the font; while there is one the font cannot be deleted. */
  usedBy: z.array(z.object({ id, name: z.string() })),
});

type FontView = z.output<typeof fontOutput>;

async function usedBy(context: HandlerContext, fontId: string): Promise<Array<{ id: string; name: string }>> {
  const ref = ownFontRef(fontId);
  const layouts = await context.tx.get(DOCUMENT_LAYOUT_STORE).list();
  return layouts.filter((layout) => ownFontRefsOf(layout.current.layout).includes(ref)).map((layout) => ({ id: layout.id, name: layout.name }));
}

async function viewOf(context: HandlerContext, font: FontRecord): Promise<FontView> {
  return {
    id: font.id,
    name: font.name,
    files: { regular: font.files.regular, bold: font.files.bold ?? null, italic: font.files.italic ?? null, boldItalic: font.files.boldItalic ?? null },
    styles: stylesOf(font.files),
    scripts: [...font.scripts],
    tabularFigures: font.tabularFigures,
    fsType: font.fsType,
    licenceConfirmedBy: { type: font.licenceConfirmedBy.type, id: font.licenceConfirmedBy.id },
    licenceConfirmedAt: font.licenceConfirmedAt,
    createdAt: font.createdAt,
    usedBy: await usedBy(context, font.id),
  };
}

/** The own fonts as the editor's option list shows them, after the shipped ones. */
export async function ownFontOptions(context: HandlerContext): Promise<Array<{ id: string; label: string; kind: 'own'; scripts: string[]; tabularFigures: boolean; styles: FontStyle[] }>> {
  return (await context.tx.get(FONT_STORE).list()).map((font) => ({ id: ownFontRef(font.id), label: font.name, kind: 'own' as const, scripts: [...font.scripts], tabularFigures: font.tabularFigures, styles: stylesOf(font.files) }));
}

const MESSAGES: Record<FontFileProblemCode, string> = {
  font_unreadable: 'is not a readable TrueType or OpenType font file',
  font_variable: 'is a variable font; MARIE draws static fonts only (take the static file of each style)',
  font_collection: 'is a font collection (TTC); give one font file per style',
  font_embedding_restricted: 'asks in its embedding flags (OS/2 fsType) that it is not embedded in documents',
  font_bitmap_only: 'allows bitmap embedding only in its embedding flags (OS/2 fsType 0x0200); MARIE embeds the outlines',
  font_no_subsetting: 'forbids subsetting in its embedding flags (OS/2 fsType 0x0100); MARIE embeds a subset of the font in each document',
  font_characters_missing: 'lacks characters every document needs',
};

export function registerFontCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'font.list',
      description:
        'The own fonts of the organization (fonts a person uploaded; the fonts MARIE ships are in layout.options): name, the stored file of each style, the styles that exist, the scripts all files cover (latin, latin-ext, greek, cyrillic), ' +
        'tabular figures, the embedding flags read at upload (`fsType`), who confirmed the licence statement and when, and the layouts that use the font. A layout names an own font as `own:<id>` in `type.baseFont` and `type.headingFont`. Deleted fonts are left out.',
      input: z.object({}),
      output: z.object({ fonts: z.array(fontOutput) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (_input, context) => {
        const fonts = await context.tx.get(FONT_STORE).list();
        return { fonts: await Promise.all(fonts.map((font) => viewOf(context, font))) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'font.create',
      description:
        'Make an own font from stored files: the regular style (required) and optionally bold, italic and bold italic, each a file stored with organization_logo.store (purpose "font": TTF or OTF, at most 5 MB). ' +
        '`licenceConfirmed: true` is the person\'s statement that they may embed the font in the documents they send; without it the font is refused (`font_licence_not_confirmed`). MARIE reads the technical embedding flags of the files only and does not judge a licence. ' +
        'Each file is read and refused when it is not a readable TrueType or OpenType font (`font_unreadable`), is a variable font (`font_variable`) or a collection (`font_collection`), when its flags forbid embedding (`font_embedding_restricted`), allow bitmap embedding only (`font_bitmap_only`) or forbid subsetting (`font_no_subsetting`), ' +
        'or when it lacks a character every document needs (`font_characters_missing`: printable ASCII, ÄÖÜäöüß€§°–„“”’… and the no-break space). The message ends with a JSON object naming the style and the missing characters. ' +
        'A record is never changed: another file is another font. A style without a file is drawn with the regular file of the same font (bold italic: bold, then italic, then regular). Names are unique among the fonts that are not deleted (`font_name_taken`).',
      input: z.object({
        name: z.string().trim().min(1).max(80),
        regularFileId: id,
        boldFileId: id.nullable().optional(),
        italicFileId: id.nullable().optional(),
        boldItalicFileId: id.nullable().optional(),
        licenceConfirmed: z.boolean(),
      }),
      output: fontOutput,
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'font.delete',
      handler: async (input, context) => {
        if (!input.licenceConfirmed) {
          throw new InvoicingError('font_licence_not_confirmed', 'Confirm that you may embed this font in the documents you send (licenceConfirmed: true). MARIE only reads the technical embedding flags of the file; whether your licence allows it is for you to check.');
        }
        const given: Partial<Record<FontStyle, string>> = {
          regular: input.regularFileId,
          ...(input.boldFileId !== null && input.boldFileId !== undefined && { bold: input.boldFileId }),
          ...(input.italicFileId !== null && input.italicFileId !== undefined && { italic: input.italicFileId }),
          ...(input.boldItalicFileId !== null && input.boldItalicFileId !== undefined && { boldItalic: input.boldItalicFileId }),
        };
        const infos: FontFileInfo[] = [];
        let regularFsType = 0;
        for (const style of STYLES) {
          const fileId = given[style];
          if (fileId === undefined) continue;
          const stored = await context.tx.get(ORGANIZATION_PROFILE_STORE).logoFile(fileId);
          if (stored === undefined) throw new InvoicingError('file_not_found', `The ${STYLE_LABEL[style]} file is not a stored file of this organization. Store the font with organization_logo.store (purpose "font") first.`);
          if (stored.size > MAX_FONT_FILE_BYTES) throw new InvoicingError('font_file_too_large', `The ${STYLE_LABEL[style]} file is larger than ${MAX_FONT_FILE_BYTES / 1024 / 1024} MB. ${JSON.stringify({ style })}`);
          const file = await storedFileOf(context, fileId);
          const checked = !FONT_TYPES.has(stored.mimeType) || file === undefined ? ({ ok: false, code: 'font_unreadable' } as const) : checkFontFile(file.bytes);
          if (!checked.ok) {
            const detail = checked.missing === undefined ? '' : ` (missing: ${[...checked.missing].map((char) => `U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}`).join(', ')})`;
            throw new InvoicingError(checked.code, `The ${STYLE_LABEL[style]} file ${MESSAGES[checked.code]}${detail}. ${JSON.stringify({ style, ...(checked.missing !== undefined && { missing: checked.missing }) })}`);
          }
          infos.push(checked.info);
          if (style === 'regular') regularFsType = checked.info.fsType;
        }
        const measured = combineFontInfo(infos);
        const record = await context.tx.get(FONT_STORE).create({
          name: input.name,
          files: { regular: input.regularFileId, ...(given.bold !== undefined && { bold: given.bold }), ...(given.italic !== undefined && { italic: given.italic }), ...(given.boldItalic !== undefined && { boldItalic: given.boldItalic }) },
          scripts: [...measured.scripts],
          tabularFigures: measured.tabularFigures,
          fsType: regularFsType,
        });
        return viewOf(context, record);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'font.delete',
      description:
        'Delete an own font: it is marked deleted and its files are kept, so documents issued with it are drawn again with the same files. Refused (`font_in_use`) while the current version of a layout that is not deleted names it: ' +
        'change that layout (layout.update) first. Older versions of a layout may still name a deleted font; bringing such a version back is then refused.',
      input: z.object({ id }),
      output: fontOutput.extend({ deleted: z.literal(true) }),
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'font.create',
      handler: async (input, context) => {
        const store = context.tx.get(FONT_STORE);
        const font = await store.get(input.id);
        if (font === undefined) throw new InvoicingError('font_not_found', `No font ${input.id}.`);
        const users = await usedBy(context, font.id);
        if (users.length > 0) throw new InvoicingError('font_in_use', `The font "${font.name}" is used by the layout${users.length === 1 ? '' : 's'} ${users.map((layout) => `"${layout.name}"`).join(', ')}. Choose another font there first. ${JSON.stringify({ layouts: users.map((layout) => layout.name) })}`);
        return { ...(await viewOf(context, await store.setDeleted(font.id))), deleted: true as const };
      },
    }),
  );
}
