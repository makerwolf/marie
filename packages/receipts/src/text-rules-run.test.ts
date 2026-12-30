/**
 * The reading of the text layer of a PDF by rules (ADR-0060 slice 2): when a capture asks for it, how `receipt.store_extraction` stores such a run, where the
 * supplier's name comes from, and what stays out of the audit log. Over in-memory stores; a fake port stands in for the job.
 */
import {
  CommandExecutor,
  CommandRegistry,
  CommitHookList,
  COMMIT_HOOKS,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { NO_INVOICING, type CountryModule, type SourceRef, type TaxCode } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { sampleJpeg, samplePdf } from '@marie/files/testing';
import {
  BANK_ACCOUNT_STORE,
  IMPORT_STORE,
  InMemoryBankAccountRepository,
  InMemoryImportRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  FX_RATE_STORE,
  InMemoryFxRateRepository,
  registerFxRateCommands,
  registerBankAccountCommands,
  registerBookingCommands,
  registerLedgerCommands,
  registerTaxProfileCommands,
  type Account,
} from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerReceiptCommands, type ExtractionPort, type ExtractionRequest, type ReceiptCommandOptions } from './commands.js';
import { EXTRACTION_SETTING_STORE, InMemoryExtractionSettingRepository } from './extraction-setting.js';
import { fieldLevel, proposeFromPrediction, type ModelPrediction } from './extraction.js';
import { InMemoryReceiptRepository } from './memory.js';
import { RECEIPT_STORE } from './repository.js';
import type { StructuredInvoice } from './structured.js';
import { resolveSupplierName } from './supplier-name.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...extra });
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }, { key: 'XX:small', chargesVat: false, mayDeductInputVat: false, source }] },
  tax: {
    codes: () => [code('XX:vat.std'), code('XX:vat.in', { direction: 'input' }), code('XX:vat.ic', { direction: 'input', category: 'intra_community', rate: 1000 }), code('XX:vat.foreign', { direction: 'input', category: 'reverse_charge', rate: 2000 }), code('XX:vat.none', { direction: 'input', category: 'exempt', rate: 0 }), code('XX:vat.excl', { direction: 'input', inputDeductible: false }), code('XX:vat.ic_low', { direction: 'input', category: 'intra_community', rate: 500 }), code('XX:vat.ic_excl', { direction: 'input', category: 'intra_community', rate: 1000, inputDeductible: false }), code('XX:vat.foreign_excl', { direction: 'input', category: 'reverse_charge', rate: 2000, inputDeductible: false })],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.supplyDate ?? input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}), parkingWithoutTax: { categoryKey: 'XX:car', taxCodeKey: 'XX:vat.none', source }, serviceFromThirdCountry: { taxCodeKey: 'XX:vat.foreign', source } },
  forms: { lineLabels: () => ({}), dueDate: () => undefined, versions: () => [], finalize: () => ({ lines: [], problems: [], summary: [] }), exportFile: () => { throw new Error('not needed'); } },
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: (_type, relatesTo) => `${Number(relatesTo.slice(0, 4)) + 7}-12-31` },
  conformance: { fixtures: () => [] },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['ledger:read', 'receipts:read', 'receipts:write']) };
const loneAgent: Actor = { type: 'agent', id: 'a2', grantId: 'g2', scopes: new Set(['ledger:read', 'receipts:read', 'receipts:write']) };
const context = (actor: Actor, channel: CommandContext['channel'] = 'api'): CommandContext => ({ actor, channel, organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

/** A port that only records what the commands ask of the job. */
class FakePort implements ExtractionPort {
  readonly busy = new Set<string>();
  readonly started: ExtractionRequest[] = [];
  isBusy(organizationId: string, receiptId: string): boolean {
    return this.busy.has(`${organizationId}/${receiptId}`);
  }
  reserve(organizationId: string, receiptId: string): boolean {
    if (this.isBusy(organizationId, receiptId)) return false;
    this.busy.add(`${organizationId}/${receiptId}`);
    return true;
  }
  release(organizationId: string, receiptId: string): void {
    this.busy.delete(`${organizationId}/${receiptId}`);
  }
  start(request: ExtractionRequest): void {
    this.started.push(request);
  }
  async probe() {
    return { status: 'failed' as const, reason: 'unreachable' as const, onThisMachine: false };
  }
  drop(): void {}
}

const OWN = { vatIds: ['XX999'], ibans: ['XX00OWN'], names: ['Own Business'] };

function setup(options: ReceiptCommandOptions = {}) {
  const ledger = new InMemoryLedgerRepository();
  const receipts = new InMemoryReceiptRepository(ledger);
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
  const settings = new InMemoryExtractionSettingRepository();
  const taxProfiles = new InMemoryTaxProfileRepository();
  const banks = new InMemoryBankAccountRepository();
  const port = new FakePort();
  const unitOfWork: UnitOfWork = {
    run: async (_context, work) => {
      const hooks = new CommitHookList();
      let result;
      try {
        result = await work({
          audit,
          pending: new InMemoryPendingActionStore(),
          tx: new StoreRegistryHandle([
            [LEDGER_STORE, ledger],
            [TAX_PROFILE_STORE, taxProfiles],
            [FX_RATE_STORE, new InMemoryFxRateRepository()],
            [BANK_ACCOUNT_STORE, banks],
            [IMPORT_STORE, new InMemoryImportRepository()],
            [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
            [RECEIPT_STORE, receipts],
            [FILE_STORE, files],
            [FILE_ACCESS_LOG, new InMemoryFileAccessLog()],
            [EXTRACTION_SETTING_STORE, settings],
            [COMMIT_HOOKS, hooks],
          ]),
          newId: () => crypto.randomUUID(),
          actAs: () => undefined,
        });
      } catch (error) {
        hooks.rolledBack();
        throw error;
      }
      hooks.committed();
      return result;
    },
  };
  const countries = new CountryRegistry();
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerBookingCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerFxRateCommands(registry);
  registerReceiptCommands(registry, countries, { extraction: port, ownIdentity: async () => OWN, ...options });
  return { ledger, receipts, files, audit, settings, port, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user, channel: CommandContext['channel'] = 'api') => {
  const result = await env.executor.execute(name, input, context(actor, channel));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user, channel: CommandContext['channel'] = 'api') => {
  const result = await env.executor.execute(name, input, context(actor, channel));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};
const capture = (env: Env, bytes: Uint8Array, extra: Record<string, unknown> = {}, actor: Actor = user) =>
  run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(bytes), ...extra }, actor);

/** What the job would hand to the command for an ordinary invoice of a supplier. */
const reading = (extra: Record<string, unknown> = {}): ModelPrediction => ({
  fields: {
    supplierVatId: { value: 'ATU12345678', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] },
    documentNumber: { value: 'RE-77', confidence: 0.95, reasons: ['grounded'] },
    issueDate: { value: '2026-03-10', confidence: 0.95, reasons: ['grounded'] },
    currency: { value: 'EUR', confidence: 0.9, reasons: ['grounded'] },
    net: { value: 10000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    tax: { value: 1000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    gross: { value: 11000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    taxBreakdown: { value: [{ rateBp: 1000, base: 10000, tax: 1000 }], confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] },
    ...extra,
  },
});

const storeRules = (env: Env, receipt: Record<string, any>, prediction: ModelPrediction, extra: Record<string, unknown> = {}) =>
  run(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 7, result: { status: 'read', prediction }, ...extra }, user, 'job');

describe('receipt.capture asks for a reading by rules (ADR-0060)', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
  });

  it('asks for the rules after a PDF is captured when no model is set up, with the own identity of the organization', async () => {
    const result = await capture(env, samplePdf('a'));
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'rules', organizationId: ORG, receiptId: result['receipt'].id, mimeType: 'application/pdf', userId: 'u1', own: OWN });
    // the page is told that a job is reading
    expect(result['receipt']).toMatchObject({ status: 'inbox', extractionState: { providerOn: false, setting: 'undecided', jobRunning: true } });
    // the identity is memory only: nothing of it in the audit log or the output
    expect(JSON.stringify(env.audit)).not.toMatch(/XX999|XX00OWN|Own Business/);
    expect(JSON.stringify(result)).not.toMatch(/XX999|XX00OWN|Own Business/);
  });

  it('asks also when the setting is off, and a question about the model (readLater) does not hold it back', async () => {
    await env.settings.save({ state: 'off', url: null, model: null, trustedNetwork: false });
    await capture(env, samplePdf('a'), { readLater: true });
    expect(env.port.started.map((request) => request.kind)).toEqual(['rules']);
  });

  it('morePages: nothing is read after the capture, with or without a model', async () => {
    await capture(env, samplePdf('mp1'), { morePages: true });
    expect(env.port.started).toHaveLength(0);
    await env.settings.save({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false });
    await capture(env, samplePdf('mp2'), { morePages: true });
    expect(env.port.started).toHaveLength(0);
    await capture(env, samplePdf('mp3'));
    expect(env.port.started.map((request) => request.kind)).toEqual(['model']);
  });

  it('asks the model, not the rules, when a model is set up', async () => {
    await env.settings.save({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false });
    await capture(env, samplePdf('a'));
    expect(env.port.started.map((request) => request.kind)).toEqual(['model']);
    // with readLater nothing starts: slice 3 decides what the rules do beside a model
    await capture(env, samplePdf('b'), { readLater: true });
    expect(env.port.started).toHaveLength(1);
  });

  it('asks for a PDF only, and only for a caller who acts for a person', async () => {
    await capture(env, sampleJpeg(1));
    expect(env.port.started).toHaveLength(0);
    await capture(env, samplePdf('c'), {}, loneAgent);
    expect(env.port.started).toHaveLength(0);
    await capture(env, samplePdf('d'), {}, agent);
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'rules', userId: 'u1' });
  });

  it('asks for nothing when the document is a structured e-invoice', async () => {
    const found: StructuredInvoice = {
      syntax: 'cii', specification: null, container: 'pdf', creditNote: false, number: 'RE-1', issueDate: '2026-11-20', currency: 'EUR', seller: { name: 'Muster GmbH', vatId: 'ATU12345678' },
      deliveryDate: null, servicePeriod: null, dueDate: null, payment: { iban: null, reference: null }, lines: [{ name: 'Paper', vatCategory: 'S', vatRateBp: 2000 }],
      vatBreakdown: [{ category: 'S', rateBp: 2000, basis: 10000, tax: 2000 }], totals: { net: 10000, tax: 2000, gross: 12000, payable: 12000 }, problems: [],
    };
    const structured = setup({ readStructured: async () => found });
    await capture(structured, samplePdf('s'));
    expect(structured.port.started).toHaveLength(0);
  });

  it('asks again when the same file comes again and its receipt is still unread in the inbox, and not once it has a run', async () => {
    const bytes = samplePdf('again');
    const first = await capture(env, bytes);
    env.port.started.length = 0;
    env.port.busy.clear(); // the job finished and read nothing: no run was stored
    const second = await capture(env, bytes);
    expect(second['duplicateOf']).toBe(first['receipt'].id);
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'rules', receiptId: first['receipt'].id });
    // a run is stored: the receipt is no longer waiting
    env.port.busy.clear();
    await storeRules(env, first['receipt'], reading());
    env.port.started.length = 0;
    await capture(env, bytes);
    expect(env.port.started).toHaveLength(0);
    // a job that is reading it already is not asked twice
    const other = await capture(env, samplePdf('busy'));
    env.port.started.length = 0;
    await capture(env, samplePdf('busy'));
    expect(env.port.started).toHaveLength(0);
    expect(other['receipt'].extractionState.jobRunning).toBe(true);
  });

  it('is not asked for a receipt of a series or an imported one (they are never captured through this command)', async () => {
    // nothing to capture: the command refuses to read what is not in the inbox without a run
    const first = await capture(env, samplePdf('x1'));
    await run(env, 'receipt.reject', { id: first['receipt'].id, reason: 'x' });
    env.port.started.length = 0;
    env.port.busy.clear();
    await capture(env, samplePdf('x1'));
    expect(env.port.started).toHaveLength(0);
  });
});

