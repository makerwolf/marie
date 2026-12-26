import {
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type SourceRef, type TaxCode, type TaxPointInput } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, encodeBase64, sha256Hex } from '@marie/files';
import { concatBytes, sampleJpeg, samplePdf, samplePng, sampleXml, textBytes } from '@marie/files/testing';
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
import { registerReceiptCommands, type ReceiptCommandOptions } from './commands.js';
import type { StructuredInvoice } from './structured.js';
import { InMemoryReceiptRepository } from './memory.js';
import { RECEIPT_STORE } from './repository.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...extra });

/** A country that is not any real one: ten percent VAT, and a retention period of seven years from the end of the year. */
/** What the posting policy asked the country module about tax points. */
const asked: TaxPointInput[] = [];

const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => [code('XX:vat.std'), code('XX:vat.zero', { category: 'exempt', rate: 0 }), code('XX:vat.rc', { category: 'reverse_charge' }), code('XX:vat.in', { direction: 'input' }), code('XX:vat.out', { direction: 'output' }), code('XX:vat.none', { direction: 'output', category: 'outside_scope', rate: 0 })],
    taxPointDate: (input) => {
      asked.push(input);
      return { date: input.paymentDate, assumed: false, source };
    },
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => {
      const date = input.supplyDate ?? input.paymentDate;
      if (date < '2026-01-01' || date > '2030-12-31') throw new OutsideKnowledgeError('XX', date, '2026-01-01', '2030-12-31');
      return { date, assumed: false, source };
    },
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  forms: { lineLabels: () => ({}), dueDate: () => undefined, versions: () => [], finalize: () => ({ lines: [], problems: [], summary: [] }), exportFile: () => { throw new Error('not needed'); } },
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: (_type, relatesTo) => `${Number(relatesTo.slice(0, 4)) + 7}-12-31` },
  conformance: { fixtures: () => [] },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write', 'import:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['ledger:read', 'receipts:read', 'receipts:write']) };
const context = (actor: Actor, channel: CommandContext['channel'] = 'api', now = '2026-11-26T10:00:00Z'): CommandContext => ({ actor, channel, organizationId: ORG, now: new Date(now) });

function setup(options: ReceiptCommandOptions = {}) {
  const ledger = new InMemoryLedgerRepository();
  const receipts = new InMemoryReceiptRepository(ledger);
  const files = new InMemoryFileStore();
  const audit = new InMemoryAuditLog();
  const profiles = new InMemoryTaxProfileRepository();
  const fxRates = new InMemoryFxRateRepository();
  const banks = new InMemoryBankAccountRepository();
  const imports = new InMemoryImportRepository();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [TAX_PROFILE_STORE, profiles],
          [FX_RATE_STORE, fxRates],
          [BANK_ACCOUNT_STORE, banks],
          [IMPORT_STORE, imports],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
          [RECEIPT_STORE, receipts],
          [FILE_STORE, files],
          [FILE_ACCESS_LOG, new InMemoryFileAccessLog()],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerBookingCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerFxRateCommands(registry);
  registerReceiptCommands(registry, countries, options);
  return { ledger, receipts, files, audit, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user, channel: CommandContext['channel'] = 'api') => {
  const result = await env.executor.execute(name, input, context(actor, channel));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const capture = (env: Env, bytes: Uint8Array, extra: Record<string, unknown> = {}) =>
  run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(bytes), ...extra });

