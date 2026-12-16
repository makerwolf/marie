/**
 * Runs of the rules that read the text layer of a PDF on PostgreSQL (0098_extraction_run_rules.sql, ADR-0060 slice 2): the shape of such a run (no provider, no
 * model, a version of the rules), the values stored as for a model, the supplier names the books give, and the rows kept for good.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands, type ExtractionPort, type ExtractionRequest } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const STD = 'AT:vat.standard';

const prediction = (extra: Record<string, unknown> = {}) => ({
  fields: {
    supplierVatId: { value: 'ATU12345678', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
    documentNumber: { value: 'RE-77', confidence: 0.95, reasons: ['grounded'] },
    issueDate: { value: '2026-07-10', confidence: 0.95, reasons: ['grounded'] },
    currency: { value: 'EUR', confidence: 0.9, reasons: ['grounded'] },
    net: { value: 100_00, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    tax: { value: 20_00, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    gross: { value: 120_00, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    taxBreakdown: { value: [{ rateBp: 2000, base: 100_00, tax: 20_00 }], confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] },
    ...extra,
  },
});

describe.skipIf(!databaseTestsEnabled)('runs of the rules on PostgreSQL (ADR-0060)', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let other: { id: string; user: string };
  let cost = '';
  let counter = 0;
  const started: ExtractionRequest[] = [];
  const port: ExtractionPort = {
    isBusy: () => false,
    reserve: () => true,
    release: () => undefined,
    start: (request) => void started.push(request),
    probe: async () => ({ status: 'failed', reason: 'unreachable', onThisMachine: true }),
    drop: () => undefined,
  };
  const ctx = (who: { id: string; user: string }, channel: CommandContext['channel'] = 'api'): CommandContext => ({
    actor: { type: 'user', id: who.user, scopes: SCOPES } satisfies Actor,
    channel,
    organizationId: who.id,
    now: new Date('2026-07-25T09:00:00Z'),
  });
  const run = async (name: string, input: unknown, channel: CommandContext['channel'] = 'api', who = org) => {
    const result = await executor.execute(name, input, ctx(who, channel));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const capture = async (who = org) => (await run('receipt.capture', { fileName: 'rechnung.pdf', contentBase64: encodeBase64(samplePdf(`rules${(counter += 1)}`)) }, 'api', who))['receipt'];
  const storeRules = (receipt: Record<string, any>, extra: Record<string, unknown> = {}, who = org) =>
    run('receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 5, result: { status: 'read', prediction: prediction() }, ...extra }, 'job', who);

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const second = await createOrganization(t.db, { name: 'other', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'other@example.test', ownerName: 'other' });
    other = { id: second.organizationId, user: second.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries, {
      extraction: port,
      ownIdentity: async () => ({ vatIds: ['ATU99999999'], ibans: [], names: [] }),
      knownContacts: async (context) => (context.organizationId === org.id ? [{ name: 'Kontakt Name GmbH', vatId: 'ATU55555555' }] : []),
    });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    cost = (await t.admin.query(`SELECT id FROM account WHERE organization_id = $1 AND kind = 'expense' AND active AND system_role IS NULL AND default_tax_code = $2 ORDER BY key LIMIT 1`, [org.id, STD])).rows[0].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('asks for the rules after the commit, with the own identity of the organization', async () => {
    const receipt = await capture();
    expect(receipt).toMatchObject({ status: 'inbox', extractionState: { providerOn: false, setting: 'undecided', jobRunning: true } });
    expect(started.at(-1)).toMatchObject({ kind: 'rules', organizationId: org.id, receiptId: receipt['id'], userId: org.user, own: { vatIds: ['ATU99999999'] } });
  });

  it('stores a run of the method rules with its version and fields, and no provider or model', async () => {
    const receipt = await capture();
    expect(await storeRules(receipt)).toEqual({ outcome: 'applied', fieldsStored: 8 });
    const got = await run('receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', supplierVatId: 'ATU12345678', documentNumber: 'RE-77', grossTotal: 120_00, extraction: { method: 'rules', outcome: 'applied', pipelineVersion: 'text-rules-2', durationMs: 5 } });
    const runs = (await t.admin.query(`SELECT method, provider, model, model_digest, pipeline_version, outcome, syntax, container FROM extraction_run WHERE receipt_id = $1`, [receipt['id']])).rows;
    expect(runs).toEqual([{ method: 'rules', provider: null, model: null, model_digest: null, pipeline_version: 'text-rules-2', outcome: 'applied', syntax: null, container: null }]);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM extraction_field f JOIN extraction_run r ON r.id = f.run_id WHERE r.receipt_id = $1`, [receipt['id']])).rows[0].n).toBe(8);
  });

  it('keeps extraction_run_shape strict for the rules', async () => {
    const receipt = await capture();
    const insert = (columns: string, values: string) =>
      t.admin.query(`INSERT INTO extraction_run (organization_id, receipt_id, file_id, method, result, ${columns}, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, 'rules', '{}', ${values}, 'user', 'x')`, [org.id, receipt['id'], receipt['files'][0].id]);
    await expect(insert('outcome, provider, pipeline_version, duration_ms', `'applied', 'ollama', 'text-rules-2', 5`)).rejects.toThrow(/extraction_run_shape/);
    await expect(insert('outcome, model, pipeline_version, duration_ms', `'applied', 'm', 'text-rules-2', 5`)).rejects.toThrow(/extraction_run_shape/);
    await expect(insert('outcome, duration_ms', `'applied', 5`)).rejects.toThrow(/extraction_run_shape/);
    await expect(insert('outcome, pipeline_version', `'applied', 'text-rules-2'`)).rejects.toThrow(/extraction_run_shape/);
    await expect(insert('outcome, syntax, pipeline_version, duration_ms', `'applied', 'cii', 'text-rules-2', 5`)).rejects.toThrow(/extraction_run_shape/);
    await insert('outcome, pipeline_version, duration_ms', `'applied', 'text-rules-2', 5`);
  });

  it('takes the supplier name from the contact with the VAT id, then from the earlier receipts, then from the guess as a key', async () => {
    // a contact
    const byContact = await capture();
    await storeRules(byContact, { result: { status: 'read', prediction: prediction({ supplierVatId: { value: 'ATU 5555 5555', confidence: 0.95, reasons: ['grounded'] } }) }, supplierNameGuess: 'Wrong Guess GmbH' });
    expect(await run('receipt.get', { id: byContact['id'] })).toMatchObject({ supplierName: 'Kontakt Name GmbH' });

    // a booked receipt of this supplier
    const earlier = await capture();
    await run('receipt.update', { id: earlier['id'], supplierName: 'Papier Handels GmbH', supplierVatId: 'ATU12345678', documentNumber: 'B-1', issueDate: '2026-03-01', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, lines: [{ description: 'x', accountId: cost, taxCodeKey: STD, net: 100_00, tax: 20_00 }] });
    await run('receipt.mark_ready', { id: earlier['id'] });
    const { entry } = await run('receipt.book', { id: earlier['id'], paymentDate: '2026-03-01', paymentAccount: 'bank' });
    await run('journal.post', { id: entry.id });
    const byReceipt = await capture();
    await storeRules(byReceipt, { supplierNameGuess: 'Nobody' });
    const got = await run('receipt.get', { id: byReceipt['id'] });
    expect(got).toMatchObject({ supplierName: 'Papier Handels GmbH' });
    expect((got['extraction'].fields as { name: string; reasons: string[]; level: string }[]).find((field) => field.name === 'supplierName')).toMatchObject({ reasons: ['name_by_vat_id'], level: 'supported' });
    // the guess as a search key, over the names of earlier receipts (case, legal form and punctuation do not matter)
    const byGuess = await capture();
    await storeRules(byGuess, { result: { status: 'read', prediction: prediction({ supplierVatId: { value: 'ATU77777777', confidence: 0.95, reasons: ['grounded'] } }) }, supplierNameGuess: 'papier handels' });
    const guessed = await run('receipt.get', { id: byGuess['id'] });
    expect(guessed).toMatchObject({ supplierName: 'Papier Handels GmbH' });
    expect((guessed['extraction'].fields as { name: string; reasons: string[]; level: string }[]).find((field) => field.name === 'supplierName')).toMatchObject({ reasons: ['name_by_search'], level: 'check' });
    // the second invoice of the supplier: category and tax code from the history, without any model
    expect(await run('receipt.line_proposals', { receiptId: byReceipt['id'] })).toMatchObject({ source: 'history', lines: [{ position: 1, accountId: cost, taxCodeKey: STD }] });
    // another organization sees nothing of these names
    const stranger = await capture(other);
    await storeRules(stranger, { supplierNameGuess: 'Papier Handels' }, other);
    expect(await run('receipt.get', { id: stranger['id'] }, 'api', other)).toMatchObject({ supplierName: null });
  });

  it('keeps the rows and lets another reading replace the proposal', async () => {
    const receipt = await capture();
    await storeRules(receipt);
    await expect(t.admin.query(`UPDATE extraction_run SET outcome = 'failed' WHERE method = 'rules'`)).rejects.toThrow(/extraction_run_kept/);
    await expect(inOrganization(t.app, org.id, (client) => client.query(`DELETE FROM extraction_run`))).rejects.toThrow(/permission denied/);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM extraction_run WHERE method = 'rules'`)).rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it('stores a joint run (model with the rules version) and a rules run that carries the failure of the model', async () => {
    // a model run next to the rules: both versions in one pipeline version, the merged reasons stored, the rules' VAT id looks up the name in the books
    const joint = await capture();
    const merged = prediction({
      supplierVatId: { value: 'ATU 5555 5555', confidence: 0.95, reasons: ['grounded', 'role_confirmed', 'read_by_rules'] },
      documentNumber: { value: 'RE-77', confidence: 0.95, reasons: ['grounded', 'readers_differ'] },
      supplierName: { value: 'Voellig Anders AG', confidence: 0.9, reasons: ['grounded'] },
    });
    await run(
      'receipt.store_extraction',
      { receiptId: joint['id'], fileId: joint['files'][0].id, provider: 'ollama', model: 'm:1', modelDigest: 'sha256:abc', pipelineVersion: 'prompt3-schema2-post4', rulesVersion: 'text-rules-2-joint-1', durationMs: 7, result: { status: 'read', prediction: merged } },
      'job',
    );
    const got = await run('receipt.get', { id: joint['id'] });
    expect(got).toMatchObject({ status: 'needs_review', supplierName: 'Kontakt Name GmbH', extraction: { method: 'model', pipelineVersion: 'prompt3-schema2-post4+text-rules-2-joint-1' } });
    const fields = got['extraction'].fields as { name: string; level: string; reasons: string[] }[];
    expect(fields.find((field) => field.name === 'documentNumber')).toMatchObject({ level: 'check', reasons: ['grounded', 'readers_differ'] });
    expect(fields.find((field) => field.name === 'supplierName')).toMatchObject({ level: 'check', reasons: ['name_by_vat_id', 'readers_differ'] });
    expect((await t.admin.query(`SELECT pipeline_version FROM extraction_run WHERE receipt_id = $1`, [joint['id']])).rows).toEqual([{ pipeline_version: 'prompt3-schema2-post4+text-rules-2-joint-1' }]);

    // the model failed: the values of the rules, the cause among the problems
    const failed = await capture();
    await storeRules(failed, { modelFailure: 'timeout' });
    expect(await run('receipt.get', { id: failed['id'] })).toMatchObject({ status: 'needs_review', documentNumber: 'RE-77', extraction: { method: 'rules', outcome: 'applied', problems: [{ code: 'timeout' }] } });
    expect((await t.admin.query(`SELECT problems FROM extraction_run WHERE receipt_id = $1`, [failed['id']])).rows[0].problems).toEqual([expect.objectContaining({ code: 'timeout' })]);
  });
});