describe('receipt.store_extraction with the method rules', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
  });

  const newReceipt = async (bytes: Uint8Array = samplePdf(`r${Math.random()}`), extra: Record<string, unknown> = {}) => (await capture(env, bytes, extra))['receipt'];

  it('proposes the values, moves the receipt to needs_review and stores a run without provider and model', async () => {
    const receipt = await newReceipt();
    expect(await storeRules(env, receipt, reading())).toEqual({ outcome: 'applied', fieldsStored: 8 });
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', supplierVatId: 'ATU12345678', documentNumber: 'RE-77', issueDate: '2026-03-10', grossTotal: 11000, netTotal: 10000, supplierName: null });
    expect(got['lines']).toEqual([expect.objectContaining({ net: 10000, tax: 1000 })]);
    expect(got['extraction']).toMatchObject({ method: 'rules', outcome: 'applied', pipelineVersion: 'text-rules-2', durationMs: 7, problems: [] });
    expect(got['extraction']).not.toHaveProperty('provider');
    expect(got['extraction']).not.toHaveProperty('model');
    const field = (name: string) => (got['extraction'].fields as { name: string }[]).find((entry) => entry.name === name) as Record<string, any>;
    expect(field('grossTotal')).toMatchObject({ level: 'supported', unchanged: true });
    // nothing of the document in the output
    expect(JSON.stringify(got['extraction'])).not.toMatch(/RE-77|ATU12345678/);
  });

  it('is strict per method: a rules run takes no model fields, no failure and no guess of the name as a value', async () => {
    const receipt = await newReceipt();
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', provider: 'ollama', pipelineVersion: 'v', durationMs: 1, result: { status: 'read', prediction: reading() } }, user, 'job')).code).toBe('invalid_input');
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'v', durationMs: 1, result: { status: 'failed', failure: 'timeout' } }, user, 'job')).code).toBe('invalid_input');
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'v', durationMs: 1, result: { status: 'read', prediction: reading({ supplierName: { value: 'Guess GmbH', confidence: 0.6, reasons: ['grounded'] } }) } }, user, 'job')).code).toBe('invalid_input');
    // a model run needs its provider, and takes no guess
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, pipelineVersion: 'v', durationMs: 1, result: { status: 'read', prediction: reading() } }, user, 'job')).code).toBe('invalid_input');
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, provider: 'ollama', model: 'm', modelDigest: null, supplierNameGuess: 'X', pipelineVersion: 'v', durationMs: 1, result: { status: 'read', prediction: reading() } }, user, 'job')).code).toBe('invalid_input');
    // and the job channel only
    expect(await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'v', durationMs: 1, result: { status: 'read', prediction: reading() } })).toMatchObject({ reason: expect.any(String) });
  });

  it('takes a provider host and token counts only as what a model that failed was billed', async () => {
    const receipt = await newReceipt();
    const billed = { providerHost: 'inference.hetzner.com', tokens: { prompt: 900, cached: 0, completion: 80, reasoning: null } };
    expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'v', durationMs: 1, ...billed, result: { status: 'read', prediction: reading() } }, user, 'job')).code).toBe('invalid_input');
    expect(await storeRules(env, receipt, reading(), { modelFailure: 'invalid_output', ...billed })).toMatchObject({ outcome: 'applied' });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ usageThisMonth: { runs: 1, prompt: 900, cached: 0, completion: 80, reasoning: 0 } });
  });

  it('keeps the run and leaves the receipt alone when it was changed meanwhile', async () => {
    const receipt = await newReceipt();
    await run(env, 'receipt.update', { id: receipt['id'], documentNumber: 'MINE' });
    expect(await storeRules(env, receipt, reading())).toMatchObject({ outcome: 'not_applied' });
    expect(await run(env, 'receipt.get', { id: receipt['id'] })).toMatchObject({ status: 'needs_review', documentNumber: 'MINE', extraction: { method: 'rules', outcome: 'not_applied' } });
  });

  it('keeps nothing of the guess, the contacts or the books in the audit log', async () => {
    const receipt = await newReceipt();
    await storeRules(env, receipt, reading(), { supplierNameGuess: 'Geheim Guess GmbH' });
    expect(JSON.stringify(env.audit)).not.toMatch(/Geheim|RE-77|ATU12345678/);
  });

  describe('the supplier name comes from the books, never from the reader', () => {
    const contacts = (list: { name: string; vatId: string | null }[]) => setup({ knownContacts: async () => list });

    it('a contact with the VAT id gives the name (name_by_vat_id, quiet)', async () => {
      env = contacts([{ name: 'Muster Handels GmbH', vatId: 'ATU 123 456 78' }]);
      const receipt = await newReceipt();
      await storeRules(env, receipt, reading(), { supplierNameGuess: 'Something Else GmbH' });
      const got = await run(env, 'receipt.get', { id: receipt['id'] });
      expect(got['supplierName']).toBe('Muster Handels GmbH');
      expect((got['extraction'].fields as { name: string; level: string; reasons: string[] }[]).find((entry) => entry.name === 'supplierName')).toMatchObject({ level: 'supported', reasons: ['name_by_vat_id'] });
    });

    it('two contacts with different names for the VAT id are no agreement; the guess may still find one', async () => {
      env = contacts([{ name: 'Alpha GmbH', vatId: 'ATU12345678' }, { name: 'Beta GmbH', vatId: 'ATU12345678' }]);
      const receipt = await newReceipt();
      await storeRules(env, receipt, reading());
      expect((await run(env, 'receipt.get', { id: receipt['id'] }))['supplierName']).toBeNull();
    });

    it('the guess is a search key: exactly one contact whose name matches (name_by_search, to look at)', async () => {
      env = contacts([{ name: 'Muster Handels', vatId: null }, { name: 'Anderer Lieferant KG', vatId: null }]);
      const receipt = await newReceipt();
      await storeRules(env, receipt, reading(), { supplierNameGuess: 'MUSTER Handels GmbH' });
      const got = await run(env, 'receipt.get', { id: receipt['id'] });
      expect(got['supplierName']).toBe('Muster Handels');
      expect((got['extraction'].fields as { name: string; level: string; reasons: string[] }[]).find((entry) => entry.name === 'supplierName')).toMatchObject({ level: 'check', reasons: ['name_by_search'] });
    });

    it('two contacts that fit the guess give none, and no contact gives none: the guess is never proposed', async () => {
      env = contacts([{ name: 'Muster Handels', vatId: null }, { name: 'Muster Handels Wien', vatId: null }]);
      const receipt = await newReceipt();
      await storeRules(env, receipt, reading({ supplierVatId: { value: 'ATU99999999', confidence: 0.95, reasons: ['grounded'] } }), { supplierNameGuess: 'Muster Handels Wien GmbH' });
      expect((await run(env, 'receipt.get', { id: receipt['id'] }))['supplierName']).toBeNull();
      const bare = setup();
      const alone = (await capture(bare, samplePdf('bare')))['receipt'];
      await storeRules(bare, alone, reading(), { supplierNameGuess: 'Nobody Knows GmbH' });
      const got = await run(bare, 'receipt.get', { id: alone['id'] });
      expect(got['supplierName']).toBeNull();
      expect((got['extraction'].fields as { name: string }[]).some((entry) => entry.name === 'supplierName')).toBe(false);
    });
  });
});

