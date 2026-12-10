/**
 * What the filing commands need from persistence (docs/DATA_MODEL.md 9). A
 * filing is a stored, immutable snapshot of a computed return: its lines and
 * the journal lines behind every figure. Only its status moves, along
 * `prepared -> submitted | discarded` and `submitted -> superseded`; an external filing (a period filed in
 * another system) is born `submitted` and can only be withdrawn (`submitted -> discarded`).
 *
 * The database package implements the interface inside a transaction;
 * `memory.ts` implements it for fast tests.
 */
import { storeKey } from '@marie/core';
import type { Contribution } from './report-lines.js';

export type FilingStatus = 'prepared' | 'submitted' | 'superseded' | 'discarded';
export type FilingPeriodKind = 'month' | 'quarter';
/**
 * Where a filing comes from: `marie` computed it; `external` is a period the person says was filed in another system
 * (ADR-0022 section 4). An external filing is `submitted` (or, once withdrawn, `discarded`), has no lines and no figures.
 */
export type FilingOrigin = 'marie' | 'external';

/** Who did it: the type and id of the actor of the command. */
export interface FilingActor {
  readonly type: string;
  readonly id: string;
}

/** One journal line behind a figure, as `vat_return.compute` shows it. */
export type FilingContribution = Omit<Contribution, 'lineId'> & { readonly journalLineId: string };

export interface FilingLineData {
  readonly lineKey: string;
  readonly label?: string | undefined;
  /** Wording by locale; resolved from the country module when a filing is read, not stored. */
  readonly labels?: Readonly<Record<string, string>> | undefined;
  /** Minor units. */
  readonly amount: number;
  readonly origin: 'ledger' | 'derived';
  /** In entry order. A reversal shows as a negative contribution. */
  readonly contributions: readonly FilingContribution[];
}

export interface FilingSummaryItem {
  readonly key: string;
  readonly label: string;
  readonly amount: number;
  readonly estimate: boolean;
  readonly lineKey?: string | undefined;
  readonly note?: string | undefined;
  readonly noteKey?: string | undefined;
}

/** What the computation said besides the figures; errors never get this far, so these are warnings. */
export interface FilingDiagnostics {
  readonly problems: readonly {
    readonly source: 'ledger' | 'form';
    readonly severity: 'error' | 'warning';
    readonly rule: string;
    readonly message: string;
    readonly lineKeys: readonly string[];
    readonly entryId?: string | undefined;
    readonly journalLineId?: string | undefined;
  }[];
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  /** The values of the form's extra parameters the return was prepared with (absent on a filing stored before they existed). */
  readonly parameters?: Readonly<Record<string, string>> | undefined;
}

export interface Filing {
  readonly id: string;
  readonly formKey: string;
  readonly formVersion: string;
  readonly periodKind: FilingPeriodKind;
  /** Inclusive dates. */
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: FilingStatus;
  readonly origin: FilingOrigin;
  readonly preparedAt: string;
  readonly preparedBy: FilingActor;
  /** The date the return was submitted to the authority, as the user says. */
  readonly submittedOn: string | null;
  /** When MARIE was told. */
  readonly markedSubmittedAt: string | null;
  readonly markedSubmittedBy: FilingActor | null;
  readonly submissionReference: string | null;
  readonly supersededAt: string | null;
  readonly discardedAt: string | null;
  /** The superseded filing this one corrects. */
  readonly correctsFilingId: string | null;
  /** What the person wrote when recording a period as filed elsewhere; null for a filing of MARIE. */
  readonly note: string | null;
  /** Why the record of a period filed elsewhere was withdrawn; null otherwise. */
  readonly withdrawnReason: string | null;
  /** The extra parameters of the form the filing was prepared with (e.g. the number of the exemption provision); empty for none. */
  readonly parameters?: Readonly<Record<string, string>> | undefined;
}

export interface FilingDetail extends Filing {
  /** Every line of the snapshot, sorted by line key. */
  readonly lines: readonly FilingLineData[];
  readonly summary: readonly FilingSummaryItem[];
  readonly diagnostics: FilingDiagnostics;
}

export interface NewFiling {
  readonly formKey: string;
  readonly formVersion: string;
  readonly periodKind: FilingPeriodKind;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly lines: readonly FilingLineData[];
  readonly summary: readonly FilingSummaryItem[];
  readonly diagnostics: FilingDiagnostics;
  readonly correctsFilingId: string | null;
  readonly actor: FilingActor;
}

/** A period the person says was filed in another system: stored as `submitted`, without lines. */
export interface NewExternalFiling {
  readonly formKey: string;
  readonly formVersion: string;
  readonly periodKind: FilingPeriodKind;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly submittedOn: string;
  readonly reference?: string | undefined;
  readonly note?: string | undefined;
  readonly actor: FilingActor;
}

export interface FilingFilter {
  readonly status?: FilingStatus;
  readonly formKey?: string;
  /** Only filings whose period overlaps `[from, to]`. */
  readonly from?: string;
  readonly to?: string;
  readonly limit: number;
  /** Keyset cursor: only filings created after this one. */
  readonly afterId?: string;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface FilingRepository {
  /**
   * Serialises everything that decides what a period contains or whether it is
   * locked: posting and reversing entries, and every change of a filing's
   * status. The filing commands call it first; it is held until the unit of
   * work ends. (PostgreSQL: the row lock on the journal head that posting takes
   * as well.)
   */
  lockLedger(): Promise<void>;
  /** Stores the snapshot as a `prepared` filing. */
  create(input: NewFiling): Promise<FilingDetail>;
  /** Stores a period filed in another system as a `submitted` filing of origin `external`: no lines, no figures. It locks the period. */
  createExternal(input: NewExternalFiling): Promise<Filing>;
  /** `forUpdate` locks the filing row until the unit of work ends. */
  get(id: string, options?: { readonly forUpdate?: boolean }): Promise<FilingDetail | undefined>;
  /** Without lines, oldest first. */
  list(filter: FilingFilter): Promise<readonly Filing[]>;
  /** Filings of the form whose period overlaps `[from, to]` (inclusive), every status, oldest first. */
  overlapping(formKey: string, from: string, to: string): Promise<readonly Filing[]>;
  /** `prepared -> discarded`. */
  discard(id: string): Promise<Filing>;
  /** `prepared -> submitted`. */
  markSubmitted(id: string, input: { submittedOn: string; reference?: string | undefined; actor: FilingActor }): Promise<Filing>;
  /** `submitted -> superseded`: unlocks the period. Never for an external filing. */
  supersede(id: string): Promise<Filing>;
  /** `submitted -> discarded` for an external filing, with the reason: unlocks the period. */
  withdrawExternal(id: string, reason: string): Promise<Filing>;
}

export const FILING_STORE = storeKey<FilingRepository>('filing');
