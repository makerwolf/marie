/** The column sorts of the lists over the in-memory stores; the database runs the same scenario (list-sorts.db.test.ts). */
import { describe, it } from 'vitest';
import { run, setup, user } from './invoicing-setup.js';
import { listSortScenario } from './list-sorts.scenario.js';

describe('lists sorted by a column (in memory)', () => {
  it('orders and pages them', async () => {
    const env = setup();
    // the archive is filled by the import
    const importer = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
    await listSortScenario((name, input) => run(env, name, input, importer));
  }, 30_000);
});