describe('receipt commands (in memory, toy country)', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  const id = (key: string) => (accounts[key] as Account).id;

  beforeEach(async () => {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['sales', 'income', undefined],
      ['bank', 'asset', 'bank'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
    ] as const) {
      accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
    }
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  });

  /** A receipt with data for one line, ready to book. */
  async function readyReceipt(extra: Record<string, unknown> = {}, bytes: Uint8Array = samplePdf(`r${Math.random()}`)) {
    const captured = await capture(env, bytes);
    const receiptId = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id: receiptId,
      supplierName: 'Paper Ltd',
      documentNumber: 'R-1',
      issueDate: '2026-03-10',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 10_00,
      grossTotal: 110_00,
      lines: [{ description: 'Printer paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }],
      ...extra,
    });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    return receiptId;
  }
  const book = (receiptId: string, extra: Record<string, unknown> = {}) =>
    run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', ...extra });
  const get = async (receiptId: string) => run(env, 'receipt.get', { id: receiptId });

  it('registers consistently with the scopes receipts:read, receipts:write and files:read', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().filter((c) => c.name.startsWith('receipt.')).map((c) => [c.name, [c.scope, c.risk]]));
    expect(byName).toEqual({
      'receipt.capture': ['receipts:write', 'draft'],
      'receipt.update': ['receipts:write', 'draft'],
      'receipt.set_note': ['receipts:write', 'draft'],
      'receipt.mark_ready': ['receipts:write', 'draft'],
      'receipt.reject': ['receipts:write', 'draft'],
      'receipt.reopen': ['receipts:write', 'draft'],
      // ADR-0044 slice 3: a document for a receipt that has none
      'receipt.attach_file': ['receipts:write', 'draft'],
      'receipt.book': ['receipts:write', 'draft'],
      // ADR-0070: the tax of an unpaid purchase, posted at once
      'receipt.book_owed_tax': ['ledger:post', 'book'],
      'receipt.owed_tax_open': ['receipts:read', 'read'],
      // ADR-0030: a retry of the model; and the command through which the job stores a run (refused on every channel but `job`)
      'receipt.extract': ['receipts:write', 'draft'],
      // ADR-0056: every receipt that waits in the inbox
      'receipt.extract_inbox': ['receipts:write', 'draft'],
      'receipt.store_extraction': ['receipts:write', 'draft'],
      // an import is not undone and an agent never does it alone
      'receipt.import': ['import:write', 'irreversible'],
      'receipt.import_open': ['import:write', 'irreversible'],
      'receipt.list': ['receipts:read', 'read'],
      'receipt.extraction_hints': ['receipts:read', 'read'],
      'receipt.get': ['receipts:read', 'read'],
      // ADR-0057: proposals from the supplier history, nothing stored
      'receipt.line_proposals': ['receipts:read', 'read'],
      // ADR-0057 section 3: the categories a model may choose from (job channel only)
      'receipt.category_candidates': ['receipts:read', 'read'],
      // pure arithmetic for the review screen: changes nothing
      'receipt.derive_amounts': ['receipts:read', 'read'],
      'receipt.get_file': ['files:read', 'read'],
      // ADR-0065: several files of a receipt
      'receipt.arrange_files': ['receipts:write', 'draft'],
      'receipt.merge': ['receipts:write', 'draft'],
      'receipt.detach_file': ['receipts:write', 'draft'],
      // ADR-0066: one file with several documents
      'receipt.split': ['receipts:write', 'draft'],
      'receipt.add_late_file': ['receipts:write', 'irreversible'],
    });
  });

  describe('capture', () => {
    it('stores the bytes, decides the type from the content and keeps the name as metadata only', async () => {
      const bytes = samplePng(3);
      const out = await capture(env, bytes, { fileName: '../../etc/rechnung.pdf‮.exe' });
      expect(out).toMatchObject({ created: true, duplicateOf: null });
      const receipt = out['receipt'];
      expect(receipt).toMatchObject({ status: 'inbox', kind: 'invoice', journalEntryId: null, lines: [], entries: [] });
      expect(receipt.files).toHaveLength(1);
      expect(receipt.files[0]).toMatchObject({ mimeType: 'image/png', originalName: 'rechnung.pdf.exe', sha256: sha256Hex(bytes), size: bytes.length, source: 'upload' });
      expect(JSON.stringify(receipt)).not.toContain('storageKey');
      expect(env.files.size).toBe(1);
      // retention comes from the country module, relative to the capture date
      expect(receipt.files[0].retainUntil).toBe('2033-12-31');
    });

    it('takes the source from the channel unless given', async () => {
      expect((await run(env, 'receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf('1')) }, agent, 'mcp'))['receipt'].files[0].source).toBe('mcp');
      expect((await capture(env, samplePdf('2'), { source: 'camera' }))['receipt'].files[0].source).toBe('camera');
      expect((await capture(env, samplePdf('3')))['receipt'].files[0].source).toBe('upload');
    });

    it('refuses what is not a PDF, JPEG, PNG or XML file, whatever the name says', async () => {
      const hostile = [concatBytes(textBytes('MZ'), new Uint8Array(100)), textBytes('<html><script>1</script></html>'), concatBytes(textBytes('PK\u0003\u0004'), new Uint8Array(20)), textBytes('Datum;Betrag\n01.02.2025;1,00\n')];
      for (const bytes of hostile) {
        expect(await refused(env, 'receipt.capture', { fileName: 'invoice.pdf', contentBase64: encodeBase64(bytes) })).toMatchObject({ reason: 'domain_error', code: 'unsupported_file_type' });
      }
      expect(env.files.size).toBe(0);
      expect(await refused(env, 'receipt.capture', { fileName: 'a.pdf', contentBase64: 'not base64!' })).toMatchObject({ code: 'invalid_encoding' });
      expect(await refused(env, 'receipt.capture', { fileName: 'a.pdf', contentBase64: '' })).toMatchObject({ reason: 'invalid_input' });
      for (const bytes of [sampleJpeg(), sampleXml()]) expect((await capture(env, bytes))['created']).toBe(true);
    });

    it('refuses files over the configured limit', async () => {
      const small = setup({ maxFileBytes: 200 });
      const big = concatBytes(samplePdf(), new Uint8Array(500));
      const result = await small.executor.execute('receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(big) }, context(user));
      expect(result).toMatchObject({ status: 'rejected' });
      expect(small.files.size).toBe(0);
    });

    it('does not store the same bytes twice: no second receipt, the result points to the first', async () => {
      const bytes = samplePdf('same');
      const first = await capture(env, bytes);
      const again = await capture(env, bytes, { fileName: 'other-name.pdf', source: 'mail' });
      expect(again).toMatchObject({ created: false, duplicateOf: first['receipt'].id });
      expect(again['receipt'].id).toBe(first['receipt'].id);
      expect(env.files.size).toBe(1);
      expect((await run(env, 'receipt.list', {}))['receipts']).toHaveLength(1);
      // the attempt is audited, with its outcome
      const events = env.audit.events(ORG).filter((event) => event.command === 'receipt.capture');
      expect(events).toHaveLength(2);
      expect(events[1]?.output).toMatchObject({ created: false, duplicateOf: first['receipt'].id });
    });

    it('audits what was offered (hash, size), not the document', async () => {
      const bytes = samplePdf('audit');
      await capture(env, bytes);
      const event = env.audit.events(ORG).find((candidate) => candidate.command === 'receipt.capture');
      expect(event?.input).toMatchObject({ fileName: 'scan.pdf', size: bytes.length, sha256: sha256Hex(bytes) });
      expect(JSON.stringify(event?.input)).not.toContain(encodeBase64(bytes));
    });
  });

  describe('review', () => {
    it('moves from inbox to needs_review when data is entered, and to ready when complete', async () => {
      const captured = await capture(env, samplePdf('flow'));
      const receiptId = captured['receipt'].id as string;
      const updated = await run(env, 'receipt.update', { id: receiptId, supplierName: 'Paper Ltd', issueDate: '2026-03-10' });
      expect(updated).toMatchObject({ status: 'needs_review', supplierName: 'Paper Ltd', issueDate: '2026-03-10' });
      const problems = await refused(env, 'receipt.mark_ready', { id: receiptId });
      expect(problems).toMatchObject({ reason: 'domain_error', code: 'not_ready' });
      expect(problems.details).toMatch(/currency/i);
      expect(problems.details).toMatch(/no lines/i);
      expect((await get(receiptId))['status']).toBe('needs_review');

      await run(env, 'receipt.update', { id: receiptId, currency: 'EUR', lines: [{ description: 'Paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      const ready = await run(env, 'receipt.mark_ready', { id: receiptId }, agent);
      expect(ready).toMatchObject({ status: 'ready', reviewedBy: { type: 'agent', id: 'a1' } });
      expect(ready['reviewedAt']).not.toBeNull();
      // idempotent
      expect(await run(env, 'receipt.mark_ready', { id: receiptId })).toMatchObject({ status: 'ready', reviewedBy: { type: 'agent', id: 'a1' } });
    });

    it('a change after review needs a new review; sums that differ are a warning, not a block', async () => {
      const receiptId = await readyReceipt();
      const changed = await run(env, 'receipt.update', { id: receiptId, netTotal: 100_50, lines: [{ description: 'Paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      expect(changed).toMatchObject({ status: 'needs_review', reviewedAt: null, reviewedBy: null });
      expect(changed['checks']).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'net_total_differs', severity: 'warning' })]));
      expect(await run(env, 'receipt.mark_ready', { id: receiptId })).toMatchObject({ status: 'ready' });
      // within one minor unit per line is rounding
      const rounded = await run(env, 'receipt.update', { id: receiptId, netTotal: 100_01 });
      expect((rounded['checks'] as Array<{ code: string }>).map((check) => check.code)).not.toContain('net_total_differs');
    });

    it('VAT a document shows and a code without tax does not deduct is no difference, as long as the gross amount fits', async () => {
      const receiptId = await readyReceipt();
      const codes = async (totals: { netTotal: number; taxTotal: number; grossTotal: number }, taxCodeKey: string) => {
        const changed = await run(env, 'receipt.update', { id: receiptId, ...totals, lines: [{ description: 'Paper', accountId: id('cost'), taxCodeKey, net: 110_00, tax: 0 }] });
        return (changed['checks'] as Array<{ code: string }>).map((check) => check.code).filter((code) => code.endsWith('_total_differs'));
      };
      const printed = { netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00 };
      expect(await codes(printed, 'XX:vat.zero')).toEqual([]);
      // not under a code that carries tax or makes the recipient owe it, and not when money is missing
      expect(await codes(printed, 'XX:vat.std')).toEqual(['net_total_differs', 'tax_total_differs']);
      expect(await codes(printed, 'XX:vat.rc')).toEqual(['net_total_differs', 'tax_total_differs']);
      expect(await codes({ netTotal: 110_00, taxTotal: 10_00, grossTotal: 120_00 }, 'XX:vat.zero')).toEqual(['tax_total_differs', 'gross_total_differs']);
    });

    it('checks accounts and dates when data is entered', async () => {
      const receiptId = (await capture(env, samplePdf('checks')))['receipt'].id as string;
      const line = (accountId: string) => ({ lines: [{ description: 'x', accountId, taxCodeKey: 'XX:vat.std', net: 100, tax: 10 }] });
      expect(await refused(env, 'receipt.update', { id: receiptId, ...line('00000000-0000-7000-8000-0000000000aa') })).toMatchObject({ code: 'unknown_account' });
      expect(await refused(env, 'receipt.update', { id: receiptId, ...line(id('sales')) })).toMatchObject({ code: 'invalid_input' });
      await env.ledger.setAccountActive(id('cost'), false);
      expect(await refused(env, 'receipt.update', { id: receiptId, ...line(id('cost')) })).toMatchObject({ code: 'inactive_account' });
      expect(await refused(env, 'receipt.update', { id: receiptId, serviceDateFrom: '2026-05-02', serviceDateTo: '2026-05-01' })).toMatchObject({ code: 'invalid_input' });
      expect(await refused(env, 'receipt.update', { id: receiptId })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'receipt.update', { id: '00000000-0000-7000-8000-0000000000aa', supplierName: 'x' })).toMatchObject({ code: 'not_found' });
    });

    it('lists and gets by status; reject keeps the receipt and reopen brings it back', async () => {
      const a = (await capture(env, samplePdf('a')))['receipt'].id as string;
      const b = (await capture(env, samplePdf('b')))['receipt'].id as string;
      const rejected = await run(env, 'receipt.reject', { id: b, reason: 'not for us' });
      expect(rejected).toMatchObject({ status: 'rejected', rejectedReason: 'not for us' });
      expect((await run(env, 'receipt.list', { status: 'inbox' }))['receipts'].map((r: { id: string }) => r.id)).toEqual([a]);
      expect((await run(env, 'receipt.list', { status: 'rejected' }))['receipts'].map((r: { id: string }) => r.id)).toEqual([b]);
      expect(await refused(env, 'receipt.update', { id: b, supplierName: 'x' })).toMatchObject({ code: 'wrong_status' });
      expect(await run(env, 'receipt.reopen', { id: b })).toMatchObject({ status: 'inbox', rejectedReason: null });
      await run(env, 'receipt.update', { id: b, supplierName: 'x' });
      await run(env, 'receipt.reject', { id: b, reason: 'again' });
      expect(await run(env, 'receipt.reopen', { id: b })).toMatchObject({ status: 'needs_review' });
      expect(await refused(env, 'receipt.reopen', { id: a })).toMatchObject({ code: 'wrong_status' });
      const page = await run(env, 'receipt.list', { limit: 1 });
      expect(page).toMatchObject({ nextAfterId: a });
    });
  });

  describe('booking', () => {
    it('makes a draft entry that points back to the receipt, and records the rate that was applied', async () => {
      const receiptId = await readyReceipt();
      const out = await book(receiptId);
      expect(out['entry']).toMatchObject({ status: 'draft', sourceType: 'receipt', entryDate: '2026-03-15' });
      expect(out['entry'].lines.every((line: { receiptId?: string }) => line.receiptId === receiptId)).toBe(true);
      expect(out['entry'].lines.reduce((sum: number, line: { amount: number }) => sum + line.amount, 0)).toBe(0);
      expect(out['entry'].lines).toHaveLength(3);
      expect(out['receipt']).toMatchObject({ status: 'ready', journalEntryId: out['entry'].id });
      expect(out['receipt'].lines[0]).toMatchObject({ rateBpSnapshot: 1000 });
      expect(out['receipt'].entries).toEqual([expect.objectContaining({ id: out['entry'].id, status: 'draft' })]);
      expect((await env.ledger.getEntry(out['entry'].id))?.sourceId).toBe(receiptId);
    });

    it('books on a second bank account when one is named, and refuses it with cash or when deactivated', async () => {
      await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
      const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
      const receiptId = await readyReceipt();
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'cash', bankAccountId: second.id })).toMatchObject({ code: 'bank_account_needs_bank_role' });
      await run(env, 'bank_account.update', { id: second.id, active: false });
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', bankAccountId: second.id })).toMatchObject({ code: 'bank_account_inactive' });
      await run(env, 'bank_account.update', { id: second.id, active: true });
      expect(await env.ledger.listEntries({ limit: 10 })).toEqual([]);
      const out = await book(receiptId, { bankAccountId: second.id });
      expect(out['entry'].lines.at(-1)).toMatchObject({ accountId: second.ledgerAccountId, amount: -110_00 });
      // another receipt without the id: the account with the role bank, as before
      const plain = await book(await readyReceipt());
      expect(plain['entry'].lines.at(-1)).toMatchObject({ accountId: id('bank'), amount: -110_00 });
    });

    it('refuses a receipt that is not ready, and booking twice', async () => {
      const captured = (await capture(env, samplePdf('early')))['receipt'].id as string;
      expect(await refused(env, 'receipt.book', { id: captured, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'wrong_status' });
      const receiptId = await readyReceipt();
      await book(receiptId);
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ reason: 'domain_error', code: 'already_booked' });
      expect(await env.ledger.listEntries({ limit: 10 })).toHaveLength(1);
    });

    it('tells the receipts with a booking draft from the others (bookingDraft)', async () => {
      const drafted = await readyReceipt({ supplierName: 'Drafted Ltd' });
      const open = await readyReceipt({ supplierName: 'Open Ltd' });
      const posted = await readyReceipt({ supplierName: 'Posted Ltd' });
      await book(drafted);
      await run(env, 'journal.post', { id: (await book(posted))['entry'].id });
      const ids = async (input: Record<string, unknown>) => (await run(env, 'receipt.list', input))['receipts'].map((receipt: { id: string }) => receipt.id);
      expect(await ids({ bookingDraft: true })).toEqual([drafted]);
      expect(await ids({ bookingDraft: false })).toEqual([open, posted]);
      expect(await ids({ status: 'ready', bookingDraft: false })).toEqual([open]);
      expect(await ids({ status: 'booked', bookingDraft: true })).toEqual([]);
      // none of them has an amount filter to fall out of; the date filter counts only within the choice
      const undated = await readyReceipt();
      await book(undated);
      expect(await run(env, 'receipt.list', { status: 'ready', bookingDraft: true, dateField: 'payment', from: '2026-01-01' })).toMatchObject({ receipts: [], withoutDate: 2 });
      expect(await run(env, 'receipt.list', { status: 'ready', bookingDraft: false, dateField: 'payment', from: '2026-01-01' })).toMatchObject({ receipts: [], withoutDate: 1 });
    });

    it('names the entry by the supplier and the number, or by the text that was given', async () => {
      const plain = await readyReceipt();
      expect((await book(plain)).entry.description).toBe('Paper Ltd R-1');
      const own = await readyReceipt();
      const given = await book(own, { description: '  Druckerpapier fürs Büro  ' });
      expect(given.entry.description).toBe('Druckerpapier fürs Büro');
    });

    it('refuses a blank or a too long booking text, and stores nothing', async () => {
      const receiptId = await readyReceipt();
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', description: '   ' })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x'.repeat(501) })).toMatchObject({ reason: 'invalid_input' });
      expect(await env.ledger.listEntries({ limit: 10 })).toHaveLength(0);
      expect((await book(receiptId, { description: 'x'.repeat(500) })).entry.description).toHaveLength(500);
    });

    it('is booked when its entry is posted, and then frozen', async () => {
      const receiptId = await readyReceipt();
      const { entry } = await book(receiptId);
      expect(await refused(env, 'receipt.update', { id: receiptId, supplierName: 'changed' })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'receipt.reject', { id: receiptId, reason: 'no' })).toMatchObject({ code: 'frozen' });
      await run(env, 'journal.post', { id: entry.id });
      const booked = await get(receiptId);
      expect(booked).toMatchObject({ status: 'booked', journalEntryId: entry.id });
      expect(booked['entries']).toEqual([expect.objectContaining({ id: entry.id, status: 'posted', sequenceNo: 1 })]);
      expect(await refused(env, 'receipt.update', { id: receiptId, supplierName: 'changed' })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'receipt.mark_ready', { id: receiptId })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-16', paymentAccount: 'bank' })).toMatchObject({ code: 'already_booked' });
      expect((await run(env, 'receipt.list', { status: 'booked' }))['receipts']).toHaveLength(1);
    });

    it('returns to ready when the draft is discarded, and can be booked again', async () => {
      const receiptId = await readyReceipt();
      const first = await book(receiptId);
      await run(env, 'journal.draft.discard', { id: first['entry'].id });
      expect(await get(receiptId)).toMatchObject({ status: 'ready', journalEntryId: null, entries: [] });
      // editable again, and bookable with another date
      await run(env, 'receipt.update', { id: receiptId, supplierName: 'Paper Ltd (corrected)' });
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const second = await book(receiptId, { paymentDate: '2026-03-20' });
      expect(second['entry'].entryDate).toBe('2026-03-20');
      await run(env, 'journal.post', { id: second['entry'].id });
      expect((await get(receiptId))['status']).toBe('booked');
    });

    it('returns to ready when the posted entry is reversed; the reversal stays visible', async () => {
      const receiptId = await readyReceipt();
      const { entry } = await book(receiptId);
      await run(env, 'journal.post', { id: entry.id });
      const reversal = await run(env, 'journal.reverse', { id: entry.id });
      const after = await get(receiptId);
      expect(after).toMatchObject({ status: 'ready', journalEntryId: null });
      expect(after['entries']).toEqual([
        expect.objectContaining({ id: entry.id, status: 'posted', reversesEntryId: null }),
        expect.objectContaining({ id: reversal['id'], status: 'posted', reversesEntryId: entry.id }),
      ]);
      // booking it again makes a new entry; the old pair stays
      await run(env, 'receipt.update', { id: receiptId, dueDate: '2026-04-10' });
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const again = await book(receiptId);
      expect(again['entry'].id).not.toBe(entry.id);
      expect((await get(receiptId))['entries']).toHaveLength(3);
    });

    it('books a credit note with reversed signs', async () => {
      const receiptId = await readyReceipt({ kind: 'credit_note', netTotal: 50_00, taxTotal: 5_00, grossTotal: 55_00, lines: [{ description: 'Refund', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 50_00, tax: 5_00 }] });
      asked.length = 0;
      const { entry, warnings } = await book(receiptId);
      expect(warnings).toEqual([]);
      // the date on the document is the invoice date; a negative line is a change of the consideration (ADR-0021)
      expect(asked).toEqual([expect.objectContaining({ side: 'input', invoiceDate: '2026-03-10', considerationChange: true })]);
      const amounts = Object.fromEntries(entry.lines.map((line: { accountId: string; amount: number }) => [line.accountId, line.amount]));
      expect(amounts[id('cost')]).toBe(-50_00);
      expect(amounts[id('vat_input')]).toBe(-5_00);
      expect(amounts[id('bank')]).toBe(55_00);
      expect(entry.lines.find((line: { accountId: string }) => line.accountId === id('cost')).tax).toMatchObject({ baseAmount: -50_00, amount: -5_00 });
      // amounts of a credit note are entered positive
      const negative = (await capture(env, samplePdf('neg')))['receipt'].id as string;
      await run(env, 'receipt.update', { id: negative, kind: 'credit_note', issueDate: '2026-03-10', currency: 'EUR', lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: -50_00, tax: -5_00 }] });
      expect(await refused(env, 'receipt.mark_ready', { id: negative })).toMatchObject({ code: 'not_ready' });
    });

    it('applies the posting policy: unknown tax codes and foreign currency are refused and nothing is left behind', async () => {
      const receiptId = await readyReceipt({ lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.nope', net: 100_00, tax: 0 }] });
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'tax_code_not_valid' });
      expect(await get(receiptId)).toMatchObject({ status: 'ready', journalEntryId: null });
      const foreign = (await capture(env, samplePdf('usd')))['receipt'].id as string;
      await run(env, 'receipt.update', { id: foreign, issueDate: '2026-03-10', currency: 'USD', lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100, tax: 10 }] });
      expect(await refused(env, 'receipt.mark_ready', { id: foreign })).toMatchObject({ code: 'not_ready' });
    });

    it('uses the end of the service period, else the issue date, as the supply date; and reports the posting warnings', async () => {
      const receiptId = await readyReceipt({ serviceDateFrom: '2026-02-01', serviceDateTo: '2026-02-28', lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 20_00 }] });
      const out = await book(receiptId);
      expect(out['warnings']).toEqual([expect.objectContaining({ code: 'tax_differs_from_rate' })]);
      expect(out['entry'].lines[0].tax.pointDate).toBe('2026-03-15');
    });
  });

  describe('line_proposals: category and tax code from the supplier history (ADR-0057)', () => {
    let travel: Account;
    beforeEach(async () => {
      travel = await env.ledger.createAccount({ key: 'travel', name: 'travel', kind: 'expense', defaultTaxCode: 'XX:vat.std' });
    });

    /** A booked receipt of a supplier with one line on a category. */
    async function bookedOf(supplier: Record<string, unknown>, date: string, category: Account = accounts['cost'] as Account, taxCodeKey: string | null = 'XX:vat.std', extra: Record<string, unknown> = {}) {
      const receiptId = await readyReceipt({ ...supplier, issueDate: date, lines: [{ description: 'x', accountId: category.id, taxCodeKey, net: 100_00, tax: 10_00 }], ...extra });
      const { entry } = await book(receiptId);
      await run(env, 'journal.post', { id: entry.id });
      return receiptId;
    }
    /** A receipt in review with one line without category and code. */
    async function openOf(supplier: Record<string, unknown>, extra: Record<string, unknown> = {}) {
      const captured = await capture(env, samplePdf(`o${Math.random()}`));
      const receiptId = captured['receipt'].id as string;
      await run(env, 'receipt.update', { id: receiptId, issueDate: '2026-06-01', currency: 'EUR', lines: [{ description: 'y', accountId: null, taxCodeKey: null, net: 50_00, tax: 5_00 }], ...supplier, ...extra });
      return receiptId;
    }
    const proposals = (receiptId: string) => run(env, 'receipt.line_proposals', { receiptId });
    const NONE = { source: null, supplierReceipts: 0, mixed: false, lines: [] };

    it('proposes category and code of an earlier booked receipt of the same VAT id, and stores nothing', async () => {
      await bookedOf({ supplierName: 'Paper Ltd', supplierVatId: 'XX 123' }, '2026-03-10');
      const open = await openOf({ supplierName: 'Other name', supplierVatId: 'xx123' });
      expect(await proposals(open)).toEqual({ source: 'history', supplierReceipts: 1, mixed: false, lines: [{ position: 1, accountId: id('cost'), taxCodeKey: 'XX:vat.std', taxCodeSource: 'history' }] });
      expect((await get(open))['lines'][0]).toMatchObject({ accountId: null, taxCodeKey: null });
    });

    it('uses the name without legal form when there is no VAT id, and counts an earlier receipt without VAT id when the new one has one', async () => {
      await bookedOf({ supplierName: 'Paper GmbH' }, '2026-03-10');
      expect(await proposals(await openOf({ supplierName: 'PAPER' }))).toMatchObject({ source: 'history', supplierReceipts: 1 });
      expect(await proposals(await openOf({ supplierName: 'Paper Ges.m.b.H.', supplierVatId: 'XX999' }))).toMatchObject({ source: 'history', supplierReceipts: 1 });
      expect(await proposals(await openOf({ supplierName: 'Papers' }))).toEqual(NONE);
    });

    it('does not count an earlier receipt with another VAT id, one in review or rejected, or one of the other direction', async () => {
      await bookedOf({ supplierName: 'Paper Ltd', supplierVatId: 'XX111' }, '2026-03-10');
      await readyReceipt({ supplierName: 'Paper Ltd', supplierVatId: 'XX222' }); // ready, not booked
      const rejected = await openOf({ supplierName: 'Paper Ltd', supplierVatId: 'XX222' });
      await run(env, 'receipt.reject', { id: rejected, reason: 'no' });
      expect(await proposals(await openOf({ supplierName: 'Paper Ltd', supplierVatId: 'XX222' }))).toEqual(NONE);
      const income = await openOf({ supplierName: 'Paper Ltd', supplierVatId: 'XX111' }, {});
      await run(env, 'receipt.update', { id: income, kind: 'other', direction: 'income' });
      expect(await proposals(income)).toEqual(NONE);
    });

    it('answers with nothing without a supplier and when no receipt counts', async () => {
      expect(await proposals(await openOf({}))).toEqual(NONE);
      expect(await proposals(await openOf({ supplierName: 'Nobody' }))).toEqual(NONE);
    });

    it('says mixed when the earlier receipts disagree, and proposes nothing', async () => {
      await bookedOf({ supplierName: 'Paper Ltd' }, '2026-03-10', accounts['cost'] as Account);
      await bookedOf({ supplierName: 'Paper Ltd' }, '2026-04-10', travel);
      const result = await proposals(await openOf({ supplierName: 'Paper Ltd' }));
      expect(result).toEqual({ source: 'history', supplierReceipts: 2, mixed: true, lines: [{ position: 1, accountId: null, taxCodeKey: null, taxCodeSource: null }] });
    });

    it('does not propose an archived category', async () => {
      await bookedOf({ supplierName: 'Paper Ltd' }, '2026-03-10', travel);
      await env.ledger.setAccountActive(travel.id, false);
      expect(await proposals(await openOf({ supplierName: 'Paper Ltd' }))).toMatchObject({ source: 'history', mixed: false, lines: [{ accountId: null, taxCodeKey: null }] });
    });

    it('falls back to the default tax code of the category when the earlier codes disagree, never for a line without tax', async () => {
      await bookedOf({ supplierName: 'Paper Ltd' }, '2026-03-10', travel, 'XX:vat.in');
      expect((await proposals(await openOf({ supplierName: 'Paper Ltd' })))['lines'][0]).toEqual({ position: 1, accountId: travel.id, taxCodeKey: 'XX:vat.in', taxCodeSource: 'history' });
      await bookedOf({ supplierName: 'Paper Ltd' }, '2026-04-10', travel, 'XX:vat.std');
      expect((await proposals(await openOf({ supplierName: 'Paper Ltd' })))['lines'][0]).toEqual({ position: 1, accountId: travel.id, taxCodeKey: 'XX:vat.std', taxCodeSource: 'history' });
      const noTax = await openOf({ supplierName: 'Paper Ltd' }, { lines: [{ description: 'y', accountId: null, taxCodeKey: null, net: 50_00, tax: 0 }] });
      expect((await proposals(noTax))['lines'][0]).toEqual({ position: 1, accountId: travel.id, taxCodeKey: null, taxCodeSource: null });
    });
  });

  describe('retention', () => {
    it('only ever moves later: with the issue date and with the booking', async () => {
      const receiptId = (await capture(env, samplePdf('ret')))['receipt'].id as string;
      const retain = async () => (await get(receiptId))['files'][0].retainUntil as string;
      expect(await retain()).toBe('2033-12-31'); // captured 2026
      await run(env, 'receipt.update', { id: receiptId, issueDate: '2025-03-01' });
      expect(await retain()).toBe('2033-12-31'); // an earlier issue date does not shorten it
      await run(env, 'receipt.update', { id: receiptId, issueDate: '2027-03-01' });
      expect(await retain()).toBe('2034-12-31');
      await run(env, 'receipt.update', { id: receiptId, issueDate: '2026-03-10', currency: 'EUR', lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100, tax: 10 }] });
      expect(await retain()).toBe('2034-12-31');
      await run(env, 'receipt.mark_ready', { id: receiptId });
      await book(receiptId, { paymentDate: '2028-01-15' });
      expect(await retain()).toBe('2035-12-31'); // the booking date gives a later result
    });
  });

  describe('the original file', () => {
    it('returns the bytes with type and hash, and refuses damaged or missing files', async () => {
      const bytes = samplePdf('file');
      const captured = await capture(env, bytes);
      const receiptId = captured['receipt'].id as string;
      const fileId = captured['receipt'].files[0].id as string;
      const out = await run(env, 'receipt.get_file', { receiptId });
      expect(out).toMatchObject({ fileId, name: 'scan.pdf', mimeType: 'application/pdf', sha256: sha256Hex(bytes), size: bytes.length });
      expect(new Uint8Array(Buffer.from(out['contentBase64'], 'base64'))).toEqual(bytes);
      expect(await run(env, 'receipt.get_file', { receiptId, fileId })).toMatchObject({ fileId });
      expect(await refused(env, 'receipt.get_file', { receiptId, fileId: '00000000-0000-7000-8000-0000000000aa' })).toMatchObject({ code: 'file_not_found' });
      expect(await refused(env, 'receipt.get_file', { receiptId: '00000000-0000-7000-8000-0000000000aa' })).toMatchObject({ code: 'file_not_found' });
      env.files.tamper(ORG, `${sha256Hex(bytes).slice(0, 2)}/${sha256Hex(bytes)}`, samplePdf('damaged'));
      expect(await refused(env, 'receipt.get_file', { receiptId })).toMatchObject({ code: 'blob_corrupt' });
    });

    it('is put back by a repeated upload when the store lost it (no second receipt)', async () => {
      const bytes = samplePdf('lost');
      const receiptId = (await capture(env, bytes))['receipt'].id as string;
      env.files.forget(ORG, `${sha256Hex(bytes).slice(0, 2)}/${sha256Hex(bytes)}`);
      expect(await refused(env, 'receipt.get_file', { receiptId })).toMatchObject({ code: 'blob_missing' });
      expect(await capture(env, bytes)).toMatchObject({ created: false, duplicateOf: receiptId });
      expect(await run(env, 'receipt.get_file', { receiptId })).toMatchObject({ sha256: sha256Hex(bytes) });
      expect((await run(env, 'receipt.list', {}))['receipts']).toHaveLength(1);
    });

    it('is a separate scope: receipts:read and receipts:write do not give the document', async () => {
      const receiptId = (await capture(env, samplePdf('scope')))['receipt'].id as string;
      expect(await refused(env, 'receipt.get_file', { receiptId }, agent)).toMatchObject({ reason: 'forbidden', details: 'missing scope files:read' });
      expect(env.registry.listFor(agent.scopes).map((command) => command.name)).not.toContain('receipt.get_file');
      expect(env.registry.listFor(agent.scopes).map((command) => command.name)).toEqual(expect.arrayContaining(['receipt.capture', 'receipt.book', 'receipt.get']));
      expect(await run(env, 'receipt.get', { id: receiptId }, agent)).toMatchObject({ id: receiptId });
    });
  });
  describe('import_open: a receipt of an open year from another system', () => {
    const importOpen = (extra: Record<string, unknown> = {}) => {
      const lines = [{ description: 'Printer paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }];
      return run(env, 'receipt.import_open', {
        sourceSystem: 'othersystem',
        sourceKind: 'voucher',
        sourceId: '7001',
        kind: 'invoice',
        supplierName: 'Paper Ltd',
        supplierVatId: null,
        documentNumber: 'R-9',
        issueDate: '2026-03-10',
        dueDate: null,
        currency: 'EUR',
        netTotal: 100_00,
        taxTotal: 10_00,
        grossTotal: 110_00,
        paymentHints: {},
        lines,
        relatesTo: '2026-03-10',
        file: { fileName: 'voucher.pdf', contentBase64: encodeBase64(samplePdf('import-open')) },
        ...extra,
      });
    };

    it('is an ordinary receipt: origin import, ready when it passes the checks of mark_ready, with its file and retention, and a reference', async () => {
      const made = await importOpen();
      expect(made).toMatchObject({ created: true, status: 'ready', problems: [], fileStored: true, fileShared: false, retentionBasis: 'record_date', retentionExpired: false });
      const receipt = await get(made['id']);
      expect(receipt).toMatchObject({ status: 'ready', origin: 'import', supplierName: 'Paper Ltd', reviewedBy: { type: 'user', id: 'u1' }, journalEntryId: null, checks: [] });
      expect(receipt['lines']).toEqual([expect.objectContaining({ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00, rateBpSnapshot: null })]);
      expect(receipt['files']).toEqual([expect.objectContaining({ source: 'import', mimeType: 'application/pdf', retainUntil: '2033-12-31' })]);
    });

    it('stores the supply period, refuses half or reversed periods, and a receipt without one keeps none', async () => {
      const made = await importOpen({ serviceDateFrom: '2026-02-01', serviceDateTo: '2026-02-28' });
      expect(await get(made['id'])).toMatchObject({ serviceDateFrom: '2026-02-01', serviceDateTo: '2026-02-28' });
      expect(await get((await importOpen({ sourceId: '7002' }))['id'])).toMatchObject({ serviceDateFrom: null, serviceDateTo: null });
      expect((await refused(env, 'receipt.import_open', { ...importInput(id('cost')), sourceId: '7003', serviceDateFrom: '2026-02-01' })).code).toBe('invalid_input');
      expect((await refused(env, 'receipt.import_open', { ...importInput(id('cost')), sourceId: '7004', serviceDateFrom: '2026-03-01', serviceDateTo: '2026-02-01' })).code).toBe('invalid_input');
    });

    it('with leaveInReview a receipt that passes the checks stays in needs_review, with no one marked as reviewer, and can be marked ready by a person', async () => {
      const made = await importOpen({ leaveInReview: true });
      expect(made).toMatchObject({ created: true, status: 'needs_review', problems: [] });
      expect(await get(made['id'])).toMatchObject({ status: 'needs_review', origin: 'import', reviewedBy: null });
      expect(await run(env, 'receipt.mark_ready', { id: made['id'] })).toMatchObject({ status: 'ready' });
    });

    it('with leaveInReview false, as without it, a receipt that passes the checks is ready', async () => {
      expect(await importOpen({ leaveInReview: false })).toMatchObject({ created: true, status: 'ready' });
    });

    it('is idempotent: the second call changes nothing and returns the status it has now', async () => {
      const first = await importOpen();
      await run(env, 'receipt.update', { id: first['id'], supplierName: 'Edited' });
      const second = await importOpen();
      expect(second).toMatchObject({ id: first['id'], created: false, status: 'needs_review', fileStored: false });
      expect(await get(first['id'])).toMatchObject({ supplierName: 'Edited', status: 'needs_review' });
      expect(env.files.size).toBe(1);
    });

    it('dated before what the country module knows, it is booked by the payment date alone (rateByPaymentDate), never together with a supply date; a captured receipt cannot ask for it', async () => {
      const made = await importOpen({ issueDate: '2025-12-10', relatesTo: '2026-03-15' });
      expect(made).toMatchObject({ created: true, status: 'ready' });
      // by the ordinary rule the supply date is the issue date, which the module does not know
      expect(await refused(env, 'receipt.book', { id: made['id'], paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'outside_knowledge' });
      expect(await refused(env, 'receipt.book', { id: made['id'], paymentDate: '2026-03-15', paymentAccount: 'bank', rateByPaymentDate: true, supplyDate: '2026-03-01' })).toMatchObject({ code: 'invalid_input' });
      const booked = await book(made['id'], { rateByPaymentDate: true });
      expect(booked['entry']).toMatchObject({ status: 'draft', entryDate: '2026-03-15' });
      await run(env, 'journal.post', { id: booked['entry'].id });
      expect(await get(made['id'])).toMatchObject({ status: 'booked', origin: 'import', issueDate: '2025-12-10' });
      // a receipt that was captured by MARIE follows the date of its supply
      expect(await refused(env, 'receipt.book', { id: await readyReceipt(), paymentDate: '2026-03-15', paymentAccount: 'bank', rateByPaymentDate: true })).toMatchObject({ code: 'invalid_input' });
    });

    it('rateByPaymentDate also serves a captured receipt dated before what the country module knows, but not one with a known date, and not a payment before it', async () => {
      const early = await readyReceipt({ issueDate: '2025-12-10' });
      expect(await refused(env, 'receipt.book', { id: early, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'outside_knowledge' });
      expect(await refused(env, 'receipt.book', { id: early, paymentDate: '2025-12-20', paymentAccount: 'bank', rateByPaymentDate: true })).toMatchObject({ code: 'payment_date_unknown_to_country' });
      const booked = await book(early, { rateByPaymentDate: true });
      expect(booked['entry']).toMatchObject({ status: 'draft', entryDate: '2026-03-15' });
      // the end of the service period is the supply date when there is one
      const known = await readyReceipt({ issueDate: '2025-12-10', serviceDateTo: '2026-01-05' });
      expect(await refused(env, 'receipt.book', { id: known, paymentDate: '2026-03-15', paymentAccount: 'bank', rateByPaymentDate: true })).toMatchObject({ code: 'invalid_input' });
    });

    it('can be edited, marked ready, booked and posted like any receipt, and rejected and reopened', async () => {
      const made = await importOpen();
      const edited = await run(env, 'receipt.update', { id: made['id'], documentNumber: 'R-9a' });
      expect(edited).toMatchObject({ status: 'needs_review', origin: 'import' });
      await run(env, 'receipt.mark_ready', { id: made['id'] });
      await run(env, 'receipt.reject', { id: made['id'], reason: 'wrong' });
      expect(await run(env, 'receipt.reopen', { id: made['id'] })).toMatchObject({ status: 'needs_review' });
      await run(env, 'receipt.mark_ready', { id: made['id'] });
      const booked = await book(made['id']);
      await run(env, 'journal.post', { id: booked['entry'].id });
      expect(await get(made['id'])).toMatchObject({ status: 'booked', origin: 'import' });
      expect((await refused(env, 'receipt.update', { id: made['id'], supplierName: 'x' })).code).toBe('frozen');
    });

    it('stays in review when the receipt does not pass the checks, with the problems named, and nothing is bypassed', async () => {
      const made = await importOpen({ lines: [{ description: 'Printer paper', accountId: id('cost'), taxCodeKey: null, net: 100_00, tax: 10_00 }] });
      expect(made).toMatchObject({ created: true, status: 'needs_review', problems: ['line_missing_tax_code'] });
      const receipt = await get(made['id']);
      expect(receipt).toMatchObject({ status: 'needs_review', reviewedBy: null });
      expect((await refused(env, 'receipt.book', { id: made['id'], paymentDate: '2026-03-15', paymentAccount: 'bank' })).code).toBe('wrong_status');
      expect((await refused(env, 'receipt.mark_ready', { id: made['id'] })).code).toBe('not_ready');
      // a receipt without lines, or without an issue date, is in review too
      expect(await importOpen({ sourceId: '7002', lines: [], file: undefined })).toMatchObject({ status: 'needs_review', problems: ['no_lines'] });
      expect(await importOpen({ sourceId: '7003', issueDate: null, file: undefined })).toMatchObject({ status: 'needs_review', problems: ['missing_issue_date'] });
    });

    it('refuses a category that is not an active expense account', async () => {
      expect((await refused(env, 'receipt.import_open', { ...importInput(id('sales')) })).code).toBe('invalid_input');
      await env.ledger.setAccountActive(id('cost'), false);
      expect((await refused(env, 'receipt.import_open', { ...importInput(id('cost')) })).code).toBe('inactive_account');
      // nothing was stored by the refusals
      expect((await run(env, 'receipt.list', { limit: 10 }))['receipts']).toHaveLength(0);
    });

    it('does not weaken the frozen receipts of closed years: receipt.import is still imported, frozen, and without a tax code', async () => {
      const frozen = await run(env, 'receipt.import', {
        sourceSystem: 'othersystem',
        sourceKind: 'voucher',
        sourceId: '5001',
        kind: 'invoice',
        supplierName: 'Old Ltd',
        supplierVatId: null,
        documentNumber: 'OLD-1',
        issueDate: '2024-03-10',
        dueDate: null,
        currency: 'EUR',
        netTotal: 100_00,
        taxTotal: 10_00,
        grossTotal: 110_00,
        paymentHints: {},
        lines: [{ description: 'Paper', accountId: id('cost'), net: 100_00, tax: 10_00, rateBp: 1000 }],
        relatesTo: '2024-03-10',
      });
      expect(await get(frozen['id'])).toMatchObject({ status: 'imported', origin: 'import', checks: [] });
      expect((await refused(env, 'receipt.update', { id: frozen['id'], supplierName: 'x' })).code).toBe('frozen');
      expect((await refused(env, 'receipt.mark_ready', { id: frozen['id'] })).code).toBe('frozen');
      expect((await refused(env, 'receipt.reject', { id: frozen['id'], reason: 'x' })).code).toBe('frozen');
    });

    it('is held for confirmation when an agent asks, like every import command', async () => {
      const result = await env.executor.execute('receipt.import_open', importInput(id('cost')), context({ ...agent, scopes: new Set([...agent.scopes, 'import:write']) }));
      expect(result.status).not.toBe('executed');
    });

    function importInput(accountId: string): Record<string, unknown> {
      return {
        sourceSystem: 'othersystem', sourceKind: 'voucher', sourceId: '9001', kind: 'invoice', supplierName: null, supplierVatId: null, documentNumber: null, issueDate: '2026-03-10', dueDate: null,
        currency: 'EUR', netTotal: 100, taxTotal: 10, grossTotal: 110, paymentHints: {}, lines: [{ description: 'x', accountId, taxCodeKey: 'XX:vat.std', net: 100, tax: 10 }], relatesTo: '2026-03-10',
      };
    }
  });
});

describe('receipt.capture with a structured e-invoice (ADR-0029)', () => {
  const found: StructuredInvoice = {
    syntax: 'cii',
    specification: 'urn:cen.eu:en16931:2017',
    container: 'pdf',
    creditNote: false,
    number: 'RE-1',
    issueDate: '2026-11-20',
    currency: 'EUR',
    seller: { name: 'Muster GmbH', vatId: 'ATU12345678' },
    deliveryDate: '2026-11-18',
    servicePeriod: null,
    dueDate: null,
    payment: { iban: null, reference: null },
    lines: [{ name: 'Paper', vatCategory: 'S', vatRateBp: 2000 }],
    vatBreakdown: [{ category: 'S', rateBp: 2000, basis: 10000, tax: 2000 }],
    totals: { net: 10000, tax: 2000, gross: 12000, payable: 12000 },
    problems: [{ code: 'amount_precision', message: 'three decimals' }],
  };

  it('proposes the values, ends in needs_review and says where they came from', async () => {
    const env = setup({ readStructured: async () => found });
    const result = await capture(env, samplePdf());
    expect(result['created']).toBe(true);
    const receipt = result['receipt'];
    expect(receipt['status']).toBe('needs_review');
    expect(receipt).toMatchObject({ supplierName: 'Muster GmbH', documentNumber: 'RE-1', grossTotal: 12000, serviceDateFrom: '2026-11-18', serviceDateTo: '2026-11-18' });
    expect(receipt['lines']).toHaveLength(1);
    expect(receipt['lines'][0]).toMatchObject({ net: 10000, tax: 2000, accountId: null, taxCodeKey: null });
    expect(receipt['extraction']).toMatchObject({ method: 'structured', syntax: 'cii', container: 'pdf', problems: [{ code: 'amount_precision' }] });
    expect(receipt['extraction']).not.toHaveProperty('result');
    // The file is kept for the period that follows the issue date (toy country: seven years from the year's end).
    expect(receipt['files'][0]['retainUntil']).toBe('2033-12-31');
    expect((await run(env, 'receipt.get', { id: receipt['id'] }))['extraction']).toMatchObject({ syntax: 'cii' });
  });

  it('adds a problem when the lines are not taken', async () => {
    const env = setup({ readStructured: async () => ({ ...found, problems: [{ code: 'breakdown_differs_from_totals', message: 'x' }] }) });
    const receipt = (await capture(env, samplePdf()))['receipt'];
    expect(receipt['lines']).toEqual([]);
    expect(receipt['extraction']['problems'].map((problem: { code: string }) => problem.code)).toEqual(['breakdown_differs_from_totals', 'lines_not_taken']);
  });

  it('stores the file as before when the reader finds nothing or throws', async () => {
    for (const readStructured of [async () => undefined, async (): Promise<StructuredInvoice> => Promise.reject(new Error('broken'))]) {
      const env = setup({ readStructured });
      const result = await capture(env, samplePdf());
      expect(result['created']).toBe(true);
      expect(result['receipt']).toMatchObject({ status: 'inbox', extraction: null, lines: [] });
    }
  });

  it('leaves the duplicate path alone: the reader is not asked again', async () => {
    let calls = 0;
    const env = setup({ readStructured: async () => (++calls, found) });
    const first = await capture(env, samplePdf());
    const second = await capture(env, samplePdf());
    expect(second).toMatchObject({ created: false, duplicateOf: first['receipt']['id'] });
    expect(calls).toBe(1);
    expect(second['receipt']['extraction']).toMatchObject({ syntax: 'cii' });
  });

  it('proposes a credit note as such', async () => {
    const env = setup({ readStructured: async () => ({ ...found, creditNote: true }) });
    expect((await capture(env, samplePdf()))['receipt']).toMatchObject({ kind: 'credit_note', grossTotal: 12000 });
  });

  describe('the buyer of the e-invoice', () => {
    const named = (vatId: string | null): StructuredInvoice => ({ ...found, buyer: { name: 'Kunde', vatId } });
    const codes = async (env: ReturnType<typeof setup>, receipt: { id: string }): Promise<string[]> =>
      (await run(env, 'receipt.get', { id: receipt.id }))['checks'].map((check: { code: string }) => check.code);

    it('warns when the buyer VAT id differs from the own one', async () => {
      const env = setup({ readStructured: async () => named('ATU99999999'), ownVatId: async () => 'ATU 12345678' });
      const receipt = (await capture(env, samplePdf()))['receipt'];
      expect(receipt['extraction']['problems'].map((problem: { code: string }) => problem.code)).toContain('buyer_not_organization');
      expect(await codes(env, receipt)).toContain('buyer_not_organization');
      expect(receipt['checks'].find((check: { code: string }) => check.code === 'buyer_not_organization')).toMatchObject({ severity: 'warning' });
    });

    it('is quiet when the ids are the same after normalising, or when either side has none', async () => {
      for (const [theirs, ours] of [['atu12345678', 'ATU 12345678'], [null, 'ATU12345678'], ['ATU12345678', null]] as const) {
        const env = setup({ readStructured: async () => named(theirs), ownVatId: async () => ours });
        const receipt = (await capture(env, samplePdf()))['receipt'];
        expect(await codes(env, receipt)).not.toContain('buyer_not_organization');
      }
      const env = setup({ readStructured: async () => named('ATU99999999') });
      expect(await codes(env, (await capture(env, samplePdf()))['receipt'])).not.toContain('buyer_not_organization');
    });
  });

  it('redacts receipt document contents from audit log outputs on receipt.capture and receipt.extract', async () => {
    const env = setup({
      readStructured: async () => ({
        ...found,
        seller: { name: 'Secret Supplier GmbH', vatId: 'ATU99999999' },
        documentNumber: 'INV-SECRET-99',
        iban: 'AT611904300234573201',
        paymentReference: 'REF-SECRET',
      }),
    });
    const first = await capture(env, samplePdf('audit-redact-1'));
    const duplicate = await capture(env, samplePdf('audit-redact-1'));
    expect(duplicate.created).toBe(false);

    const events = env.audit.events(ORG).filter((e) => e.command === 'receipt.capture');
    expect(events).toHaveLength(2);
    for (const event of events) {
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain('Secret Supplier GmbH');
      expect(serialized).not.toContain('INV-SECRET-99');
      expect(serialized).not.toContain('AT611904300234573201');
      expect(serialized).not.toContain('REF-SECRET');
    }
  });

  describe('the hint of the person for the model reading', () => {
    it('is stored trimmed by capture, empty is none, 201 characters are refused, and the audit log keeps only that there was one', async () => {
      const env = setup();
      const first = await capture(env, samplePdf('hint-1'), { extractionHint: '  Tankrechnung Firmenauto  ' });
      expect(first['receipt']['extractionHint']).toBe('Tankrechnung Firmenauto');
      expect((await run(env, 'receipt.get', { id: first['receipt']['id'] }))['extractionHint']).toBe('Tankrechnung Firmenauto');
      expect((await capture(env, samplePdf('hint-2'), { extractionHint: '   ' }))['receipt']['extractionHint']).toBeNull();
      expect((await capture(env, samplePdf('hint-3')))['receipt']['extractionHint']).toBeNull();
      expect((await capture(env, samplePdf('hint-4'), { extractionHint: 'x'.repeat(200) }))['receipt']['extractionHint']).toHaveLength(200);
      await refused(env, 'receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf('hint-5')), extractionHint: 'x'.repeat(201) });
      const events = env.audit.events(ORG).filter((event) => event.command === 'receipt.capture');
      expect(JSON.stringify(events)).not.toContain('Tankrechnung');
    });

    it('is changed by update without a new status and without any reading; null clears it', async () => {
      const env = setup();
      const receipt = (await capture(env, samplePdf('hint-6')))['receipt'];
      expect(receipt['status']).toBe('inbox');
      const set = await run(env, 'receipt.update', { id: receipt['id'], extractionHint: ' Hosting für die Website ' });
      expect(set).toMatchObject({ extractionHint: 'Hosting für die Website', status: 'inbox' });
      await run(env, 'receipt.update', { id: receipt['id'], supplierName: 'A' });
      const ready = await run(env, 'receipt.get', { id: receipt['id'] });
      expect(ready['status']).toBe('needs_review');
      expect(ready['extractionHint']).toBe('Hosting für die Website');
      expect((await run(env, 'receipt.update', { id: receipt['id'], extractionHint: null }))['extractionHint']).toBeNull();
      expect((await run(env, 'receipt.update', { id: receipt['id'], extractionHint: '  ' }))['extractionHint']).toBeNull();
      await refused(env, 'receipt.update', { id: receipt['id'], extractionHint: 'x'.repeat(201) });
    });

    it('is ignored at capture and refused at update for a structured e-invoice (no model reads it)', async () => {
      const env = setup({ readStructured: async () => found });
      const receipt = (await capture(env, samplePdf('hint-7'), { extractionHint: 'Hosting' }))['receipt'];
      expect(receipt['extractionHint']).toBeNull();
      const result = await refused(env, 'receipt.update', { id: receipt['id'], extractionHint: 'Hosting' });
      expect(JSON.stringify(result)).toContain('structured_run');
      expect((await run(env, 'receipt.update', { id: receipt['id'], extractionHint: null }))['extractionHint']).toBeNull();
    });

    it('is given back to the job by receipt.category_candidates, which the audit log keeps as a flag', async () => {
      const env = setup();
      const receipt = (await capture(env, samplePdf('hint-8'), { extractionHint: 'Tankrechnung' }))['receipt'];
      const out = await env.executor.execute('receipt.category_candidates', { receiptId: receipt['id'] }, context(user, 'job'));
      expect(out).toMatchObject({ status: 'executed', output: { extractionHint: 'Tankrechnung' } });
      expect(JSON.stringify(env.audit.events(ORG).filter((event) => event.command === 'receipt.category_candidates'))).not.toContain('Tankrechnung');
    });
  });

  describe('receipt.extraction_hints (the hints used before)', () => {
    const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    const hintsOf = async (env: Env, input: Record<string, unknown> = {}) => ((await run(env, 'receipt.extraction_hints', input))['hints'] as Array<{ text: string; count: number }>);

    it('lists each text once with its count: most used first, ties by the newest receipt, none for receipts without a hint', async () => {
      const env = setup();
      const a = await capture(env, samplePdf('eh-1'), { extractionHint: 'Parkbeleg' });
      await later();
      await capture(env, samplePdf('eh-2'), { extractionHint: 'Hosting' });
      await later();
      await capture(env, samplePdf('eh-3'), { extractionHint: 'Tankrechnung' });
      await later();
      await capture(env, samplePdf('eh-4'), { extractionHint: 'Parkbeleg' });
      await capture(env, samplePdf('eh-5'));
      await later();
      await capture(env, samplePdf('eh-6'), { extractionHint: 'parkbeleg' });
      expect(await hintsOf(env)).toEqual([
        { text: 'Parkbeleg', count: 2 },
        { text: 'parkbeleg', count: 1 },
        { text: 'Tankrechnung', count: 1 },
        { text: 'Hosting', count: 1 },
      ]);
      expect(await hintsOf(env, { limit: 2 })).toHaveLength(2);
      // a hint no receipt holds any more is gone
      await run(env, 'receipt.update', { id: a['receipt']['id'], extractionHint: null });
      expect((await hintsOf(env)).find((hint) => hint.text === 'Parkbeleg')?.count).toBe(1);
    });

    it('is empty without hints, refuses a limit above 100, and the audit log never holds the texts', async () => {
      const env = setup();
      expect(await hintsOf(env)).toEqual([]);
      await capture(env, samplePdf('eh-7'), { extractionHint: 'Geheimer Hinweis' });
      await hintsOf(env);
      await refused(env, 'receipt.extraction_hints', { limit: 101 });
      expect(JSON.stringify(env.audit.events(ORG))).not.toContain('Geheimer');
    });

    it('needs receipts:read', async () => {
      const env = setup();
      const result = await env.executor.execute('receipt.extraction_hints', {}, context({ ...user, scopes: new Set(['ledger:read']) }));
      expect(result.status).toBe('rejected');
    });
  });

  it('falls back to capture date retention when issueDate triggers OutsideKnowledgeError', async () => {
    const ledger = new InMemoryLedgerRepository();
    const receipts = new InMemoryReceiptRepository(ledger);
    const files = new InMemoryFileStore();
    const audit = new InMemoryAuditLog();
    const countries = new CountryRegistry();
    countries.register({
      ...toy,
      retention: {
        retainUntil: (_type, relatesTo) => {
          if (relatesTo < '2026-01-01') throw new OutsideKnowledgeError('XX', relatesTo, '2026-01-01', '2030-12-31');
          return `${Number(relatesTo.slice(0, 4)) + 7}-12-31`;
        },
      },
    });
    const organizations = new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' });
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries, { readStructured: async () => ({ ...found, issueDate: '2020-01-15' }) });
    const exec = new CommandExecutor({
      registry,
      unitOfWork: {
        run: (_c, work) =>
          work({
            audit,
            pending: new InMemoryPendingActionStore(),
            actAs: () => undefined,
            tx: new StoreRegistryHandle([
              [RECEIPT_STORE, receipts],
              [FILE_STORE, files],
              [LEDGER_STORE, ledger],
              [ORGANIZATION_STORE, organizations],
              [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
              [BANK_ACCOUNT_STORE, new InMemoryBankAccountRepository()],
              [IMPORT_STORE, new InMemoryImportRepository()],
              [FILE_ACCESS_LOG, new InMemoryFileAccessLog()],
            ]),
            newId: () => crypto.randomUUID(),
          }),
      },
    });
    const cap = await exec.execute(
      'receipt.capture',
      { fileName: 'old-einv.pdf', contentBase64: encodeBase64(samplePdf('old-einv')) },
      context(user),
    );
    expect(cap).toMatchObject({ status: 'executed' });
    if (cap.status !== 'executed') return;
    const capOut = cap.output as Record<string, any>;
    expect(capOut['receipt']['files'][0]['retainUntil']).toBe('2033-12-31');

    // Updating issueDate to a pre-knowledge date also falls back instead of crashing.
    const upd = await exec.execute('receipt.update', { id: capOut['receipt']['id'], issueDate: '2019-06-01' }, context(user));
    expect(upd).toMatchObject({ status: 'executed' });
  });

  it('rejects receipt.capture at schema validation when contentBase64 is omitted', async () => {
    const env = setup();
    const missing = await env.executor.execute('receipt.capture', { fileName: 'missing.pdf' }, context(agent, 'mcp'));
    expect(missing).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
  });
});

describe('income receipts (ADR-0045, slice 1)', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  const id = (key: string) => (accounts[key] as Account).id;

  beforeEach(async () => {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['sales', 'income', undefined],
      ['bank', 'asset', 'bank'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
    ] as const) {
      accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
    }
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  });

  const incomeLine = (extra: Record<string, unknown> = {}) => ({ description: 'Payout', accountId: id('sales'), taxCodeKey: 'XX:vat.out', net: 100_00, tax: 10_00, ...extra });
  async function incomeReceipt(extra: Record<string, unknown> = {}, captureExtra: Record<string, unknown> = {}) {
    const captured = await capture(env, samplePdf(`i${Math.random()}`), { direction: 'income', ...captureExtra });
    const receiptId = captured['receipt'].id as string;
    await run(env, 'receipt.update', { id: receiptId, supplierName: 'Platform Inc', documentNumber: 'P-1', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00, lines: [incomeLine()], ...extra });
    return receiptId;
  }
  const codes = async (receiptId: string) => (await run(env, 'receipt.get', { id: receiptId }))['checks'].map((check: { code: string }) => check.code);

  describe('capture and the kind', () => {
    it('takes expense as the direction and invoice as the kind unless told otherwise; income starts as other', async () => {
      expect((await capture(env, samplePdf('a')))['receipt']).toMatchObject({ direction: 'expense', kind: 'invoice' });
      expect((await capture(env, samplePdf('b'), { direction: 'income' }))['receipt']).toMatchObject({ direction: 'income', kind: 'other' });
      expect((await capture(env, samplePdf('c'), { direction: 'income', kind: 'self_billing' }))['receipt']).toMatchObject({ direction: 'income', kind: 'self_billing' });
    });

    it('refuses a kind the direction does not offer, at capture and at update', async () => {
      const file = (name: string) => ({ fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf(name)) });
      expect(await refused(env, 'receipt.capture', { ...file('d'), direction: 'income', kind: 'invoice' })).toMatchObject({ code: 'kind_not_for_direction' });
      expect(await refused(env, 'receipt.capture', { ...file('e'), direction: 'income', kind: 'credit_note' })).toMatchObject({ code: 'kind_not_for_direction' });
      expect(await refused(env, 'receipt.capture', { ...file('f'), kind: 'self_billing' })).toMatchObject({ code: 'kind_not_for_direction' });
      const expense = (await capture(env, samplePdf('g')))['receipt'].id;
      expect(await refused(env, 'receipt.update', { id: expense, kind: 'self_billing' })).toMatchObject({ code: 'kind_not_for_direction' });
      const income = (await capture(env, samplePdf('h'), { direction: 'income' }))['receipt'].id;
      expect(await refused(env, 'receipt.update', { id: income, kind: 'till_receipt' })).toMatchObject({ code: 'kind_not_for_direction' });
    });

    it('is listed with its direction and filtered by it', async () => {
      const expense = (await capture(env, samplePdf('i')))['receipt'].id;
      const income = (await capture(env, samplePdf('j'), { direction: 'income' }))['receipt'].id;
      const all = (await run(env, 'receipt.list', {}))['receipts'];
      expect(all.map((receipt: { id: string; direction: string }) => [receipt.id, receipt.direction])).toEqual([[expense, 'expense'], [income, 'income']]);
      expect((await run(env, 'receipt.list', { direction: 'income' }))['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([income]);
      expect((await run(env, 'receipt.list', { direction: 'expense' }))['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([expense]);
    });
  });

  describe('changing the direction', () => {
    it('keeps description and amounts, drops category, tax code and asset choice, and goes back to needs_review', async () => {
      const receiptId = (await capture(env, samplePdf('k')))['receipt'].id as string;
      await run(env, 'receipt.update', {
        id: receiptId,
        supplierName: 'Paper Ltd',
        issueDate: '2026-03-10',
        currency: 'EUR',
        lines: [{ description: 'Paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }],
      });
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const changed = await run(env, 'receipt.update', { id: receiptId, direction: 'income' });
      expect(changed).toMatchObject({ direction: 'income', kind: 'other', status: 'needs_review', reviewedBy: null });
      expect(changed['lines']).toEqual([expect.objectContaining({ description: 'Paper', net: 100_00, tax: 10_00, accountId: null, taxCodeKey: null, asset: null })]);
      // and back: a kind that fits only the old direction becomes the default of the new one
      expect((await run(env, 'receipt.update', { id: receiptId, kind: 'self_billing' }))['kind']).toBe('self_billing');
      expect(await run(env, 'receipt.update', { id: receiptId, direction: 'expense' })).toMatchObject({ direction: 'expense', kind: 'invoice' });
    });

    it('takes new lines and a fitting kind in the same call, and checks them against the new direction', async () => {
      const receiptId = (await capture(env, samplePdf('l')))['receipt'].id as string;
      expect(await refused(env, 'receipt.update', { id: receiptId, direction: 'income', lines: [{ description: 'x', accountId: id('cost'), taxCodeKey: 'XX:vat.out', net: 100, tax: 10 }] })).toMatchObject({ code: 'invalid_input' });
      expect(await refused(env, 'receipt.update', { id: receiptId, direction: 'income', kind: 'invoice' })).toMatchObject({ code: 'kind_not_for_direction' });
      const out = await run(env, 'receipt.update', { id: receiptId, direction: 'income', kind: 'self_billing', lines: [incomeLine()] });
      expect(out).toMatchObject({ direction: 'income', kind: 'self_billing' });
      expect(out['lines'][0]).toMatchObject({ accountId: id('sales'), taxCodeKey: 'XX:vat.out' });
      // an expense receipt takes only expense categories, as before
      const expense = (await capture(env, samplePdf('m')))['receipt'].id as string;
      expect(await refused(env, 'receipt.update', { id: expense, lines: [incomeLine()] })).toMatchObject({ code: 'invalid_input' });
    });

    it('is refused once the receipt has a booking draft or is booked', async () => {
      const receiptId = await incomeReceipt();
      await run(env, 'receipt.mark_ready', { id: receiptId });
      await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
      expect(await refused(env, 'receipt.update', { id: receiptId, direction: 'expense' })).toMatchObject({ code: 'frozen' });
    });
  });

  describe('checks', () => {
    it('wants an output tax code (a code for both is fine), an income category, and refuses an asset', async () => {
      const inputCode = await incomeReceipt({ lines: [incomeLine({ taxCodeKey: 'XX:vat.in' })] });
      expect(await codes(inputCode)).toContain('line_tax_code_not_output');
      expect(await refused(env, 'receipt.mark_ready', { id: inputCode })).toMatchObject({ code: 'not_ready' });
      const both = await incomeReceipt({ lines: [incomeLine({ taxCodeKey: 'XX:vat.std' })] });
      expect(await codes(both)).not.toContain('line_tax_code_not_output');
      const asset = { designation: 'Laptop', assetClass: 'x', inServiceDate: '2026-03-10', usefulLifeYears: 3 };
      expect(await refused(env, 'receipt.update', { id: both, lines: [incomeLine({ asset })] })).toMatchObject({ code: 'asset_on_income_receipt' });
    });

    it('a foreign currency is no error for income any more; the tax stated in the base currency belongs to a foreign receipt', async () => {
      const receiptId = await incomeReceipt({ currency: 'USD', statedTaxBase: 9_00, lines: [incomeLine()], netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00 });
      expect(await codes(receiptId)).not.toContain('income_receipt_foreign_currency');
      await run(env, 'receipt.mark_ready', { id: receiptId });
      expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ statedTaxBase: 9_00, currency: 'USD' });
      // in the base currency the field is refused, and cleared when the currency changes back
      expect(await refused(env, 'receipt.update', { id: receiptId, currency: 'EUR', statedTaxBase: 9_00 })).toMatchObject({ code: 'invalid_input' });
      expect(await run(env, 'receipt.update', { id: receiptId, currency: 'EUR' })).toMatchObject({ statedTaxBase: null });
      expect(await refused(env, 'receipt.update', { id: receiptId, statedTaxBase: 5_00 })).toMatchObject({ code: 'invalid_input' });
      expect(await refused(env, 'receipt.update', { id: receiptId, currency: 'USD', statedTaxBase: -1 })).toMatchObject({ reason: 'invalid_input' });
    });

    it('does not run the buyer check of an e-invoice for income, and keeps it for an expense', async () => {
      const found: StructuredInvoice = {
        syntax: 'cii', specification: null, container: 'xml', creditNote: true, number: 'GS-1', issueDate: '2026-03-10', currency: 'EUR', seller: { name: 'Kunde AG', vatId: 'ATU1' }, buyer: { name: 'Ich', vatId: 'ATU99999999' },
        deliveryDate: null, servicePeriod: null, dueDate: null, payment: { iban: null, reference: null }, lines: [], vatBreakdown: [{ category: 'S', rateBp: 1000, basis: 10000, tax: 1000 }], totals: { net: 10000, tax: 1000, gross: 11000, payable: 11000 }, problems: [],
      };
      const withReader = setup({ readStructured: async () => found, ownVatId: async () => 'ATU12345678' });
      const asIncome = (await run(withReader, 'receipt.capture', { fileName: 'a.xml', contentBase64: encodeBase64(samplePdf('n')), direction: 'income' }))['receipt'];
      // a credit note about money received is self-billing (section 4)
      expect(asIncome).toMatchObject({ direction: 'income', kind: 'self_billing' });
      expect(asIncome['checks'].map((check: { code: string }) => check.code)).not.toContain('buyer_not_organization');
      const asExpense = (await run(withReader, 'receipt.capture', { fileName: 'b.xml', contentBase64: encodeBase64(samplePdf('o')) }))['receipt'];
      expect(asExpense).toMatchObject({ direction: 'expense', kind: 'credit_note' });
      expect(asExpense['checks'].map((check: { code: string }) => check.code)).toContain('buyer_not_organization');
    });
  });

  describe('booking', () => {
    it('books income received: the payment account is debited, the category and the VAT owed are credited', async () => {
      const receiptId = await incomeReceipt();
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const out = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
      expect(out['entry']).toMatchObject({ status: 'draft', sourceType: 'receipt', entryDate: '2026-03-15' });
      expect(out['entry'].lines).toEqual([
        expect.objectContaining({ accountId: id('sales'), amount: -100_00, receiptId }),
        expect.objectContaining({ accountId: id('vat_payable'), amount: -10_00 }),
        expect.objectContaining({ accountId: id('bank'), amount: 110_00 }),
      ]);
      expect(out['receipt']).toMatchObject({ status: 'ready', journalEntryId: out['entry'].id, direction: 'income' });
      expect(out['receipt'].lines[0]).toMatchObject({ rateBpSnapshot: 1000 });
      // discarding the draft releases the receipt as for an expense
      await run(env, 'journal.draft.discard', { id: out['entry'].id });
      expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready', journalEntryId: null });
    });

    it('books a self-billing document with the sign of income, not that of a credit note', async () => {
      const receiptId = await incomeReceipt({ kind: 'self_billing' });
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const out = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
      expect(out['entry'].lines[0]).toMatchObject({ accountId: id('sales'), amount: -100_00 });
      expect(out['entry'].lines.at(-1)).toMatchObject({ accountId: id('bank'), amount: 110_00 });
    });

    describe('in a foreign currency (ADR-0045, slice 3)', () => {
      const usd = (extra: Record<string, unknown> = {}) => incomeReceipt({ currency: 'USD', ...extra });
      const bookUsd = (receiptId: string, extra: Record<string, unknown> = {}) =>
        run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 100_00, vatRate: '1.1', ...extra });

      it('books the tax converted with the rate and the rest as income; the amount that arrived is the debit', async () => {
        const receiptId = await usd();
        await run(env, 'receipt.mark_ready', { id: receiptId });
        const out = await bookUsd(receiptId);
        // 10.00 USD tax / 1.1 = 9.09 EUR; 100.00 EUR arrived for 110.00 USD
        expect(out['entry'].lines).toEqual([
          expect.objectContaining({ accountId: id('sales'), amount: -90_91, currency: 'EUR', original: { amount: 100_00, currency: 'USD' }, tax: expect.objectContaining({ baseAmount: 90_91, amount: 9_09 }) }),
          expect.objectContaining({ accountId: id('vat_payable'), amount: -9_09 }),
          expect.objectContaining({ accountId: id('bank'), amount: 100_00 }),
        ]);
        expect(out['warnings']).toEqual([]);
        expect(out['receipt']).toMatchObject({ fx: { vatRateDate: '2026-03-15', vatRateSource: 'manual', paidBase: 100_00 } });
      });

      it('takes the rate of the day the money was received under cash-basis VAT, and of the day of the supply otherwise', async () => {
        await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-03-10', rate: '1.2' });
        await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-03-15', rate: '1.25' });
        const cash = await usd();
        await run(env, 'receipt.mark_ready', { id: cash });
        // payment day 2026-03-15, supply day (the issue date) 2026-03-10
        expect((await run(env, 'receipt.book', { id: cash, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 88_00 }))['receipt'].fx).toMatchObject({ vatRate: '1.25000000', vatRateDate: '2026-03-15', vatRateSource: 'manual' });
        await run(env, 'tax_profile.set', { validFrom: '2026-03-01', vatScheme: 'XX:standard', vatBasis: 'accrual', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
        const accrual = await usd();
        await run(env, 'receipt.mark_ready', { id: accrual });
        expect((await run(env, 'receipt.book', { id: accrual, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 90_00 }))['receipt'].fx).toMatchObject({ vatRate: '1.20000000', vatRateDate: '2026-03-10' });
        // an expense receipt takes the day of the supply under either basis
        const expense = (await capture(env, samplePdf('fx-expense')))['receipt'].id as string;
        await run(env, 'receipt.update', { id: expense, supplierName: 'Cloud Inc', documentNumber: 'C-1', issueDate: '2026-03-10', currency: 'USD', netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, lines: [{ description: 'Hosting', accountId: id('cost'), taxCodeKey: 'XX:vat.rc', net: 100_00, tax: 0 }] });
        await run(env, 'receipt.mark_ready', { id: expense });
        expect((await run(env, 'receipt.book', { id: expense, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 80_00 }))['receipt'].fx).toMatchObject({ vatRateDate: '2026-03-10' });
      });

      it('needs baseAmount, and a rate that leaves something for the income', async () => {
        const receiptId = await usd();
        await run(env, 'receipt.mark_ready', { id: receiptId });
        expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'invalid_input' });
        expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 9_00, vatRate: '1.1' })).toMatchObject({ code: 'invalid_amount' });
        expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready', journalEntryId: null });
      });

      it('warns when the tax stated in the base currency is not the converted one, and books the converted one', async () => {
        const receiptId = await usd({ statedTaxBase: 8_00 });
        await run(env, 'receipt.mark_ready', { id: receiptId });
        const out = await bookUsd(receiptId);
        expect(out['warnings']).toEqual([expect.objectContaining({ code: 'stated_tax_differs', message: expect.stringContaining('8.00 EUR') })]);
        expect(out['warnings'][0].message).toContain('9.09 EUR');
        expect(out['entry'].lines[1]).toMatchObject({ accountId: id('vat_payable'), amount: -9_09 });
        // within one minor unit per line: no warning
        const near = await usd({ statedTaxBase: 9_10 });
        await run(env, 'receipt.mark_ready', { id: near });
        expect((await bookUsd(near))['warnings']).toEqual([]);
      });

      it('without tax: the whole amount that arrived is income', async () => {
        const receiptId = await usd({ taxTotal: 0, grossTotal: 100_00, lines: [incomeLine({ tax: 0, taxCodeKey: 'XX:vat.none' })] });
        await run(env, 'receipt.mark_ready', { id: receiptId });
        const out = await bookUsd(receiptId, { baseAmount: 91_00 });
        expect(out['entry'].lines).toEqual([expect.objectContaining({ accountId: id('sales'), amount: -91_00 }), expect.objectContaining({ accountId: id('bank'), amount: 91_00 })]);
      });
    });

    it('refuses a base amount for a receipt in the base currency', async () => {
      const receiptId = await incomeReceipt();
      await run(env, 'receipt.mark_ready', { id: receiptId });
      expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank', baseAmount: 110_00 })).toMatchObject({ code: 'invalid_input' });
    });

    it('can be rejected and reopened, and the same file is found as a duplicate', async () => {
      const bytes = samplePdf('q');
      const first = (await capture(env, bytes, { direction: 'income' }))['receipt'].id as string;
      expect(await capture(env, bytes, { direction: 'income' })).toMatchObject({ created: false, duplicateOf: first });
      await run(env, 'receipt.update', { id: first, issueDate: '2026-03-10', lines: [incomeLine()] });
      await run(env, 'receipt.reject', { id: first, reason: 'wrong organization' });
      expect(await run(env, 'receipt.reopen', { id: first })).toMatchObject({ status: 'needs_review', direction: 'income', kind: 'other' });
    });
  });

  describe('series and import', () => {
    it('never takes an income receipt into a series', async () => {
      const series = await run(env, 'receipt_series.create', {
        name: 'Rent',
        kind: 'standing',
        intervalMonths: 1,
        firstPeriod: '2026-04-01',
        template: { supplierName: 'Landlord', currency: 'EUR', lines: [{ description: 'Rent', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] },
      });
      const income = (await capture(env, samplePdf('r'), { direction: 'income' }))['receipt'].id as string;
      expect(await refused(env, 'receipt_series.assign_receipt', { seriesId: series['id'], period: '2026-04-01', receiptId: income })).toMatchObject({ code: 'direction_not_for_series' });
      expect(await refused(env, 'receipt_series.create', { name: 'x', kind: 'standing', intervalMonths: 1, firstPeriod: '2026-04-01', fromReceiptId: income })).toMatchObject({ code: 'direction_not_for_series' });
    });

    it('keeps the supplier, VAT id, IBAN, reference, line texts and names of a series out of the audit log', async () => {
      const secrets = ['Vermieter Huber KG', 'ATU99887766', 'AT611904300234573201', 'REF-GEHEIM-77', 'Miete Bürohaus Linzer Straße', 'Notiz fuer Herrn Huber', 'Vertrag Huber.pdf', 'Beschreibung Huber'];
      const hints = { iban: 'AT611904300234573201', reference: 'REF-GEHEIM-77', note: 'Notiz fuer Herrn Huber' };
      const line = { description: 'Miete Bürohaus Linzer Straße', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 };
      const series = await run(env, 'receipt_series.create', {
        name: 'Vermieter Huber KG Miete',
        description: 'Beschreibung Huber',
        kind: 'standing',
        intervalMonths: 1,
        firstPeriod: '2026-04-01',
        template: { supplierName: 'Vermieter Huber KG', supplierVatId: 'ATU99887766', currency: 'EUR', paymentHints: hints, lines: [line], file: { fileName: 'Vertrag Huber.pdf', contentBase64: encodeBase64(samplePdf('v')) } },
      });
      await run(env, 'receipt_series.update', { id: series['id'], name: 'Vermieter Huber KG Büro', supplierName: 'Vermieter Huber KG', endDate: '2027-12-01' });
      const added = await run(env, 'receipt_series.set_template', { seriesId: series['id'], validFrom: '2026-09-01', supplierName: 'Vermieter Huber KG', supplierVatId: 'ATU99887766', currency: 'EUR', paymentHints: hints, lines: [line] });
      const version = (added['versions'] as Array<{ id: string; validFrom: string }>).find((candidate) => candidate.validFrom === '2026-09-01');
      await run(env, 'receipt_series.remove_template_version', { seriesId: series['id'], versionId: version?.id });
      const events = env.audit.events(ORG).filter((event) => event.command.startsWith('receipt_series.'));
      expect(events.map((event) => event.command)).toEqual(['receipt_series.create', 'receipt_series.update', 'receipt_series.set_template', 'receipt_series.remove_template_version']);
      const stored = JSON.stringify(events.map((event) => ({ input: event.input, output: event.output })));
      for (const secret of secrets) expect(stored).not.toContain(secret);
      expect(stored).toContain(series['id'] as string);
    });

    it('imports a revenue voucher of a closed year as an income receipt, and refuses a kind the direction does not offer', async () => {
      const base = { sourceSystem: 'sevdesk', sourceKind: 'voucher', supplierName: 'Kunde', supplierVatId: null, documentNumber: null, issueDate: '2025-05-01', dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, paymentHints: {}, lines: [{ description: 'x', accountId: id('sales'), net: 100_00, tax: 20_00, rateBp: 2000 }], relatesTo: '2025-05-01' };
      const made = await run(env, 'receipt.import', { ...base, sourceId: 'v1', kind: 'other', direction: 'income' });
      expect(await run(env, 'receipt.get', { id: made['id'] })).toMatchObject({ direction: 'income', kind: 'other', status: 'imported' });
      const plain = await run(env, 'receipt.import', { ...base, sourceId: 'v2', kind: 'invoice' });
      expect(await run(env, 'receipt.get', { id: plain['id'] })).toMatchObject({ direction: 'expense', kind: 'invoice' });
      expect(await refused(env, 'receipt.import', { ...base, sourceId: 'v3', kind: 'invoice', direction: 'income' })).toMatchObject({ code: 'kind_not_for_direction' });
    });
  });
});

