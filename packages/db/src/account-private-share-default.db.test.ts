/**
 * The default private share of an expense category on PostgreSQL (ADR-0051 slice 3, migration 0083): the columns and constraints, the command,
 * `account.list`, the default that `receipt.update` copies onto a receipt line, and a reinstalled chart template that keeps the value.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

describe.skipIf(!databaseTestsEnabled)('the default private share of a category on PostgreSQL (ADR-0051, migration 0083)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  const now = new Date('2026-12-12T09:00:00Z');
  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'Muster e.U.', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'default-share@example.test', ownerName: 'share' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry, countries);
    registerTaxProfileCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('keeps the share in range and the note with a share', async () => {
    const id = await accountId('AT:ea.telecom');
    const update = (share: number | null, note: string | null) => t.admin.query(`UPDATE account SET default_private_share_bp = $2, default_private_share_note = $3 WHERE id = $1`, [id, share, note]);
    await expect(update(0, null)).rejects.toThrow(/account_default_private_share_range/);
    await expect(update(10_001, null)).rejects.toThrow(/account_default_private_share_range/);
    await expect(update(null, 'geschätzt')).rejects.toThrow(/account_default_private_share_note_needs_share/);
    await expect(update(100, '')).rejects.toThrow(/account_default_private_share_note_length/);
    await update(null, null);
  });

  it('sets, lists and removes the default on a template account; refuses income, asset and system accounts', async () => {
    const telecom = await accountId('AT:ea.telecom');
    expect(await run('account.set_private_share_default', { accountId: telecom, shareBp: 2500, note: 'geschätzt' })).toEqual({ accountId: telecom, defaultPrivateShareBp: 2500, defaultPrivateShareNote: 'geschätzt' });
    const listed = (await run('account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(listed.find((account) => account['id'] === telecom)).toMatchObject({ defaultPrivateShareBp: 2500, defaultPrivateShareNote: 'geschätzt' });
    expect(await refused('account.set_private_share_default', { accountId: await accountId('AT:ea.revenue_services'), shareBp: 1000 })).toMatchObject({ code: 'private_share_default_not_expense' });
    const system = listed.find((account) => account['systemRole'] === 'private');
    expect(system).toBeDefined();
    expect(await refused('account.set_private_share_default', { accountId: system?.['id'], shareBp: 1000 })).toMatchObject({ code: 'account_is_system' });
    const asset = listed.find((account) => account['kind'] === 'asset' && account['systemRole'] === null);
    if (asset !== undefined) expect(await refused('account.set_private_share_default', { accountId: asset['id'], shareBp: 1000 })).toMatchObject({ code: 'private_share_default_not_expense' });
    expect(await refused('account.set_private_share_default', { accountId: telecom, shareBp: null, note: 'x' })).toMatchObject({ code: 'private_share_note_without_share' });
  });

  it('keeps the default when the chart template is installed again', async () => {
    const telecom = await accountId('AT:ea.telecom');
    await run('account.set_private_share_default', { accountId: telecom, shareBp: 2500, note: 'geschätzt' });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-12-12' });
    expect(await rows(`SELECT default_private_share_bp AS bp, default_private_share_note AS note FROM account WHERE id = $1`, [telecom])).toEqual([{ bp: 2500, note: 'geschätzt' }]);
  });

  it('copies the default onto a receipt line, and a later change of the default changes the stored line no more', async () => {
    const telecom = await accountId('AT:ea.telecom');
    await run('account.set_private_share_default', { accountId: telecom, shareBp: 2500, note: 'geschätzt' });
    const receiptId = ((await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('default-share')) }))['receipt'] as Record<string, any>)['id'] as string;
    await run('receipt.update', {
      id: receiptId,
      lines: [{ description: 'Mobilfunk', accountId: telecom, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
    });
    await run('account.set_private_share_default', { accountId: telecom, shareBp: null });
    expect(await rows(`SELECT private_share_bp AS bp, private_share_note AS note FROM receipt_line WHERE receipt_id = $1`, [receiptId])).toEqual([{ bp: 2500, note: 'geschätzt' }]);
    await run('receipt.update', { id: receiptId, lines: [{ description: 'Mobilfunk', accountId: telecom, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, privateShareBp: 0 }] });
    expect(await rows(`SELECT private_share_bp AS bp FROM receipt_line WHERE receipt_id = $1`, [receiptId])).toEqual([{ bp: 0 }]);
  });
});
