/**
 * The credentials of an organization for Erste Connect (ADR-0077, section 2): the persistence port, an in-memory adapter for unit tests and the
 * opening of the sealed value. The credentials and the wallet are one sealed JSON value and never leave the server: no command output holds them.
 * The environment, the client id and the end of the certificate are kept in clear.
 */
import { storeKey } from '@marie/core';
import type { ErsteConnectCredentials, StoredErsteConnect } from './erste-connect.js';
import type { BankFetchKeySealer } from './fetch-key.js';
import type { ActorRef } from './repository.js';

export interface ErsteConnectRecord {
  readonly environment: ErsteConnectCredentials['environment'];
  readonly clientId: string;
  /** ISO date the client certificate ends. */
  readonly certificateUntil: string;
  /** Sealed JSON of `StoredErsteConnect`. */
  readonly secretSealed: Uint8Array;
  readonly setAt: string;
  readonly setBy: ActorRef;
}

export type NewErsteConnect = Pick<ErsteConnectRecord, 'environment' | 'clientId' | 'certificateUntil' | 'secretSealed'>;

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface ErsteConnectRepository {
  /** The credentials of the organization, if it entered any. */
  current(): Promise<ErsteConnectRecord | undefined>;
  /** Stores them, replacing the ones there are. */
  save(input: NewErsteConnect): Promise<ErsteConnectRecord>;
  /** Deletes them. Returns whether there were any. */
  remove(): Promise<boolean>;
}

export const BANK_ERSTE_CONNECT_STORE = storeKey<ErsteConnectRepository>('bank-erste-connect');

/** Seals the JSON of the credentials for storage; the associated data names the organization. */
export type ErsteConnectSealer = BankFetchKeySealer;

const STORED_FIELDS = ['environment', 'clientId', 'clientSecret', 'apiKey', 'certificate', 'privateKey', 'walletId', 'walletSecret'] as const satisfies ReadonlyArray<keyof StoredErsteConnect>;

/** Opens the sealed value; undefined for one that does not open (another key, another organization) or is not what was sealed. Never quotes it. */
export function openStoredErsteConnect(sealer: ErsteConnectSealer, sealed: Uint8Array, organizationId: string): StoredErsteConnect | undefined {
  try {
    const value: unknown = JSON.parse(sealer.open(sealed, organizationId));
    if (typeof value !== 'object' || value === null) return undefined;
    const fields = value as Record<string, unknown>;
    return STORED_FIELDS.every((field) => typeof fields[field] === 'string') ? (value as StoredErsteConnect) : undefined;
  } catch {
    return undefined;
  }
}

/** The credentials of one organization over a field, for unit tests. */
export class InMemoryErsteConnectRepository implements ErsteConnectRepository {
  #record: ErsteConnectRecord | undefined;
  readonly #actor: ActorRef;
  readonly #now: () => Date;

  constructor(actor: ActorRef = { type: 'user', id: 'u1' }, now: () => Date = () => new Date()) {
    this.#actor = actor;
    this.#now = now;
  }

  async current(): Promise<ErsteConnectRecord | undefined> {
    return this.#record;
  }

  async save(input: NewErsteConnect): Promise<ErsteConnectRecord> {
    this.#record = { ...input, setAt: this.#now().toISOString(), setBy: this.#actor };
    return this.#record;
  }

  async remove(): Promise<boolean> {
    const had = this.#record !== undefined;
    this.#record = undefined;
    return had;
  }
}