describe('resolveSupplierName', () => {
  const k = (name: string, vatId: string | null = null) => ({ name, vatId });
  it('prefers a contact over receipts, takes the newest spelling among receipts, and needs agreement', () => {
    expect(resolveSupplierName({ vatId: 'ATU1', guess: null, contacts: [k('Kontakt GmbH', 'AT U1')], receipts: [k('Beleg GmbH', 'ATU1')] })).toMatchObject({ name: 'Kontakt GmbH', source: 'name_by_vat_id', confidence: 0.9 });
    expect(resolveSupplierName({ vatId: 'ATU1', guess: null, contacts: [], receipts: [k('Muster Handels GmbH', 'ATU1'), k('MUSTER HANDELS Ges.m.b.H.', 'ATU1')] })).toMatchObject({ name: 'Muster Handels GmbH', source: 'name_by_vat_id' });
    expect(resolveSupplierName({ vatId: 'ATU1', guess: null, contacts: [], receipts: [k('Eins GmbH', 'ATU1'), k('Zwei GmbH', 'ATU1')] })).toBeNull();
  });
  it('looks the guess up as a key: equal core, or all words of the name inside the guess with a word of four letters; never ambiguous', () => {
    const books = { vatId: null, contacts: [k('Muster Handels'), k('Ab Cd')], receipts: [k('Lieferant Neu GmbH')] };
    expect(resolveSupplierName({ ...books, guess: 'muster handels gmbh' })).toMatchObject({ name: 'Muster Handels', source: 'name_by_search', confidence: 0.6 });
    expect(resolveSupplierName({ ...books, guess: 'Rechnung der Muster Handels GmbH Wien' })).toMatchObject({ name: 'Muster Handels' });
    expect(resolveSupplierName({ ...books, guess: 'Lieferant Neu' })).toMatchObject({ name: 'Lieferant Neu GmbH' });
    // short words only: no match by words
    expect(resolveSupplierName({ ...books, guess: 'Ab Cd Ef Gmbh' })).toBeNull();
    expect(resolveSupplierName({ ...books, guess: 'Fremder Lieferant' })).toBeNull();
    expect(resolveSupplierName({ ...books, guess: null })).toBeNull();
  });
});

describe('an income receipt that is a "Gutschrift" of a customer or platform (self-billing)', () => {
  const credit = (reasons: string[]): ModelPrediction => ({
    fields: {
      documentKind: { value: 'credit_note', confidence: 0.8, reasons: ['kind_keyword'] },
      creditWord: { value: true, confidence: 0.8, reasons: ['kind_keyword'] },
      net: { value: -10000, confidence: 0.5, reasons },
      tax: { value: -2000, confidence: 0.5, reasons },
      gross: { value: -12000, confidence: 0.5, reasons },
      taxBreakdown: { value: [{ rateBp: 2000, base: -10000, tax: -2000 }], confidence: 0.5, reasons: [...reasons, 'arithmetic_ok'] },
    },
  });
  it('turns amounts that are negative only by convention back to positive, and is of the kind self_billing', () => {
    const proposal = proposeFromPrediction(credit(['grounded', 'sign_inferred']), 'other', 'income');
    expect(proposal.kind).toBe('self_billing');
    expect(proposal.patch).toMatchObject({ netTotal: 10000, taxTotal: 2000, grossTotal: 12000 });
    expect(proposal.lines).toEqual([expect.objectContaining({ net: 10000, tax: 2000 })]);
  });
  it('keeps a sign that was printed, and leaves an expense credit note to its own rule', () => {
    expect(proposeFromPrediction(credit(['grounded']), 'other', 'income').patch).toMatchObject({ grossTotal: -12000 });
    const expense = proposeFromPrediction(credit(['grounded', 'sign_inferred']), 'invoice', 'expense');
    expect(expense.kind).toBe('credit_note');
    expect(expense.patch).toMatchObject({ grossTotal: 12000 });
  });
});

describe('receipt.extract on a receipt read by rules', () => {
  it('without a model the rules read again (replace needed); with a model the model does', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('x')))['receipt'];
    await storeRules(env, receipt, reading());
    env.port.busy.clear();
    env.port.started.length = 0;
    expect((await refused(env, 'receipt.extract', { id: receipt['id'] })).code).toBe('replace_required');
    const out = await run(env, 'receipt.extract', { id: receipt['id'], replace: true });
    expect(out['extractionState']).toMatchObject({ providerOn: false, jobRunning: true });
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'rules', receiptId: receipt['id'], replaces: expect.any(String) });
    await env.settings.save({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false });
    env.port.busy.clear();
    env.port.started.length = 0;
    expect((await refused(env, 'receipt.extract', { id: receipt['id'] })).code).toBe('replace_required');
    await run(env, 'receipt.extract', { id: receipt['id'], replace: true });
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'model', receiptId: receipt['id'] });
  });
});

