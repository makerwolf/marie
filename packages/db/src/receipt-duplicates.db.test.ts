/**
 * The same document in another file on PostgreSQL: the candidates of the repository, the `duplicates` of `receipt.get`, the warning `possible_duplicate`
 * and that `receipt.list` and the audit log carry no such list.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['receipts:read', 'receipts:write', 'files:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

describe.skipIf(!databaseTestsEnabled)('the same document in another file on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let other: { id: string; user: string };
  let counter = 0;

  const ctx = (who = org): CommandContext => ({ actor: user(who.user), channel: 'api', organizationId: who.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown, who = org) => {
    const result = await executor.execute(name, input, ctx(who));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  /** A receipt with its own bytes and the given values. */
  async function receipt(values: Record<string, unknown>, who = org, direction: 'expense' | 'income' = 'expense') {
    counter += 1;
    const id = (await run('receipt.capture', { fileName: `f${counter}.pdf`, contentBase64: encodeBase64(samplePdf(`dup${counter}`)), direction }, who))['receipt'].id as string;
    await run('receipt.update', { id, ...values }, who);
    return id;
  }
  const duplicatesOf = async (id: string) => ((await run('receipt.get', { id }))['duplicates'] as Array<Record<string, any>>).map((d) => [d['receiptId'], d['reason']]);
  const values = { supplierName: 'Muster Handels GmbH', supplierVatId: 'ATU12345678', issueDate: '2026-06-01', currency: 'EUR', grossTotal: 12_000 };

  beforeAll(async () => {
    t = await createTestDatabase();
    const a = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'a@example.test', ownerName: 'a' });
    const b = await createOrganization(t.db, { name: 'other', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'b@example.test', ownerName: 'b' });
    org = { id: a.organizationId, user: a.ownerUserId };
    other = { id: b.organizationId, user: b.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('finds the same number of the same supplier (spaces and case do not matter) and names the reason', async () => {
    const first = await receipt({ ...values, documentNumber: 'RE-2026-001', issueDate: '2026-06-01' });
    const second = await receipt({ ...values, documentNumber: 're-2026- 001', issueDate: '2026-06-01', grossTotal: 99_00 });
    expect(await duplicatesOf(second)).toEqual([[first, 'same_number']]);
    expect(await duplicatesOf(first)).toEqual([[second, 'same_number']]);
  });

  it('does not match the same number on another date (the bill of a contract every month)', async () => {
    const june = await receipt({ ...values, documentNumber: 'VERTRAG-77', issueDate: '2026-06-03' });
    const july = await receipt({ ...values, documentNumber: 'VERTRAG-77', issueDate: '2026-07-03' });
    expect(await duplicatesOf(july)).toEqual([]);
    expect(await duplicatesOf(june)).toEqual([]);
  });

  it('finds equal date, gross and currency without numbers, and warns without stopping mark_ready', async () => {
    const a = await receipt({ supplierName: 'Beispiel Bau KG', issueDate: '2026-05-05', currency: 'EUR', grossTotal: 4_200 });
    const b = await receipt({ supplierName: 'beispiel bau', issueDate: '2026-05-05', currency: 'EUR', grossTotal: 4_200 });
    expect(await duplicatesOf(b)).toEqual([[a, 'same_values']]);
    const checks = (await run('receipt.get', { id: b }))['checks'] as Array<{ code: string; severity: string }>;
    expect(checks.find((check) => check.code === 'possible_duplicate')).toMatchObject({ severity: 'warning' });
  });

  it('does not match another supplier, other numbers, another currency, another direction, a rejected receipt or another organization', async () => {
    const base = await receipt({ ...values, documentNumber: 'X-1', issueDate: '2026-04-04', grossTotal: 5_500 });
    await receipt({ ...values, supplierVatId: 'ATU99999999', supplierName: 'Beispiel Bau', documentNumber: 'Y-9', issueDate: '2026-04-04', grossTotal: 5_500 });
    await receipt({ ...values, documentNumber: 'X-2', issueDate: '2026-04-04', grossTotal: 5_500 });
    await receipt({ ...values, documentNumber: null, issueDate: '2026-04-04', grossTotal: 5_500, currency: 'USD' });
    await receipt({ ...values, documentNumber: 'X-1', issueDate: '2026-04-04', grossTotal: 5_500 }, org, 'income');
    const rejected = await receipt({ ...values, documentNumber: 'X-1', issueDate: '2026-04-04', grossTotal: 5_500 });
    await run('receipt.reject', { id: rejected, reason: 'no' });
    await receipt({ ...values, documentNumber: 'X-1', issueDate: '2026-04-04', grossTotal: 5_500 }, other);
    expect(await duplicatesOf(base)).toEqual([]);
  });

  it('gives no list for a rejected receipt and none in the audit log or the receipt list', async () => {
    const a = await receipt({ ...values, documentNumber: 'Z-1', issueDate: '2026-03-03', grossTotal: 7_700 });
    const b = await receipt({ ...values, documentNumber: 'Z-1', issueDate: '2026-03-03', grossTotal: 7_700 });
    await run('receipt.reject', { id: b, reason: 'same as the other' });
    expect(await duplicatesOf(b)).toEqual([]);
    expect(await duplicatesOf(a)).toEqual([]);
    const listed = (await run('receipt.list', {}))['receipts'] as Array<Record<string, unknown>>;
    expect(listed.length).toBeGreaterThan(0);
    for (const row of listed) expect(row).not.toHaveProperty('duplicates');
    const audit = await t.admin.query(`SELECT entry FROM audit_event WHERE organization_id = $1`, [org.id]);
    expect(audit.rows.length).toBeGreaterThan(0);
    for (const row of audit.rows) expect(JSON.stringify(row.entry)).not.toMatch(/same_number|same_values|"duplicates"/u);
  });
});
