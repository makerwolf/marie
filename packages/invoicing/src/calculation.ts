/**
 * What the calculator stores (ADR-0079): the persistence port over the tables of migration 0130. A calculation is a working paper before there is an estimate.
 * The commands and the job are in @marie/server, which knows the model setting, the items and the check of an answer.
 */
import { DomainError, storeKey } from '@marie/core';
import type { Unit } from './repository.js';

/** The kinds of data a model may see beside the text, one checkbox each (ADR-0079 section 6). Without the tick nothing of the kind leaves the server. */
export const CALCULATION_KINDS = ['item_names', 'item_descriptions', 'item_prices', 'rules', 'percentages'] as const;
export type CalculationKind = (typeof CALCULATION_KINDS)[number];

/** What a person confirmed before the text of projects may go to one public host. A consent for receipts does not count here. */
export interface CalculationConsent {
  readonly providerName: string;
  readonly host: string;
  readonly country: string;
  readonly storageStatement: string;
  readonly agreementConcluded: true;
  /** The kinds the consent names; a further one needs a new consent. */
  readonly send: readonly CalculationKind[];
}

export interface CalculationSettingRecord {
  readonly state: 'off' | 'on';
  readonly provider: 'ollama' | 'openai_compatible' | null;
  readonly url: string | null;
  readonly trustedNetwork: boolean;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly send: readonly CalculationKind[];
  /** The host `send` was chosen for; another host starts from the beginning. */
  readonly sendHost: string | null;
  readonly consent: (CalculationConsent & { readonly givenAt: string; readonly givenBy: string }) | null;
  /** On what is bought, in hundredths of a percent. */
  readonly surchargeBp: number;
  /** On working time, in hundredths of a percent. */
  readonly reserveBp: number;
  readonly rules: readonly string[];
}

export type CalculationSettingFields = Omit<CalculationSettingRecord, 'consent'>;

export interface CalculationLine {
  readonly id: string;
  readonly name: string;
  readonly itemId: string | null;
  /** The item the code found by the words when the model was not shown the items; the person decides. */
  readonly proposedItemId: string | null;
  readonly unit: Unit | null;
  readonly unitName: string | null;
  /** How the quantity comes about, as checked against the text; null for a number the person typed and for a quantity nobody knows. */
  readonly derivation: Readonly<Record<string, unknown>> | null;
  /** Without the reserve; null while it is open. */
  readonly quantityMilli: number | null;
  /** Net, in cents per unit, surcharge included; null while it is missing. */
  readonly unitPrice: number | null;
  readonly priceFrom: 'item' | 'told' | 'bought' | 'person' | null;
  /** What the person pays per unit, in cents. Never reaches the estimate. */
  readonly purchasePrice: number | null;
  /** Whether the reserve on working time is added to this line. */
  readonly reserve: boolean;
  readonly problems: readonly string[];
  /** The person made or changed it: the next round leaves it alone. */
  readonly changed: boolean;
}

export interface CalculationQuestion {
  readonly id: string;
  readonly question: string;
  readonly assumed: string | null;
  readonly answer: string | null;
}

export interface RemovedLine {
  readonly name: string;
  readonly itemId: string | null;
}

export interface CalculationFields {
  readonly title: string | null;
  readonly text: string;
  readonly lines: readonly CalculationLine[];
  readonly removed: readonly RemovedLine[];
  /** Names of lines of the last answer that were not taken over: the person's own line stands, or they took it out. */
  readonly leftOut: readonly string[];
  readonly questions: readonly CalculationQuestion[];
  readonly toldTotal: number | null;
  readonly surchargeBp: number;
  readonly reserveBp: number;
  readonly estimateId: string | null;
}

export interface CalculationRecord extends CalculationFields {
  readonly id: string;
  /** Starts at 1; every change adds one, also that of a model's answer. */
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CalculationRun {
  readonly id: string;
  readonly calculationId: string | null;
  readonly state: 'waiting' | 'working' | 'done' | 'failed';
  readonly requestedBy: string;
  readonly starts: number;
  readonly failure: string | null;
  readonly provider: string | null;
  readonly host: string | null;
  readonly model: string | null;
  readonly promptVersion: string | null;
  readonly sent: readonly CalculationKind[];
  readonly itemsSent: number;
  readonly itemsTotal: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly durationMs: number | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

export interface CalculationRunStart {
  readonly provider: string;
  readonly host: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly sent: readonly CalculationKind[];
  readonly itemsSent: number;
  readonly itemsTotal: number;
}

export interface CalculationRunEnd {
  /** Null: done. */
  readonly failure: string | null;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly durationMs: number | null;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface CalculationRepository {
  setting(): Promise<CalculationSettingRecord | undefined>;
  /** Leaves the consent as it is. */
  saveSetting(fields: CalculationSettingFields): Promise<CalculationSettingRecord>;
  /** Null takes the consent away. */
  saveConsent(consent: CalculationConsent | null): Promise<CalculationSettingRecord>;

  create(fields: Pick<CalculationFields, 'title' | 'text' | 'surchargeBp' | 'reserveBp'>): Promise<CalculationRecord>;
  /** `lock`: until the end of the transaction. */
  get(id: string, lock?: boolean): Promise<CalculationRecord | undefined>;
  /** Newest first. `search` finds a part of the title or the text, case ignored. */
  list(filter: { readonly search?: string | undefined; readonly limit: number; readonly afterId?: string | undefined }): Promise<readonly CalculationRecord[]>;
  /** Replaces the fields given when the version is still `expectedVersion`; `calculation_changed` otherwise. */
  save(id: string, expectedVersion: number, fields: Partial<CalculationFields>): Promise<CalculationRecord>;
  delete(id: string): Promise<void>;

  addRun(calculationId: string, requestedBy: string): Promise<CalculationRun>;
  getRun(id: string, lock?: boolean): Promise<CalculationRun | undefined>;
  /** The latest run of each of these calculations. */
  latestRuns(calculationIds: readonly string[]): Promise<ReadonlyMap<string, CalculationRun>>;
  beginRun(id: string, start: CalculationRunStart): Promise<void>;
  endRun(id: string, end: CalculationRunEnd): Promise<void>;
  usageSince(from: Date): Promise<{ readonly runs: number; readonly tokensIn: number; readonly tokensOut: number }>;
}

export const CALCULATION_STORE = storeKey<CalculationRepository>('calculation');

export const calculationChanged = (): DomainError => new DomainError('calculation_changed', 'The calculation was changed meanwhile. Read it again (calculation.get) and change the newer one.');