describe('the second invoice of a supplier gets category and tax code without a model', () => {
  it('proposes them from the history of the supplier read by rules', async () => {
    let known = [{ name: 'Muster Handels GmbH', vatId: 'ATU12345678' }];
    const env = setup({ knownContacts: async () => known });
    const cost: Account = await env.ledger.createAccount({ key: 'cost', name: 'cost', kind: 'expense' });
    await env.ledger.createAccount({ key: 'bank', name: 'bank', kind: 'asset', systemRole: 'bank' });
    await env.ledger.createAccount({ key: 'vat_input', name: 'vat_input', kind: 'asset', systemRole: 'vat_input' });
    await env.ledger.createAccount({ key: 'vat_payable', name: 'vat_payable', kind: 'liability', systemRole: 'vat_payable' });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    // the first invoice: read by rules, the person chooses the category and books it
    const first = (await capture(env, samplePdf('first')))['receipt'];
    await storeRules(env, first, reading());
    await run(env, 'receipt.update', { id: first['id'], lines: [{ description: 'Paper', accountId: cost.id, taxCodeKey: 'XX:vat.in', net: 10000, tax: 1000 }] });
    await run(env, 'receipt.mark_ready', { id: first['id'] });
    const booked = await run(env, 'receipt.book', { id: first['id'], paymentDate: '2026-03-15', paymentAccount: 'bank' });
    await run(env, 'journal.post', { id: booked['entry'].id });
    // the second: read by rules, nothing chosen yet; the contact is gone, the name now comes from the booked receipt; the history proposes category and code
    known = [];
    const second = (await capture(env, samplePdf('second')))['receipt'];
    await storeRules(env, second, reading({ documentNumber: { value: 'RE-78', confidence: 0.95, reasons: ['grounded'] } }));
    expect(await run(env, 'receipt.get', { id: second['id'] })).toMatchObject({ supplierName: 'Muster Handels GmbH', extraction: { method: 'rules' } });
    const proposals = await run(env, 'receipt.line_proposals', { receiptId: second['id'] });
    expect(proposals).toMatchObject({ source: 'history', supplierReceipts: 1, lines: [{ position: 1, accountId: cost.id, taxCodeKey: 'XX:vat.in' }] });
    // the run itself took the history's category (no model needed) and says so, so the page marks it quietly after a reload
    const got = await run(env, 'receipt.get', { id: second['id'] });
    expect(got['lines']).toMatchObject([{ accountId: cost.id, taxCodeKey: 'XX:vat.in' }]);
    expect((got['extraction'].fields as { name: string; held?: unknown }[]).find((entry) => entry.name === 'lineCategories')?.held).toEqual([{ position: 1, reason: 'from_history' }]);
  });
});

describe('a note on the document', () => {
  it('gives the acquisition code to lines without tax, for a rules run too', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('ic')))['receipt'];
    const prediction = reading({
      supplierVatId: { value: 'DE123456789', confidence: 0.95, reasons: ['grounded'] },
      net: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      tax: { value: 0, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      gross: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      taxBreakdown: { value: [{ rateBp: 0, base: 10000, tax: 0 }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok', 'zero_tax_stated'] },
      taxNote: { value: 'intra_community_supply', confidence: 1, reasons: ['grounded'] },
    });
    await storeRules(env, receipt, prediction);
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got['lines']).toEqual([expect.objectContaining({ net: 10000, tax: 0, taxCodeKey: 'XX:vat.ic' })]);
    expect((got['extraction'].fields as { name: string; reasons: string[] }[]).find((entry) => entry.name === 'lineTaxCodes')).toMatchObject({ reasons: ['from_document_note'] });
  });
});

describe('the owed code of a proposal and the category (ADR-0070)', () => {
  const zero = (taxNote: string) =>
    reading({
      supplierVatId: { value: 'DE123456789', confidence: 0.95, reasons: ['grounded'] },
      net: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      tax: { value: 0, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      gross: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      taxBreakdown: { value: [{ rateBp: 0, base: 10000, tax: 0 }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok', 'zero_tax_stated'] },
      taxNote: { value: taxNote as 'intra_community_supply', confidence: 1, reasons: ['grounded'] },
    });

  const proposedWith = async (history: { category: 'car' | 'other' | null; taxCodeKey: string | null }[], note = 'intra_community_supply') => {
    const env = setup();
    const accounts = {
      car: await env.ledger.createAccount({ key: 'car', name: 'car', kind: 'expense', defaultTaxCode: 'XX:vat.excl' }),
      other: await env.ledger.createAccount({ key: 'other', name: 'other', kind: 'expense', defaultTaxCode: 'XX:vat.in' }),
    };
    env.receipts.supplierHistory = async () =>
      history.map((entry, index) => ({
        id: `h${index}`,
        issueDate: '2026-10-20',
        createdAt: '2026-10-21T10:00:00Z',
        supplierName: null,
        supplierVatId: 'DE123456789',
        lines: [{ position: 1, accountId: entry.category === null ? null : accounts[entry.category].id, taxCodeKey: entry.taxCodeKey, net: 5000, tax: 0, description: null }],
      }));
    const receipt = (await capture(env, samplePdf('adr70')))['receipt'];
    await storeRules(env, receipt, zero(note));
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    const field = (got['extraction'].fields as { name: string; reasons: string[] }[]).find((entry) => entry.name === 'lineTaxCodes');
    return { key: got['lines'][0].taxCodeKey as string, reasons: field?.reasons };
  };

  it('takes the deductible acquisition code with the highest rate without history', async () => {
    expect(await proposedWith([])).toEqual({ key: 'XX:vat.ic', reasons: ['from_document_note'] });
  });

  it('takes the one acquisition code the earlier receipts agree on', async () => {
    expect(await proposedWith([{ category: null, taxCodeKey: 'XX:vat.ic_low' }])).toEqual({ key: 'XX:vat.ic_low', reasons: ['from_history'] });
    expect(await proposedWith([{ category: null, taxCodeKey: 'XX:vat.ic_low' }, { category: null, taxCodeKey: 'XX:vat.ic' }])).toEqual({ key: 'XX:vat.ic', reasons: ['from_document_note'] });
    // a code of another kind is no acquisition code
    expect((await proposedWith([{ category: null, taxCodeKey: 'XX:vat.none' }])).key).toBe('XX:vat.ic');
  });

  it('takes the sibling without deduction where the category excludes it', async () => {
    expect((await proposedWith([{ category: 'car', taxCodeKey: null }])).key).toBe('XX:vat.ic_excl');
    expect((await proposedWith([{ category: 'other', taxCodeKey: null }])).key).toBe('XX:vat.ic');
    expect((await proposedWith([{ category: 'car', taxCodeKey: null }], 'third_country_without_tax')).key).toBe('XX:vat.foreign_excl');
    // no sibling at this rate: the code stays (and the check says so)
    expect((await proposedWith([{ category: 'car', taxCodeKey: 'XX:vat.ic_low' }])).key).toBe('XX:vat.ic_low');
  });

  it('warns when a person keeps the deductible code on such a category, not for a small business', async () => {
    const warned = async (scheme: string, taxCodeKey: string, category: 'car' | 'other') => {
      const env = setup();
      const accounts = {
        car: await env.ledger.createAccount({ key: 'car', name: 'car', kind: 'expense', defaultTaxCode: 'XX:vat.excl' }),
        other: await env.ledger.createAccount({ key: 'other', name: 'other', kind: 'expense', defaultTaxCode: 'XX:vat.in' }),
      };
      await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: scheme === 'XX:small' ? 'none' : 'quarterly', profitVatTreatment: 'net' });
      const id = (await capture(env, samplePdf('warn')))['receipt']['id'] as string;
      await run(env, 'receipt.update', { id, issueDate: '2026-03-10', currency: 'EUR', lines: [{ description: 'Lease', accountId: accounts[category].id, taxCodeKey, net: 4000, tax: 0 }] });
      const got = await run(env, 'receipt.get', { id });
      return (got['checks'] as { code: string; severity: string }[]).filter((check) => check.code === 'owed_tax_deducted_on_excluded_category').map((check) => check.severity);
    };
    expect(await warned('XX:standard', 'XX:vat.ic', 'car')).toEqual(['warning']);
    expect(await warned('XX:standard', 'XX:vat.foreign', 'car')).toEqual(['warning']);
    expect(await warned('XX:standard', 'XX:vat.ic_excl', 'car')).toEqual([]);
    expect(await warned('XX:standard', 'XX:vat.ic', 'other')).toEqual([]);
    expect(await warned('XX:small', 'XX:vat.ic', 'car')).toEqual([]);
  });
});

describe('a parking ticket that shows no tax (ADR-0057)', () => {
  const ticket = (extra: Record<string, unknown> = {}): ModelPrediction => ({
    fields: {
      issueDate: { value: '2026-03-12', confidence: 0.8, reasons: ['ocr_grounded'] },
      gross: { value: 300, confidence: 0.7, reasons: ['ocr_grounded', 'recognised_once'] },
      taxNote: { value: 'parking_without_tax', confidence: 0.8, reasons: ['ocr_grounded'] },
      subject: { value: 'Parkschein' },
      ...extra,
    },
  });
  const fieldOf = (got: Record<string, any>, name: string) => (got['extraction'].fields as { name: string; reasons: string[]; level: string; held?: unknown }[]).find((entry) => entry.name === name);

  it('gives one line over the whole amount with the car category and the code without input tax', async () => {
    const env = setup();
    const car = await env.ledger.createAccount({ key: 'car', name: 'car', kind: 'expense', templateKey: 'XX:car' });
    const receipt = (await capture(env, samplePdf('park')))['receipt'];
    await storeRules(env, receipt, ticket());
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', grossTotal: 300, lines: [{ description: 'Parkschein', net: 300, tax: 0, accountId: car.id, taxCodeKey: 'XX:vat.none' }] });
    expect(got['extraction'].problems).toEqual([]);
    expect(fieldOf(got, 'lines')).toMatchObject({ level: 'check' });
    expect(fieldOf(got, 'lines')?.reasons).toContain('no_tax_shown');
    expect(fieldOf(got, 'lineTaxCodes')).toMatchObject({ held: [{ position: 1, reason: 'no_tax_shown' }] });
    expect(fieldOf(got, 'lineCategories')).toMatchObject({ held: [{ position: 1, reason: 'assigned_from_subject' }] });
  });

  it('has the line and the code also without the category', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('park2')))['receipt'];
    await storeRules(env, receipt, ticket());
    expect((await run(env, 'receipt.get', { id: receipt['id'] }))['lines']).toMatchObject([{ net: 300, tax: 0, accountId: null, taxCodeKey: 'XX:vat.none' }]);
  });

  it('believes a tax that was read all the same', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('park3')))['receipt'];
    await storeRules(env, receipt, ticket({ tax: { value: 50 } }));
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got['lines']).toEqual([]);
    expect(got['extraction'].problems).toMatchObject([{ code: 'lines_no_breakdown' }]);
  });

  it('does nothing for an income receipt', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('park4'), { direction: 'income' }))['receipt'];
    await storeRules(env, receipt, ticket());
    expect((await run(env, 'receipt.get', { id: receipt['id'] }))['lines']).toEqual([]);
  });
});

