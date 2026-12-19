/**
 * How an organization reads documents with a model (ADR-0056): the persistence port with an in-memory adapter for unit tests, the state a
 * command shows, and the port to the probe and the job (`ExtractionPort`, in `commands-shared.ts`). No row means "not decided". This package knows no
 * HTTP: the server builds the probe and the job.
 */
import { storeKey } from '@marie/core';
import type { ActorRef } from './repository.js';

export const EXTRACTION_SETTING_STATES = ['off', 'ollama', 'openai_compatible'] as const;
export type ExtractionSettingState = (typeof EXTRACTION_SETTING_STATES)[number];

export interface ExtractionSettingRecord {
  readonly state: ExtractionSettingState;
  /** The address of Ollama; null for `off`. */
  readonly url: string | null;
  /** The tag of the vision model; null for `off`. */
  readonly model: string | null;
  /** The person's statement that an address which is not this machine belongs to a machine and a network they trust. */
  readonly trustedNetwork: boolean;
  /** For `openai_compatible`: the `reasoning_effort` to send; null: none. */
  readonly reasoningEffort: string | null;
  /** The consent to send documents to a public host (ADR-0063 point 3); null: none given. Independent of the state: it stays while the setting points elsewhere. */
  readonly externalConsent: ExternalConsentRecord | null;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

/** What a person confirmed before documents may go to a public host (ADR-0063 point 3). Bound to one host. */
export interface ExternalConsent {
  readonly providerName: string;
  /** Lower case, no scheme, no port: the host of the stored URL must equal it. */
  readonly host: string;
  /** The countries of processing, as text (`DE, FI`). */
  readonly country: string;
  readonly storageStatement: string;
  /** The person says the data processing agreement exists; MARIE cannot check it. Always true when stored. */
  readonly agreementConcluded: true;
}

export interface ExternalConsentRecord extends ExternalConsent {
  readonly givenAt: string;
  /** The id of the person. */
  readonly givenBy: string;
}

export interface ExtractionSettingInput {
  readonly state: ExtractionSettingState;
  readonly url: string | null;
  readonly model: string | null;
  readonly trustedNetwork: boolean;
  readonly reasoningEffort?: string | null;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ExtractionSettingRepository {
  /** The stored setting; undefined while the organization has not decided. */
  current(): Promise<ExtractionSettingRecord | undefined>;
  /** Stores the setting, replacing the one there is. */
  save(input: ExtractionSettingInput): Promise<ExtractionSettingRecord>;
  /** Stores the consent, replacing the one there is (a consent is for one host). Without a setting a row with the state `off` is made to hold it. */
  giveConsent(consent: ExternalConsent): Promise<ExtractionSettingRecord>;
  /** Removes the consent; when the setting points at its host the state becomes `off` in the same step. Returns the record after, or undefined when nothing was stored. */
  withdrawConsent(): Promise<ExtractionSettingRecord | undefined>;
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
    this.#record = { ...input, reasoningEffort: input.reasoningEffort ?? null, externalConsent: this.#record?.externalConsent ?? null, updatedAt: this.#now().toISOString(), updatedBy: this.#actor };
    return this.#record;
  }

  async giveConsent(consent: ExternalConsent): Promise<ExtractionSettingRecord> {
    const now = this.#now().toISOString();
    const externalConsent = { ...consent, givenAt: now, givenBy: this.#actor.id };
    this.#record =
      this.#record === undefined
        ? { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null, externalConsent, updatedAt: now, updatedBy: this.#actor }
        : { ...this.#record, externalConsent, updatedAt: now, updatedBy: this.#actor };
    return this.#record;
  }

  async withdrawConsent(): Promise<ExtractionSettingRecord | undefined> {
    const record = this.#record;
    if (record === undefined) return undefined;
    const consent = record.externalConsent;
    const pointsThere = consent !== null && record.state === 'openai_compatible' && record.url !== null && hostOf(record.url) === consent.host;
    const updatedAt = this.#now().toISOString();
    this.#record = pointsThere
      ? { ...record, state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null, externalConsent: null, updatedAt, updatedBy: this.#actor }
      : { ...record, externalConsent: null, updatedAt, updatedBy: this.#actor };
    return this.#record;
  }
}

/** The host of a stored address, lower case; null for text that is no URL. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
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

/** The codes of the check of an OpenAI-compatible provider (ADR-0063): the step that failed says why. */
export const PROVIDER_CHECK_FAILURES = [
  'no_token',
  'provider_auth',
  'unreachable',
  'timeout',
  'provider_error',
  'model_unavailable',
  'model_no_vision',
  'schema_ignored',
  'provider_budget',
  'rate_limited',
  'request_too_large',
  'address_not_allowed',
  'busy',
] as const;
export type ProviderCheckFailure = (typeof PROVIDER_CHECK_FAILURES)[number];
export type ProviderCheckStepResult = 'ok' | 'skipped' | ProviderCheckFailure;

/** Token counts as a provider reported them; null: not reported. */
export interface UsageCounts {
  readonly prompt: number | null;
  readonly cached: number | null;
  readonly completion: number | null;
  readonly reasoning: number | null;
}

/** What the job asks of the check: the stored setting and the opened token (memory only, never returned). */
export interface ProviderCheckRequest {
  readonly organizationId: string;
  readonly url: string;
  readonly model: string;
  readonly reasoningEffort: string | null;
  readonly trustedNetwork: boolean;
  readonly token: string | undefined;
  /** Ids spelled as MARIE knows them, for collapsing two ids of one model. */
  readonly preferredIds: readonly string[];
}

export interface ProviderCheckResult {
  readonly status: 'ok' | 'failed';
  readonly reason: ProviderCheckFailure | null;
  readonly steps: { readonly models: ProviderCheckStepResult; readonly model: ProviderCheckStepResult; readonly reading: ProviderCheckStepResult };
  readonly models: readonly string[];
  readonly modelListed: boolean | null;
  readonly usage: UsageCounts | null;
  /** The network class of the address: `loopback` means documents do not leave this machine. */
  readonly network: 'loopback' | 'private' | 'public';
}
