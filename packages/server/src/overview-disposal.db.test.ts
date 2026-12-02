/**
 * overview.get and the disposal of an asset (ADR-0028, slice 3) on PostgreSQL: the depreciation of the disposal year and the book value
 * (E 1a line 9210) are expenses of the profit from their date, and a disposed asset is neither planned nor waiting to be depreciated.
 * Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

describe.skipIf(!databaseTestsEnabled)('overview.get and the disposal of an asset on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const now = new Date('2026-12-05T10:00:00Z');
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } as Actor, channel: 'api', organizationId: org.id, now });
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

  it('the book value shows in the expenses of the profit, the disposed asset is not planned, and taking the disposal back restores the plan', async () => {
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('disposal-profit')) }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: 'P-1',
      issueDate: '2026-03-01',
      currency: 'EUR',
      netTotal: 1_200_00,
      taxTotal: 0,
      grossTotal: 1_200_00,
      lines: [{ description: 'Kamera', accountId: null, taxCodeKey: 'AT:vat.standard', net: 1_200_00, tax: 0, asset: { designation: 'Kamera', assetClass: 'AT:asset.camera', inServiceDate: '2026-01-01', usefulLifeYears: 4 } }],
    });
    await run('receipt.mark_ready', { id: receiptId });
    const booked = await run('receipt.book', { id: receiptId, paymentDate: '2026-03-02', paymentAccount: 'bank' });
    await run('journal.post', { id: booked['entry'].id });
    const assetId = (await t.admin.query(`SELECT id FROM fixed_asset WHERE receipt_id = $1`, [receiptId])).rows[0]?.id as string;

    expect((await run('overview.get', { on: '2026-12-05' }))['profit']).toMatchObject({ expenses: 0, plannedDepreciation: 300_00 });
    await run('asset.dispose', { id: assetId, date: '2026-09-30', kind: 'sold', proceeds: 500_00 });
    const out = await run('overview.get', { on: '2026-12-05' });
    // 300 depreciation of the disposal year and 900 book value, both dated 30 September; nothing more is planned
    expect(out['profit']).toMatchObject({ income: 0, expenses: 1_200_00, result: -1_200_00, plannedDepreciation: 0, resultAfterPlanned: -1_200_00 });
    expect(out['todo']).toMatchObject({ depreciationToPost: 0 });

    await run('asset.undo_disposal', { id: assetId });
    expect((await run('overview.get', { on: '2026-12-05' }))['profit']).toMatchObject({ expenses: 0, plannedDepreciation: 300_00 });
  });
});
