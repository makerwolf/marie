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
import { proposeFromPrediction, type ModelPrediction } from './extraction.js';
import { InMemoryReceiptRepository } from './memory.js';
import { RECEIPT_STORE } from './repository.js';
import type { StructuredInvoice } from './structured.js';
import { resolveSupplierName } from './supplier-name.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...extra });
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => [code('XX:vat.std'), code('XX:vat.in', { direction: 'input' }), code('XX:vat.ic', { direction: 'input', category: 'intra_community', rate: 1000 })],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.supplyDate ?? input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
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
      net: { value: -10000, confidence: 0.5, reasons },
      tax: { value: -2000, confidence: 0.5, reasons },
      gross: { value: -12000, confidence: 0.5, reasons },
      taxBreakdown: { value: [{ rateBp: 2000, base: -10000, tax: -2000 }], confidence: 0.5, reasons: [...reasons, 'arithmetic_ok'] },
    },
  });
  it('turns amounts that are negative only by convention back to positive, and keeps the kind as it was decided', () => {
    const proposal = proposeFromPrediction(credit(['grounded', 'sign_inferred']), 'other', 'income');
    expect(proposal.kind).toBe('other');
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
  it('works once a model is set up (replace needed); without a model it is refused as before', async () => {
    const env = setup();
    const receipt = (await capture(env, samplePdf('x')))['receipt'];
    await storeRules(env, receipt, reading());
    expect((await refused(env, 'receipt.extract', { id: receipt['id'], replace: true })).code).toBe('no_provider');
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
