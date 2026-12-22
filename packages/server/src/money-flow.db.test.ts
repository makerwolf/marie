/** `overview.money_flow` on PostgreSQL with the bookings of money-flow.test.ts, beside a second organization with the same ones. Needs MARIE_TEST_DATABASE_URL (pnpm test:db). */
import { CommandExecutor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { bookMoneyScenario } from './money-flow-scenario.js';

describe.skipIf(!databaseTestsEnabled)('overview.money_flow on PostgreSQL', () => {
  let t: TestDatabase;
  let run: (name: string, input: unknown) => Promise<Record<string, any>>;
  let ids: Awaited<ReturnType<typeof bookMoneyScenario>>;

  beforeAll(async () => {
    t = await createTestDatabase();
    const { registry } = createCommandRegistry();
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const scopes = new Set(registry.list().map((command) => command.scope));
    const book = async (name: string) => {
      const org = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
      const context: CommandContext = { actor: { type: 'user', id: org.ownerUserId, scopes }, channel: 'api', organizationId: org.organizationId, now: new Date('2026-05-20T10:00:00Z') };
      const runner = async (command: string, input: unknown) => {
        const result = await executor.execute(command, input, context);
        if (result.status !== 'executed') throw new Error(`${command}: ${JSON.stringify(result)}`);
        return result.output as Record<string, any>;
      };
      await runner('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      const accounts = await bookMoneyScenario(runner);
      await runner('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(name)) });
      return { runner, accounts };
    };
    await book('other');
    const main = await book('main');
    run = main.runner;
    ids = main.accounts;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('gives the same figures as the in-memory stores, of its own organization only', async () => {
    const year = { from: '2026-01-01', to: '2026-12-31' };
    const out = await run('overview.money_flow', year);
    expect(out).toMatchObject({ interval: 'month', moneyIn: 1050_00, moneyOut: 900_00, previous: { from: '2025-01-01', to: '2025-05-20', moneyIn: 400_00, moneyOut: 0 } });
    expect(out['buckets'][2]).toEqual({ from: '2026-03-01', to: '2026-03-31', moneyIn: 50_00, moneyOut: 600_00 });
    expect(out['buckets'][3]).toMatchObject({ moneyIn: 0, moneyOut: 0 });
    expect(await run('overview.money_flow', { ...year, withoutPrivate: true })).toMatchObject({ moneyIn: 1050_00, moneyOut: 380_00 });
    expect(await run('overview.money_flow', { ...year, accountId: ids.second })).toMatchObject({ moneyIn: 200_00, moneyOut: 0 });
  });

  it('counts receipts by the day they were added', async () => {
    expect((await run('overview.money_flow', {}))['receipts']).toEqual({ added: 1, fromOldSystem: 0 });
    expect((await run('overview.money_flow', { from: '2020-01-01', to: '2020-12-31' }))['receipts']).toEqual({ added: 0, fromOldSystem: 0 });
  });
});
