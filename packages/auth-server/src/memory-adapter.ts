/**
 * In-memory storage for oidc-provider, behind the library's adapter interface
 * (docs: "adapter" configuration option, and the interface description in
 * example/my_adapter.js of oidc-provider 9.15.1).
 *
 * SPIKE ONLY: everything is lost on restart, nothing is shared between
 * processes, and expired records are only dropped lazily. A PostgreSQL adapter
 * implements the same `Adapter` interface; it must make `consume` and the
 * ReplayDetection `upsert` atomic (a conditional UPDATE / INSERT ... ON
 * CONFLICT), which this single-threaded version gets for free.
 */
import type { Adapter, AdapterFactory, AdapterPayload } from 'oidc-provider';

interface Record_ {
  payload: AdapterPayload;
  /** Epoch milliseconds, or undefined for records that never expire. */
  expiresAt: number | undefined;
  consumed?: number;
}

/** Models whose records carry a `grantId` and are removed together by `revokeByGrantId`. */
const GRANTABLE = new Set([
  'AccessToken',
  'AuthorizationCode',
  'RefreshToken',
  'DeviceCode',
  'BackchannelAuthenticationRequest',
  'PreAuthorizedCode',
]);

const SWEEP_EVERY_WRITES = 200;

export class InMemoryStore {
  readonly records = new Map<string, Record_>();
  /** Session `uid` -> record key. */
  readonly byUid = new Map<string, string>();
  readonly byUserCode = new Map<string, string>();
  /** grantId -> record keys. */
  readonly byGrant = new Map<string, Set<string>>();
  #writes = 0;

  constructor(readonly now: () => number = Date.now) {}

  /** Number of live records, for tests. */
  size(): number {
    this.sweep();
    return this.records.size;
  }

  sweep(): void {
    const now = this.now();
    for (const [key, record] of this.records) {
      if (record.expiresAt !== undefined && record.expiresAt <= now) this.#remove(key, record);
    }
  }

  tick(): void {
    this.#writes += 1;
    if (this.#writes % SWEEP_EVERY_WRITES === 0) this.sweep();
  }

  #remove(key: string, record: Record_): void {
    this.records.delete(key);
    const { uid, userCode, grantId } = record.payload as { uid?: string; userCode?: string; grantId?: string };
    if (uid !== undefined && this.byUid.get(uid) === key) this.byUid.delete(uid);
    if (userCode !== undefined && this.byUserCode.get(userCode) === key) this.byUserCode.delete(userCode);
    if (grantId !== undefined) {
      const members = this.byGrant.get(grantId);
      members?.delete(key);
      if (members?.size === 0) this.byGrant.delete(grantId);
    }
  }

  get(key: string): Record_ | undefined {
    const record = this.records.get(key);
    if (record === undefined) return undefined;
    if (record.expiresAt !== undefined && record.expiresAt <= this.now()) {
      this.#remove(key, record);
      return undefined;
    }
    return record;
  }

  put(key: string, model: string, record: Record_): void {
    const previous = this.records.get(key);
    if (previous !== undefined) this.#remove(key, previous);
    this.records.set(key, record);
    const { uid, userCode, grantId } = record.payload as { uid?: string; userCode?: string; grantId?: string };
    if (model === 'Session' && uid !== undefined) this.byUid.set(uid, key);
    if (userCode !== undefined) this.byUserCode.set(userCode, key);
    if (GRANTABLE.has(model) && grantId !== undefined) {
      const members = this.byGrant.get(grantId) ?? new Set<string>();
      members.add(key);
      this.byGrant.set(grantId, members);
    }
  }

  delete(key: string): void {
    const record = this.records.get(key);
    if (record !== undefined) this.#remove(key, record);
  }
}

class InMemoryAdapter implements Adapter {
  constructor(
    readonly model: string,
    readonly store: InMemoryStore,
  ) {}

  #key(id: string): string {
    return `${this.model}:${id}`;
  }

  #view(record: Record_ | undefined): AdapterPayload | undefined {
    if (record === undefined) return undefined;
    // The library expects a copy that carries `consumed` once consumed.
    return record.consumed === undefined ? { ...record.payload } : { ...record.payload, consumed: record.consumed };
  }

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    this.store.tick();
    const expiresAt = expiresIn !== undefined && Number.isFinite(expiresIn) && expiresIn > 0 ? this.store.now() + expiresIn * 1000 : undefined;
    // Keep the consumed flag if the library re-saves a consumed record: losing
    // it would re-open a used code or rotated refresh token.
    const previous = this.store.get(this.#key(id));
    this.store.put(this.#key(id), this.model, {
      payload: structuredClone(payload),
      expiresAt,
      ...(previous?.consumed !== undefined && { consumed: previous.consumed }),
    });
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    return this.#view(this.store.get(this.#key(id)));
  }

  async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    const key = this.store.byUid.get(uid);
    return key === undefined ? undefined : this.#view(this.store.get(key));
  }

  async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
    const key = this.store.byUserCode.get(userCode);
    return key === undefined ? undefined : this.#view(this.store.get(key));
  }

  async consume(id: string): Promise<void> {
    const record = this.store.get(this.#key(id));
    if (record === undefined) throw new Error(`${this.model} ${id} not found`);
    // Reject a second consume: the adapter docs say returning false is not
    // enough to prevent concurrent reuse of a code or refresh token.
    if (record.consumed !== undefined) throw new Error(`${this.model} ${id} already consumed`);
    record.consumed = Math.floor(this.store.now() / 1000);
  }

  async destroy(id: string): Promise<void> {
    this.store.delete(this.#key(id));
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    for (const key of [...(this.store.byGrant.get(grantId) ?? [])]) this.store.delete(key);
    this.store.byGrant.delete(grantId);
  }
}

/** Returns the factory to pass as `adapter`, plus the store for tests. */
export function createInMemoryAdapter(now: () => number = Date.now): { factory: AdapterFactory; store: InMemoryStore } {
  const store = new InMemoryStore(now);
  return { store, factory: (model: string) => new InMemoryAdapter(model, store) };
}
