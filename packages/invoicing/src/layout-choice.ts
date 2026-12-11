/**
 * The layout a document is drawn with, chosen and resolved (ADR-0050, sections 6 and 7; slice 5). One function (`resolveDocumentLayout`) serves the preview and
 * the issue of invoices and estimates, so that a preview shows what the issue freezes. It needs no renderer and no files, so the engine can use it too.
 *
 *  - A draft or a reopened document with a `layoutRef`: that layout's newest version, or the built-in one for `marie_standard`. A layout that was deleted
 *    meanwhile (or never existed in this organization) gives the standard layout, as section 6 says.
 *  - Without a `layoutRef`: a reopened document keeps the layout of its snapshot (none: the page as it always was), every other document takes the
 *    organization's standard layout.
 */
import type { HandlerContext } from '@marie/core';
import { MARIE_STANDARD_LAYOUT, MARIE_STANDARD_LAYOUT_KEY } from '@marie/einvoice';
import { InvoicingError } from './errors.js';
import { DOCUMENT_LAYOUT_STORE, type FrozenLayout } from './layouts.js';
import type { DocumentRecord } from './repository.js';

export const BUILT_IN_LAYOUT_NAME = 'MARIE Standard';

/** The standard layout as it is now. For the built-in one the logo is the profile's (`profileLogoFileId`), as it was before layouts. */
export async function standardLayoutOf(context: HandlerContext, profileLogoFileId: string | null | undefined): Promise<FrozenLayout> {
  const standard = await context.tx.get(DOCUMENT_LAYOUT_STORE).standard();
  if (standard === undefined) return { key: MARIE_STANDARD_LAYOUT_KEY, data: MARIE_STANDARD_LAYOUT, logoFileId: profileLogoFileId ?? null };
  return { layoutId: standard.id, versionNo: standard.current.versionNo, data: standard.current.layout, logoFileId: standard.current.logoFileId };
}

/** Refuses a choice that is no layout of the organization (unknown or deleted): `layout_not_found`. `null` and the built-in key are always fine. */
export async function requireLayoutRef(context: HandlerContext, ref: string | null | undefined): Promise<void> {
  if (ref === null || ref === undefined || ref === MARIE_STANDARD_LAYOUT_KEY) return;
  if ((await context.tx.get(DOCUMENT_LAYOUT_STORE).get(ref)) === undefined) throw new InvoicingError('layout_not_found', `No layout ${ref} (it does not exist or it was deleted).`);
}

/** What `layoutRef` of a draft made from an issued document is: its snapshot's layout while that exists and is not deleted, the key for the built-in one, else null (the standard). */
export async function layoutRefFromSnapshot(context: HandlerContext, rendering: DocumentRecord['rendering']): Promise<string | null> {
  const frozen = rendering?.layout;
  if (frozen === undefined) return null;
  if ('key' in frozen) return MARIE_STANDARD_LAYOUT_KEY;
  return (await context.tx.get(DOCUMENT_LAYOUT_STORE).get(frozen.layoutId)) === undefined ? null : frozen.layoutId;
}

export interface ResolvedLayout {
  /** What the renderer is given and the issue freezes; null: no layout (a snapshot from before layouts), the page as it always was. */
  readonly frozen: FrozenLayout | null;
}

/** The layout a draft or reopened document is drawn with now (preview) and freezes at its issue. `profileLogoFileId`: the logo of the built-in layout. */
export async function resolveDocumentLayout(
  context: HandlerContext,
  document: Pick<DocumentRecord, 'layoutRef' | 'status' | 'rendering'>,
  profileLogoFileId: string | null | undefined,
): Promise<ResolvedLayout> {
  const ref = document.layoutRef;
  if (ref !== null && ref !== undefined) {
    if (ref === MARIE_STANDARD_LAYOUT_KEY) return { frozen: { key: MARIE_STANDARD_LAYOUT_KEY, data: MARIE_STANDARD_LAYOUT, logoFileId: profileLogoFileId ?? null } };
    const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(ref);
    if (record !== undefined) return { frozen: { layoutId: record.id, versionNo: record.current.versionNo, data: record.current.layout, logoFileId: record.current.logoFileId } };
    return { frozen: await standardLayoutOf(context, profileLogoFileId) };
  }
  if (document.status === 'reopened') return { frozen: document.rendering?.layout ?? null };
  return { frozen: await standardLayoutOf(context, profileLogoFileId) };
}

/** The `effectiveLayout` of a document output: what a draft or reopened document would be drawn with, what an issued one was frozen with. */
export async function effectiveLayoutOf(
  context: HandlerContext,
  document: Pick<DocumentRecord, 'layoutRef' | 'status' | 'rendering'>,
): Promise<{ ref: string | null; name: string; versionNo: number | null }> {
  const open = document.status === 'draft' || document.status === 'reopened';
  const frozen = open ? (await resolveDocumentLayout(context, document, null)).frozen : (document.rendering?.layout ?? null);
  if (frozen === null) return { ref: null, name: BUILT_IN_LAYOUT_NAME, versionNo: null };
  if ('key' in frozen) return { ref: MARIE_STANDARD_LAYOUT_KEY, name: BUILT_IN_LAYOUT_NAME, versionNo: null };
  const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(frozen.layoutId, { includeDeleted: true });
  return { ref: frozen.layoutId, name: record?.name ?? frozen.layoutId, versionNo: frozen.versionNo };
}
