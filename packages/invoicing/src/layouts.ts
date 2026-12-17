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
  /** A stored PNG or JPEG drawn over the whole first page as the layout's letter paper (ADR-0050 slice 6); it replaces logo, contact block and footer. */
  readonly letterPaperFileId: string | null;
  /** The own image of the pages after the first, used when the layout's `letterPaper.followingPages` is `own`. */
  readonly letterPaperFollowingFileId: string | null;
  /** The image files of the layout's image extras (ADR-0050 slice 6), by the extra's id; `{}`: none. */
  readonly extraImageFileIds: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** The files a layout version names; a missing letter paper id is none (versions written before slice 6, frozen layouts of earlier issues). */
export interface LayoutFiles {
  readonly logoFileId: string | null;
  readonly letterPaperFileId?: string | null | undefined;
  readonly letterPaperFollowingFileId?: string | null | undefined;
  /** The image files of the layout's image extras by the extra's id; absent: none. */
  readonly extraImageFileIds?: Readonly<Record<string, string>> | undefined;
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
  create(input: { readonly name: string; readonly layout: DocumentLayout } & LayoutFiles): Promise<LayoutRecord>;
  /** Adds a version when the newest is `expectedVersion`; `layout_version_conflict` otherwise. */
  addVersion(id: string, input: { readonly layout: DocumentLayout } & LayoutFiles, expectedVersion: number): Promise<LayoutRecord>;
  rename(id: string, name: string): Promise<LayoutRecord>;
  /** Marks a layout as the standard and unmarks the earlier one; null: no mark, the built-in layout is the standard. */
  setStandard(id: string | null): Promise<void>;
  /** Marks a layout deleted (`deleted: true`) or brings it back. The standard layout cannot be marked deleted. */
  setDeleted(id: string, deleted: boolean): Promise<LayoutRecord>;
  /** True if some version of some layout names the file as its logo or letter paper (the image can then be shown). */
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
  /** The letter paper of that day (ADR-0050 slice 6); absent on layouts frozen before: none. */
  readonly letterPaperFileId?: string | null | undefined;
  readonly letterPaperFollowingFileId?: string | null | undefined;
  /** The image files of the layout's image extras of that day (ADR-0050 slice 6), by the extra's id; absent: none. */
  readonly extraImageFileIds?: Readonly<Record<string, string>> | undefined;
  /**
   * The files of the own fonts the layout names (ADR-0050 slice 6), by `own:<id>`, as they were at the issue: the layout version does not copy font files, the
   * document does name them, so it is drawn again with the same files after the font record was deleted. Absent: no own font.
   */
  readonly fonts?: Readonly<Record<string, FrozenFontFiles>> | undefined;
};

/** The stored files of one own font by style (file ids); the missing styles are left out. */
export interface FrozenFontFiles {
  readonly regular: string;
  readonly bold?: string | undefined;
  readonly italic?: string | undefined;
  readonly boldItalic?: string | undefined;
}

/** What a stored version freezes into a document: its layout data and the files it names. */
export const frozenOf = (id: string, version: LayoutVersionRecord): FrozenLayout => ({
  layoutId: id,
  versionNo: version.versionNo,
  data: version.layout,
  logoFileId: version.logoFileId,
  ...(version.letterPaperFileId !== null && { letterPaperFileId: version.letterPaperFileId }),
  ...(version.letterPaperFollowingFileId !== null && { letterPaperFollowingFileId: version.letterPaperFollowingFileId }),
  ...(Object.keys(version.extraImageFileIds).length > 0 && { extraImageFileIds: version.extraImageFileIds }),
});

/** An own font of the organization (ADR-0050 slice 6): files of one family by style, and what was measured when they were uploaded. Never changed; another file is another font. */
export interface FontRecord {
  readonly id: string;
  readonly name: string;
  readonly files: FrozenFontFiles;
  /** `latin`, `latin-ext`, `greek`, `cyrillic`: what every file of the font covers. */
  readonly scripts: readonly string[];
  readonly tabularFigures: boolean;
  /** The OS/2 `fsType` value of the regular file at upload. */
  readonly fsType: number;
  /** Who said that they may embed the font in the documents they send, and when. */
  readonly licenceConfirmedBy: ActorRef;
  readonly licenceConfirmedAt: string;
  /** Set when the record was deleted (it is kept, the files too). */
  readonly deletedAt: string | null;
  readonly createdAt: string;
}

export interface FontRepository {
  /** The fonts that are not deleted, by name (and the deleted ones with `includeDeleted`). */
  list(options?: { readonly includeDeleted?: boolean }): Promise<readonly FontRecord[]>;
  get(id: string, options?: { readonly includeDeleted?: boolean }): Promise<FontRecord | undefined>;
  /** Writes the record. `font_name_taken` when a font that is not deleted has the name. The licence confirmation is written with it (actor and time of the transaction). */
  create(input: Pick<FontRecord, 'name' | 'files' | 'scripts' | 'tabularFigures' | 'fsType'>): Promise<FontRecord>;
  /** Marks the font deleted (once; a second call changes nothing). */
  setDeleted(id: string): Promise<FontRecord>;
}

export const FONT_STORE = storeKey<FontRepository>('layout-font');