describe('a supplier outside the EU that shows no tax (ADR-0057)', () => {
  const derived = { confidence: 0.7, reasons: ['grounded', 'role_confirmed', 'arithmetic_ok', 'no_tax_shown'] };
  const invoice = (extra: Record<string, unknown> = {}): ModelPrediction => ({
    fields: {
      issueDate: { value: '2026-11-20', confidence: 0.95, reasons: ['grounded'] },
      net: { value: 12900, ...derived },
      tax: { value: 0, ...derived },
      gross: { value: 12900, confidence: 0.7, reasons: ['grounded', 'role_confirmed'] },
      taxBreakdown: { value: [{ rateBp: 0, base: 12900, tax: 0 }], ...derived },
      taxNote: { value: 'third_country_without_tax', confidence: 0.8, reasons: ['grounded'] },
      ...extra,
    },
  });
  const fieldOf = (got: Record<string, any>, name: string) => (got['extraction'].fields as { name: string; reasons: string[]; level: string; held?: unknown }[]).find((entry) => entry.name === name);

  it('gives one line without tax and the code of the country module, to be checked', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('us')))['receipt'];
    await storeRules(env, receipt, invoice());
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', netTotal: 12900, taxTotal: 0, grossTotal: 12900, lines: [{ net: 12900, tax: 0, accountId: null, taxCodeKey: 'XX:vat.foreign' }] });
    expect(got['extraction'].problems).toEqual([]);
    expect(fieldOf(got, 'lines')).toMatchObject({ level: 'check' });
    expect(fieldOf(got, 'lineTaxCodes')).toMatchObject({ held: [{ position: 1, reason: 'from_foreign_supplier' }] });
  });

  it('takes the code the earlier booked receipts of the supplier agree on, and the usual one when they do not', async () => {
    const line = (taxCodeKey: string) => ({ position: 1, accountId: null, taxCodeKey, net: 5000, tax: 0, description: 'Plan' });
    const earlier = (id: string, taxCodeKey: string) => ({ id, issueDate: '2026-10-20', createdAt: '2026-10-21T10:00:00Z', supplierName: null, supplierVatId: 'EU372012345', lines: [line(taxCodeKey)] });
    const codeWith = async (history: ReturnType<typeof earlier>[], name: string) => {
      const env = setup();
      env.receipts.supplierHistory = async () => history;
      const receipt = (await capture(env, samplePdf(name)))['receipt'];
      await storeRules(env, receipt, invoice({ supplierVatId: { value: 'EU372012345', confidence: 0.95, reasons: ['grounded'] } }));
      const got = await run(env, 'receipt.get', { id: receipt['id'] });
      return [got['lines'][0].taxCodeKey, fieldOf(got, 'lineTaxCodes')?.reasons];
    };
    expect(await codeWith([earlier('a', 'XX:vat.none')], 'us1')).toEqual(['XX:vat.none', ['from_history']]);
    expect(await codeWith([earlier('a', 'XX:vat.none'), earlier('b', 'XX:vat.foreign')], 'us2')).toEqual(['XX:vat.foreign', ['from_foreign_supplier']]);
  });

  it('gives no code to a supplier with a VAT id of the own country, nor to an income receipt', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('us3')))['receipt'];
    await storeRules(env, receipt, invoice({ supplierVatId: { value: 'XX123456789', confidence: 0.95, reasons: ['grounded'] } }));
    expect((await run(env, 'receipt.get', { id: receipt['id'] }))['lines']).toMatchObject([{ taxCodeKey: null }]);
    const income = (await capture(env, samplePdf('us4'), { direction: 'income' }))['receipt'];
    await storeRules(env, income, invoice());
    expect((await run(env, 'receipt.get', { id: income['id'] }))['lines']).toMatchObject([{ taxCodeKey: null }]);
  });
});

describe('a note on the document and a VAT id the receipt has already', () => {
  it('gives no acquisition code when the stored VAT id is of the own country and the second run read none', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('ic2')))['receipt'];
    const zero = {
      net: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      tax: { value: 0, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      gross: { value: 10000, confidence: 0.9, reasons: ['grounded', 'zero_tax_stated'] },
      taxBreakdown: { value: [{ rateBp: 0, base: 10000, tax: 0 }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok', 'zero_tax_stated'] },
    };
    await storeRules(env, receipt, reading({ ...zero, supplierVatId: { value: 'XX123456789', confidence: 0.95, reasons: ['grounded'] } }));
    await env.settings.save({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false });
    env.port.busy.clear();
    env.port.started.length = 0;
    await run(env, 'receipt.extract', { id: receipt['id'], replace: true });
    const replaces = (env.port.started[0] as { replaces: string }).replaces;
    // the second reading finds the note, but no VAT id: the one stored is of the own country
    const { supplierVatId: _read, ...otherFields } = reading({ ...zero, taxNote: { value: 'intra_community_supply', confidence: 1, reasons: ['grounded'] } }).fields;
    const withoutVatId: ModelPrediction = { fields: otherFields };
    await run(
      env,
      'receipt.store_extraction',
      {
        receiptId: receipt['id'],
        fileId: receipt['files'][0].id,
        provider: 'ollama',
        model: 'm:1',
        modelDigest: null,
        pipelineVersion: 'p',
        durationMs: 9,
        replaces,
        result: { status: 'read', prediction: withoutVatId },
      },
      user,
      'job',
    );
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got['supplierVatId']).toBe('XX123456789');
    expect(got['lines']).toEqual([expect.objectContaining({ net: 10000, tax: 0, taxCodeKey: null })]);
  });
});

