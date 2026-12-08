/**
 * The import draft (ADR-0024, sections 1 and 5): what a person has chosen for an import before the run (which export, cut-over, closed
 * years, the mappings) and the decisions about documents that fall out. A working copy, one per organization and source system;
 * source-neutral: the shape of the mappings belongs to the import module, which checks them. No commands here (step 2a: storage only).
 */
import { storeKey } from '@marie/core';

export type ImportForeignCurrencyChoice = 'as_booked' | 'marie';

export interface ImportDraft {
  readonly id: string;
  readonly sourceSystem: string;
  /** A directory name below the import folder, never a path. */
  readonly exportName: string | null;
  readonly manifestSha256: string | null;
  readonly cutoverDate: string | null;
  readonly closedThroughYear: number | null;
  /** True with no year means "no year is closed"; false means nobody has chosen yet. */
  readonly closedThroughChosen: boolean;
  readonly assumeBaseCurrency: boolean;
  /** The answer for foreign-currency vouchers of open years (ADR-0041, section 3); null: not answered. */
  readonly foreignCurrencyOpenYears: ImportForeignCurrencyChoice | null;
  readonly bankMapping: unknown | null;
  readonly accountMapping: unknown | null;
  readonly invoiceMapping: unknown | null;
  /** Counts every change of the draft and of its decisions. */
  readonly version: number;
  readonly updatedAt: string;
}

/** The fields a caller may write; a missing field stays, `null` clears it (the flags cannot be null). */
export interface ImportDraftPatch {
  readonly exportName?: string | null | undefined;
  readonly manifestSha256?: string | null | undefined;
  readonly cutoverDate?: string | null | undefined;
  readonly closedThroughYear?: number | null | undefined;
  readonly closedThroughChosen?: boolean | undefined;
  readonly assumeBaseCurrency?: boolean | undefined;
  readonly foreignCurrencyOpenYears?: ImportForeignCurrencyChoice | null | undefined;
  readonly bankMapping?: unknown | null | undefined;
  readonly accountMapping?: unknown | null | undefined;
  readonly invoiceMapping?: unknown | null | undefined;
}

export type ImportDecisionKind = 'voucher' | 'invoice';
export type ImportDecisionChoice = 'leave_out' | 'as_receipt_for_review';

export interface ImportDecisionKey {
  readonly sourceKind: ImportDecisionKind;
  readonly sourceId: string;
}

export interface NewImportDecision extends ImportDecisionKey {
  readonly reason: string;
  readonly choice: ImportDecisionChoice;
}

export interface StoredImportDecision extends NewImportDecision {
  readonly decidedBy: { readonly type: string; readonly id: string };
  readonly decidedAt: string;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ImportDraftRepository {
  find(sourceSystem: string): Promise<ImportDraft | undefined>;
  /** Creates the draft if there is none. Only the given fields change (null clears a field). Version + 1. */
  save(sourceSystem: string, patch: ImportDraftPatch): Promise<ImportDraft>;
  /** Ordered by source kind, then source id. */
  listDecisions(draftId: string): Promise<readonly StoredImportDecision[]>;
  /** Insert or replace by (kind, id). Bumps the draft version. */
  putDecisions(draftId: string, decisions: readonly NewImportDecision[]): Promise<void>;
  /** Bumps the draft version. */
  removeDecisions(draftId: string, keys: readonly ImportDecisionKey[]): Promise<void>;
}

export const IMPORT_DRAFT_STORE = storeKey<ImportDraftRepository>('import_draft');
