/**
 * Which layout a document is drawn with, and what it freezes (ADR-0050, sections 6 and 7). The choice itself (`layoutRef` of a draft, falling back to the
 * standard when a layout was deleted) is `resolveDocumentLayout` in `layout-choice.ts`; this file turns what it resolved into renderer input.
 *
 *  - A first issue and the preview of a draft use the layout the draft chose, else the organization's standard layout: the marked one, or the built-in "MARIE Standard".
 *  - A cancellation document takes the frozen layout of the document it cancels, and none when that has none.
 *  - A reopened invoice keeps the layout of its snapshot; one issued before layouts has none and is drawn the way it always was.
 */
import type { HandlerContext } from '@marie/core';
import { frameOverflows, type LayoutFrameReport } from '@marie/einvoice';
import { createImageLoader, type ImageLoader } from './engine.js';
import { InvoicingError } from './errors.js';
import { ownFontInputs } from './layout-fonts.js';
import type { FrozenLayout } from './layouts.js';
import type { RenderInput } from './repository.js';

export { fontFilesOf, frozenWithFonts, ownFontInputs } from './layout-fonts.js';
export { layoutRefFromSnapshot, requireLayoutRef, resolveDocumentLayout, standardLayoutOf } from './layout-choice.js';

/**
 * A frozen layout for drawing again with a profile that may have changed since: the built-in layout takes the logo of the profile in force (as the
 * logo always did), a stored version keeps its own logo.
 */
export function frozenLayoutWithProfileLogo(frozen: FrozenLayout, profileLogoFileId: string | null | undefined): FrozenLayout {
  return 'key' in frozen ? { ...frozen, logoFileId: profileLogoFileId ?? null } : frozen;
}

/** What the renderer is given besides the page: the layout and the logo of that layout. Without a layout, the logo is the profile's, as before. */
export async function layoutRenderInput(context: HandlerContext, frozen: FrozenLayout | null | undefined, profileLogoFileId: string | null | undefined): Promise<Pick<RenderInput, 'layout' | 'logo' | 'letterPaper' | 'letterPaperFollowing' | 'extraImages' | 'ownFonts'>> {
  const loader = createImageLoader(context);
  if (frozen === null || frozen === undefined) return { logo: await loader.load(profileLogoFileId, 'logo') };
  const logo = await loader.load(frozen.logoFileId, 'logo');
  const extraImages = await extraImagesOf(context, frozen.extraImageFileIds, loader);
  const letterPaper = await loader.load(frozen.letterPaperFileId, 'letter_paper');
  const letterPaperFollowing = await loader.load(frozen.letterPaperFollowingFileId, 'letter_paper');
  return {
    layout: frozen.data,
    logo,
    ...(extraImages !== undefined && { extraImages }),
    ...(letterPaper !== undefined && { letterPaper }),
    ...(letterPaperFollowing !== undefined && { letterPaperFollowing }),
    ...(await ownFontInputs(context, frozen.data, frozen.fonts)),
  };
}

/** The bytes of the image extras of a layout, by the extra's id; undefined when there are none. A file that cannot be read is left out. */
export async function extraImagesOf(
  context: HandlerContext,
  fileIds: Readonly<Record<string, string>> | undefined,
  loader: ImageLoader = createImageLoader(context),
): Promise<NonNullable<RenderInput['extraImages']> | undefined> {
  const found: Record<string, NonNullable<RenderInput['logo']>> = {};
  for (const [extraId, fileId] of Object.entries(fileIds ?? {})) {
    const image = await loader.load(fileId, 'logo');
    if (image !== undefined) found[extraId] = image;
  }
  return Object.keys(found).length === 0 ? undefined : found;
}

/** The id to pass in `acknowledgedWarnings` when the text of a document does not fit a free frame of its layout (ADR-0050 slice 4). */
export const LAYOUT_OVERFLOW_WARNING = 'layout_content_overflows@layout';

/**
 * Refuses the issue while lines of a free frame were cut and the person has not acknowledged it. Runs after the page is drawn and
 * inside the issue's unit of work, so nothing is issued and no number is used.
 */
export function requireOverflowAcknowledged(report: LayoutFrameReport, acknowledged: readonly string[]): void {
  const overflows = frameOverflows(report);
  if (overflows.length === 0 || acknowledged.includes(LAYOUT_OVERFLOW_WARNING)) return;
  throw new InvoicingError(
    'warnings_not_acknowledged',
    `Warnings need to be acknowledged (acknowledgedWarnings): ${LAYOUT_OVERFLOW_WARNING} (the text does not fit the frame of ${overflows.map((overflow) => overflow.subject).join(', ')} in the layout: lines are cut off)`,
  );
}
