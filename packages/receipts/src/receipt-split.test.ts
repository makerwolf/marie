/**
 * One file with several documents (ADR-0066): `receipt.split` and `receipt.merge` with page ranges, the proposal of a first reading, and what the readers are asked for.
 * Over in-memory stores; a fake port stands in for the job and a fake page counter for the isolated PDF reader. Invented pages only.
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
} from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerReceiptCommands, type ExtractionPort, type ExtractionRequest, type ReceiptCommandOptions } from './commands.js';
import { EXTRACTION_SETTING_STORE, InMemoryExtractionSettingRepository } from './extraction-setting.js';
import type { ModelPrediction } from './extraction.js';
import { InMemoryReceiptRepository } from './memory.js';
import { RECEIPT_STORE } from './repository.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...extra });
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => [code('XX:vat.std'), code('XX:vat.in', { direction: 'input' }), code('XX:vat.ic', { direction: 'input', category: 'intra_community', rate: 1000 }), code('XX:vat.foreign', { direction: 'input', category: 'reverse_charge', rate: 2000 }), code('XX:vat.none', { direction: 'input', category: 'exempt', rate: 0 })],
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

const reading = (): ModelPrediction => ({
  fields: {
    documentNumber: { value: 'AB-1', confidence: 0.95, reasons: ['grounded'] },
    issueDate: { value: '2026-03-10', confidence: 0.95, reasons: ['grounded'] },
    gross: { value: 11000, confidence: 0.95, reasons: ['grounded'] },
  },
});

const PAGE_SETTINGS = { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm:1', trustedNetwork: false } as const;

describe('one file with several documents (ADR-0066)', () => {
  let env: Env;
  /** What the fake page counter says the PDF has; undefined: it cannot be counted. */
  let pages: number | undefined;
  beforeEach(() => {
    pages = 7;
    env = setup({ pageCount: async () => pages });
  });

  /** A receipt in the inbox whose file is a PDF of `pages` pages; nothing is read. */
  async function inboxReceipt(name = 'order'): Promise<Record<string, any>> {
    return (await capture(env, samplePdf(name), { morePages: true }))['receipt'];
  }
  /** Splits; the fake jobs are done at once (the real ones release the receipt when they end). */
  const split = async (receipt: Record<string, any>, ranges: { pageFrom: number; pageTo: number }[]) => {
    const result = await run(env, 'receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges });
    env.port.busy.clear();
    return result;
  };
  const get = (receiptId: string) => run(env, 'receipt.get', { id: receiptId });
  const range = (file: Record<string, any>) => [file['pageFrom'], file['pageTo']];

  describe('receipt.split', () => {
    it('keeps the first range, makes a receipt of every other and holds the same file in all of them', async () => {
      const receipt = await inboxReceipt();
      const result = await split(receipt, [
        { pageFrom: 1, pageTo: 2 },
        { pageFrom: 3, pageTo: 3 },
        { pageFrom: 5, pageTo: 7 },
      ]);
      expect(result['newReceipts']).toHaveLength(2);
      expect(result['receipt']).toMatchObject({ id: receipt['id'], status: 'inbox' });
      expect(range(result['receipt'].files[0])).toEqual([1, 2]);
      const second = await get(result['newReceipts'][0].id);
      const third = await get(result['newReceipts'][1].id);
      expect(second).toMatchObject({ status: 'inbox', direction: 'expense', supplierName: null });
      expect(range(second['files'][0])).toEqual([3, 3]);
      expect(range(third['files'][0])).toEqual([5, 7]);
      // one file, three receipts
      expect(second['files'][0].id).toBe(receipt['files'][0].id);
      expect(third['files'][0].id).toBe(receipt['files'][0].id);
      // the same bytes again: stored already, and every receipt that holds the file is named
      const again = await capture(env, samplePdf('order'), { morePages: true });
      expect(again).toMatchObject({ created: false, duplicateOf: receipt['id'] });
      expect(again['duplicateOfAll']).toEqual([receipt['id'], result['newReceipts'][0].id, result['newReceipts'][1].id]);
    });

    it('asks for a reading of every part, each with its own pages, and the first part replaces what a person entered', async () => {
      const receipt = await inboxReceipt();
      await run(env, 'receipt.update', { id: receipt['id'], supplierName: 'Entered by a person' });
      expect((await get(receipt['id']))['status']).toBe('needs_review');
      env.port.started.length = 0;
      const result = await split(receipt, [
        { pageFrom: 1, pageTo: 4 },
        { pageFrom: 5, pageTo: 7 },
      ]);
      const [first, second] = env.port.started;
      expect(env.port.started).toHaveLength(2);
      expect(first).toMatchObject({ kind: 'rules', receiptId: receipt['id'], pageFrom: 1, pageTo: 4 });
      expect(first?.replaces).toEqual(expect.any(String));
      expect(second).toMatchObject({ kind: 'rules', receiptId: result['newReceipts'][0].id, pageFrom: 5, pageTo: 7 });
      expect(second?.replaces).toBeUndefined();
    });

    it('asks the model when one is set up', async () => {
      await env.settings.save(PAGE_SETTINGS);
      const receipt = await inboxReceipt();
      await split(receipt, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 7 }]);
      expect(env.port.started.map((request) => [request.kind, request.pageFrom, request.pageTo])).toEqual([['model', 1, 3], ['model', 4, 7]]);
    });

    it('takes one range that is smaller than what the receipt holds: it keeps these pages and no receipt is made', async () => {
      const receipt = await inboxReceipt();
      const result = await split(receipt, [{ pageFrom: 2, pageTo: 3 }]);
      expect(result['newReceipts']).toEqual([]);
      expect(range(result['receipt'].files[0])).toEqual([2, 3]);
      // split again inside the pages it holds now
      const next = await split(result['receipt'], [{ pageFrom: 2, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }]);
      expect(next['newReceipts']).toHaveLength(1);
    });

    it('refuses ranges that overlap, are out of order, leave the pages of the file or change nothing', async () => {
      const receipt = await inboxReceipt();
      const codeOf = async (ranges: { pageFrom: number; pageTo: number }[]) => (await refused(env, 'receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges }))['code'];
      expect(await codeOf([{ pageFrom: 1, pageTo: 3 }, { pageFrom: 3, pageTo: 5 }])).toBe('page_range_invalid');
      expect(await codeOf([{ pageFrom: 4, pageTo: 5 }, { pageFrom: 1, pageTo: 2 }])).toBe('page_range_invalid');
      expect(await codeOf([{ pageFrom: 1, pageTo: 3 }, { pageFrom: 6, pageTo: 8 }])).toBe('page_range_invalid');
      expect(await codeOf([{ pageFrom: 3, pageTo: 2 }, { pageFrom: 6, pageTo: 7 }])).toBe('page_range_invalid');
      expect(await codeOf([{ pageFrom: 1, pageTo: 7 }])).toBe('invalid_input');
      // nothing happened
      expect(range((await get(receipt['id']))['files'][0])).toEqual([null, null]);
    });

    it('refuses a PDF that cannot be counted, a receipt that a job is reading and a receipt that is not open', async () => {
      const receipt = await inboxReceipt();
      const two = [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 7 }];
      pages = undefined;
      expect((await refused(env, 'receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges: two }))['code']).toBe('page_count_unavailable');
      pages = 7;
      env.port.busy.add(`${ORG}/${receipt['id']}`);
      expect((await refused(env, 'receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges: two }))['code']).toBe('job_running');
      env.port.busy.clear();
      await run(env, 'receipt.reject', { id: receipt['id'], reason: 'not wanted' });
      expect((await refused(env, 'receipt.split', { receiptId: receipt['id'], fileId: receipt['files'][0].id, ranges: two }))['code']).toBe('wrong_status');
      expect((await refused(env, 'receipt.split', { receiptId: receipt['id'], fileId: '00000000-0000-7000-8000-0000000000ff', ranges: two }))['code']).toBe('wrong_status');
    });

    it('refuses a file that is not a PDF', async () => {
      const photo = (await capture(env, sampleJpeg(3), { fileName: 'photo.jpg', morePages: true }))['receipt'];
      const refusal = await refused(env, 'receipt.split', { receiptId: photo['id'], fileId: photo['files'][0].id, ranges: [{ pageFrom: 1, pageTo: 1 }, { pageFrom: 2, pageTo: 2 }] });
      expect(refusal['code']).toBe('invalid_input');
    });
  });

  describe('receipt.merge, the way back', () => {
    async function threeParts() {
      const receipt = await inboxReceipt();
      const result = await split(receipt, [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }, { pageFrom: 5, pageTo: 7 }]);
      return { receipt, second: result['newReceipts'][0].id as string, third: result['newReceipts'][1].id as string };
    }

    it('joins the ranges that touch into one link', async () => {
      const { receipt, second } = await threeParts();
      const merged = await run(env, 'receipt.merge', { receiptId: receipt['id'], fromReceiptId: second });
      expect(merged['files']).toHaveLength(1);
      expect(range(merged['files'][0])).toEqual([1, 3]);
      expect(await get(second)).toMatchObject({ status: 'rejected', mergedInto: receipt['id'] });
    });

    it('drops the range when the pages are the whole file again', async () => {
      const receipt = await inboxReceipt();
      const result = await split(receipt, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 7 }]);
      const merged = await run(env, 'receipt.merge', { receiptId: receipt['id'], fromReceiptId: result['newReceipts'][0].id });
      expect(range(merged['files'][0])).toEqual([null, null]);
    });

    it('refuses to join ranges that do not touch', async () => {
      const { receipt, third } = await threeParts();
      const refusal = await refused(env, 'receipt.merge', { receiptId: receipt['id'], fromReceiptId: third });
      expect(refusal['code']).toBe('file_ranges_apart');
      expect(await get(third)).toMatchObject({ status: 'inbox' });
    });

    it('takes a link with its range to another receipt that does not hold the file (detach and add)', async () => {
      const { receipt, second } = await threeParts();
      await run(env, 'receipt.attach_file', { receiptId: receipt['id'], file: { fileName: 'delivery.pdf', contentBase64: encodeBase64(samplePdf('delivery')) } });
      const detached = await run(env, 'receipt.detach_file', { receiptId: receipt['id'], fileId: receipt['files'][0].id });
      const moved = await get(detached['newReceiptId']);
      expect(range(moved['files'][0])).toEqual([1, 2]);
      expect(await get(second)).toMatchObject({ status: 'inbox' });
    });

    it('arranging the files keeps the ranges', async () => {
      const { receipt } = await threeParts();
      const attached = await run(env, 'receipt.attach_file', { receiptId: receipt['id'], file: { fileName: 'delivery.pdf', contentBase64: encodeBase64(samplePdf('delivery')) } });
      const [one, two] = attached['files'];
      const arranged = await run(env, 'receipt.arrange_files', { receiptId: receipt['id'], files: [{ fileId: two.id, role: 'page' }, { fileId: one.id, role: 'page' }] });
      expect(arranged['files'].map(range)).toEqual([[null, null], [1, 2]]);
    });
  });

  describe('the proposal of a first reading', () => {
    const proposal = [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }];
    const storeProposal = (receipt: Record<string, any>, extra: Record<string, unknown> = {}) =>
      run(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-9', durationMs: 5, result: { status: 'read', prediction: { fields: {} } }, documentRanges: proposal, ...extra }, user, 'job');

    it('stores no values, leaves the receipt in the inbox and shows the ranges on the receipt', async () => {
      const receipt = await inboxReceipt();
      expect(await storeProposal(receipt)).toEqual({ outcome: 'not_applied', fieldsStored: 0 });
      const after = await get(receipt['id']);
      expect(after).toMatchObject({ status: 'inbox', supplierName: null, grossTotal: null, lines: [] });
      expect(after['extraction']).toMatchObject({ method: 'rules', outcome: 'not_applied', fields: [], documentRanges: proposal });
    });

    it('leaves documentRanges out of a run that found none', async () => {
      const receipt = await inboxReceipt();
      await run(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'text-rules-9', durationMs: 5, result: { status: 'read', prediction: reading() } }, user, 'job');
      expect((await get(receipt['id']))['extraction']).not.toHaveProperty('documentRanges');
    });

    it('refuses ranges that are out of order, a file that has a range already and a run of a model', async () => {
      const receipt = await inboxReceipt();
      expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'x', durationMs: 5, result: { status: 'read', prediction: { fields: {} } }, documentRanges: [{ pageFrom: 3, pageTo: 3 }, { pageFrom: 1, pageTo: 2 }] }, user, 'job'))['code']).toBe('page_range_invalid');
      expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'model', provider: 'ollama', model: 'm', modelDigest: null, pipelineVersion: 'x', durationMs: 5, result: { status: 'read', prediction: { fields: {} } }, documentRanges: proposal }, user, 'job'))['code']).toBe('invalid_input');
      const ranged = await split(receipt, [{ pageFrom: 1, pageTo: 3 }, { pageFrom: 4, pageTo: 7 }]);
      expect((await refused(env, 'receipt.store_extraction', { receiptId: receipt['id'], fileId: receipt['files'][0].id, method: 'rules', pipelineVersion: 'x', durationMs: 5, result: { status: 'read', prediction: { fields: {} } }, documentRanges: proposal }, user, 'job'))['code']).toBe('invalid_input');
      expect(ranged['newReceipts']).toHaveLength(1);
    });

    it('receipt.extract with asOneDocument asks the job to read the file as one document', async () => {
      const receipt = await inboxReceipt();
      await storeProposal(receipt);
      env.port.started.length = 0;
      await run(env, 'receipt.extract', { id: receipt['id'], asOneDocument: true });
      expect(env.port.started).toHaveLength(1);
      expect(env.port.started[0]).toMatchObject({ kind: 'rules', asOneDocument: true });
      env.port.busy.clear();
      env.port.started.length = 0;
      await run(env, 'receipt.extract', { id: receipt['id'] });
      expect(env.port.started[0]).not.toHaveProperty('asOneDocument');
    });

    it('is no reason to read the receipt again by itself: a receipt with a run is not asked for by a capture of the same bytes', async () => {
      const receipt = await inboxReceipt();
      await storeProposal(receipt);
      env.port.started.length = 0;
      await capture(env, samplePdf('order'));
      expect(env.port.started).toHaveLength(0);
    });
  });
});
