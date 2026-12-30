/**
 * One file with several documents on PostgreSQL (ADR-0066, migration 0109): the guards of `receipt_file` (ranges never overlap, a link without a range is the only link
 * of its file, the range of a booked receipt is frozen), `receipt.split` and `receipt.merge` through the commands, and the proposal of a first reading.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
type Org = { id: string; user: string };
const PAGES = 6;

describe.skipIf(!databaseTestsEnabled)('one file with several documents on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;

  const ctx = (channel: CommandContext['channel'] = 'api'): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel, organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const run = async (name: string, input: unknown, channel: CommandContext['channel'] = 'api') => {
    const result = await executor.execute(name, input, ctx(channel));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as unknown as { code: string; message: string };
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const ranges = async (fileId: string) => (await rows(`SELECT receipt_id, page_from, page_to FROM receipt_file WHERE file_id = $1 ORDER BY page_from NULLS FIRST`, [fileId])) as { receipt_id: string; page_from: number | null; page_to: number | null }[];
  let counter = 0;
  const capture = async () => (await run('receipt.capture', { fileName: 'order.pdf', contentBase64: encodeBase64(samplePdf(`order-${(counter += 1)}`)), readLater: true }))['receipt'] as Record<string, any>;
  const split = (receipt: Record<string, any>, list: { pageFrom: number; pageTo: number }[]) => run('receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges: list });
  /** The raw statement of a guard (the triggers apply to every role). */
  const sqlRefused = async (sql: string, params: unknown[] = []) => {
    try {
      await t.admin.query(sql, params);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('not refused');
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'split@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerReceiptCommands(registry, countries, { pageCount: async () => PAGES });
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('splits into receipts that hold the same file with their own pages, and merges back to the whole file', async () => {
    const receipt = await capture();
    const fileId = receipt['files'][0].id as string;
    const result = await split(receipt, [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }, { pageFrom: 4, pageTo: 6 }]);
    expect((await ranges(fileId)).map((row) => [row.page_from, row.page_to])).toEqual([[1, 2], [3, 3], [4, 6]]);
    expect(new Set((await ranges(fileId)).map((row) => row.receipt_id)).size).toBe(3);
    // the same bytes again name all three
    const again = await run('receipt.capture', { fileName: 'order.pdf', contentBase64: encodeBase64(samplePdf(`order-${counter}`)), readLater: true });
    expect(again['duplicateOfAll']).toHaveLength(3);
    await run('receipt.merge', { receiptId: receipt['id'], fromReceiptId: result['newReceipts'][0].id });
    await run('receipt.merge', { receiptId: receipt['id'], fromReceiptId: result['newReceipts'][1].id });
    expect((await ranges(fileId)).filter((row) => row.receipt_id === receipt['id']).map((row) => [row.page_from, row.page_to])).toEqual([[null, null]]);
    const merged = await rows(`SELECT count(*)::int AS n FROM receipt_file WHERE file_id = $1`, [fileId]);
    expect(merged[0].n).toBe(3 - 2);
  });

  it('refuses a range that overlaps another, a second link without a range and a range next to a whole-file link', async () => {
    const a = await capture();
    const b = await capture();
    const fileId = a['files'][0].id as string;
    await split(a, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 6 }]);
    const other = (await ranges(fileId)).find((row) => row.page_from === 4) as { receipt_id: string };
    expect(await sqlRefused(`UPDATE receipt_file SET page_to = 4 WHERE file_id = $1 AND page_from = 1`, [fileId])).toMatch(/file_pages_taken/);
    expect(await sqlRefused(`UPDATE receipt_file SET page_from = NULL, page_to = NULL WHERE file_id = $1 AND page_from = 4`, [fileId])).toMatch(/file_pages_taken|duplicate|receipt_file/);
    expect(await sqlRefused(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position, role, page_from, page_to) VALUES ($1, $2, $3, 1, 'page', 2, 5)`, [org.id, b['id'], fileId])).toMatch(/file_pages_taken/);
    expect(other.receipt_id).not.toBe(a['id']);
  });

  it('refuses a range that is not 1 <= from <= to, or only half given', async () => {
    const a = await capture();
    const fileId = a['files'][0].id as string;
    for (const [from, to] of [[0, 2], [3, 2], [2, null], [null, 2]]) {
      expect(await sqlRefused(`UPDATE receipt_file SET page_from = $2, page_to = $3 WHERE file_id = $1`, [fileId, from, to])).toMatch(/receipt_file_pages_check|violates/);
    }
  });

  it('freezes the range of a booked receipt: it cannot change and its link is not deleted', async () => {
    const a = await capture();
    const fileId = a['files'][0].id as string;
    const result = await split(a, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 6 }]);
    const kept = a['id'] as string;
    await run('receipt.update', {
      id: kept,
      supplierName: 'Papier GmbH',
      documentNumber: 'R-9',
      issueDate: '2026-07-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Paper', accountId: (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.office_supplies'`, [org.id]))[0].id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
    });
    await run('receipt.mark_ready', { id: kept });
    const booked = await run('receipt.book', { id: kept, paymentDate: '2026-07-20', paymentAccount: 'bank' });
    await run('journal.post', { id: booked['entry'].id });
    expect(await sqlRefused(`UPDATE receipt_file SET page_to = 2 WHERE receipt_id = $1`, [kept])).toMatch(/./);
    expect(await sqlRefused(`DELETE FROM receipt_file WHERE receipt_id = $1`, [kept])).toMatch(/./);
    // the other receipt is open and is still split on its own
    const next = result['newReceipts'][0].id as string;
    // its pages do not go back to the booked one: that would change the pages of a booked receipt (M-12)
    expect(await refused('receipt.add_late_file', { receiptId: kept, fromReceiptId: next })).toMatchObject({ code: 'frozen' });
    expect(await refused('receipt.split', { receiptId: kept, fileId, ranges: [{ pageFrom: 1, pageTo: 1 }, { pageFrom: 2, pageTo: 3 }] })).toMatchObject({ code: expect.any(String) });
    await run('receipt.split', { receiptId: next, fileId, ranges: [{ pageFrom: 4, pageTo: 5 }, { pageFrom: 6, pageTo: 6 }] });
    expect((await ranges(fileId)).map((row) => [row.page_from, row.page_to])).toEqual([[1, 3], [4, 5], [6, 6]]);
  });

  it('never deletes the last link of a file, also not after it was given a page range', async () => {
    const whole = await capture();
    expect(await sqlRefused(`DELETE FROM receipt_file WHERE receipt_id = $1`, [whole['id']])).toMatch(/receipt_kept/);
    await t.admin.query(`UPDATE receipt_file SET page_from = 1, page_to = 1 WHERE receipt_id = $1`, [whole['id']]);
    expect(await sqlRefused(`DELETE FROM receipt_file WHERE receipt_id = $1`, [whole['id']])).toMatch(/last link/);

    const parts = await capture();
    const fileId = parts['files'][0].id as string;
    await split(parts, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 6 }]);
    // both at once, and one after the other
    expect(await sqlRefused(`DELETE FROM receipt_file WHERE file_id = $1`, [fileId])).toMatch(/last link/);
    expect(await ranges(fileId)).toHaveLength(2);
    await t.admin.query(`DELETE FROM receipt_file WHERE file_id = $1 AND page_from = 4`, [fileId]);
    expect(await sqlRefused(`DELETE FROM receipt_file WHERE file_id = $1`, [fileId])).toMatch(/last link/);
  });

  it('stores the proposal of a first reading and gives it back on receipt.get', async () => {
    const a = await capture();
    await run('receipt.store_extraction', { receiptId: a['id'], fileId: a['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-9', durationMs: 5, result: { status: 'read', prediction: { fields: {} } }, documentRanges: [{ pageFrom: 1, pageTo: 4 }, { pageFrom: 5, pageTo: 6 }] }, 'job');
    const after = await run('receipt.get', { id: a['id'] });
    expect(after['status']).toBe('inbox');
    expect(after['extraction']).toMatchObject({ method: 'rules', outcome: 'not_applied', documentRanges: [{ pageFrom: 1, pageTo: 4 }, { pageFrom: 5, pageTo: 6 }] });
  });
});
