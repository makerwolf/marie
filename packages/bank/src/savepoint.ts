import { storeKey } from '@marie/core';

/**
 * A part of a command that may fail without taking the transaction with it. The database adapter answers with a savepoint (a failed
 * statement leaves PostgreSQL's transaction unusable until it is rolled back); without it (in-memory tests) the work simply runs.
 * `attempt` rethrows what the work threw, after the savepoint was rolled back.
 */
export interface Savepoints {
  attempt<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Runs the work and rolls everything it wrote back, whatever the outcome (a preview that may have to create a system account to plan).
   * Returns what the work returned; rethrows what it threw.
   */
  discard<T>(work: () => Promise<T>): Promise<T>;
}

export const SAVEPOINTS = storeKey<Savepoints>('savepoints');