describe('a model reads together with the rules (ADR-0060 slice 3)', () => {
  const READ_BY_RULES = ['grounded', 'role_confirmed', 'read_by_rules'];
  const merged = (extra: Record<string, unknown> = {}): ModelPrediction => reading({ supplierVatId: { value: 'ATU12345678', confidence: 0.95, reasons: READ_BY_RULES }, ...extra });
  const storeModel = (env: Env, receipt: Record<string, any>, prediction: ModelPrediction, extra: Record<string, unknown> = {}) =>
    run(
      env,
      'receipt.store_extraction',
      { receiptId: receipt['id'], fileId: receipt['files'][0].id, provider: 'ollama', model: 'm:1', modelDigest: null, pipelineVersion: 'prompt3-schema2-post4', durationMs: 9, result: { status: 'read', prediction }, ...extra },
      user,
      'job',
    );
  const rejectsModel = async (env: Env, receipt: Record<string, any>, extra: Record<string, unknown>, result?: unknown) => {
    const outcome = await env.executor.execute(
      'receipt.store_extraction',
      { receiptId: receipt['id'], fileId: receipt['files'][0].id, provider: 'ollama', model: 'm:1', modelDigest: null, pipelineVersion: 'p', durationMs: 1, result: result ?? { status: 'read', prediction: merged() }, ...extra },
      context(user, 'job'),
    );
    expect(outcome.status).toBe('rejected');
  };
  const nameOf = async (env: Env, receipt: Record<string, any>) => {
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    return { name: got['supplierName'], field: (got['extraction'].fields as { name: string; level: string; reasons: string[] }[]).find((entry) => entry.name === 'supplierName') };
  };
  let env: Env;
  let known: { name: string; vatId: string | null }[];
  beforeEach(() => {
    known = [{ name: 'Muster Handels GmbH', vatId: 'ATU12345678' }];
    env = setup({ knownContacts: async () => known });
  });

  it('is never quiet where the readers differ, whatever the confidence', () => {
    expect(fieldLevel(0.97, ['grounded', 'readers_differ'])).toBe('check');
    expect(fieldLevel(0.2, ['grounded', 'readers_differ'])).toBe('check');
    expect(fieldLevel(0.97, ['grounded', 'readers_agree'])).toBe('supported');
    expect(fieldLevel(0.95, ['grounded', 'read_by_rules'])).toBe('supported');
  });

  it('stores the versions of both behind a plus sign, audits the rules version and never the guess', async () => {
    const receipt = (await capture(env, samplePdf('joint')))['receipt'];
    await storeModel(env, receipt, merged(), { rulesVersion: 'text-rules-2-joint-1', supplierNameGuess: 'Guess Secret GmbH' });
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got['extraction']).toMatchObject({ method: 'model', pipelineVersion: 'prompt3-schema2-post4+text-rules-2-joint-1' });
    const event = env.audit.events(ORG).find((e) => e.command === 'receipt.store_extraction');
    expect(JSON.stringify(event)).toContain('text-rules-2-joint-1');
    expect(JSON.stringify(env.audit)).not.toMatch(/Guess Secret/);
  });

  it('keeps the strict split of inputs: each method takes only its own', async () => {
    const a = (await capture(env, samplePdf('s1')))['receipt'];
    // a rules version belongs to a model run that read values
    await rejectsModel(env, a, { rulesVersion: 'text-rules-2-joint-1' }, { status: 'failed', failure: 'timeout' });
    // a guess alone belongs to the rules, or to a model run with a rules version
    await rejectsModel(env, a, { supplierNameGuess: 'X GmbH' });
    // a model failure belongs to the rules
    await rejectsModel(env, a, { modelFailure: 'timeout' });
    const rules = await env.executor.execute(
      'receipt.store_extraction',
      { receiptId: a['id'], fileId: a['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 1, rulesVersion: 'text-rules-2-joint-1', result: { status: 'read', prediction: reading() } },
      context(user, 'job'),
    );
    expect(rules.status).toBe('rejected');
    // a model failure on a second reading stores no run of the rules
    const again = await env.executor.execute(
      'receipt.store_extraction',
      { receiptId: a['id'], fileId: a['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 1, modelFailure: 'timeout', replaces: 'x', result: { status: 'read', prediction: reading() } },
      context(user, 'job'),
    );
    expect(again.status).toBe('rejected');
  });

  it('stores a run of the rules with the cause of the failed model as a problem, and the receipt goes to review', async () => {
    const receipt = (await capture(env, samplePdf('failed')))['receipt'];
    await storeRules(env, receipt, reading(), { modelFailure: 'provider_unreachable' });
    const got = await run(env, 'receipt.get', { id: receipt['id'] });
    expect(got).toMatchObject({ status: 'needs_review', documentNumber: 'RE-77', extraction: { method: 'rules', outcome: 'applied', problems: [{ code: 'provider_unreachable' }] } });
    expect(JSON.stringify(env.audit.events(ORG).find((e) => e.command === 'receipt.store_extraction'))).toContain('provider_unreachable');
  });

  it('takes the name of the books for a VAT id the rules read, over the model\'s; related names stay quiet, unrelated ones differ', async () => {
    const quiet = (await capture(env, samplePdf('quiet')))['receipt'];
    await storeModel(env, quiet, merged({ supplierName: { value: 'Muster Handels', confidence: 0.9, reasons: ['grounded'] } }), { rulesVersion: 'r-1' });
    expect(await nameOf(env, quiet)).toMatchObject({ name: 'Muster Handels GmbH', field: { level: 'supported', reasons: ['name_by_vat_id'] } });
    const odd = (await capture(env, samplePdf('odd')))['receipt'];
    await storeModel(env, odd, merged({ supplierName: { value: 'Ganz Anders AG', confidence: 0.9, reasons: ['grounded'] } }), { rulesVersion: 'r-1' });
    expect(await nameOf(env, odd)).toMatchObject({ name: 'Muster Handels GmbH', field: { level: 'check', reasons: ['name_by_vat_id', 'readers_differ'] } });
    // the model gave no name: the books' name stands, without a difference
    const none = (await capture(env, samplePdf('none')))['receipt'];
    await storeModel(env, none, merged(), { rulesVersion: 'r-1' });
    expect(await nameOf(env, none)).toMatchObject({ name: 'Muster Handels GmbH', field: { reasons: ['name_by_vat_id'] } });
  });

  it('leaves the model\'s name when the VAT id was read by the model alone, or the books know none, or the run has no rules version', async () => {
    const alone = (await capture(env, samplePdf('alone')))['receipt'];
    await storeModel(env, alone, reading({ supplierName: { value: 'Ganz Anders AG', confidence: 0.9, reasons: ['grounded'] } }), { rulesVersion: 'r-1' });
    expect(await nameOf(env, alone)).toMatchObject({ name: 'Ganz Anders AG', field: { reasons: ['grounded'] } });
    known = [];
    const unknown = (await capture(env, samplePdf('unknown')))['receipt'];
    await storeModel(env, unknown, merged({ supplierName: { value: 'Ganz Anders AG', confidence: 0.9, reasons: ['grounded'] } }), { rulesVersion: 'r-1' });
    expect(await nameOf(env, unknown)).toMatchObject({ name: 'Ganz Anders AG' });
    known = [{ name: 'Muster Handels GmbH', vatId: 'ATU12345678' }];
    const plain = (await capture(env, samplePdf('plain')))['receipt'];
    await storeModel(env, plain, merged({ supplierName: { value: 'Ganz Anders AG', confidence: 0.9, reasons: ['grounded'] } }));
    expect(await nameOf(env, plain)).toMatchObject({ name: 'Ganz Anders AG' });
  });

  it('lets the guess find a name by search only when the model gave none and the books do not know the VAT id', async () => {
    known = [{ name: 'Beispiel Bau', vatId: null }];
    const receipt = (await capture(env, samplePdf('search')))['receipt'];
    await storeModel(env, receipt, reading(), { rulesVersion: 'r-1', supplierNameGuess: 'Beispiel Bau GmbH & Co KG' });
    expect(await nameOf(env, receipt)).toMatchObject({ name: 'Beispiel Bau', field: { level: 'check', reasons: ['name_by_search'] } });
    const named = (await capture(env, samplePdf('named')))['receipt'];
    await storeModel(env, named, reading({ supplierName: { value: 'Ganz Anders AG', confidence: 0.9, reasons: ['grounded'] } }), { rulesVersion: 'r-1', supplierNameGuess: 'Beispiel Bau GmbH' });
    expect(await nameOf(env, named)).toMatchObject({ name: 'Ganz Anders AG' });
  });

  it('hands the own identity of the organization to every model request, once per command', async () => {
    await env.settings.save({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false });
    await capture(env, samplePdf('m1'));
    expect(env.port.started[0]).toMatchObject({ kind: 'model', own: OWN });
    // the inbox: two receipts that wait (read later)
    const one = (await capture(env, samplePdf('m2'), { readLater: true }))['receipt'];
    await capture(env, samplePdf('m3'), { readLater: true });
    env.port.started.length = 0;
    expect(await run(env, 'receipt.extract_inbox', {})).toMatchObject({ queued: 2 });
    expect(env.port.started.map((request) => (request.kind === 'model' ? request.own : undefined))).toEqual([OWN, OWN]);
    // a second reading
    await storeModel(env, one, reading());
    env.port.busy.clear();
    env.port.started.length = 0;
    await run(env, 'receipt.extract', { id: one['id'], replace: true });
    expect(env.port.started[0]).toMatchObject({ kind: 'model', own: OWN });
    expect(JSON.stringify(env.audit)).not.toMatch(/XX999|XX00OWN|Own Business/);
  });
});

describe('the description of the lines: the hint of the person and earlier receipts of the supplier (ADR-0057)', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
  });

  const newReceipt = async (extra: Record<string, unknown> = {}) => (await capture(env, samplePdf(`d${Math.random()}`), extra))['receipt'];
  const descriptions = async (receipt: Record<string, any>) => ((await run(env, 'receipt.get', { id: receipt['id'] }))['lines'] as { description: string }[]).map((line) => line.description);
  /** An earlier receipt of the same supplier (same VAT id) that is booked, with the given lines. */
  const earlier = async (lines: { description: string; net: number; tax: number }[]) => {
    const receipt = await newReceipt();
    await storeRules(env, receipt, reading());
    await env.receipts.replaceLines(receipt['id'], lines.map((line) => ({ ...line, accountId: null, taxCodeKey: null, asset: null })));
    await env.receipts.setStatus(receipt['id'], { status: 'imported' as never, reviewedBy: null, rejectedReason: null });
    return receipt;
  };
  const twoRates = reading({
    net: { value: 15000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    tax: { value: 2000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    gross: { value: 17000, confidence: 0.95, reasons: ['grounded', 'arithmetic_ok'] },
    taxBreakdown: { value: [{ rateBp: 1000, base: 10000, tax: 1000 }, { rateBp: 2000, base: 5000, tax: 1000 }], confidence: 0.95, reasons: ['grounded', 'arithmetic_ok', 'role_confirmed'] },
  });

  it('keeps the rate text without a hint and without history', async () => {
    const receipt = await newReceipt();
    await storeRules(env, receipt, reading());
    expect(await descriptions(receipt)).toEqual(['10 %']);
  });

  it('takes the hint as the description of a single line, cut to 300 characters', async () => {
    const receipt = await newReceipt({ extractionHint: 'Leasingrate Firmenauto' });
    await storeRules(env, receipt, reading());
    expect(await descriptions(receipt)).toEqual(['Leasingrate Firmenauto']);
  });

  it('ignores the hint when the proposal has several lines', async () => {
    const receipt = await newReceipt({ extractionHint: 'Leasingrate Firmenauto' });
    await storeRules(env, receipt, twoRates);
    expect(await descriptions(receipt)).toEqual(['10 %', '20 %']);
  });

  it('takes the descriptions of the same document earlier from the same supplier, position by position', async () => {
    await earlier([{ description: 'Leasingrate Juli', net: 10000, tax: 1000 }]);
    const receipt = await newReceipt();
    await storeRules(env, receipt, reading());
    expect(await descriptions(receipt)).toEqual(['Leasingrate Juli']);
    const second = await earlier([{ description: 'Leasingrate', net: 10000, tax: 1000 }, { description: 'Servicepaket', net: 5000, tax: 1000 }]);
    const third = await newReceipt();
    await storeRules(env, third, twoRates);
    expect(await descriptions(third)).toEqual(['Leasingrate', 'Servicepaket']);
    expect(second['id']).not.toBe(third['id']);
  });

  it('takes nothing from an earlier receipt with other amounts or an empty description', async () => {
    await earlier([{ description: 'Leasingrate', net: 9000, tax: 900 }]);
    await earlier([{ description: '10 %', net: 10000, tax: 1000 }]);
    const receipt = await newReceipt();
    await storeRules(env, receipt, reading());
    expect(await descriptions(receipt)).toEqual(['10 %']);
  });

  it('lets the hint win over the history', async () => {
    await earlier([{ description: 'Leasingrate Juli', net: 10000, tax: 1000 }]);
    const receipt = await newReceipt({ extractionHint: 'Leasing Sonderzahlung' });
    await storeRules(env, receipt, reading());
    expect(await descriptions(receipt)).toEqual(['Leasing Sonderzahlung']);
  });
});

describe('a receipt with several files (ADR-0065)', () => {
  const pdf = (text: string) => ({ fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) });

  it('hands the further pages to the rules, stores the files a run read, and counts the pages a run did not read', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('page-one')))['receipt'];
    await storeRules(env, receipt, reading());
    env.port.busy.clear();
    expect((await run(env, 'receipt.get', { id: receipt['id'] }))).toMatchObject({ unreadPages: 0, extraction: { fileIds: [receipt['files'][0].id] } });
    const two = await run(env, 'receipt.attach_file', { receiptId: receipt['id'], file: pdf('page-two') });
    const attachment = await run(env, 'receipt.attach_file', { receiptId: receipt['id'], file: pdf('delivery-note'), role: 'attachment' });
    expect(attachment['files'].map((file: { role: string }) => file.role)).toEqual(['page', 'page', 'attachment']);
    // nothing was read by adding the pages
    expect(attachment).toMatchObject({ status: 'needs_review', unreadPages: 1, extractionState: { jobRunning: false } });
    env.port.started.length = 0;
    // no model: the rules read again, all pages (not the attachment)
    await run(env, 'receipt.extract', { id: receipt['id'], replace: true });
    expect(env.port.started).toHaveLength(1);
    expect(env.port.started[0]).toMatchObject({ kind: 'rules', furtherPages: [{ fileId: two['files'][1].id, mimeType: 'application/pdf' }], replaces: expect.any(String) });
    // the job stores the run with the page it read; adding files did not change the state the reading was asked for
    const request = env.port.started[0] as { replaces: string };
    await run(env, 'receipt.store_extraction', {
      receiptId: receipt['id'], fileId: receipt['files'][0].id, furtherFileIds: [two['files'][1].id], method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 5, replaces: request.replaces, result: { status: 'read', prediction: reading() },
    }, user, 'job');
    expect(await run(env, 'receipt.get', { id: receipt['id'] })).toMatchObject({ unreadPages: 0, extraction: { method: 'rules', outcome: 'applied', fileIds: [receipt['files'][0].id, two['files'][1].id] } });
  });

  it('keeps a run as not applied when a page it read was moved to another receipt meanwhile', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('moving-one')))['receipt'];
    const two = await run(env, 'receipt.attach_file', { receiptId: receipt['id'], file: pdf('moving-two') });
    const moved = two['files'][1].id as string;
    await run(env, 'receipt.detach_file', { receiptId: receipt['id'], fileId: moved });
    const stored = await run(env, 'receipt.store_extraction', {
      receiptId: receipt['id'], fileId: receipt['files'][0].id, furtherFileIds: [moved], method: 'rules', pipelineVersion: 'text-rules-2', durationMs: 5, result: { status: 'read', prediction: reading() },
    }, user, 'job');
    expect(stored['outcome']).toBe('not_applied');
    expect(await run(env, 'receipt.get', { id: receipt['id'] })).toMatchObject({ status: 'inbox', extraction: { outcome: 'not_applied', fileIds: [receipt['files'][0].id] } });
  });

  it('merges, refuses to reopen the emptied receipt, and refuses what has no rule: a last file, a first page that is an attachment', async () => {
    const env = setup();
    const target = (await capture(env, samplePdf('target')))['receipt'];
    const source = (await capture(env, samplePdf('source')))['receipt'];
    env.port.busy.clear();
    expect((await refused(env, 'receipt.detach_file', { receiptId: target['id'], fileId: target['files'][0].id })).code).toBe('last_file');
    // a job is reading the other receipt
    env.port.busy.add(`${ORG}/${source['id']}`);
    expect((await refused(env, 'receipt.merge', { receiptId: target['id'], fromReceiptId: source['id'] })).code).toBe('job_running');
    env.port.busy.clear();
    const merged = await run(env, 'receipt.merge', { receiptId: target['id'], fromReceiptId: source['id'] });
    expect(merged['files']).toHaveLength(2);
    expect(await run(env, 'receipt.get', { id: source['id'] })).toMatchObject({ status: 'rejected', mergedInto: target['id'], files: [] });
    expect((await refused(env, 'receipt.reopen', { id: source['id'] })).code).toBe('merged_receipt');
    expect((await refused(env, 'receipt.arrange_files', { receiptId: target['id'], files: [{ fileId: merged['files'][0].id, role: 'attachment' }, { fileId: merged['files'][1].id, role: 'page' }] })).code).toBe('invalid_input');
    // the state a second reading was asked for does not change when files do
    expect((await run(env, 'receipt.arrange_files', { receiptId: target['id'], files: [{ fileId: merged['files'][1].id, role: 'page' }, { fileId: merged['files'][0].id, role: 'attachment' }] }))['files'][0].id).toBe(merged['files'][1].id);
  });

  it('refuses a late file for an open receipt, and an agent that hands in a new file nobody has seen', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('open-one')))['receipt'];
    expect((await refused(env, 'receipt.add_late_file', { receiptId: receipt['id'], file: pdf('late') })).code).toBe('wrong_status');
    await refused(env, 'receipt.add_late_file', { receiptId: receipt['id'] }); // neither a file nor another receipt
    const result = await env.executor.execute('receipt.add_late_file', { receiptId: receipt['id'], file: pdf('late') }, context(agent));
    // Held for approval only with a receipt that exists: `packages/db/src/receipt-files.db.test.ts`.
    expect(result).toMatchObject({ status: 'rejected', reason: 'preview_failed' });
    expect(JSON.stringify(result)).not.toContain(encodeBase64(samplePdf('late')).slice(0, 60));
  });
});

