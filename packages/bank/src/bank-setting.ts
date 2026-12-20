/**
 * The settings of the bank page of one organization (ADR-0020, amendment of 2026-12-20): whether the clear proposals are booked by themselves.
 * The persistence port and an in-memory adapter for unit tests. No row: off.
 */
import { storeKey } from '@marie/core';
import type { ActorRef } from './repository.js';

export interface BankSettingRecord {
  readonly autoBookClear: boolean;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankSettingRepository {
  /** The setting of the organization, if it ever made one. */
  current(): Promise<BankSettingRecord | undefined>;
  save(autoBookClear: boolean): Promise<BankSettingRecord>;
}

export const BANK_SETTING_STORE = storeKey<BankSettingRepository>('bank-setting');

export class InMemoryBankSettingRepository implements BankSettingRepository {
  #record: BankSettingRecord | undefined;
  readonly #actor: ActorRef;
  readonly #now: () => Date;

  constructor(actor: ActorRef = { type: 'user', id: 'u1' }, now: () => Date = () => new Date()) {
    this.#actor = actor;
    this.#now = now;
  }

  async current(): Promise<BankSettingRecord | undefined> {
    return this.#record;
  }

  async save(autoBookClear: boolean): Promise<BankSettingRecord> {
    this.#record = { autoBookClear, updatedAt: this.#now().toISOString(), updatedBy: this.#actor };
    return this.#record;
  }
}
