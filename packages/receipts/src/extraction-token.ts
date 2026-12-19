/**
 * The token of the organization's account at an OpenAI-compatible provider (ADR-0063 section 5, point 4): the persistence port, an in-memory
 * adapter for unit tests and the sealer port. Like the YAXI key of the bank fetch it is people-only and sealed; no command output, error, log or audit
 * entry carries it. The records hold the sealed bytes for the job that calls the provider.
 */
import { storeKey } from '@marie/core';
import type { ActorRef } from './repository.js';

export interface ExtractionTokenRecord {
  readonly sealed: Uint8Array;
  readonly setAt: string;
  readonly setBy: ActorRef;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ExtractionTokenRepository {
  current(): Promise<ExtractionTokenRecord | undefined>;
  /** Stores the sealed token, replacing the one there is. */
  save(sealed: Uint8Array): Promise<ExtractionTokenRecord>;
  /** Deletes the token. Returns whether there was one. */
  remove(): Promise<boolean>;
}

export const EXTRACTION_TOKEN_STORE = storeKey<ExtractionTokenRepository>('extraction-token');

/** Seals the token for storage; the associated data names the organization. */
export interface ExtractionTokenSealer {
  seal(token: string, organizationId: string): Uint8Array;
  /** Throws for a value that does not open (another key, another organization). */
  open(sealed: Uint8Array, organizationId: string): string;
}

export class InMemoryExtractionTokenRepository implements ExtractionTokenRepository {
  #record: ExtractionTokenRecord | undefined;
  readonly #actor: ActorRef;
  readonly #now: () => Date;

  constructor(actor: ActorRef = { type: 'user', id: 'u1' }, now: () => Date = () => new Date()) {
    this.#actor = actor;
    this.#now = now;
  }

  async current(): Promise<ExtractionTokenRecord | undefined> {
    return this.#record;
  }

  async save(sealed: Uint8Array): Promise<ExtractionTokenRecord> {
    this.#record = { sealed, setAt: this.#now().toISOString(), setBy: this.#actor };
    return this.#record;
  }

  async remove(): Promise<boolean> {
    const had = this.#record !== undefined;
    this.#record = undefined;
    return had;
  }
}
