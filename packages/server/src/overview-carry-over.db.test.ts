/**
 * The VAT position and the VAT periods of overview.get after a carry-over (ADR-0027, section 3) on PostgreSQL: imported entries
 * before the carry-over date no longer count, the carried-over amount does, a payment to the tax office in the new year clears
 * it, and periods that end before the carry-over date are not listed. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { austria } from '@marie/country-at';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('overview.get after a VAT carry-over on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-05-20T10:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  async function newOrg(name: string, imported: boolean): Promise<Org> {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2020-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    if (imported) {
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-04-01', closedThroughYear: 2026 });
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });
    }
    return org;
  }
  const accountOf = async (org: Org, role: string) => ((await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>).find((account) => account.systemRole === role)?.id as string;
  /** A posted plain entry: `amount` on the VAT payable account (debit positive) against the cash box. */
  async function vatEntry(org: Org, amount: number, entryDate: string, sourceType: 'import' | 'manual') {
    const entry = await run(org, 'journal.draft.create', {
      entryDate,
      description: 'VAT',
      sourceType,
      lines: [
        { accountId: await accountOf(org, 'vat_payable'), amount, currency: 'EUR' },
        { accountId: await accountOf(org, 'cash'), amount: -amount, currency: 'EUR' },
      ],
    });
    await run(org, 'journal.post', { id: entry['id'] });
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('counts the carry-over line and the new year, not the imported years; a payment to the tax office clears it', async () => {
    const org = await newOrg('position', true);
    // Imported: 300.00 owed in February (credit on VAT payable). It is not part of the position any more.
    await vatEntry(org, -300_00, '2026-02-10', 'import');
    expect((await run(org, 'overview.get', {}))['vat']['position']).toBe(0);

    const march = (await run(org, 'vat_return.record_external', { period: { kind: 'month', year: 2026, month: 3 }, submittedOn: '2026-04-15' }))['id'];
    await run(org, 'opening.set_vat_carry_over', { filingId: march, amount: 150_00 });
    expect((await run(org, 'overview.get', {}))['vat']['position']).toBe(150_00);

    // A change of the amount moves the position by the difference; the reversal nets out.
    await run(org, 'opening.set_vat_carry_over', { filingId: march, amount: 140_00 });
    expect((await run(org, 'overview.get', {}))['vat']['position']).toBe(140_00);

    // The payment in the new year: the plain line on VAT payable that a bank booking of kind tax_office makes.
    await vatEntry(org, 140_00, '2026-05-10', 'manual');
    expect((await run(org, 'overview.get', {}))['vat']['position']).toBe(0);
  });

  it('without a carry-over date every entry counts as before', async () => {
    const org = await newOrg('plain', false);
    await vatEntry(org, -300_00, '2026-02-10', 'manual');
    expect((await run(org, 'overview.get', {}))['vat']['position']).toBe(300_00);
  });

  it('leaves out the VAT periods that end before the carry-over date', async () => {
    const withImport = await newOrg('periods', true);
    const without = await newOrg('periods_plain', false);
    const ends = async (org: Org) => ((await run(org, 'overview.get', {}))['vat']['periods'] as Array<{ to: string }>).map((period) => period.to);
    // The running month and the three before it, as long as nothing is filed: February to May.
    expect(await ends(without)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
    expect(await ends(withImport)).toEqual(['2026-04-30', '2026-05-31']);
  });
});
