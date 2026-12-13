/**
 * `invoice.list` and `estimate.list` of ADR-0053 on PostgreSQL (a throw-away database): the same scenario as the in-memory test
 * (document-list-filters.test.ts). Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { documentListScenario } from './document-list-filters.scenario.js';

describe.skipIf(!databaseTestsEnabled)('invoice and estimate lists: order, paging, dates, amounts (PostgreSQL)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'lists', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'lists@example.test', ownerName: 'lists' });
    org = { id: created.organizationId, user: created.ownerUserId };
  });
  afterAll(async () => {
    await t.drop();
  });

  it('follows the contract of ADR-0053', async () => {
    const context: CommandContext = { actor: { type: 'user', id: org.user, scopes } as Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') };
    await documentListScenario(async (name, input) => {
      const result = await executor.execute(name, input, context);
      if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
      return result.output as Record<string, any>;
    });
  }, 60_000);
});