describe('the tax code of a line by the VAT category of a stored e-invoice (receipt.line_proposals)', () => {
  const invoice = (category: string, vatId = 'DE123456789'): StructuredInvoice => ({
    syntax: 'cii', specification: null, container: 'pdf', creditNote: false, number: 'RE-9', issueDate: '2026-11-20', currency: 'EUR', seller: { name: 'Far Ltd', vatId },
    deliveryDate: null, servicePeriod: null, dueDate: null, payment: { iban: null, reference: null }, lines: [{ name: 'Service', vatCategory: category, vatRateBp: 0 }],
    vatBreakdown: [{ category, rateBp: 0, basis: 10000, tax: 0 }], totals: { net: 10000, tax: 0, gross: 10000, payable: 10000 }, problems: [],
  });
  const proposalsOf = async (found: StructuredInvoice, history: { car?: boolean; taxCodeKey: string | null }[] = []) => {
    const env = setup({ readStructured: async () => found });
    const car = await env.ledger.createAccount({ key: 'car', name: 'car', kind: 'expense', defaultTaxCode: 'XX:vat.excl' });
    env.receipts.supplierHistory = async () =>
      history.map((entry, index) => ({
        id: `h${index}`, issueDate: '2026-10-20', createdAt: '2026-10-21T10:00:00Z', supplierName: null, supplierVatId: found.seller.vatId,
        lines: [{ position: 1, accountId: entry.car === true ? car.id : null, taxCodeKey: entry.taxCodeKey, net: 5000, tax: 0, description: null }],
      }));
    const receipt = (await capture(env, samplePdf('einvoice')))['receipt'];
    return run(env, 'receipt.line_proposals', { receiptId: receipt['id'] });
  };
  const fromDocument = (taxCodeKey: string) => ({ source: null, supplierReceipts: 0, mixed: false, lines: [{ position: 1, accountId: null, taxCodeKey, taxCodeSource: 'document' }] });
  const NONE = { source: null, supplierReceipts: 0, mixed: false, lines: [] };

  it('gives the usual reverse-charge code for AE of a foreign supplier, without any history', async () => {
    expect(await proposalsOf(invoice('AE'))).toEqual(fromDocument('XX:vat.foreign'));
  });

  it('gives an acquisition code for K', async () => {
    expect(await proposalsOf(invoice('K'))).toEqual(fromDocument('XX:vat.ic'));
  });

  it('gives nothing for a supplier of the own country and for other categories', async () => {
    expect(await proposalsOf(invoice('AE', 'XX999999'))).toEqual(NONE);
    for (const category of ['E', 'Z', 'O', 'S', 'G']) expect(await proposalsOf(invoice(category))).toEqual(NONE);
  });

  it('takes the reverse-charge code the history agrees on', async () => {
    expect(await proposalsOf(invoice('AE'), [{ taxCodeKey: 'XX:vat.foreign_excl' }])).toMatchObject({ source: 'history', supplierReceipts: 1, lines: [{ taxCodeKey: 'XX:vat.foreign_excl', taxCodeSource: 'document' }] });
    // a code of another kind is not taken for AE
    expect(await proposalsOf(invoice('AE'), [{ taxCodeKey: 'XX:vat.none' }])).toMatchObject({ lines: [{ taxCodeKey: 'XX:vat.foreign' }] });
  });

  it('takes the code without deduction where the category of the line excludes it', async () => {
    const result = await proposalsOf(invoice('AE'), [{ car: true, taxCodeKey: null }]);
    expect(result['lines']).toMatchObject([{ accountId: expect.any(String), taxCodeKey: 'XX:vat.foreign_excl', taxCodeSource: 'document' }]);
  });

  it('gives a receipt that a model or the rules read no code of this kind', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('read')))['receipt'];
    await storeRules(env, receipt, reading({ supplierVatId: { value: 'DE123456789', confidence: 0.95, reasons: ['grounded'] }, taxBreakdown: { value: [{ rateBp: 0, base: 10000, tax: 0 }], confidence: 0.9, reasons: ['grounded'] }, tax: { value: 0, confidence: 0.9, reasons: ['grounded'] }, gross: { value: 10000, confidence: 0.9, reasons: ['grounded'] } }));
    expect(await run(env, 'receipt.line_proposals', { receiptId: receipt['id'] })).toEqual(NONE);
  });
});
