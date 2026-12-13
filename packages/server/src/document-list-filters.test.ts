/** `invoice.list` and `estimate.list` of ADR-0053 over the in-memory stores; the database runs the same scenario (document-list-filters.db.test.ts). */
import { describe, it } from 'vitest';
import { documentListScenario } from './document-list-filters.scenario.js';
import { run, setup } from './invoicing-setup.js';

describe('invoice and estimate lists: order, paging, dates, amounts (in memory)', () => {
  it('follows the contract of ADR-0053', async () => {
    const env = setup();
    await documentListScenario((name, input) => run(env, name, input));
  });
});
