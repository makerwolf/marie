/**
 * The key of the organization's own YAXI account for the bank fetch (ADR-0032, section 1, amended 2026-12-05): the persistence port, an
 * in-memory adapter for unit tests, and what the commands of the fetch need to find the provider of one organization. The secret is sealed
 * (like the mail password) and never leaves the server: records carry it for the provider call, no command output does.
 */
import { storeKey, type HandlerContext } from '@marie/core';
import type { BankConnectionCommandOptions } from './commands-connection.js';
import type { BankConnection } from './connection.js';
import type { BankProvider } from './connection-repository.js';
import { BANK_ERSTE_CONNECT_STORE, openStoredErsteConnect } from './erste-connect-repository.js';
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

/** The options with the provider of one organization, and which one it is. */
export type ResolvedBankFetch = Omit<BankConnectionCommandOptions, 'provider'> & { readonly provider: BankProvider; readonly connection: BankConnection };

export const BANK_FETCH_OFF_MESSAGE =
  'The automatic fetch of bank transactions is not set up for this organization. A person enters the key of the YAXI account under settings (bank fetch); until then import statement files instead.';

const NOTHING_SET_UP_MESSAGE =
  'The automatic fetch of bank transactions is not set up for this organization. A person enters the key of a YAXI account or the credentials of Erste Connect under settings (bank fetch); until then import statement files instead.';

export const ERSTE_CONNECT_OFF_MESSAGE =
  'Erste Connect is not set up for this organization. A person enters its credentials under settings (bank fetch); until then import statement files instead.';

/** The providers the organization of this command has set up (entered a key or credentials for, in an installation that offers them). */
export async function bankFetchProviders(options: BankConnectionCommandOptions | undefined, context: HandlerContext): Promise<BankProvider[]> {
  if (options === undefined) return [];
  const providers: BankProvider[] = [];
  if ((await context.tx.tryGet?.(BANK_FETCH_KEY_STORE)?.current()) !== undefined) providers.push('yaxi');
  if (options.ersteConnect !== undefined && (await context.tx.tryGet?.(BANK_ERSTE_CONNECT_STORE)?.current()) !== undefined) providers.push('erste_connect');
  return providers;
}

/** Like `bankFetchProviders`, but none at all is `bank_fetch_off`. */
export async function requireBankFetchProviders(options: BankConnectionCommandOptions | undefined, context: HandlerContext): Promise<[BankProvider, ...BankProvider[]]> {
  const [first, ...rest] = await bankFetchProviders(options, context);
  if (first === undefined) throw new BankError('bank_fetch_off', options?.ersteConnect === undefined ? BANK_FETCH_OFF_MESSAGE : NOTHING_SET_UP_MESSAGE);
  return [first, ...rest];
}

/**
 * One provider of the organization of this command: no options (no fetch in this installation) or nothing entered for it is `bank_fetch_off`.
 * Resolved inside the handler, per organization; the secrets are opened here and handed to the factory only.
 */
export async function resolveBankFetch(options: BankConnectionCommandOptions | undefined, context: HandlerContext, provider: BankProvider): Promise<ResolvedBankFetch> {
  if (provider === 'erste_connect') return resolveErsteConnect(options, context);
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
  return { ...options, provider, connection: options.connectionFor({ keyId: key.keyId, secret, organizationId: context.organizationId }) };
}

async function resolveErsteConnect(options: BankConnectionCommandOptions | undefined, context: HandlerContext): Promise<ResolvedBankFetch> {
  const erste = options?.ersteConnect;
  const record = erste === undefined ? undefined : await context.tx.tryGet?.(BANK_ERSTE_CONNECT_STORE)?.current();
  if (options === undefined || erste === undefined || record === undefined) throw new BankError('bank_fetch_off', ERSTE_CONNECT_OFF_MESSAGE);
  const stored = openStoredErsteConnect(erste.sealer, record.secretSealed, context.organizationId);
  if (stored === undefined) {
    throw new BankError('bank_fetch_off', 'The stored credentials of Erste Connect cannot be opened any more (the secret key of the server changed). Enter them again under settings (bank fetch).');
  }
  return { ...options, provider: 'erste_connect', connection: erste.connectionFor(stored, context.organizationId) };
}