describe('private share of a receipt line (ADR-0051, slice 3)', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  const id = (key: string) => (accounts[key] as Account).id;

  async function arrange(withPrivate = true) {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['sales', 'income', undefined],
      ['bank', 'asset', 'bank'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
      ...(withPrivate ? ([['private', 'equity', 'private']] as const) : []),
    ] as const) {
      accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
    }
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  }
  beforeEach(() => arrange());

  const shareLine = (extra: Record<string, unknown> = {}) => ({ description: 'Phone', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00, ...extra });
  async function receiptWith(extra: Record<string, unknown> = {}) {
    const receiptId = (await capture(env, samplePdf(`s${Math.random()}`)))['receipt'].id as string;
    await run(env, 'receipt.update', { id: receiptId, supplierName: 'Telco', documentNumber: 'T-1', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00, lines: [shareLine()], ...extra });
    return receiptId;
  }
  const codes = async (receiptId: string) => (await run(env, 'receipt.get', { id: receiptId }))['checks'].map((check: { code: string }) => check.code);

  it('stores the share and its note on the line and returns them; a line without them reads 0 and null', async () => {
    const plain = await receiptWith();
    expect((await run(env, 'receipt.get', { id: plain }))['lines'][0]).toMatchObject({ privateShareBp: 0, privateShareNote: null });
    const shared = await receiptWith({ lines: [shareLine({ privateShareBp: 2000, privateShareNote: 'geschätzt' })] });
    expect((await run(env, 'receipt.get', { id: shared }))['lines'][0]).toMatchObject({ privateShareBp: 2000, privateShareNote: 'geschätzt' });
  });

  it('refuses a note without a share, a share out of range and a note above 200 characters', async () => {
    const receiptId = await receiptWith();
    expect(await refused(env, 'receipt.update', { id: receiptId, lines: [shareLine({ privateShareNote: 'x' })] })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'receipt.update', { id: receiptId, lines: [shareLine({ privateShareBp: 10_001 })] })).toMatchObject({ status: 'rejected' });
    expect(await refused(env, 'receipt.update', { id: receiptId, lines: [shareLine({ privateShareBp: 100, privateShareNote: 'x'.repeat(201) })] })).toMatchObject({ status: 'rejected' });
  });

  it('refuses a share on an income receipt and together with an asset choice', async () => {
    const asset = { designation: 'Laptop', assetClass: 'x', inServiceDate: '2026-03-10', usefulLifeYears: 3 };
    const receiptId = await receiptWith();
    expect(await refused(env, 'receipt.update', { id: receiptId, lines: [shareLine({ privateShareBp: 2000, asset })] })).toMatchObject({ code: 'private_share_on_asset' });
    const income = (await capture(env, samplePdf('inc'), { direction: 'income' }))['receipt'].id as string;
    expect(
      await refused(env, 'receipt.update', { id: income, lines: [{ description: 'x', accountId: id('sales'), taxCodeKey: 'XX:vat.out', net: 100_00, tax: 10_00, privateShareBp: 500 }] }),
    ).toMatchObject({ code: 'private_share_on_income' });
  });

  it('a change of the direction without new lines drops the share', async () => {
    const receiptId = await receiptWith({ lines: [shareLine({ privateShareBp: 2000 })] });
    const changed = await run(env, 'receipt.update', { id: receiptId, direction: 'income' });
    expect(changed['lines'][0]).toMatchObject({ privateShareBp: 0, privateShareNote: null });
  });

  it('a line without a category needs a share of 10000', async () => {
    const withoutCategory = await receiptWith({ lines: [shareLine({ accountId: null, privateShareBp: 9000 })] });
    expect(await codes(withoutCategory)).toContain('line_missing_account');
    const allPrivate = await receiptWith({ lines: [shareLine({ accountId: null, privateShareBp: 10_000 })] });
    expect(await codes(allPrivate)).not.toContain('line_missing_account');
  });

  it('books the split: the business part on the category, the input tax of the business part, the rest on the private account', async () => {
    const receiptId = await receiptWith({ lines: [shareLine({ privateShareBp: 2000, privateShareNote: 'geschätzt' })] });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
    const lines = booked['entry'].lines as Array<{ accountId: string; amount: number; purpose?: string; tax?: { baseAmount: number; amount: number } }>;
    expect(lines.map((line) => [line.accountId, line.amount])).toEqual([
      [id('cost'), 80_00],
      [id('vat_input'), 8_00],
      [id('private'), 22_00],
      [id('bank'), -110_00],
    ]);
    expect(lines[0]?.tax).toMatchObject({ baseAmount: 80_00, amount: 8_00 });
    expect(lines[2]).toMatchObject({ purpose: 'private_share' });
    expect(lines[2]?.tax).toBeUndefined();
  });

  it('a line that is all private books the gross on the private account and snapshots rate 0; a second line keeps its rate', async () => {
    const receiptId = await receiptWith({
      netTotal: 150_00,
      taxTotal: 15_00,
      grossTotal: 165_00,
      lines: [shareLine({ accountId: null, net: 50_00, tax: 5_00, privateShareBp: 10_000 }), shareLine()],
    });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
    const lines = booked['entry'].lines as Array<{ accountId: string; amount: number }>;
    expect(lines.map((line) => [line.accountId, line.amount])).toEqual([
      [id('cost'), 100_00],
      [id('vat_input'), 10_00],
      [id('private'), 55_00],
      [id('bank'), -165_00],
    ]);
    const stored = (await run(env, 'receipt.get', { id: receiptId }))['lines'] as Array<{ rateBpSnapshot: number | null }>;
    expect(stored.map((line) => line.rateBpSnapshot)).toEqual([0, 1000]);
  });

  describe('default private share of the category (account.set_private_share_default)', () => {
    const setDefault = (accountKey: string, shareBp: number | null, note?: string) =>
      run(env, 'account.set_private_share_default', { accountId: id(accountKey), shareBp, ...(note !== undefined && { note }) });
    const lineOf = async (receiptId: string, index = 0) => (await run(env, 'receipt.get', { id: receiptId }))['lines'][index] as Record<string, unknown>;
    const bare = (extra: Record<string, unknown> = {}) => ({ description: 'Phone', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00, ...extra });
    const blank = async () => (await capture(env, samplePdf(`d${Math.random()}`)))['receipt'].id as string;

    it('sets, reads back in account.list and removes the default; 0 removes it too', async () => {
      expect(await setDefault('cost', 3000, 'Telefon, geschätzt')).toEqual({ accountId: id('cost'), defaultPrivateShareBp: 3000, defaultPrivateShareNote: 'Telefon, geschätzt' });
      const listed = (await run(env, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; defaultPrivateShareBp: number | null; defaultPrivateShareNote: string | null }>;
      expect(listed.find((account) => account.id === id('cost'))).toMatchObject({ defaultPrivateShareBp: 3000, defaultPrivateShareNote: 'Telefon, geschätzt' });
      expect(await setDefault('cost', null)).toMatchObject({ defaultPrivateShareBp: null, defaultPrivateShareNote: null });
      await setDefault('cost', 1000);
      expect(await setDefault('cost', 0)).toMatchObject({ defaultPrivateShareBp: null });
    });

    it('refuses income, asset, liability and system accounts, a note without a share and a share out of range', async () => {
      expect(await refused(env, 'account.set_private_share_default', { accountId: id('sales'), shareBp: 1000 })).toMatchObject({ code: 'private_share_default_not_expense' });
      expect(await refused(env, 'account.set_private_share_default', { accountId: id('vat_payable'), shareBp: 1000 })).toMatchObject({ code: 'account_is_system' });
      expect(await refused(env, 'account.set_private_share_default', { accountId: id('private'), shareBp: 1000 })).toMatchObject({ code: 'account_is_system' });
      const plainAsset = await env.ledger.createAccount({ key: 'machines', name: 'Machines', kind: 'asset' });
      expect(await refused(env, 'account.set_private_share_default', { accountId: plainAsset.id, shareBp: 1000 })).toMatchObject({ code: 'private_share_default_not_expense' });
      expect(await refused(env, 'account.set_private_share_default', { accountId: id('cost'), shareBp: null, note: 'x' })).toMatchObject({ code: 'private_share_note_without_share' });
      expect(await refused(env, 'account.set_private_share_default', { accountId: id('cost'), shareBp: 10_001 })).toMatchObject({ status: 'rejected' });
    });

    it('a line that leaves the share out takes the default of its category, with the note', async () => {
      await setDefault('cost', 3000, 'geschätzt');
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, lines: [bare()] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 3000, privateShareNote: 'geschätzt' });
    });

    it('an own note with the share left out replaces the note of the default', async () => {
      await setDefault('cost', 3000, 'geschätzt');
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ privateShareNote: 'laut Einzelnachweis' })] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 3000, privateShareNote: 'laut Einzelnachweis' });
    });

    it('an explicit 0 or null keeps "no share"; an explicit other share wins', async () => {
      await setDefault('cost', 3000, 'geschätzt');
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ privateShareBp: 0 })] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 0, privateShareNote: null });
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ privateShareBp: null })] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 0, privateShareNote: null });
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ privateShareBp: 500 })] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 500, privateShareNote: null });
    });

    it('a later change of the default changes no receipt line, and a line whose category stays keeps its stored share', async () => {
      await setDefault('cost', 3000);
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, lines: [bare()] });
      await setDefault('cost', 5000);
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 3000 });
      await run(env, 'receipt.update', { id: receiptId, supplierName: 'Telco', lines: [bare()] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 3000 });
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ accountId: null })] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 0 });
      await run(env, 'receipt.update', { id: receiptId, lines: [bare()] });
      expect(await lineOf(receiptId)).toMatchObject({ privateShareBp: 5000 });
    });

    it('gives no default to an income receipt or tax owed as the recipient, and raises no error (an asset line is left out in code; the toy country has no asset rules)', async () => {
      await setDefault('cost', 3000);
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, lines: [bare({ taxCodeKey: 'XX:vat.rc', tax: 0 }), bare()] });
      expect(await lineOf(receiptId, 0)).toMatchObject({ privateShareBp: 0 });
      expect(await lineOf(receiptId, 1)).toMatchObject({ privateShareBp: 3000 });
      const income = (await capture(env, samplePdf('inc2'), { direction: 'income' }))['receipt'].id as string;
      await run(env, 'receipt.update', { id: income, lines: [{ description: 'x', accountId: id('sales'), taxCodeKey: 'XX:vat.out', net: 100_00, tax: 10_00 }] });
      expect(await lineOf(income)).toMatchObject({ privateShareBp: 0 });
    });

    it('books the stored share of the line (the default was copied onto it)', async () => {
      await setDefault('cost', 2000);
      const receiptId = await blank();
      await run(env, 'receipt.update', { id: receiptId, supplierName: 'Telco', documentNumber: 'T-9', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00, lines: [bare()] });
      await setDefault('cost', null);
      await run(env, 'receipt.mark_ready', { id: receiptId });
      const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
      expect((booked['entry'].lines as Array<{ accountId: string; amount: number }>).map((line) => [line.accountId, line.amount])).toContainEqual([id('private'), 22_00]);
    });
  });

  it('refuses to book without the private account', async () => {
    await arrange(false);
    const receiptId = await receiptWith({ lines: [shareLine({ privateShareBp: 2000 })] });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    expect(await refused(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' })).toMatchObject({ code: 'missing_system_account' });
  });
});

