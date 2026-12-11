/**
 * The layout a document is drawn with, chosen and resolved (ADR-0050, sections 6 and 7; slice 5). One function (`resolveDocumentLayout`) serves the preview and
 * the issue of invoices and estimates, so that a preview shows what the issue freezes. It needs no renderer and no files, so the engine can use it too.
 *
 *  - A draft or a reopened document with a `layoutRef`: that layout's newest version, or the built-in one for `marie_standard`. A layout that was deleted
 *    meanwhile (or never existed in this organization) gives the standard layout, as section 6 says.
 *  - Without a `layoutRef`: a reopened document keeps the layout of its snapshot (none: the page as it always was); every other document takes its contact's
 *    default layout (slice 6) while that exists and is not deleted, else the organization's standard layout.
 */
import type { HandlerContext } from '@marie/core';
import { MARIE_STANDARD_LAYOUT, MARIE_STANDARD_LAYOUT_KEY } from '@marie/einvoice';
import { InvoicingError } from './errors.js';
import { DOCUMENT_LAYOUT_STORE, type FrozenLayout } from './layouts.js';
import { CONTACT_STORE, type DocumentRecord } from './repository.js';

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

export type LayoutSource = 'draft' | 'snapshot' | 'contact' | 'standard';

export interface ResolvedLayout {
  /** What the renderer is given and the issue freezes; null: no layout (a snapshot from before layouts), the page as it always was. */
  readonly frozen: FrozenLayout | null;
  /** Where the choice comes from: the draft's own `layoutRef`, the snapshot of a reopened document, the contact's default layout, the organization's standard. */
  readonly source: LayoutSource;
}

const builtIn = (profileLogoFileId: string | null | undefined): FrozenLayout => ({ key: MARIE_STANDARD_LAYOUT_KEY, data: MARIE_STANDARD_LAYOUT, logoFileId: profileLogoFileId ?? null });

/** The layout of a ref that is not a draft's own choice: null when it names a deleted or unknown layout (the caller falls back). */
async function frozenOfRef(context: HandlerContext, ref: string, profileLogoFileId: string | null | undefined): Promise<FrozenLayout | null> {
  if (ref === MARIE_STANDARD_LAYOUT_KEY) return builtIn(profileLogoFileId);
  const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(ref);
  return record === undefined ? null : { layoutId: record.id, versionNo: record.current.versionNo, data: record.current.layout, logoFileId: record.current.logoFileId };
}

/**
 * The layout a draft or reopened document is drawn with now (preview) and freezes at its issue. `profileLogoFileId`: the logo of the built-in layout.
 * Order (ADR-0050 section 6): the draft's own choice (a deleted layout gives the standard), the snapshot of a reopened document, the contact's default
 * layout while it exists and is not deleted, the organization's standard.
 */
export async function resolveDocumentLayout(
  context: HandlerContext,
  document: Pick<DocumentRecord, 'layoutRef' | 'status' | 'rendering'> & { readonly contactId?: string | null | undefined },
  profileLogoFileId: string | null | undefined,
): Promise<ResolvedLayout> {
  const ref = document.layoutRef;
  if (ref !== null && ref !== undefined) {
    const own = await frozenOfRef(context, ref, profileLogoFileId);
    return own !== null ? { frozen: own, source: 'draft' } : { frozen: await standardLayoutOf(context, profileLogoFileId), source: 'standard' };
  }
  if (document.status === 'reopened') return { frozen: document.rendering?.layout ?? null, source: 'snapshot' };
  if (document.contactId !== null && document.contactId !== undefined) {
    const contact = await context.tx.get(CONTACT_STORE).get(document.contactId);
    if (contact?.defaultLayoutRef !== null && contact?.defaultLayoutRef !== undefined) {
      const fromContact = await frozenOfRef(context, contact.defaultLayoutRef, profileLogoFileId);
      if (fromContact !== null) return { frozen: fromContact, source: 'contact' };
    }
  }
  return { frozen: await standardLayoutOf(context, profileLogoFileId), source: 'standard' };
}

/** The `effectiveLayout` of a document output: what a draft or reopened document would be drawn with, what an issued one was frozen with. */
export async function effectiveLayoutOf(
  context: HandlerContext,
  document: Pick<DocumentRecord, 'layoutRef' | 'status' | 'rendering' | 'contactId'>,
): Promise<{ ref: string | null; name: string; versionNo: number | null; source: LayoutSource }> {
  const open = document.status === 'draft' || document.status === 'reopened';
  const resolved = open ? await resolveDocumentLayout(context, document, null) : { frozen: document.rendering?.layout ?? null, source: 'snapshot' as const };
  const frozen = resolved.frozen;
  const source = resolved.source;
  if (frozen === null) return { ref: null, name: BUILT_IN_LAYOUT_NAME, versionNo: null, source };
  if ('key' in frozen) return { ref: MARIE_STANDARD_LAYOUT_KEY, name: BUILT_IN_LAYOUT_NAME, versionNo: null, source };
  const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(frozen.layoutId, { includeDeleted: true });
  return { ref: frozen.layoutId, name: record?.name ?? frozen.layoutId, versionNo: frozen.versionNo, source };
}
