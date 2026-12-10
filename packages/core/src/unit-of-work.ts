/**
 * The unit-of-work port: how the command layer gets one atomic scope in which
 * a command's effect, its audit event and a pending-action status change are
 * committed together or not at all (docs/adr/0010-immutability-and-audit-log.md).
 *
 * The core knows nothing about SQL or a driver. Adapters (the database
 * package) implement `UnitOfWork`; handlers reach their transaction-scoped
 * stores through the opaque `TransactionHandle`.
 */
import type { AuditSink } from './audit.js';
import type { Actor, CommandContext, PendingActionStore } from './commands.js';

export type MaybePromise<T> = T | Promise<T>;

/**
 * What a handler may ask to be done once its transaction is over: `onCommit` runs after the commit (never inside the transaction, and
 * never when the scope rolls back), `onRollback` when the scope is rolled back. Neither may throw into the caller: a failing hook is
 * dropped. For work that must not start before the effect is visible to others, such as a background job.
 */
export interface CommitHooks {
  add(onCommit: () => void, onRollback?: () => void): void;
}

export class CommitHookList implements CommitHooks {
  readonly #hooks: Array<{ readonly commit: () => void; readonly rollback: (() => void) | undefined }> = [];

  add(onCommit: () => void, onRollback?: () => void): void {
    this.#hooks.push({ commit: onCommit, rollback: onRollback });
  }

  committed(): void {
    for (const hook of this.#hooks.splice(0)) {
      try {
        hook.commit();
      } catch {
        // a hook does not undo a commit
      }
    }
  }

  rolledBack(): void {
    for (const hook of this.#hooks.splice(0)) {
      try {
        hook.rollback?.();
      } catch {
        // dropped
      }
    }
  }
}

/** A typed token under which an adapter registers a store, e.g. a ledger repository. */
export interface StoreKey<T> {
  readonly name: string;
  /** Phantom member that carries `T`; never set. */
  readonly phantom?: T;
}

export function storeKey<T>(name: string): StoreKey<T> {
  return { name };
}

export const COMMIT_HOOKS = storeKey<CommitHooks>('commitHooks');
/** The pending actions of the unit of work, for handlers that must end them (e.g. revoking a grant). */
export const PENDING_ACTION_STORE = storeKey<PendingActionStore>('pendingActions');

/** Opaque, transaction-scoped access to stores. Handlers ask for the store they need by key. */
export interface TransactionHandle {
  get<T>(key: StoreKey<T>): T;
  tryGet?<T>(key: StoreKey<T>): T | undefined;
}

/** A handle over a fixed set of stores. The in-memory unit of work uses an empty one. */
export class StoreRegistryHandle implements TransactionHandle {
  readonly #stores: ReadonlyMap<string, unknown>;

  constructor(stores: Iterable<readonly [{ readonly name: string }, unknown]> = []) {
    this.#stores = new Map([...stores].map(([key, store]) => [key.name, store]));
  }

  get<T>(key: StoreKey<T>): T {
    if (!this.#stores.has(key.name)) {
      throw new Error(`The store "${key.name}" is not available in this unit of work.`);
    }
    return this.#stores.get(key.name) as T;
  }

  tryGet<T>(key: StoreKey<T>): T | undefined {
    return this.#stores.get(key.name) as T | undefined;
  }
}

/** Everything the executor may touch inside one atomic scope. */
export interface UnitScope {
  readonly audit: AuditSink;
  readonly pending: PendingActionStore;
  readonly tx: TransactionHandle;
  /** A fresh identifier for a new pending action (the database adapter asks the database). */
  newId(): MaybePromise<string>;
  /**
   * Records which actor the rest of the scope acts for, e.g. when a human
   * releases an agent's action: the agent's command runs as the agent.
   */
  actAs(actor: Actor): MaybePromise<void>;
}

export interface UnitOfWork {
  /**
   * Runs `work` in one atomic scope bound to the context's organization and
   * actor. Resolves with its result after commit; any thrown error rolls the
   * whole scope back and is rethrown.
   */
  run<T>(context: CommandContext, work: (scope: UnitScope) => Promise<T>): Promise<T>;
}

/**
 * Unit of work over in-memory stores, for tests and demos. It has no
 * transaction: a failing command can leave earlier writes behind. Only the
 * database adapter gives atomicity.
 */
export class InMemoryUnitOfWork implements UnitOfWork {
  readonly #audit: AuditSink;
  readonly #pending: PendingActionStore;
  readonly #newId: () => string;

  constructor(audit: AuditSink, pending: PendingActionStore, newId: () => string) {
    this.#audit = audit;
    this.#pending = pending;
    this.#newId = newId;
  }

  async run<T>(_context: CommandContext, work: (scope: UnitScope) => Promise<T>): Promise<T> {
    const hooks = new CommitHookList();
    let result: T;
    try {
      result = await work({
        audit: this.#audit,
        pending: this.#pending,
        tx: new StoreRegistryHandle([
          [COMMIT_HOOKS, hooks],
          [PENDING_ACTION_STORE, this.#pending],
        ]),
        newId: this.#newId,
        actAs: () => undefined,
      });
    } catch (error) {
      hooks.rolledBack();
      throw error;
    }
    hooks.committed();
    return result;
  }
}
