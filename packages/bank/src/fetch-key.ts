/**
 * The key of the organization's own YAXI account for the bank fetch (ADR-0032, section 1, amended 2026-12-05): the persistence port, an
 * in-memory adapter for unit tests, and what the commands of the fetch need to find the provider of one organization. The secret is sealed
 * (like the mail password) and never leaves the server: records carry it for the provider call, no command output does.
 */
import { storeKey, type HandlerContext } from '@marie/core';
import type { BankConnectionCommandOptions } from './commands-connection.js';
import type { BankConnection } from './connection.js';
import { BankError, type ActorRef } from './repository.js';

export interface BankFetchKeyRecord {
  readonly provider: 'yaxi';
  readonly keyId: string;
  /** Sealed secret (base64 text before sealing). */
  readonly secretSealed: Uint8Array;
  readonly setAt: string;
  readonly setBy: ActorRef;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankFetchKeyRepository {
  /** The key of the organization, if it entered one. */
  current(): Promise<BankFetchKeyRecord | undefined>;
  /** Stores the key, replacing the one there is. */
  save(keyId: string, secretSealed: Uint8Array): Promise<BankFetchKeyRecord>;
  /** Deletes the key. Returns whether there was one. */
  remove(): Promise<boolean>;
}

export const BANK_FETCH_KEY_STORE = storeKey<BankFetchKeyRepository>('bank-fetch-key');

/** Seals the secret of the key for storage; the associated data names the organization. */
export interface BankFetchKeySealer {
  seal(secret: string, organizationId: string): Uint8Array;
  /** Throws for a value that does not open (another key, another organization). */
  open(sealed: Uint8Array, organizationId: string): string;
}

/** A key as the provider factory gets it. Never log it. */
export interface BankFetchKey {
  readonly keyId: string;
  /** Base64 text, as the YAXI portal shows it. */
  readonly secret: string;
  /** The organization the key belongs to; the server keeps at most one adapter per organization. */
  readonly organizationId?: string;
}

/** The key of one organization over a field, for unit tests. */
export class InMemoryBankFetchKeyRepository implements BankFetchKeyRepository {
  #record: BankFetchKeyRecord | undefined;
  readonly #actor: ActorRef;
  readonly #now: () => Date;

  constructor(actor: ActorRef = { type: 'user', id: 'u1' }, now: () => Date = () => new Date()) {
    this.#actor = actor;
    this.#now = now;
  }

  async current(): Promise<BankFetchKeyRecord | undefined> {
    return this.#record;
  }

  async save(keyId: string, secretSealed: Uint8Array): Promise<BankFetchKeyRecord> {
    this.#record = { provider: 'yaxi', keyId, secretSealed, setAt: this.#now().toISOString(), setBy: this.#actor };
    return this.#record;
  }

  async remove(): Promise<boolean> {
    const had = this.#record !== undefined;
    this.#record = undefined;
    return had;
  }
}

/** The options with the provider of this organization's key. */
export type ResolvedBankFetch = BankConnectionCommandOptions & { readonly connection: BankConnection };

export const BANK_FETCH_OFF_MESSAGE =
  'The automatic fetch of bank transactions is not set up for this organization. A person enters the key of the YAXI account under settings (bank fetch); until then import statement files instead.';

/**
 * The provider of the organization of this command: no options (no fetch in this installation) or no key of the organization is `bank_fetch_off`.
 * Resolved inside the handler, per organization; the secret is opened here and handed to the factory only.
 */
export async function resolveBankFetch(options: BankConnectionCommandOptions | undefined, context: HandlerContext): Promise<ResolvedBankFetch> {
  if (options === undefined) throw new BankError('bank_fetch_off', BANK_FETCH_OFF_MESSAGE);
  const key = await context.tx.tryGet?.(BANK_FETCH_KEY_STORE)?.current();
  if (key === undefined) throw new BankError('bank_fetch_off', BANK_FETCH_OFF_MESSAGE);
  let secret: string;
  try {
    secret = options.keySealer.open(key.secretSealed, context.organizationId);
  } catch {
    // The key was sealed with another MARIE_SECRET_KEY: the person enters it again. Nothing of it is named.
    throw new BankError('bank_fetch_off', 'The stored key of the YAXI account cannot be opened any more (the secret key of the server changed). Enter the key again under settings (bank fetch).');
  }
  return { ...options, connection: options.connectionFor({ keyId: key.keyId, secret, organizationId: context.organizationId }) };
}
