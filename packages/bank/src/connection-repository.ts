/**
 * The persistence port of the connection between a MARIE bank account and the bank, as far as the provider reaches it (ADR-0032,
 * sections 2 and 4). The connection data is sealed (like the mail password) and never leaves the server: the records carry it for
 * the later fetch, no command output does. The PostgreSQL adapter lives in `@marie/db`, an in-memory one below.
 */
import { storeKey } from '@marie/core';
import { BankError, type ActorRef } from './repository.js';

/** active: fetches run; needs_person: the consent ended or the bank asks again; ended: a person ended it (final). */
export type BankConnectionStatus = 'active' | 'needs_person' | 'ended';

export type BankProvider = 'yaxi' | 'erste_connect';

export interface BankConnectionRecord {
  readonly id: string;
  readonly bankAccountId: string;
  readonly provider: BankProvider;
  /** The provider's identifier of the bank; opaque. */
  readonly providerBankId: string;
  readonly bankName: string;
  /** The account as the bank wrote it (the provider gets it back unchanged). */
  readonly iban: string;
  readonly currency: string;
  /** Sealed connection data; null once the connection is ended. */
  readonly connectionSealed: Uint8Array | null;
  readonly status: BankConnectionStatus;
  /** The first booking day the fetch is the source for (ADR-0032, section 4). */
  readonly fetchedFrom: string;
  /** The day the consent of the bank ends (the day of connecting + 180 days). */
  readonly consentUntil: string;
  /** Set when the connection is ended: the last day the fetch is the source for. */
  readonly lastDay: string | null;
  /** What the last fetch did (ADR-0032, section 5): when, and a short code (`fetched`, `nothing_new` or the reason it failed). Null before the first. */
  readonly lastFetchAt: string | null;
  readonly lastFetchResult: string | null;
  /** The newest booking date ever fetched; the next fetch asks from a few days before it. Only moves forward. */
  readonly lastBookingDate: string | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
  readonly updatedAt: string;
  readonly endedAt: string | null;
  readonly endedBy: ActorRef | null;
}

/** What a fetch leaves on the connection. `connectionSealed` and `status` stay as they are when left out. */
export interface BankFetchRecord {
  readonly at: Date;
  readonly result: string;
  /** The newest connection data the provider returned, sealed. */
  readonly connectionSealed?: Uint8Array;
  readonly status?: 'active' | 'needs_person';
  /** Moves `lastBookingDate` forward; a date before the stored one changes nothing. */
  readonly lastBookingDate?: string;
}

export interface BankRenewal {
  readonly at: Date;
  readonly connectionSealed: Uint8Array;
  readonly consentUntil: string;
}

export interface NewBankConnection {
  readonly bankAccountId: string;
  readonly provider: BankProvider;
  readonly providerBankId: string;
  readonly bankName: string;
  readonly iban: string;
  readonly currency: string;
  readonly connectionSealed: Uint8Array;
  readonly fetchedFrom: string;
  readonly consentUntil: string;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankConnectionRepository {
  /** Every connection, newest first (ended ones included). */
  list(): Promise<readonly BankConnectionRecord[]>;
  /** The connection of the bank account that is not ended, if there is one. */
  findOpen(bankAccountId: string): Promise<BankConnectionRecord | undefined>;
  /** A new `active` connection. At most one per bank account is not ended: a second one is `bank_connection_exists`. */
  insert(input: NewBankConnection): Promise<BankConnectionRecord>;
  /** Records what a fetch did (and the newest connection data). The connection must not be ended. */
  recordFetch(id: string, fetch: BankFetchRecord): Promise<BankConnectionRecord>;
  /**
   * Replaces the connection data of the connection after the person confirmed again at the bank (ADR-0032, section 5): status `active`, the new end of
   * the consent, and the result `renewed` (so that the schedule asks at once). The first day and everything else stay. The connection must not be ended.
   */
  renew(id: string, renewal: BankRenewal): Promise<BankConnectionRecord>;
  /**
   * Replaces the connection data where it still is `expected` (a connection that shares the data of another one, whose fetch got newer data).
   * Data that changed meanwhile and an ended connection stay as they are.
   */
  replaceData(id: string, expected: Uint8Array, connectionSealed: Uint8Array): Promise<void>;
  /** Sets the newest fetched booking date (also back: the discard of the newest fetched statement). The connection must not be ended. */
  setLastBookingDate(id: string, date: string | null): Promise<BankConnectionRecord>;
  /** Ends the connection (final) with its last day and clears the connection data. */
  end(id: string, lastDay: string): Promise<BankConnectionRecord>;
}

export const BANK_CONNECTION_STORE = storeKey<BankConnectionRepository>('bank-connection');

/** Bank connections over a plain array for unit tests. Applies the rules of the database; no tenants, no transactions. */
export class InMemoryBankConnectionRepository implements BankConnectionRepository {
  readonly #records: BankConnectionRecord[] = [];
  /** Who did it; tests set it. The database takes it from the transaction. */
  actor: ActorRef = { type: 'user', id: 'in-memory-user' };
  /** The clock of the records; tests set it. */
  now: () => Date = () => new Date();

