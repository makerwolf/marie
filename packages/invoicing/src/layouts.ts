/**
 * Stored layouts of outgoing documents (ADR-0050, slice 1): what the commands need from persistence, and what a document freezes.
 * The database package implements `DocumentLayoutRepository` inside a transaction (migration 0078); `memory-layouts.ts` implements it for tests.
 *
 * The built-in layout "MARIE Standard" is no record: it is code (`MARIE_STANDARD_LAYOUT`), its logo is the organization profile's logo.
 */
import { storeKey } from '@marie/core';
import type { DocumentLayout } from '@marie/einvoice';
import type { ActorRef } from './repository.js';

/** One saved state of a layout. Written once, never changed. */
export interface LayoutVersionRecord {
  readonly versionNo: number;
  readonly layout: DocumentLayout;
  /** A stored PNG or JPEG; null: the layout has no logo (the letterhead then prints the name of the business). */
  readonly logoFileId: string | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** A layout of the organization with its newest version. */
export interface LayoutRecord {
  readonly id: string;
  readonly name: string;
  /** The organization's standard layout; at most one. When none is marked, the built-in layout is the standard. */
  readonly isStandard: boolean;
  /** Set on a layout that was deleted (it is kept, its versions too); only `includeDeleted` reads show it. */
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly current: LayoutVersionRecord;
}

export interface DocumentLayoutRepository {
  /** The layouts that are not deleted (and the deleted ones with `includeDeleted`), by name. */
  list(options?: { readonly includeDeleted?: boolean }): Promise<readonly LayoutRecord[]>;
  /** A layout that is not deleted; a deleted one only with `includeDeleted`. */
  get(id: string, options?: { readonly includeDeleted?: boolean }): Promise<LayoutRecord | undefined>;
  /** Every version, newest first. */
  versions(id: string): Promise<readonly LayoutVersionRecord[]>;
  /** The marked standard layout, or undefined when the built-in one is the standard. */
  standard(): Promise<LayoutRecord | undefined>;
  /** Makes a layout with its version 1. `layout_name_taken` when a layout that is not deleted has the name. */
  create(input: { readonly name: string; readonly layout: DocumentLayout; readonly logoFileId: string | null }): Promise<LayoutRecord>;
  /** Adds a version when the newest is `expectedVersion`; `layout_version_conflict` otherwise. */
  addVersion(id: string, input: { readonly layout: DocumentLayout; readonly logoFileId: string | null }, expectedVersion: number): Promise<LayoutRecord>;
  rename(id: string, name: string): Promise<LayoutRecord>;
  /** Marks a layout as the standard and unmarks the earlier one; null: no mark, the built-in layout is the standard. */
  setStandard(id: string | null): Promise<void>;
  /** Marks a layout deleted (`deleted: true`) or brings it back. The standard layout cannot be marked deleted. */
  setDeleted(id: string, deleted: boolean): Promise<LayoutRecord>;
  /** True if some version of some layout names the file as its logo (the logo can then be shown). */
  isLogo(fileId: string): Promise<boolean>;
}

export const DOCUMENT_LAYOUT_STORE = storeKey<DocumentLayoutRepository>('document-layout');

/**
 * The layout a document was rendered with, frozen in its `rendering` at the first issue (ADR-0050, section 7): which layout and version it was, the layout
 * itself and the logo of that day. A document issued before layouts has none and is drawn the way it always was.
 */
export type FrozenLayout = ({ readonly key: 'marie_standard' } | { readonly layoutId: string; readonly versionNo: number }) & {
  readonly data: DocumentLayout;
  readonly logoFileId: string | null;
};