describe('receipt.list by date and amount (ADR-0053)', () => {
  let env: Env;
  let costId = '';

  beforeEach(async () => {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['bank', 'asset', 'bank'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
    ] as const) {
      const account = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
      if (key === 'cost') costId = account.id;
    }
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  });

  /** A receipt in review (or ready, when it has a gross total and a line) with the given header values. */
  async function make(salt: string, extra: Record<string, unknown> = {}, ready = false) {
    const receiptId = (await capture(env, samplePdf(salt)))['receipt'].id as string;
    await run(env, 'receipt.update', { id: receiptId, supplierName: salt, currency: 'EUR', ...extra });
    if (ready) await run(env, 'receipt.mark_ready', { id: receiptId });
    return receiptId;
  }
  const line = (gross: number) => ({ lines: [{ description: 'x', accountId: costId, taxCodeKey: 'XX:vat.std', net: gross - Math.round(gross / 11), tax: Math.round(gross / 11) }], netTotal: gross - Math.round(gross / 11), taxTotal: Math.round(gross / 11), grossTotal: gross });
  const ids = async (input: Record<string, unknown>) => ((await run(env, 'receipt.list', input))['receipts'] as Array<{ id: string }>).map((receipt) => receipt.id);
  const listed = (input: Record<string, unknown>) => run(env, 'receipt.list', input);

  it('sorts by the document date, then by id, without a date last (oldest) or first (newest)', async () => {
    const a = await make('a', { issueDate: '2026-03-10' });
    const b = await make('b');
    const c = await make('c', { issueDate: '2026-03-10' });
    const d = await make('d', { issueDate: '2026-01-05' });
    const e = await make('e');
    expect(await ids({})).toEqual([d, a, c, b, e]);
    expect(await ids({ order: 'newest' })).toEqual([e, b, c, a, d]);
  });

  it('sorts by name, number and amount, receipts without the value last in both orders, and pages without loss or repeat', async () => {
    // Six receipts made for this test only; the filter `ids` keeps the others of the file out.
    const r1 = await make('m1', { supplierName: 'Émile', documentNumber: 'b-2', issueDate: '2026-03-01', ...line(500_00) }, true);
    const r2 = await make('m2', { supplierName: 'emile', documentNumber: 'B-2', issueDate: '2026-03-01', ...line(300_00) }, true);
    const r3 = await make('m3', { supplierName: 'Zeta', documentNumber: null, issueDate: '2026-03-01', ...line(500_00) }, true);
    const r4 = await make('m4', { supplierName: null, documentNumber: 'c-3', issueDate: '2026-03-01', ...line(100_00) }, true);
    const r5 = await make('m5', { supplierName: 'alpha', documentNumber: 'A-1' });
    const r6 = await make('m6', { supplierName: null, documentNumber: null });
    const only = [r1, r2, r3, r4, r5, r6];
    // Ties go by id in the direction of the order (receipts without the value last, among themselves by id too).
    const tie = (order: 'oldest' | 'newest', ...group: string[]) => (order === 'oldest' ? [...group].sort() : [...group].sort().reverse());
    const expected = (sort: 'name' | 'number' | 'amount', order: 'oldest' | 'newest') => {
      const t = (...group: string[]) => tie(order, ...group);
      if (sort === 'name') return order === 'oldest' ? [r5, ...t(r1, r2), r3, ...t(r4, r6)] : [r3, ...t(r1, r2), r5, ...t(r4, r6)];
      if (sort === 'number') return order === 'oldest' ? [r5, ...t(r1, r2), r4, ...t(r3, r6)] : [r4, ...t(r1, r2), r5, ...t(r3, r6)];
      return order === 'oldest' ? [r4, r2, ...t(r1, r3), ...t(r5, r6)] : [...t(r1, r3), r2, r4, ...t(r5, r6)];
    };
    for (const sort of ['name', 'number', 'amount'] as const) {
      for (const order of ['oldest', 'newest'] as const) {
        const whole = await ids({ ids: only, sort, order });
        expect(whole, `${sort} ${order}`).toEqual(expected(sort, order));
        for (const limit of [1, 2, 3]) {
          const paged: string[] = [];
          let afterId: string | null = null;
          for (let guard = 0; guard < 20; guard += 1) {
            const page: Record<string, any> = await listed({ ids: only, sort, order, limit, ...(afterId !== null && { afterId }) });
            paged.push(...page['receipts'].map((receipt: { id: string }) => receipt.id));
            afterId = page['nextAfterId'];
            if (afterId === null) break;
          }
          expect(paged, `${sort} ${order} by ${limit}`).toEqual(whole);
        }
      }
    }
    // a filter beside a sort: only receipts with a gross total of at least 300,00, sorted by name
    expect(await ids({ ids: only, sort: 'name', amountFrom: 300_00 })).toEqual([...tie('oldest', r1, r2), r3]);
    // a cursor the filter does not show is no cursor
    expect(await ids({ ids: only, sort: 'name', amountFrom: 300_00, afterId: r5 })).toEqual([]);
  });

  it('pages through equal and missing dates in both orders without loss or repeat', async () => {
    const all = [
      await make('1', { issueDate: '2026-03-10' }),
      await make('2'),
      await make('3', { issueDate: '2026-03-10' }),
      await make('4', { issueDate: '2026-03-11' }),
      await make('5'),
      await make('6', { issueDate: '2026-03-10' }),
      await make('7', { issueDate: '2026-03-12' }),
    ];
    for (const order of ['oldest', 'newest'] as const) {
      const whole = await ids({ order });
      expect(whole).toHaveLength(all.length);
      for (const limit of [1, 2, 3]) {
        const paged: string[] = [];
        let afterId: string | null = null;
        for (let guard = 0; guard < 20; guard += 1) {
          const page: Record<string, any> = await listed({ order, limit, ...(afterId !== null && { afterId }) });
          paged.push(...page['receipts'].map((receipt: { id: string }) => receipt.id));
          afterId = page['nextAfterId'];
          if (afterId === null) break;
        }
        expect(paged).toEqual(whole);
      }
    }
    expect(await ids({ afterId: '00000000-0000-7000-8000-00000000dead' })).toEqual([]);
  });

  it('filters by a period of the document date, both ends inclusive, and counts those without it', async () => {
    const a = await make('a', { issueDate: '2026-03-01' });
    const b = await make('b', { issueDate: '2026-03-31' });
    await make('c', { issueDate: '2026-04-01' });
    await make('d', { issueDate: '2026-02-28' });
    const noDate = await make('e');
    const page = await listed({ from: '2026-03-01', to: '2026-03-31' });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([a, b]);
    expect(page).toMatchObject({ withoutDate: 1, withoutAmount: 0 });
    expect(await ids({ from: '2026-03-31' })).toEqual([b, expect.any(String)]);
    expect(await ids({ to: '2026-02-28' })).toHaveLength(1);
    const missing = await listed({ from: '2026-03-01', to: '2026-03-31', missing: 'date' });
    expect(missing['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([noDate]);
    expect(missing).toMatchObject({ withoutDate: 0, withoutAmount: 0 });
    expect(await listed({})).toMatchObject({ withoutDate: 0 });
  });

  it('filters by the supply date: the end of the supply period, else the document date', async () => {
    const period = await make('p', { issueDate: '2026-05-02', serviceDateFrom: '2026-03-01', serviceDateTo: '2026-03-31' });
    const plain = await make('q', { issueDate: '2026-03-15' });
    await make('r', { issueDate: '2026-04-10' });
    const none = await make('s');
    const page = await listed({ dateField: 'supply', from: '2026-03-01', to: '2026-03-31' });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([plain, period]);
    expect(page['withoutDate']).toBe(1);
    expect(await ids({ dateField: 'supply', from: '2026-03-01', to: '2026-03-31', missing: 'date' })).toEqual([none]);
  });

  it('filters by the payment date, the date of the posted entry; the ones not booked yet are missing', async () => {
    const early = await make('early', { issueDate: '2026-02-01', ...line(110_00) }, true);
    const later = await make('later', { issueDate: '2026-02-01', ...line(220_00) }, true);
    const drafted = await make('drafted', { issueDate: '2026-02-01', ...line(330_00) }, true);
    const review = await make('review', { issueDate: '2026-02-01' });
    const inbox = (await capture(env, samplePdf('inbox')))['receipt'].id as string;
    const rejected = await make('rej', { issueDate: '2026-02-01' });
    await run(env, 'receipt.reject', { id: rejected, reason: 'no' });
    await run(env, 'journal.post', { id: (await run(env, 'receipt.book', { id: early, paymentDate: '2026-03-15', paymentAccount: 'bank' }))['entry'].id });
    await run(env, 'journal.post', { id: (await run(env, 'receipt.book', { id: later, paymentDate: '2026-04-02', paymentAccount: 'bank' }))['entry'].id });
    await run(env, 'receipt.book', { id: drafted, paymentDate: '2026-03-20', paymentAccount: 'bank' });

    const march = await listed({ dateField: 'payment', from: '2026-03-01', to: '2026-03-31' });
    expect(march['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([early]);
    // not booked yet: review, inbox and the receipt with only a draft entry; not the rejected one
    expect(march['withoutDate']).toBe(3);
    expect(new Set(await ids({ dateField: 'payment', from: '2026-03-01', missing: 'date' }))).toEqual(new Set([review, inbox, drafted]));
    const newest = await ids({ dateField: 'payment', order: 'newest' });
    expect(newest.slice(-2)).toEqual([later, early]);
    expect((await ids({ dateField: 'payment' })).slice(0, 2)).toEqual([early, later]);
  });

  it('dates an imported receipt by the posted entries that carry it (not reversed, no reversal); the latest inside the period; none: no date, not missing', async () => {
    const bankId = (await env.ledger.listAccounts({ activeOnly: false })).find((account) => account.key === 'bank')?.id as string;
    let n = 0;
    const imported = async () => {
      n += 1;
      return (await run(env, 'receipt.import', { sourceSystem: 'othersystem', sourceKind: 'voucher', sourceId: `imp-${n}`, kind: 'invoice', supplierName: `Old ${n}`, supplierVatId: null, documentNumber: `O-${n}`, issueDate: '2025-01-10', dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, paymentHints: {}, lines: [{ description: 'x', accountId: costId, net: 100_00, tax: 0, rateBp: 0 }], relatesTo: '2025-01-10' }))['id'] as string;
    };
    const pay = async (receiptId: string, date: string) => {
      const draft = await env.ledger.createDraft({ entryDate: date, description: 'Imported payment', sourceType: 'import', lines: [{ accountId: costId, amount: 100_00, currency: 'EUR', receiptId }, { accountId: bankId, amount: -100_00, currency: 'EUR' }] });
      await env.ledger.postEntry(draft.id);
      return draft.id;
    };
    const two = await imported();
    await pay(two, '2025-03-05');
    await pay(two, '2025-04-20');
    const none = await imported();
    const reversedOnly = await imported();
    await env.ledger.reverseEntry(await pay(reversedOnly, '2025-03-07'), {});
    const other = await imported();
    await pay(other, '2025-04-01');
    const base = { dateField: 'payment', status: 'imported' };
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-03-31' })).toEqual([two]);
    expect(await ids({ ...base, from: '2025-04-01', to: '2025-04-30' })).toEqual([other, two]);
    expect(await ids({ ...base, from: '2025-05-01' })).toEqual([]);
    // the latest date inside the period decides the order
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-04-30', order: 'newest' })).toEqual([two, other]);
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-03-31', order: 'newest' })).toEqual([two]);
    // without a period: no date (the reversed one, the one without an entry) first when newest, then the latest date
    expect(await ids({ ...base, order: 'newest' })).toEqual([reversedOnly, none, two, other]);
    expect(await ids({ ...base })).toEqual([other, two, none, reversedOnly]);
    // paging
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-04-30', limit: 1 })).toEqual([other]);
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-04-30', limit: 1, afterId: other })).toEqual([two]);
    expect(await ids({ ...base, from: '2025-03-01', to: '2025-04-30', limit: 1, afterId: two })).toEqual([]);
    // an imported receipt is not "not booked yet"
    const page = await listed({ dateField: 'payment', from: '2025-03-01', to: '2025-03-31' });
    expect(page['withoutDate']).toBe(0);
    expect(await ids({ dateField: 'payment', from: '2025-03-01', missing: 'date' })).toEqual([]);
  });

  it('filters by the amount without its sign, counts and lists the receipts without an amount', async () => {
    const small = await make('small', { issueDate: '2026-03-10', ...line(49_90) }, true);
    // a credit note whose file carries negative amounts keeps them (it stays in review)
    const credit = await make('credit', { issueDate: '2026-03-11', kind: 'credit_note', grossTotal: -60_00 });
    await make('big', { issueDate: '2026-03-12', ...line(1000_00) }, true);
    const blank = await make('blank', { issueDate: '2026-03-13' });
    const blankDate = await make('blankdate');
    const page = await listed({ amountFrom: 40_00, amountTo: 100_00 });
    expect(page['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([small, credit]);
    expect(page).toMatchObject({ withoutAmount: 2, withoutDate: 0 });
    expect(await ids({ amountFrom: 49_90, amountTo: 49_90 })).toEqual([small]);
    expect(await ids({ amountFrom: 60_00, amountTo: 60_00 })).toEqual([credit]);
    expect(new Set(await ids({ amountTo: 100_00, missing: 'amount' }))).toEqual(new Set([blank, blankDate]));
    // with a period too: the one without a date and without an amount counts in neither number
    const both = await listed({ from: '2026-03-01', to: '2026-03-31', amountFrom: 40_00 });
    expect(both['receipts']).toHaveLength(3);
    expect(both).toMatchObject({ withoutAmount: 1, withoutDate: 0 });
    expect((await listed({ from: '2026-03-01', to: '2026-03-31', amountFrom: 40_00, missing: 'amount' }))['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([blank]);
    const dateless = await listed({ from: '2026-03-01', amountFrom: 40_00, missing: 'date' });
    expect(dateless['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([]);
  });

  it('keeps status and direction filters together with the others', async () => {
    const a = await make('a', { issueDate: '2026-03-10', ...line(50_00) }, true);
    await make('b', { issueDate: '2026-03-10', ...line(50_00) });
    expect(await ids({ status: 'ready', from: '2026-03-01', amountFrom: 50_00 })).toEqual([a]);
    expect((await listed({ status: 'ready', direction: 'income', from: '2026-03-01' }))['receipts']).toEqual([]);
  });
});

describe('receipt.list with a search (ADR-0067 section 5)', () => {
  let env: Env;
  let costId = '';

  beforeEach(async () => {
    env = setup();
    costId = (await env.ledger.createAccount({ key: 'cost', name: 'cost', kind: 'expense' })).id;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  });

  async function make(salt: string, header: Record<string, unknown>, description = 'x', gross?: number) {
    const receiptId = (await capture(env, samplePdf(salt)))['receipt'].id as string;
    const amounts = gross === undefined ? {} : { netTotal: gross, taxTotal: 0, grossTotal: gross, lines: [{ description, accountId: costId, taxCodeKey: 'XX:vat.std', net: gross, tax: 0 }] };
    await run(env, 'receipt.update', { id: receiptId, currency: 'EUR', ...header, ...amounts });
    return receiptId;
  }
  const found = async (input: Record<string, unknown>) => ((await run(env, 'receipt.list', input))['receipts'] as Array<{ id: string }>).map((receipt) => receipt.id);

  it('finds every word in supplier, number or line, without case and accents, and an amount without its sign', async () => {
    const a = await make('a', { supplierName: 'Café Émile', documentNumber: 'RE-100%', issueDate: '2026-03-01' }, 'Büromaterial Straße', 49_90);
    const b = await make('b', { supplierName: 'Cafe Zeta', documentNumber: 'RE-1005', issueDate: '2026-03-02' }, 'Toner', 120_00);
    const c = await make('c', { supplierName: null, documentNumber: 'G_7' });
    expect(await found({ search: 'cafe' })).toEqual([a, b]);
    expect(await found({ search: '  EMILE   buromaterial ' })).toEqual([a]);
    expect(await found({ search: 'strasse' })).toEqual([a]);
    expect(await found({ search: 'emile toner' })).toEqual([]);
    expect(await found({ search: '100%' })).toEqual([a]);
    expect(await found({ search: 'g_7' })).toEqual([c]);
    expect(await found({ search: '_' })).toEqual([c]);
    expect(await found({ search: '49,90' })).toEqual([a]);
    expect(await found({ search: 'zeta 120' })).toEqual([b]);
    expect(await found({ search: 'cafe', amountFrom: 100_00 })).toEqual([b]);
    expect(await found({ search: 'cafe', ids: [a] })).toEqual([a]);
    expect(await found({ search: 'cafe', direction: 'income' })).toEqual([]);
  });

  it('holds together with sort, paging and the counts of what dropped out', async () => {
    const a = await make('p1', { supplierName: 'Huber B', issueDate: '2026-03-01' });
    const b = await make('p2', { supplierName: 'Huber A' });
    await make('p3', { supplierName: 'Other' });
    const first = await run(env, 'receipt.list', { search: 'huber', sort: 'name', limit: 1 });
    expect(first['receipts'].map((receipt: { id: string }) => receipt.id)).toEqual([b]);
    expect(await found({ search: 'huber', sort: 'name', limit: 1, afterId: b })).toEqual([a]);
    expect(await run(env, 'receipt.list', { search: 'huber', from: '2026-01-01', amountFrom: 1 })).toMatchObject({ receipts: [], withoutDate: 0, withoutAmount: 1 });
    expect(await run(env, 'receipt.list', { search: 'huber', from: '2026-01-01' })).toMatchObject({ withoutDate: 1 });
    expect(await found({ search: 'huber', from: '2026-01-01', missing: 'date' })).toEqual([b]);
  });
});

describe('a code whose tax the recipient owes, on a line that holds tax', () => {
  it('is saved, stops mark_ready with its own check, and passes with tax 0', async () => {
    const env = setup();
    const receiptId = (await capture(env, samplePdf('owed')))['receipt'].id as string;
    const update = (tax: number) =>
      run(env, 'receipt.update', { id: receiptId, supplierName: 'Beispiel Tools', documentNumber: 'B-1', issueDate: '2026-03-10', currency: 'EUR', lines: [{ description: 'Licence', accountId: null, taxCodeKey: 'XX:vat.rc', net: 40_00, tax }] });
    await update(4_00);
    const stored = await run(env, 'receipt.get', { id: receiptId });
    expect(stored['lines'][0]).toMatchObject({ net: 40_00, tax: 4_00 });
    expect(stored['checks']).toContainEqual(expect.objectContaining({ code: 'line_tax_on_recipient_owed', severity: 'error', line: 1 }));
    expect(await refused(env, 'receipt.mark_ready', { id: receiptId })).toMatchObject({ code: 'not_ready' });
    await update(0);
    expect((await run(env, 'receipt.get', { id: receiptId }))['checks'].map((check: { code: string }) => check.code)).not.toContain('line_tax_on_recipient_owed');
  });
});

describe('payment difference line of a receipt', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  const id = (key: string) => (accounts[key] as Account).id;

  beforeEach(async () => {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['fees', 'expense', undefined],
      ['sales', 'income', undefined],
      ['bank', 'asset', 'bank'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
      ['private', 'equity', 'private'],
    ] as const) {
      accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
    }
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
  });

  const goods = () => ({ description: 'Paper', accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 });
  const extra = (net: number, more: Record<string, unknown> = {}) => ({ description: 'Payment difference', accountId: id('fees'), taxCodeKey: 'XX:vat.zero', net, tax: 0, paymentDifference: true, ...more });
  const header = { supplierName: 'Paper Ltd', documentNumber: 'R-1', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 10_00, grossTotal: 110_00 };
  const blank = async (more: Record<string, unknown> = {}) => (await capture(env, samplePdf(`p${Math.random()}`), more))['receipt'].id as string;
  async function withLines(lines: unknown[], more: Record<string, unknown> = {}) {
    const receiptId = await blank();
    await run(env, 'receipt.update', { id: receiptId, ...header, ...more, lines });
    return receiptId;
  }
  const get = (receiptId: string) => run(env, 'receipt.get', { id: receiptId });

  it.each([2, -2])('books a difference of %i with the document: the bank moves what was paid, and no sum differs', async (difference) => {
    const receiptId = await withLines([goods(), extra(difference)]);
    const stored = await get(receiptId);
    expect(stored).toMatchObject({ grossTotal: 110_00, paidTotal: 110_00 + difference, checks: [] });
    expect(stored['lines'].map((line: { paymentDifference: boolean }) => line.paymentDifference)).toEqual([false, true]);
    expect((await run(env, 'receipt.list', {}))['receipts'][0]).toMatchObject({ grossTotal: 110_00, paidTotal: 110_00 + difference });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-03-15', paymentAccount: 'bank' });
    expect((booked['entry'].lines as Array<{ accountId: string; amount: number }>).map((line) => [line.accountId, line.amount])).toEqual([
      [id('cost'), 100_00],
      [id('fees'), difference],
      [id('vat_input'), 10_00],
      [id('bank'), -(110_00 + difference)],
    ]);
  });

  it('a line without the flag is an ordinary line; paidTotal is the gross total, and null without one', async () => {
    expect(await get(await withLines([goods()]))).toMatchObject({ paidTotal: 110_00, lines: [{ paymentDifference: false }] });
    expect(await get(await blank())).toMatchObject({ grossTotal: null, paidTotal: null });
  });

  it('receipt.update refuses every case the line is not made for', async () => {
    const receiptId = await withLines([goods()]);
    const refusedWith = async (lines: unknown[], more: Record<string, unknown> = {}) => (await refused(env, 'receipt.update', { id: receiptId, ...more, lines }))['code'];
    expect(await refusedWith([goods(), extra(2), extra(1)])).toBe('payment_difference_repeated');
    expect(await refusedWith([goods(), extra(2, { tax: 1 })])).toBe('payment_difference_tax');
    expect(await refusedWith([goods(), extra(0)])).toBe('payment_difference_zero');
    expect(await refusedWith([goods(), extra(2, { privateShareBp: 100 })])).toBe('payment_difference_private_share');
    expect(await refusedWith([goods(), extra(2, { asset: { designation: 'x', assetClass: 'x', inServiceDate: '2026-03-10', usefulLifeYears: 3 } })])).toBe('payment_difference_asset');
    expect(await refusedWith([goods(), extra(2)], { kind: 'credit_note' })).toBe('payment_difference_not_expense');
    expect(await refusedWith([goods(), extra(2)], { currency: 'USD' })).toBe('payment_difference_foreign_currency');
    const income = await blank({ direction: 'income' });
    expect(await refused(env, 'receipt.update', { id: income, lines: [extra(2, { accountId: id('sales'), taxCodeKey: 'XX:vat.out' })] })).toMatchObject({ code: 'payment_difference_not_expense' });
  });

  it('refuses a tax code that carries tax or makes the recipient owe it, on the line and in the checks', async () => {
    const receiptId = await withLines([goods()]);
    for (const taxCodeKey of ['XX:vat.std', 'XX:vat.rc']) {
      expect(await refused(env, 'receipt.update', { id: receiptId, lines: [goods(), extra(2, { taxCodeKey })] })).toMatchObject({ code: 'payment_difference_tax_code' });
    }
    const accepted = await get(await withLines([goods(), extra(2)]));
    expect((accepted['checks'] as Array<{ severity: string }>).filter((check) => check.severity === 'error')).toEqual([]);
  });

  it('the checks say it too when the header changes under the line, and want category, tax code and a line of the document', async () => {
    const codes = async (receiptId: string) => ((await get(receiptId))['checks'] as Array<{ code: string; severity: string }>).filter((check) => check.severity === 'error').map((check) => check.code);
    const receiptId = await withLines([goods(), extra(2)]);
    await run(env, 'receipt.update', { id: receiptId, currency: 'USD' });
    expect(await codes(receiptId)).toContain('payment_difference_foreign_currency');
    await run(env, 'receipt.update', { id: receiptId, currency: 'EUR', kind: 'credit_note' });
    expect(await codes(receiptId)).toEqual(['payment_difference_not_expense']);
    expect(await codes(await withLines([goods(), extra(2, { accountId: null, taxCodeKey: null })]))).toEqual(['line_missing_account', 'line_missing_tax_code']);
    expect(await codes(await withLines([extra(2)]))).toContain('no_lines');
  });

  it('takes no default private share of its category, and a change of the direction drops it', async () => {
    await run(env, 'account.set_private_share_default', { accountId: id('fees'), shareBp: 3000 });
    const receiptId = await withLines([goods(), extra(2)]);
    expect((await get(receiptId))['lines'][1]).toMatchObject({ privateShareBp: 0 });
    const changed = await run(env, 'receipt.update', { id: receiptId, direction: 'income' });
    expect(changed['lines']).toHaveLength(1);
    expect(changed).toMatchObject({ paidTotal: 110_00 });
  });
});