  async list(): Promise<readonly BankConnectionRecord[]> {
    return [...this.#records].reverse();
  }

  async findOpen(bankAccountId: string): Promise<BankConnectionRecord | undefined> {
    return this.#records.find((record) => record.bankAccountId === bankAccountId && record.status !== 'ended');
  }

  async insert(input: NewBankConnection): Promise<BankConnectionRecord> {
    if ((await this.findOpen(input.bankAccountId)) !== undefined) {
      throw new BankError('bank_connection_exists', 'This bank account has a connection already. End it first.');
    }
    const at = this.now().toISOString();
    const record: BankConnectionRecord = { ...input, id: crypto.randomUUID(), status: 'active', lastDay: null, lastFetchAt: null, lastFetchResult: null, lastBookingDate: null, createdAt: at, createdBy: this.actor, updatedAt: at, endedAt: null, endedBy: null };
    this.#records.push(record);
    return record;
  }

  async recordFetch(id: string, fetch: BankFetchRecord): Promise<BankConnectionRecord> {
    const index = this.#records.findIndex((record) => record.id === id);
    const found = this.#records[index];
    if (found === undefined || found.status === 'ended') throw new BankError('unknown_bank_connection', 'There is no open connection.');
    const later = fetch.lastBookingDate !== undefined && (found.lastBookingDate === null || fetch.lastBookingDate > found.lastBookingDate) ? fetch.lastBookingDate : found.lastBookingDate;
    const updated: BankConnectionRecord = {
      ...found,
      lastFetchAt: fetch.at.toISOString(),
      lastFetchResult: fetch.result,
      lastBookingDate: later,
      ...(fetch.connectionSealed !== undefined && { connectionSealed: fetch.connectionSealed }),
      ...(fetch.status !== undefined && { status: fetch.status }),
      updatedAt: this.now().toISOString(),
    };
    this.#records[index] = updated;
    return updated;
  }

  async renew(id: string, renewal: BankRenewal): Promise<BankConnectionRecord> {
    const index = this.#records.findIndex((record) => record.id === id);
    const found = this.#records[index];
    if (found === undefined || found.status === 'ended') throw new BankError('unknown_bank_connection', 'There is no open connection.');
    const updated: BankConnectionRecord = {
      ...found,
      connectionSealed: renewal.connectionSealed,
      status: 'active',
      consentUntil: renewal.consentUntil,
      lastFetchAt: renewal.at.toISOString(),
      lastFetchResult: 'renewed',
      updatedAt: this.now().toISOString(),
    };
    this.#records[index] = updated;
    return updated;
  }

  async replaceData(id: string, expected: Uint8Array, connectionSealed: Uint8Array): Promise<void> {
    const index = this.#records.findIndex((record) => record.id === id);
    const found = this.#records[index];
    if (found === undefined || found.connectionSealed === null || Buffer.compare(found.connectionSealed, expected) !== 0) return;
    this.#records[index] = { ...found, connectionSealed, updatedAt: this.now().toISOString() };
  }

  async setLastBookingDate(id: string, date: string | null): Promise<BankConnectionRecord> {
    const index = this.#records.findIndex((record) => record.id === id);
    const found = this.#records[index];
    if (found === undefined || found.status === 'ended') throw new BankError('unknown_bank_connection', 'There is no open connection.');
    const updated: BankConnectionRecord = { ...found, lastBookingDate: date, updatedAt: this.now().toISOString() };
    this.#records[index] = updated;
    return updated;
  }

  async end(id: string, lastDay: string): Promise<BankConnectionRecord> {
    const index = this.#records.findIndex((record) => record.id === id);
    const found = this.#records[index];
    if (found === undefined || found.status === 'ended') throw new BankError('unknown_bank_connection', 'There is no open connection to end.');
    const at = this.now().toISOString();
    const ended: BankConnectionRecord = { ...found, status: 'ended', lastDay, connectionSealed: null, updatedAt: at, endedAt: at, endedBy: this.actor };
    this.#records[index] = ended;
    return ended;
  }

  /** Tests: the stored records as the database would hold them, sealed data included. */
  all(): readonly BankConnectionRecord[] {
    return this.#records;
  }
}
