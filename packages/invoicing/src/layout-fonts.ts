/**
 * The own fonts a layout names (ADR-0050 slice 6): which files they are, what a document freezes of them and the bytes the renderer is given.
 * A layout version does not copy font files; the frozen layout of an issued document names the file ids.
 */
import type { HandlerContext } from '@marie/core';
import { OWN_FONT_PREFIX, type DocumentLayout, type FontStyle, type OwnFontFiles } from '@marie/einvoice';
import { storedFileOf } from './engine.js';
import { FONT_STORE, type FrozenFontFiles, type FrozenLayout } from './layouts.js';
import type { RenderInput } from './repository.js';

/** The own fonts (`own:<id>`) a layout's data names. */
function ownRefsOf(layout: DocumentLayout): string[] {
  return [...new Set([layout.type.baseFont, layout.type.headingFont].filter((ref): ref is `own:${string}` => typeof ref === 'string' && ref.startsWith(OWN_FONT_PREFIX)))];
}

/**
 * The file ids of the own fonts a layout names, as the issue freezes them: the font record's files (a deleted record still tells them). An id that has no record is left out
 * (the renderer then draws it in Inter; the layout check refuses such a layout before it is saved).
 */
export async function fontFilesOf(context: HandlerContext, layout: DocumentLayout): Promise<Record<string, FrozenFontFiles>> {
  const store = context.tx.get(FONT_STORE);
  const found: Record<string, FrozenFontFiles> = {};
  for (const ref of ownRefsOf(layout)) {
    const record = await store.get(ref.slice(OWN_FONT_PREFIX.length), { includeDeleted: true });
    if (record !== undefined) found[ref] = record.files;
  }
  return found;
}

/** A frozen layout that names own fonts carries their file ids (the layout of a stored version does not copy font files). */
export async function frozenWithFonts(context: HandlerContext, frozen: FrozenLayout): Promise<FrozenLayout> {
  if (frozen.fonts !== undefined) return frozen;
  const fonts = await fontFilesOf(context, frozen.data);
  return Object.keys(fonts).length === 0 ? frozen : { ...frozen, fonts };
}

/** The bytes of the own fonts a layout names, for the renderer. `frozen` are the file ids of an issued document (they win); else the font records are read. */
export async function ownFontInputs(context: HandlerContext, layout: unknown, frozen?: Readonly<Record<string, FrozenFontFiles>> | undefined): Promise<Pick<RenderInput, 'ownFonts'>> {
  const data = layout as DocumentLayout;
  const refs = ownRefsOf(data);
  if (refs.length === 0) return {};
  const files = frozen ?? (await fontFilesOf(context, data));
  const fonts: Record<string, { regular: Uint8Array } & Partial<Record<Exclude<FontStyle, 'regular'>, Uint8Array>>> = {};
  for (const ref of refs) {
    const entry = files[ref];
    if (entry === undefined) continue;
    const regular = await storedFileOf(context, entry.regular);
    if (regular === undefined) continue;
    const bold = await storedFileOf(context, entry.bold);
    const italic = await storedFileOf(context, entry.italic);
    const boldItalic = await storedFileOf(context, entry.boldItalic);
    fonts[ref] = { regular: regular.bytes, ...(bold !== undefined && { bold: bold.bytes }), ...(italic !== undefined && { italic: italic.bytes }), ...(boldItalic !== undefined && { boldItalic: boldItalic.bytes }) };
  }
  return Object.keys(fonts).length === 0 ? {} : { ownFonts: fonts as OwnFontFiles };
}

