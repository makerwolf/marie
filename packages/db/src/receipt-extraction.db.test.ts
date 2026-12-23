/**
 * Extraction runs on PostgreSQL (0040_extraction_run.sql, ADR-0029): `receipt.capture` with a reader stores the proposal and a run;
 * the run is written once, kept, and belongs to its organization.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { RECEIPT_STORE, registerReceiptCommands, type StructuredInvoice } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'receipts:read', 'receipts:write', 'files:read']);

const found: StructuredInvoice = {
  syntax: 'ubl',
  specification: 'urn:cen.eu:en16931:2017',
  container: 'xml',
  creditNote: false,
  number: 'RE-77',
  issueDate: '2026-07-10',
  currency: 'EUR',
  seller: { name: 'Papier GmbH', vatId: 'ATU12345678' },
  deliveryDate: null,
  servicePeriod: { from: '2026-07-01', to: '2026-07-15' },
  dueDate: '2026-08-10',
  payment: { iban: 'AT611904300234573201', reference: 'RE-77' },
  lines: [{ name: 'Printer paper', vatCategory: 'S', vatRateBp: 2000 }],
  vatBreakdown: [{ category: 'S', rateBp: 2000, basis: 100_00, tax: 20_00 }],
  totals: { net: 100_00, tax: 20_00, gross: 120_00, payable: 120_00 },
  problems: [{ code: 'amount_precision', message: 'an amount had three decimals' }],
};

describe.skipIf(!databaseTestsEnabled)('extraction runs on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', { id: string; user: string }>;
  const ctx = (key: 'main' | 'other'): CommandContext => ({
    actor: { type: 'user', id: orgs[key].user, scopes: SCOPES } satisfies Actor,
    channel: 'api',
    organizationId: orgs[key].id,
    now: new Date('2026-07-25T09:00:00Z'),
  });
  const run = async (key: 'main' | 'other', name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(key));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const capture = (key: 'main' | 'other', salt: string) => run(key, 'receipt.capture', { fileName: 'rechnung.pdf', contentBase64: encodeBase64(samplePdf(salt)) });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries, { readStructured: async (_bytes, _mime) => found });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the proposal with the receipt and one run for its file', async () => {
    const captured = await capture('main', 'one');
    const receipt = captured['receipt'];
    expect(receipt).toMatchObject({
      status: 'needs_review',
      supplierName: 'Papier GmbH',
      documentNumber: 'RE-77',
      issueDate: '2026-07-10',
      serviceDateFrom: '2026-07-01',
      serviceDateTo: '2026-07-15',
      grossTotal: 120_00,
      paymentHints: { iban: 'AT611904300234573201', reference: 'RE-77' },
    });
    expect(receipt['lines']).toEqual([expect.objectContaining({ position: 1, description: 'Printer paper', net: 100_00, tax: 20_00, accountId: null, taxCodeKey: null })]);
    expect(receipt['extraction']).toMatchObject({ method: 'structured', syntax: 'ubl', container: 'xml', problems: [{ code: 'amount_precision' }] });
    expect(receipt['files'][0].retainUntil).toBe('2033-12-31');

    const runs = (await t.admin.query(`SELECT receipt_id, file_id, method, syntax, result, problems, created_by_actor_type FROM extraction_run WHERE organization_id = $1`, [orgs.main.id])).rows;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ receipt_id: receipt['id'], file_id: receipt['files'][0].id, method: 'structured', syntax: 'ubl', created_by_actor_type: 'user' });
    expect(runs[0].result).toMatchObject({ number: 'RE-77', lines: [{ name: 'Printer paper' }] });
    expect(runs[0].problems).toEqual([{ code: 'amount_precision', message: 'an amount had three decimals' }]);
    expect((await run('main', 'receipt.get', { id: receipt['id'] }))['extraction']).toMatchObject({ syntax: 'ubl' });
  });

  it('gives the stored result of a structured run, to its organization only', async () => {
    const receiptId = (await capture('main', 'result'))['receipt'].id as string;
    const read = (key: 'main' | 'other') => new PgUnitOfWork(t.db, []).run(ctx(key), async (scope) => scope.tx.get(RECEIPT_STORE).structuredResult(receiptId));
    expect(await read('main')).toMatchObject({ number: 'RE-77', vatBreakdown: [{ category: 'S', basis: 100_00, tax: 20_00 }] });
    expect(await read('other')).toBeNull();
  });

  it('keeps a run: no change, no deletion', async () => {
    const receiptId = (await capture('main', 'two'))['receipt'].id as string;
    await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE extraction_run SET syntax = 'cii' WHERE receipt_id = $1`, [receiptId]))).rejects.toThrow(/permission denied/);
    await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`DELETE FROM extraction_run WHERE receipt_id = $1`, [receiptId]))).rejects.toThrow(/permission denied/);
    // Even the owner of the data meets the trigger.
    await expect(t.admin.query(`UPDATE extraction_run SET syntax = 'cii' WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/extraction_run_kept/);
    await expect(t.admin.query(`DELETE FROM extraction_run WHERE receipt_id = $1`, [receiptId])).rejects.toThrow(/extraction_run_kept/);
  });

  it('shows a run to its own organization only', async () => {
    const mine = await inOrganization(t.app, orgs.main.id, async (client) => (await client.query(`SELECT count(*)::int AS n FROM extraction_run`)).rows[0].n);
    const theirs = await inOrganization(t.app, orgs.other.id, async (client) => (await client.query(`SELECT count(*)::int AS n FROM extraction_run`)).rows[0].n);
    expect(mine).toBeGreaterThanOrEqual(2);
    expect(theirs).toBe(0);
  });
});
