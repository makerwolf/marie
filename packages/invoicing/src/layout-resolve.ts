/**
 * Which layout a document is drawn with, and what it freezes (ADR-0050, sections 6 and 7).
 *
 *  - A first issue and the preview of a draft use the organization's standard layout: the marked one, or the built-in "MARIE Standard".
 *  - A cancellation document takes the frozen layout of the document it cancels, and none when that has none.
 *  - A reopened invoice keeps the layout of its snapshot; one issued before layouts has none and is drawn the way it always was.
 */
import type { HandlerContext } from '@marie/core';
import { MARIE_STANDARD_LAYOUT, MARIE_STANDARD_LAYOUT_KEY } from '@marie/einvoice';
import { logoOf } from './engine.js';
import { DOCUMENT_LAYOUT_STORE, type FrozenLayout } from './layouts.js';
import type { RenderInput } from './repository.js';

/** The standard layout as it is now. For the built-in one the logo is the profile's (`profileLogoFileId`), as it was before layouts. */
export async function standardLayoutOf(context: HandlerContext, profileLogoFileId: string | null | undefined): Promise<FrozenLayout> {
  const standard = await context.tx.get(DOCUMENT_LAYOUT_STORE).standard();
  if (standard === undefined) return { key: MARIE_STANDARD_LAYOUT_KEY, data: MARIE_STANDARD_LAYOUT, logoFileId: profileLogoFileId ?? null };
  return { layoutId: standard.id, versionNo: standard.current.versionNo, data: standard.current.layout, logoFileId: standard.current.logoFileId };
}

/**
 * A frozen layout for drawing again with a profile that may have changed since: the built-in layout takes the logo of the profile in force (as the
 * logo always did), a stored version keeps its own logo.
 */
export function frozenLayoutWithProfileLogo(frozen: FrozenLayout, profileLogoFileId: string | null | undefined): FrozenLayout {
  return 'key' in frozen ? { ...frozen, logoFileId: profileLogoFileId ?? null } : frozen;
}

/** What the renderer is given besides the page: the layout and the logo of that layout. Without a layout, the logo is the profile's, as before. */
export async function layoutRenderInput(context: HandlerContext, frozen: FrozenLayout | null | undefined, profileLogoFileId: string | null | undefined): Promise<Pick<RenderInput, 'layout' | 'logo'>> {
  if (frozen === null || frozen === undefined) return { logo: await logoOf(context, profileLogoFileId) };
  return { layout: frozen.data, logo: await logoOf(context, frozen.logoFileId) };
}
