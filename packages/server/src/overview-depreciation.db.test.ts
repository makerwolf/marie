/**
 * overview.get and the depreciation of the asset register (ADR-0028, slice 2) on PostgreSQL: the planned depreciation of the year
 * before it is posted (not in the expenses, in `resultAfterPlanned`), the waiting item from 1 December, and the posted entry counting
 * as an expense on the category of line 9130 once the day has come. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('overview.get and depreciation on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let now = new Date('2026-11-20T10:00:00Z');
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const actor = (): Actor => ({ type: 'user', id: org.user, scopes });
  const ctx = (): CommandContext => ({ actor: actor(), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  async function capitalised(designation: string, net: number, inServiceDate: string, life: number): Promise<void> {
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(designation)) }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: designation,
      issueDate: '2026-03-01',
      currency: 'EUR',
      netTotal: net,
      taxTotal: 0,
      grossTotal: net,
      lines: [{ description: designation, accountId: null, taxCodeKey: 'AT:vat.standard', net, tax: 0, asset: { designation, assetClass: 'AT:asset.camera', inServiceDate, usefulLifeYears: life } }],
    });
    await run('receipt.mark_ready', { id: receiptId });
    const booked = await run('receipt.book', { id: receiptId, paymentDate: '2026-03-02', paymentAccount: 'bank' });
    await run('journal.post', { id: booked['entry'].id });
  }

  it('shows no planned depreciation without an asset', async () => {
    const out = await run('overview.get', { on: '2026-11-20' });
    expect(out['profit']).toMatchObject({ plannedDepreciation: 0, resultAfterPlanned: out['profit'].result });
    expect(out['todo']).toMatchObject({ depreciationToPost: 0 });
  });

  it('the planned depreciation is a separate figure; the purchase itself does not change the profit', async () => {
    await capitalised('Kamera A', 1_200_00, '2026-03-01', 4);
    await capitalised('Kamera B', 1_500_00, '2026-07-20', 5);
    const out = await run('overview.get', { on: '2026-11-20' });
    expect(out['profit']).toMatchObject({ income: 0, expenses: 0, result: 0, plannedDepreciation: 450_00, resultAfterPlanned: -450_00 });
    // before December nothing waits
    expect(out['todo']).toMatchObject({ depreciationToPost: 0 });
  });

  it('from 1 December the overview says that the depreciation of the year waits', async () => {
    now = new Date('2026-12-01T08:00:00Z');
    const out = await run('overview.get', { on: '2026-12-01' });
    expect(out['profit']).toMatchObject({ plannedDepreciation: 450_00, resultAfterPlanned: -450_00 });
    expect(out['todo']).toMatchObject({ depreciationToPost: 2 });
  });

  it('after posting the depreciation waits no more; the entry is an expense from its date on, and until then it stays in the planned line', async () => {
    await run('asset.post_depreciation', { year: 2026 });
    const before = await run('overview.get', { on: '2026-12-05' });
    // dated 31 December: not yet in the profit so far, so the planned line still carries it
    expect(before['profit']).toMatchObject({ expenses: 0, plannedDepreciation: 450_00, resultAfterPlanned: -450_00 });
    expect(before['todo']).toMatchObject({ depreciationToPost: 0 });
    const end = await run('overview.get', { on: '2026-12-31' });
    expect(end['profit']).toMatchObject({ expenses: 450_00, result: -450_00, plannedDepreciation: 0, resultAfterPlanned: -450_00 });
    expect(end['todo']).toMatchObject({ depreciationToPost: 0 });
  });

  it('an asset bought after the run shows up as planned and waiting again', async () => {
    await capitalised('Kamera C', 600_00, '2026-12-02', 3);
    const out = await run('overview.get', { on: '2026-12-31' });
    expect(out['profit']).toMatchObject({ expenses: 450_00, plannedDepreciation: 100_00, resultAfterPlanned: -550_00 });
    expect(out['todo']).toMatchObject({ depreciationToPost: 1 });
  });
});
