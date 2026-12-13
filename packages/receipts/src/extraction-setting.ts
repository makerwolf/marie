/**
 * How an organization reads documents with a model (ADR-0056): the persistence port with an in-memory adapter for unit tests, the state a
 * command shows, and the port to the probe and the job (`ExtractionPort`, in `commands-shared.ts`). No row means "not decided". This package knows no
 * HTTP: the server builds the probe and the job.
 */
import { storeKey } from '@marie/core';
import type { ActorRef } from './repository.js';

export const EXTRACTION_SETTING_STATES = ['off', 'ollama'] as const;
export type ExtractionSettingState = (typeof EXTRACTION_SETTING_STATES)[number];

export interface ExtractionSettingRecord {
  readonly state: ExtractionSettingState;
  /** The address of Ollama; null for `off`. */
  readonly url: string | null;
  /** The tag of the vision model; null for `off`. */
  readonly model: string | null;
  /** The person's statement that an address which is not this machine belongs to a machine and a network they trust. */
  readonly trustedNetwork: boolean;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

export interface ExtractionSettingInput {
  readonly state: ExtractionSettingState;
  readonly url: string | null;
  readonly model: string | null;
  readonly trustedNetwork: boolean;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ExtractionSettingRepository {
  /** The stored setting; undefined while the organization has not decided. */
  current(): Promise<ExtractionSettingRecord | undefined>;
  /** Stores the setting, replacing the one there is. */
  save(input: ExtractionSettingInput): Promise<ExtractionSettingRecord>;
}

export const EXTRACTION_SETTING_STORE = storeKey<ExtractionSettingRepository>('extraction-setting');

/** The setting of one organization over a field, for unit tests. */
export class InMemoryExtractionSettingRepository implements ExtractionSettingRepository {
  #record: ExtractionSettingRecord | undefined;
  readonly #actor: ActorRef;
  readonly #now: () => Date;

  constructor(actor: ActorRef = { type: 'user', id: 'u1' }, now: () => Date = () => new Date()) {
    this.#actor = actor;
    this.#now = now;
  }

  async current(): Promise<ExtractionSettingRecord | undefined> {
    return this.#record;
  }

  async save(input: ExtractionSettingInput): Promise<ExtractionSettingRecord> {
    this.#record = { ...input, updatedAt: this.#now().toISOString(), updatedBy: this.#actor };
    return this.#record;
  }
}

/** What the commands show: the three states of ADR-0056 section 1. */
export type ExtractionSettingView = 'undecided' | ExtractionSettingState;

export const viewOf = (record: ExtractionSettingRecord | undefined): ExtractionSettingView => record?.state ?? 'undecided';

/** Why a probe of an address failed. `busy`: too many calls to other servers run at the moment (try again). */
export const PROBE_FAILURES = ['address_not_allowed', 'unreachable', 'timeout', 'provider_error', 'no_vision_model', 'busy'] as const;
export type ProbeFailure = (typeof PROBE_FAILURES)[number];

export type ProbeResult =
  | { readonly status: 'ok'; readonly onThisMachine: boolean; readonly models: readonly { readonly name: string }[] }
  | { readonly status: 'failed'; readonly reason: ProbeFailure; readonly onThisMachine: boolean };

/** `qwen3-vl` means `qwen3-vl:latest` (as Ollama names it). */
export function withDefaultTag(model: string): string {
  const lastSegment = model.slice(model.lastIndexOf('/') + 1);
  return lastSegment.includes(':') ? model : `${model}:latest`;
}
