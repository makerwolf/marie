/**
 * Model runs on PostgreSQL (0041_model_extraction.sql, ADR-0030): the job stores a run with its proposed values; the values reach the
 * receipt only while it is in the inbox; the rows are written once, belong to their organization, and no output or audit entry carries a value.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands, type ExtractionPort, type ExtractionRequest, type ModelExtractionRequest } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'receipts:read', 'receipts:write', 'files:read']);

const prediction = {
  fields: {
    documentKind: { value: 'invoice', confidence: 0.9, reasons: ['kind_keyword'] },
    supplierName: { value: 'Papier GmbH', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
    documentNumber: { value: 'RE-77', confidence: 0.3, reasons: ['not_grounded'] },
    issueDate: { value: '2026-07-10', confidence: 0.95, reasons: ['grounded'] },
    currency: { value: 'EUR', confidence: 0.99 },
    net: { value: 100_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    tax: { value: 20_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    gross: { value: 120_00, confidence: 0.9, reasons: ['arithmetic_ok'] },
    taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] },
    iban: { value: 'AT611904300234573201', confidence: 0.4, reasons: ['role_conflict'] },
  },
};
const run = { provider: 'ollama', model: 'vision-test:8b', modelDigest: 'sha256:abc', pipelineVersion: 'prompt2-schema1-post2', durationMs: 1234 };

describe.skipIf(!databaseTestsEnabled)('model runs on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', { id: string; user: string }>;
  const started: ExtractionRequest[] = [];
  const reserved = new Set<string>();
  const port: ExtractionPort = {
    isBusy: (org, id) => reserved.has(`${org}/${id}`),
    reserve: (org, id) => (reserved.has(`${org}/${id}`) ? false : (reserved.add(`${org}/${id}`), true)),
    release: (org, id) => void reserved.delete(`${org}/${id}`),
    start: (request) => void started.push(request),
    probe: async () => ({ status: 'failed', reason: 'unreachable', onThisMachine: true }),
    drop: () => undefined,
  };
  const ctx = (key: 'main' | 'other', channel: CommandContext['channel'] = 'api'): CommandContext => ({
    actor: { type: 'user', id: orgs[key].user, scopes: SCOPES } satisfies Actor,
    channel,
    organizationId: orgs[key].id,
    now: new Date('2026-07-25T09:00:00Z'),
  });
  const run_ = async (key: 'main' | 'other', name: string, input: unknown, channel: CommandContext['channel'] = 'api') => {
    const result = await executor.execute(name, input, ctx(key, channel));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refusal = async (key: 'main' | 'other', name: string, input: unknown, channel: CommandContext['channel'] = 'api') => {
    const result = await executor.execute(name, input, ctx(key, channel));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return JSON.stringify(result);
  };
  const capture = (key: 'main' | 'other', salt: string) => run_(key, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) });
  // as the real job does: the place of the receipt is free again when the run is stored
  const store = async (key: 'main' | 'other', receipt: Record<string, any>, result: unknown) => {
    const stored = await run_(key, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ...run, result }, 'job');
    reserved.delete(`${orgs[key].id}/${receipt['id']}`);
    return stored;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    // the setting of the main organization (ADR-0056); the other one has none and reads nothing
    await inOrganization(
      t.app,
      orgs.main.id,
      (client) => client.query(`INSERT INTO extraction_setting (organization_id, state, url, model) VALUES ($1, 'ollama', 'http://127.0.0.1:11434', 'vision-test:8b')`, [orgs.main.id]),
      { type: 'user', id: orgs.main.user },
    );
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerReceiptCommands(registry, countries, { extraction: port });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('asks for the job after the commit and keeps the receipt in the inbox until a run is stored', async () => {
    const captured = await capture('main', 'one');
    const receipt = captured['receipt'];
    expect(receipt).toMatchObject({ status: 'inbox', extraction: null, extractionState: { providerOn: true, provider: 'ollama', model: 'vision-test:8b', setting: 'ollama', jobRunning: true } });
    expect(started.at(-1)).toMatchObject({ url: 'http://127.0.0.1:11434', model: 'vision-test:8b', organizationId: orgs.main.id, receiptId: receipt['id'], fileId: receipt['files'][0].id, userId: orgs.main.user, mimeType: 'application/pdf' });
  });

  it('stores the run and its fields, proposes the values and marks each field', async () => {
    const receipt = (await capture('main', 'two'))['receipt'];
    const stored = await store('main', receipt, { status: 'read', prediction });
    expect(stored).toEqual({ outcome: 'applied', fieldsStored: 10 });
    const got = await run_('main', 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({
      status: 'needs_review',
      kind: 'invoice',
      supplierName: 'Papier GmbH',
      documentNumber: 'RE-77',
      issueDate: '2026-07-10',
      netTotal: 100_00,
      grossTotal: 120_00,
      paymentHints: { iban: 'AT611904300234573201' },
      extractionState: { providerOn: true, jobRunning: false },
    });
    expect(got['lines']).toEqual([expect.objectContaining({ net: 100_00, tax: 20_00, accountId: null, taxCodeKey: null })]);
    expect(got['files'][0].retainUntil).toBe('2033-12-31');
    expect(got['extraction']).toMatchObject({ method: 'model', outcome: 'applied', provider: 'ollama', model: 'vision-test:8b', modelDigest: 'sha256:abc', pipelineVersion: 'prompt2-schema1-post2', durationMs: 1234, problems: [] });
    const fields = Object.fromEntries((got['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
    expect(fields['supplierName']).toEqual({ name: 'supplierName', confidence: 0.95, level: 'supported', reasons: ['grounded', 'role_confirmed'], unchanged: true });
    expect(fields['documentNumber']).toMatchObject({ level: 'doubt', unchanged: true });
    expect(fields['iban']).toMatchObject({ level: 'check' });
    expect(fields['lines']).toMatchObject({ level: 'supported', unchanged: true });
    expect(fields).not.toHaveProperty('dueDate');
    // the proposed values are not part of any output
    expect(JSON.stringify(got['extraction'])).not.toMatch(/Papier|RE-77|AT61/);
    expect(JSON.stringify(stored)).not.toMatch(/"value"/);

    const rows = (await t.admin.query(`SELECT name, value, confidence, reasons FROM extraction_field f JOIN extraction_run r ON r.id = f.run_id WHERE r.receipt_id = $1 ORDER BY name`, [receipt['id']])).rows;
    expect(rows.find((row) => row.name === 'supplierName')).toEqual({ name: 'supplierName', value: 'Papier GmbH', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(rows.find((row) => row.name === 'lines').value).toEqual([{ rateBp: 2000, net: 100_00, tax: 20_00 }]);
    const audit = (await t.admin.query(`SELECT a::text AS row FROM audit_event a WHERE organization_id = $1 AND command = 'receipt.store_extraction'`, [orgs.main.id])).rows;
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.map((row) => row.row).join('\n')).not.toMatch(/Papier|RE-77|AT61/);
  });

  it('proposes a category and a tax code from what the job assigned, checks the account again and keeps the two fields (ADR-0057 section 3)', async () => {
    await run_('main', 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run_('main', 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-01-01' });
    const accounts = (await run_('main', 'account.list', { activeOnly: true }))['accounts'] as Record<string, any>[];
    const vehicle = accounts.find((account) => account['templateKey'] === 'AT:ea.vehicle_costs') as Record<string, any>;
    const income = accounts.find((account) => account['kind'] === 'income') as Record<string, any>;
    const withSubject = { fields: { ...prediction.fields, taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00, subject: 'Diesel' }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] } } };

    const receipt = (await capture('main', 'categories'))['receipt'];
    await store('main', receipt, { status: 'read', prediction: withSubject, categories: [vehicle['id']] });
    const got = await run_('main', 'receipt.get', { id: receipt['id'] });
    expect(got['lines']).toEqual([expect.objectContaining({ description: 'Diesel', accountId: vehicle['id'], taxCodeKey: vehicle['defaultTaxCode'] })]);
    const fields = Object.fromEntries((got['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
    expect(fields['lineCategories']).toMatchObject({ level: 'check', unchanged: true, reasons: ['assigned_from_subject'], held: [{ position: 1, reason: 'assigned_from_subject' }] });
    expect(fields['lineTaxCodes']).toMatchObject({ level: 'check', unchanged: true, held: [{ position: 1, reason: 'category_default' }] });
    const rows = (await t.admin.query(`SELECT name, value FROM extraction_field f JOIN extraction_run r ON r.id = f.run_id WHERE r.receipt_id = $1 AND name IN ('lineCategories', 'lineTaxCodes')`, [receipt['id']])).rows;
    expect(rows.map((row) => row.name).sort()).toEqual(['lineCategories', 'lineTaxCodes']);
    expect(JSON.stringify(rows)).not.toContain('Diesel');

    // an account of another direction is dropped
    const second = (await capture('main', 'categories wrong direction'))['receipt'];
    await store('main', second, { status: 'read', prediction: withSubject, categories: [income['id']] });
    const dropped = await run_('main', 'receipt.get', { id: second['id'] });
    expect(dropped['lines']).toEqual([expect.objectContaining({ accountId: null, taxCodeKey: null })]);

    // the candidates for the job: active expense categories with their examples, for the job channel only
    const candidates = await run_('main', 'receipt.category_candidates', { receiptId: receipt['id'] }, 'job');
    expect((candidates['categories'] as { name: string; examples: string | null }[]).find((category) => category.name === vehicle['name'])?.examples).toMatch(/Treibstoff/u);
    expect(await refusal('main', 'receipt.category_candidates', { receiptId: receipt['id'] })).toMatch(/channel/iu);
  });

  it('says that a value was changed afterwards', async () => {
    const receipt = (await capture('main', 'three'))['receipt'];
    await store('main', receipt, { status: 'read', prediction });
    await run_('main', 'receipt.update', { id: receipt['id'], documentNumber: 'RE-78' });
    const fields = Object.fromEntries(((await run_('main', 'receipt.get', { id: receipt['id'] }))['extraction'].fields as { name: string; unchanged: boolean }[]).map((field) => [field.name, field.unchanged]));
    expect(fields).toMatchObject({ documentNumber: false, supplierName: true, lines: true });
  });

  it('keeps a run and leaves the receipt alone when a person changed it meanwhile', async () => {
    const receipt = (await capture('main', 'four'))['receipt'];
    await run_('main', 'receipt.update', { id: receipt['id'], supplierName: 'By hand' });
    const stored = await store('main', receipt, { status: 'read', prediction });
    expect(stored['outcome']).toBe('not_applied');
    const got = await run_('main', 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', supplierName: 'By hand', documentNumber: null, lines: [] });
    expect(got['extraction']).toMatchObject({ method: 'model', outcome: 'not_applied', problems: [{ code: 'not_applied' }] });
    expect(got['extraction'].fields.find((field: { name: string }) => field.name === 'supplierName')).toMatchObject({ unchanged: false });
  });

  it('stores a failed run with its code, no values and the receipt in the inbox', async () => {
    const receipt = (await capture('main', 'five'))['receipt'];
    const stored = await store('main', receipt, { status: 'failed', failure: 'timeout' });
    expect(stored['outcome']).toBe('failed');
    const got = await run_('main', 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'inbox', extraction: { method: 'model', outcome: 'failed', fields: [], problems: [{ code: 'timeout' }] } });
    // a retry is possible
    const asked = await run_('main', 'receipt.extract', { id: receipt['id'] });
    expect(asked['extractionState']).toMatchObject({ jobRunning: true });
  });

  it('is refused from any channel but the job', async () => {
    const receipt = (await capture('main', 'six'))['receipt'];
    const text = await refusal('main', 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ...run, result: { status: 'read', prediction } });
    expect(text).toContain('forbidden');
  });

  it('refuses receipt.extract while a job works, for a receipt that is not in the inbox, and for one with a structured run', async () => {
    const receipt = (await capture('main', 'seven'))['receipt'];
    expect(await refusal('main', 'receipt.extract', { id: receipt['id'] })).toContain('job_running');
    reserved.clear();
    await run_('main', 'receipt.update', { id: receipt['id'], supplierName: 'X' });
    expect(await refusal('main', 'receipt.extract', { id: receipt['id'] })).toContain('replace_required');
    await run_('main', 'receipt.reject', { id: receipt['id'], reason: 'x' });
    expect(await refusal('main', 'receipt.extract', { id: receipt['id'], replace: true })).toContain('wrong_status');
  });

  it('reads again with replace: two runs stay stored, the newest decides the marks, a change meanwhile is not overwritten', async () => {
    const receipt = (await capture('main', 'nine'))['receipt'];
    await store('main', receipt, { status: 'read', prediction });
    await run_('main', 'receipt.update', { id: receipt['id'], supplierName: 'By hand', lines: [{ description: 'Mine', net: 5_00, tax: 1_00 }] });
    // the new run reads another supplier, no document number and no line
    const second = { fields: { supplierName: { value: 'Neu GmbH', confidence: 0.9, reasons: ['grounded'] }, gross: { value: 9_99, confidence: 0.9, reasons: ['arithmetic_ok'] } } };
    const asked = await run_('main', 'receipt.extract', { id: receipt['id'], replace: true });
    expect(asked['extractionState']).toMatchObject({ jobRunning: true });
    const request = started.at(-1) as ModelExtractionRequest;
    expect(request).toMatchObject({ receiptId: receipt['id'], replaces: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const storeAgain = async (replaces: string | undefined, result: unknown) => {
      const stored = await run_('main', 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ...run, ...(replaces !== undefined && { replaces }), result }, 'job');
      reserved.delete(`${orgs.main.id}/${receipt['id']}`);
      return stored;
    };
    expect(await storeAgain(request.replaces, { status: 'read', prediction: second })).toEqual({ outcome: 'applied', fieldsStored: 2 });
    const got = await run_('main', 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', supplierName: 'Neu GmbH', documentNumber: 'RE-77', grossTotal: 9_99 });
    expect(got['lines']).toEqual([expect.objectContaining({ description: 'Mine', net: 5_00 })]);
    expect((got['extraction'].fields as { name: string; unchanged: boolean }[]).map((field) => [field.name, field.unchanged])).toEqual([['supplierName', true], ['grossTotal', true]]);
    const runs = (await t.admin.query(`SELECT outcome FROM extraction_run WHERE receipt_id = $1 ORDER BY id`, [receipt['id']])).rows;
    expect(runs).toEqual([{ outcome: 'applied' }, { outcome: 'applied' }]);

    // changed while the model read: stored, not applied
    await run_('main', 'receipt.extract', { id: receipt['id'], replace: true });
    const request2 = started.at(-1) as ModelExtractionRequest;
    await run_('main', 'receipt.update', { id: receipt['id'], documentNumber: 'RE-79' });
    expect(await storeAgain(request2.replaces, { status: 'read', prediction })).toMatchObject({ outcome: 'not_applied' });
    expect(await run_('main', 'receipt.get', { id: receipt['id'] })).toMatchObject({ supplierName: 'Neu GmbH', documentNumber: 'RE-79', extraction: { outcome: 'not_applied' } });
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM extraction_run WHERE receipt_id = $1`, [receipt['id']])).rows[0].n).toBe(3);

    // a second reading is never applied to a receipt that is no longer in needs_review
    await run_('main', 'receipt.extract', { id: receipt['id'], replace: true });
    const request3 = started.at(-1) as ModelExtractionRequest;
    await run_('main', 'receipt.reject', { id: receipt['id'], reason: 'x' });
    expect(await storeAgain(request3.replaces, { status: 'read', prediction })).toMatchObject({ outcome: 'not_applied' });
    expect(await run_('main', 'receipt.get', { id: receipt['id'] })).toMatchObject({ status: 'rejected', supplierName: 'Neu GmbH' });
  });

  it('keeps the rows: no change, no deletion', async () => {
    const receipt = (await capture('main', 'eight'))['receipt'];
    await store('main', receipt, { status: 'read', prediction });
    await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE extraction_field SET confidence = 0`))).rejects.toThrow(/permission denied/);
    await expect(inOrganization(t.app, orgs.main.id, (client) => client.query(`DELETE FROM extraction_field`))).rejects.toThrow(/permission denied/);
    await expect(t.admin.query(`UPDATE extraction_field SET confidence = 0`)).rejects.toThrow(/extraction_field_kept/);
    await expect(t.admin.query(`DELETE FROM extraction_field`)).rejects.toThrow(/extraction_field_kept/);
    await expect(t.admin.query(`UPDATE extraction_run SET outcome = 'failed' WHERE method = 'model'`)).rejects.toThrow(/extraction_run_kept/);
  });

  it('refuses a model run without its shape and a field with a bad reason', async () => {
    const receipt = (await capture('main', 'nine'))['receipt'];
    await expect(
      t.admin.query(`INSERT INTO extraction_run (organization_id, receipt_id, file_id, method, result, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, 'model', '{}', 'user', 'x')`, [orgs.main.id, receipt['id'], receipt['files'][0].id]),
    ).rejects.toThrow(/extraction_run_shape/);
    await store('main', receipt, { status: 'failed', failure: 'invalid_output' });
    const runId = (await t.admin.query(`SELECT id FROM extraction_run WHERE receipt_id = $1`, [receipt['id']])).rows[0].id;
    await expect(
      t.admin.query(`INSERT INTO extraction_field (organization_id, run_id, name, value, reasons, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, 'supplierName', '"x"', ARRAY['Not A Code'], 'user', 'x')`, [orgs.main.id, runId]),
    ).rejects.toThrow(/extraction_field_reasons_check/);
  });

  it('shows a field to its own organization only', async () => {
    const mine = await inOrganization(t.app, orgs.main.id, async (client) => (await client.query(`SELECT count(*)::int AS n FROM extraction_field`)).rows[0].n);
    const theirs = await inOrganization(t.app, orgs.other.id, async (client) => (await client.query(`SELECT count(*)::int AS n FROM extraction_field`)).rows[0].n);
    expect(mine).toBeGreaterThanOrEqual(2);
    expect(theirs).toBe(0);
  });
});
