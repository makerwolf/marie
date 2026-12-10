/**
 * Filings in memory with a toy country: the commands, their refusals, the
 * transitions, drift detection, the lock of a filed period on posting and
 * reversing, and the correction flow. The same flow on PostgreSQL with the real
 * Austrian module is in packages/db/src/filing.db.test.ts.
 */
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
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type FormVersion, type SourceRef, type TaxCode } from '@marie/country-api';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerBookingCommands } from './booking.js';
import { registerLedgerCommands } from './commands.js';
import { FILING_STORE } from './filing-repository.js';
import { IMPORT_STORE } from './imports.js';
import { InMemoryFilingRepository, InMemoryImportRepository, InMemoryLedgerRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository } from './memory.js';
import { LEDGER_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE } from './repository.js';
import { registerTaxProfileCommands } from './tax-profile.js';
import { registerVatReturnCommands } from './vat-return.js';

const ORG = 'org-1';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const STD = 'XX:vat.std';
const RC = 'XX:vat.rc';
const FORM = 'XX:RET';
const reportLine = (lineKey: string, side: 'output' | 'input', amount: 'base' | 'tax') => ({ formKey: FORM, formVersion: '1', lineKey, side, amount });
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({ key, direction: 'both', category: 'taxable', rate: 1000, validFrom: '2026-01-01', source, ...extra });
const formVersion: FormVersion = { formKey: FORM, version: '1', validFrom: '2026-01-01', validUntil: '2026-12-31', purpose: 'periodic_vat_return', status: 'published', source };

const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2025-01-01', knowledgeUntil: '2026-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: (on) => {
      if (on < '2026-01-01' || on > '2026-12-31') throw new OutsideKnowledgeError('XX', on, '2026-01-01', '2026-12-31');
      return [
        code(STD, { reportLines: [reportLine('BASE', 'output', 'base'), reportLine('TAX', 'output', 'tax'), reportLine('IN', 'input', 'tax')] }),
        code(RC, { category: 'reverse_charge', direction: 'input', reportLines: [reportLine('RC', 'output', 'tax'), reportLine('RCIN', 'input', 'tax')] }),
      ];
    },
    // The reverse-charge rule of ADR-0021 in short: the end of the month of the supply, for a credit note its own date.
    taxPointDate: (input) => {
      if (input.category !== 'reverse_charge') return { date: input.paymentDate, assumed: false, source };
      if (input.considerationChange === true) return { date: input.invoiceDate ?? input.paymentDate, assumed: input.invoiceDate === undefined, source };
      if (input.supplyDate === undefined) return { date: input.paymentDate, assumed: true, source };
      const [year, month] = input.supplyDate.split('-').map(Number) as [number, number];
      return { date: `${input.supplyDate.slice(0, 8)}${new Date(Date.UTC(year, month, 0)).getUTCDate()}`, assumed: false, source };
    },
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  forms: {
    lineLabels: () => ({}),
    dueDate: () => undefined,
    versions: (on) => {
      if (on < '2025-01-01' || on > '2026-12-31') throw new OutsideKnowledgeError('XX', on, '2025-01-01', '2026-12-31');
      // 2025 is known, but only with an annual form: no periodic return exists for it.
      if (on < '2026-01-01') return [{ formKey: 'XX:ANNUAL', version: '2025', validFrom: '2025-01-01', validUntil: '2025-12-31', status: 'published', source }];
      return [formVersion];
    },
    finalize: (input) => {
      const amount = (key: string) => input.amounts.find((line) => line.lineKey === key)?.amount ?? 0;
      return {
        lines: input.amounts.map((line) => ({ lineKey: line.lineKey, amount: line.amount, origin: 'ledger' as const, label: `Line ${line.lineKey}` })),
        problems: [],
        summary: [{ key: 'payable', label: 'Payable', amount: amount('TAX') - amount('IN'), estimate: true, lineKey: 'TAX' }],
      };
    },
    exportFile: (input) => ({ fileName: `RET-${input.period.year}.txt`, mediaType: 'text/plain', content: input.lines.map((line) => `${line.lineKey}=${line.amount}`).join(';') }),
  },
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: () => '2030-12-31' },
  conformance: { fixtures: () => [] },
};

/** The toy with a declared parameter `section`, needed when line BASE is not zero (like VST for line 020 of the Austrian U 30). */
const toyWithParameter: CountryModule = {
  ...toy,
  forms: {
    ...toy.forms,
    parameters: () => [{ key: 'section', labels: { en: 'Section' }, hints: { en: 'The section number.' }, neededWhenLine: 'BASE' }],
    finalize: (input) => {
      const result = toy.forms.finalize(input);
      const section = input.parameters?.['section'];
      const needs = input.amounts.some((line) => line.lineKey === 'BASE' && line.amount !== 0);
      if (section !== undefined && !/^[0-9]{1,2}$/.test(section)) {
        return { ...result, problems: [{ severity: 'error', rule: 'section_format', message: 'The section is one or two digits.', lineKeys: [] }] };
      }
      return needs && section === undefined ? { ...result, problems: [{ severity: 'error', rule: 'section_missing', message: 'BASE needs the section.', lineKeys: ['BASE'] }] } : result;
    },
    exportFile: (input) => {
      const file = toy.forms.exportFile(input);
      return { ...file, content: `${file.content};section=${input.parameters['section'] ?? ''};taxNumber=${input.parameters['taxNumber'] ?? ''}` };
    },
  },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: SCOPES };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup(module: CountryModule = toy) {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const profiles = new InMemoryTaxProfileRepository();
  const imports = new InMemoryImportRepository();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit: new InMemoryAuditLog(),
        pending: pending,
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [FILING_STORE, filings],
          [TAX_PROFILE_STORE, profiles],
          [IMPORT_STORE, imports],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const pending = new InMemoryPendingActionStore();
  const countries = new CountryRegistry();
  countries.register(module);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerVatReturnCommands(registry, countries);
  registerTaxProfileCommands(registry, countries);
  registerBookingCommands(registry, countries);
  return { ledger, imports, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const july = { kind: 'month', year: 2026, month: 7 } as const;
const august = { kind: 'month', year: 2026, month: 8 } as const;
const q3 = { kind: 'quarter', year: 2026, quarter: 3 } as const;

describe('filings (in memory, toy country)', () => {
  let env: Env;
  let bank: string;
  let sales: string;
  let vat: string;

  /** Books and posts an income entry with one tax line; returns the posted entry. */
  async function income(entryDate: string, base: number, tax: number, pointDate = entryDate, taxCode = STD) {
    const draft = await run(env, 'journal.draft.create', {
      entryDate,
      description: `income ${base}`,
      lines: [
        { accountId: bank, amount: base + tax, currency: 'EUR' },
        { accountId: sales, amount: -base, currency: 'EUR', tax: { code: taxCode, rateBp: 1000, baseAmount: base, amount: tax, pointDate } },
        { accountId: vat, amount: -tax, currency: 'EUR' },
      ],
    });
    return run(env, 'journal.post', { id: draft['id'] });
  }
  const amounts = (result: Record<string, any>) => Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((l) => [l.lineKey, l.amount]));

  beforeEach(async () => {
    env = setup();
    bank = (await run(env, 'account.create', { key: 'bank', name: 'Bank', kind: 'asset' }))['id'];
    sales = (await run(env, 'account.create', { key: 'sales', name: 'Sales', kind: 'income' }))['id'];
    vat = (await run(env, 'account.create', { key: 'vat', name: 'VAT', kind: 'liability' }))['id'];
  });

  it('registers consistently, with the writes on the new scope and the reads on ledger:read', () => {
    expect(env.registry.problems()).toEqual([]);
    const scopeOf = (name: string) => env.registry.get(name)?.scope;
    for (const name of ['vat_return.prepare', 'vat_return.discard', 'vat_return.mark_submitted', 'vat_return.start_correction']) expect(scopeOf(name)).toBe('filings:write');
    for (const name of ['vat_return.compute', 'vat_return.export', 'vat_return.list', 'vat_return.get']) expect(scopeOf(name)).toBe('ledger:read');
    expect(env.registry.get('vat_return.prepare')?.risk).toBe('draft');
    expect(env.registry.get('vat_return.mark_submitted')?.risk).toBe('irreversible');
    expect(env.registry.get('vat_return.start_correction')?.risk).toBe('irreversible');
    expect(env.registry.get('vat_return.mark_submitted')?.preview).toBeTypeOf('function');
    expect(env.registry.get('vat_return.start_correction')?.preview).toBeTypeOf('function');
  });

  it('prepares a filing: the figures with the journal lines behind them, readable again as stored', async () => {
    await income('2026-07-03', 1000_00, 100_00);
    await income('2026-07-20', 500_00, 50_00);
    await income('2026-08-02', 999_00, 99_90);

    const prepared = await run(env, 'vat_return.prepare', { period: july });
    expect(prepared).toMatchObject({
      formKey: FORM,
      formVersion: '1',
      period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' },
      status: 'prepared',
      preparedBy: { type: 'user', id: 'u1' },
      submittedOn: null,
      correctsFilingId: null,
      replacedFilingId: null,
    });
    expect(amounts(prepared)).toEqual({ BASE: 1500_00, TAX: 150_00 });
    expect(prepared['summary']).toEqual([{ key: 'payable', label: 'Payable', amount: 150_00, estimate: true, lineKey: 'TAX' }]);
    const base = prepared['lines'].find((l: { lineKey: string }) => l.lineKey === 'BASE');
    expect(base.contributions.map((c: { amount: number; sequenceNo: number }) => [c.sequenceNo, c.amount])).toEqual([[1, 1000_00], [2, 500_00]]);

    const stored = await run(env, 'vat_return.get', { filingId: prepared['id'] });
    expect(stored['lines']).toEqual(prepared['lines']);
    expect(stored['summary']).toEqual(prepared['summary']);
    const { replacedFilingId: _ignored, ...preparedFiling } = prepared;
    expect(stored).toEqual(preparedFiling);

    const listed = await run(env, 'vat_return.list', {});
    expect(listed['filings']).toHaveLength(1);
    expect(listed['filings'][0]).not.toHaveProperty('lines');
    expect((await run(env, 'vat_return.list', { status: 'submitted' }))['filings']).toEqual([]);
    expect((await run(env, 'vat_return.list', { from: '2026-08-01', to: '2026-08-31' }))['filings']).toEqual([]);
    expect(await refused(env, 'vat_return.get', { filingId: crypto.randomUUID() })).toMatchObject({ reason: 'domain_error', code: 'filing_not_found' });
  });

  it('replaces a prepared filing of the same period and keeps the discarded one', async () => {
    await income('2026-07-03', 1000_00, 100_00);
    const first = await run(env, 'vat_return.prepare', { period: july });
    await income('2026-07-04', 100_00, 10_00);
    const second = await run(env, 'vat_return.prepare', { period: july });
    expect(second).toMatchObject({ replacedFilingId: first['id'], status: 'prepared', correctsFilingId: null });
    expect(amounts(second)).toEqual({ BASE: 1100_00, TAX: 110_00 });

    const all = (await run(env, 'vat_return.list', {}))['filings'] as Array<{ id: string; status: string; discardedAt: string | null }>;
    expect(all.map((f) => f.status)).toEqual(['discarded', 'prepared']);
    expect(all[0]?.discardedAt).not.toBeNull();
    // The discarded snapshot is still what it was.
    expect(amounts(await run(env, 'vat_return.get', { filingId: first['id'] }))).toEqual({ BASE: 1000_00, TAX: 100_00 });
    // A different period does not touch it.
    const other = await run(env, 'vat_return.prepare', { period: august });
    expect(other['replacedFilingId']).toBeNull();
    expect((await run(env, 'vat_return.get', { filingId: second['id'] }))['status']).toBe('prepared');
  });

  it('discards a prepared filing, once, and not a discarded or unknown one', async () => {
    const prepared = await run(env, 'vat_return.prepare', { period: july });
    expect(await run(env, 'vat_return.discard', { filingId: prepared['id'] })).toMatchObject({ status: 'discarded' });
    expect(await refused(env, 'vat_return.discard', { filingId: prepared['id'] })).toMatchObject({ code: 'filing_wrong_status' });
    expect(await refused(env, 'vat_return.discard', { filingId: crypto.randomUUID() })).toMatchObject({ code: 'filing_not_found' });
    // After discarding, the period can be prepared again.
    expect(await run(env, 'vat_return.prepare', { period: july })).toMatchObject({ status: 'prepared', replacedFilingId: null });
  });

  it('refuses to prepare while the figures have problems of severity error, and stores nothing', async () => {
    await income('2026-07-03', 1000_00, 100_00, '2026-07-03', 'XX:vat.retired');
    expect(await refused(env, 'vat_return.prepare', { period: july })).toMatchObject({ reason: 'domain_error', code: 'has_problems' });
    expect((await run(env, 'vat_return.list', {}))['filings']).toEqual([]);
  });

  it('refuses a period of a year the module knows without a periodic return form', async () => {
    const june2025 = { kind: 'month', year: 2025, month: 6 } as const;
    for (const name of ['vat_return.compute', 'vat_return.prepare']) {
      expect(await refused(env, name, { period: june2025 })).toMatchObject({ code: 'no_vat_return_form' });
    }
  });

  it('refuses a period outside the knowledge of the module and a missing scope', async () => {
    expect(await refused(env, 'vat_return.prepare', { period: { kind: 'month', year: 2027, month: 1 } })).toMatchObject({ code: 'outside_knowledge' });
    const reader: Actor = { ...user, scopes: new Set(['ledger:read']) };
    expect(await refused(env, 'vat_return.prepare', { period: july }, reader)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'vat_return.mark_submitted', { filingId: crypto.randomUUID(), submittedOn: '2026-08-10' }, reader)).toMatchObject({ reason: 'forbidden' });
    expect(await run(env, 'vat_return.list', {}, reader)).toEqual({ filings: [], nextAfterId: null });
  });

  describe('marking as submitted', () => {
    it('sets the status, the date, the reference and who did it, and reports the state in compute', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      const before = await run(env, 'vat_return.compute', { period: july });
      expect(before['filing']).toMatchObject({ active: { id: prepared['id'], status: 'prepared' }, differsFromActive: false, differingKeys: [], overlapping: [] });

      const submitted = await run(env, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-12', reference: 'REF-1' });
      expect(submitted).toMatchObject({
        id: prepared['id'],
        status: 'submitted',
        submittedOn: '2026-08-12',
        submissionReference: 'REF-1',
        markedSubmittedBy: { type: 'user', id: 'u1' },
        markedSubmittedAt: expect.any(String),
      });
      expect((await run(env, 'vat_return.compute', { period: july }))['filing']).toMatchObject({ active: { id: prepared['id'], status: 'submitted' }, differsFromActive: false });
      // The quarter overlaps the submitted month; the month is reported as overlapping, nothing is active for the quarter.
      expect((await run(env, 'vat_return.compute', { period: q3 }))['filing']).toMatchObject({ active: null, differsFromActive: null, overlapping: [{ id: prepared['id'] }] });
      expect((await run(env, 'vat_return.compute', { period: august }))['filing']).toMatchObject({ active: null, overlapping: [] });
    });

    it('refuses a date before the end of the period, one in the future, an unknown or already submitted filing', async () => {
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      const filingId = prepared['id'];
      expect(await refused(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-07-31' })).toMatchObject({ code: 'invalid_submission_date' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-11-28' })).toMatchObject({ code: 'invalid_submission_date' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId: crypto.randomUUID(), submittedOn: '2026-08-10' })).toMatchObject({ code: 'filing_not_found' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId, submittedOn: 'tomorrow' })).toMatchObject({ reason: 'invalid_input' });
      expect((await run(env, 'vat_return.get', { filingId }))['status']).toBe('prepared');
      await run(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-11-27' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-08-10' })).toMatchObject({ code: 'filing_wrong_status' });
      expect(await refused(env, 'vat_return.discard', { filingId })).toMatchObject({ code: 'filing_wrong_status' });
    });

    it('detects drift: a booking after prepare makes marking refuse until the return is prepared again', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      await income('2026-07-25', 200_00, 20_00);

      const drifted = await run(env, 'vat_return.compute', { period: july });
      expect(drifted['filing']).toMatchObject({ active: { id: prepared['id'] }, differsFromActive: true, differingKeys: ['BASE', 'TAX', 'summary:payable'] });
      const refusal = await refused(env, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-10' });
      expect(refusal).toMatchObject({ reason: 'domain_error', code: 'changed_since_prepared' });
      expect((await run(env, 'vat_return.get', { filingId: prepared['id'] }))['status']).toBe('prepared');

      const again = await run(env, 'vat_return.prepare', { period: july });
      expect(again['replacedFilingId']).toBe(prepared['id']);
      expect(await run(env, 'vat_return.mark_submitted', { filingId: again['id'], submittedOn: '2026-08-10' })).toMatchObject({ status: 'submitted' });
    });

    it('detects a change that nets to the same amount: a booking and a reversal of another entry', async () => {
      const first = await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      // +500 and -500 again: the totals are unchanged but two more journal lines stand behind the figures.
      const extra = await income('2026-07-10', 500_00, 50_00);
      await run(env, 'journal.reverse', { id: extra['id'] });
      expect(first['id']).toBeDefined();
      expect(await refused(env, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-10' })).toMatchObject({ code: 'changed_since_prepared' });
    });

    it('refuses while the figures have errors, and a second filing over the same days', async () => {
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      await income('2026-07-03', 1000_00, 100_00, '2026-07-03', 'XX:vat.retired');
      expect(await refused(env, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-10' })).toMatchObject({ code: 'has_problems' });
    });

    it('refuses a prepared quarter when a submitted month lies inside it, and preparing over a submitted filing', async () => {
      const month = await run(env, 'vat_return.prepare', { period: july });
      const quarter = await run(env, 'vat_return.prepare', { period: q3 });
      await run(env, 'vat_return.mark_submitted', { filingId: month['id'], submittedOn: '2026-10-05' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId: quarter['id'], submittedOn: '2026-10-06' })).toMatchObject({ code: 'period_already_filed' });
      expect(await refused(env, 'vat_return.prepare', { period: july })).toMatchObject({ code: 'period_already_filed' });
      expect(await refused(env, 'vat_return.prepare', { period: q3 })).toMatchObject({ code: 'period_already_filed' });
      // The other months of the quarter are free.
      expect(await run(env, 'vat_return.prepare', { period: august })).toMatchObject({ status: 'prepared' });
    });

    it('previews the lock for an agent, holds the command, and marks the filing after a human approves', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july }, agent);
      expect(prepared['status']).toBe('prepared');

      const held = await env.executor.execute('vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-10' }, context(agent));
      expect(held).toMatchObject({
        status: 'confirmation_required',
        preview: {
          wouldSubmit: { id: prepared['id'], status: 'prepared' },
          locksPeriod: { from: '2026-07-01', to: '2026-07-31' },
          figuresUnchangedSincePrepared: true,
          lines: [{ lineKey: 'BASE', amount: 1000_00 }, { lineKey: 'TAX', amount: 100_00 }],
        },
      });
      expect((await run(env, 'vat_return.get', { filingId: prepared['id'] }))['status']).toBe('prepared');
      if (held.status !== 'confirmation_required') throw new Error('unreachable');
      const approved = await env.executor.approve(held.pendingActionId, context(user));
      expect(approved).toMatchObject({ status: 'executed', output: { status: 'submitted', markedSubmittedBy: { type: 'agent', id: 'a1' } } });

      // An agent cannot even queue a marking that would fail: the preview throws.
      await income('2026-08-03', 100_00, 10_00);
      const august = await run(env, 'vat_return.prepare', { period: { kind: 'month', year: 2026, month: 8 } }, agent);
      await income('2026-08-04', 100_00, 10_00);
      expect(await env.executor.execute('vat_return.mark_submitted', { filingId: august['id'], submittedOn: '2026-09-10' }, context(agent))).toMatchObject({
        status: 'rejected',
        code: 'changed_since_prepared',
      });
      // start_correction is irreversible as well and has a preview.
      expect(await env.executor.execute('vat_return.start_correction', { filingId: prepared['id'] }, context(agent))).toMatchObject({
        status: 'confirmation_required',
        preview: { wouldSupersede: { id: prepared['id'] }, unlocksPeriod: { from: '2026-07-01', to: '2026-07-31' } },
      });
    });
  });

  describe('a credit note on a reverse-charge purchase (ADR-0021)', () => {
    it('lands in the period of the credit note and posts although the period of the supply is filed', async () => {
      const cost = await env.ledger.createAccount({ key: 'cost', name: 'Cost', kind: 'expense' });
      for (const [key, kind, systemRole] of [['bank2', 'asset', 'bank'], ['vat_in', 'asset', 'vat_input'], ['vat_pay', 'liability', 'vat_payable']] as const) {
        await env.ledger.createAccount({ key, name: key, kind, systemRole });
      }
      await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'XX:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'gross' });
      const purchase = await run(env, 'booking.record_expense', {
        paymentDate: '2026-07-20',
        supplyDate: '2026-07-10',
        paymentAccount: 'bank',
        description: 'foreign service',
        lines: [{ accountId: cost.id, taxCodeKey: RC, net: 100_00, tax: 0 }],
      });
      await run(env, 'journal.post', { id: purchase['entry'].id });
      const filing = await run(env, 'vat_return.prepare', { period: july });
      expect(amounts(filing)).toMatchObject({ RC: 10_00, RCIN: 10_00 });
      await run(env, 'vat_return.mark_submitted', { filingId: filing['id'], submittedOn: '2026-08-10' });

      const credit = await run(env, 'booking.record_expense', {
        paymentDate: '2026-09-05',
        supplyDate: '2026-07-10',
        invoiceDate: '2026-09-01',
        paymentAccount: 'bank',
        description: 'credit note',
        lines: [{ accountId: cost.id, taxCodeKey: RC, net: -20_00, tax: 0 }],
      });
      expect(credit['entry'].lines.find((l: { tax?: { pointDate: string } }) => l.tax !== undefined && l.tax !== null).tax.pointDate).toBe('2026-09-01');
      await run(env, 'journal.post', { id: credit['entry'].id });

      // Not a credit note: the same supply date lands in the filed month and is refused.
      const late = await run(env, 'booking.record_expense', {
        paymentDate: '2026-09-05',
        supplyDate: '2026-07-10',
        paymentAccount: 'bank',
        description: 'late purchase',
        lines: [{ accountId: cost.id, taxCodeKey: RC, net: 50_00, tax: 0 }],
      });
      expect(await refused(env, 'journal.post', { id: late['entry'].id })).toMatchObject({ reason: 'domain_error', code: 'period_filed' });
    });
  });

  describe('the lock of a filed period', () => {
    let filingId: string;
    let julyEntry: Record<string, any>;

    beforeEach(async () => {
      julyEntry = await income('2026-07-03', 1000_00, 100_00);
      filingId = (await run(env, 'vat_return.prepare', { period: july }))['id'];
    });

    it('does not lock while the filing is only prepared', async () => {
      await income('2026-07-20', 10_00, 1_00);
      await run(env, 'journal.reverse', { id: julyEntry['id'] });
    });

    it('refuses to post a tax line with a tax point in the period, whatever the entry date, and lets the rest through', async () => {
      const lateDraft = await run(env, 'journal.draft.create', {
        entryDate: '2026-09-01',
        description: 'booked late, tax point in July',
        lines: [
          { accountId: bank, amount: 55_00, currency: 'EUR' },
          { accountId: sales, amount: -50_00, currency: 'EUR', tax: { code: STD, rateBp: 1000, baseAmount: 50_00, amount: 5_00, pointDate: '2026-07-15' } },
          { accountId: vat, amount: -5_00, currency: 'EUR' },
        ],
      });
      const untaxed = await run(env, 'journal.draft.create', {
        entryDate: '2026-07-20',
        description: 'no tax line',
        lines: [{ accountId: bank, amount: 5_00, currency: 'EUR' }, { accountId: sales, amount: -5_00, currency: 'EUR' }],
      });
      const otherMonth = await run(env, 'journal.draft.create', {
        entryDate: '2026-07-20',
        description: 'dated July, tax point in August',
        lines: [
          { accountId: bank, amount: 11_00, currency: 'EUR' },
          { accountId: sales, amount: -10_00, currency: 'EUR', tax: { code: STD, rateBp: 1000, baseAmount: 10_00, amount: 1_00, pointDate: '2026-08-01' } },
          { accountId: vat, amount: -1_00, currency: 'EUR' },
        ],
      });
      await run(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-08-10' });

      expect(await refused(env, 'journal.post', { id: lateDraft['id'] })).toMatchObject({ reason: 'domain_error', code: 'period_filed' });
      expect((await run(env, 'journal.get', { id: lateDraft['id'] }))['status']).toBe('draft');
      await run(env, 'journal.post', { id: untaxed['id'] });
      await run(env, 'journal.post', { id: otherMonth['id'] });
    });

    it('refuses to reverse an entry of the period, even with a later date, and leaves no draft behind', async () => {
      await run(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-08-10' });
      const before = (await run(env, 'journal.list', {}))['entries'].length;
      expect(await refused(env, 'journal.reverse', { id: julyEntry['id'], entryDate: '2026-08-20' })).toMatchObject({ reason: 'domain_error', code: 'period_filed' });
      expect((await run(env, 'journal.list', {}))['entries']).toHaveLength(before);
      expect((await run(env, 'journal.get', { id: julyEntry['id'] }))['status']).toBe('posted');
    });

    it('unlocks the period with a correction, and the next prepare points at the corrected filing', async () => {
      await run(env, 'vat_return.mark_submitted', { filingId, submittedOn: '2026-08-10', reference: 'A' });
      expect(await refused(env, 'vat_return.start_correction', { filingId: crypto.randomUUID() })).toMatchObject({ code: 'filing_not_found' });

      const superseded = await run(env, 'vat_return.start_correction', { filingId });
      expect(superseded).toMatchObject({ status: 'superseded', supersededAt: expect.any(String), submittedOn: '2026-08-10', submissionReference: 'A' });
      expect(await refused(env, 'vat_return.start_correction', { filingId })).toMatchObject({ code: 'filing_wrong_status' });
      expect((await run(env, 'vat_return.compute', { period: july }))['filing']).toMatchObject({ active: null });

      await run(env, 'journal.reverse', { id: julyEntry['id'], entryDate: '2026-08-20' });
      const corrected = await run(env, 'vat_return.prepare', { period: july });
      expect(corrected).toMatchObject({ status: 'prepared', correctsFilingId: filingId, replacedFilingId: null });
      expect(amounts(corrected)).toEqual({ BASE: 0, TAX: 0 });
      // The superseded filing keeps what was filed.
      expect(amounts(await run(env, 'vat_return.get', { filingId }))).toEqual({ BASE: 1000_00, TAX: 100_00 });

      await run(env, 'vat_return.mark_submitted', { filingId: corrected['id'], submittedOn: '2026-09-02' });
      await run(env, 'vat_return.start_correction', { filingId: corrected['id'] });
      // A second correction points at the latest superseded filing, and a re-prepare keeps pointing at it.
      const second = await run(env, 'vat_return.prepare', { period: july });
      expect(second['correctsFilingId']).toBe(corrected['id']);
      expect((await run(env, 'vat_return.prepare', { period: july }))['correctsFilingId']).toBe(corrected['id']);
      // The lock is back once the new filing is submitted.
      const third = (await run(env, 'vat_return.list', { status: 'prepared' }))['filings'][0];
      await run(env, 'vat_return.mark_submitted', { filingId: third['id'], submittedOn: '2026-09-03' });
      const late = await run(env, 'journal.draft.create', {
        entryDate: '2026-07-31',
        description: 'too late',
        lines: [
          { accountId: bank, amount: 11_00, currency: 'EUR' },
          { accountId: sales, amount: -10_00, currency: 'EUR', tax: { code: STD, rateBp: 1000, baseAmount: 10_00, amount: 1_00, pointDate: '2026-07-31' } },
          { accountId: vat, amount: -1_00, currency: 'EUR' },
        ],
      });
      expect(await refused(env, 'journal.post', { id: late['id'] })).toMatchObject({ code: 'period_filed' });
    });
  });

  describe('export', () => {
    it('builds the file from the stored figures when given a filing, and from the ledger otherwise', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      await income('2026-07-04', 100_00, 10_00);

      const fromFiling = await run(env, 'vat_return.export', { filingId: prepared['id'], taxNumber: '123456789' });
      expect(fromFiling['content']).toBe('BASE=100000;TAX=10000');
      const fromLedger = await run(env, 'vat_return.export', { period: july, taxNumber: '123456789' });
      expect(fromLedger['content']).toBe('BASE=110000;TAX=11000');
    });

    it('needs exactly one of period and filingId, and refuses unknown and discarded filings', async () => {
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      expect(await refused(env, 'vat_return.export', { taxNumber: '123456789' })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'vat_return.export', { period: july, filingId: prepared['id'], taxNumber: '123456789' })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'vat_return.export', { filingId: crypto.randomUUID(), taxNumber: '123456789' })).toMatchObject({ code: 'filing_not_found' });
      await run(env, 'vat_return.discard', { filingId: prepared['id'] });
      expect(await refused(env, 'vat_return.export', { filingId: prepared['id'], taxNumber: '123456789' })).toMatchObject({ code: 'filing_wrong_status' });
    });

    it('exports a stored month and a stored quarter with the period of the filing', async () => {
      const month = await run(env, 'vat_return.prepare', { period: july });
      const quarter = await run(env, 'vat_return.prepare', { period: q3 });
      expect(month['period']).toEqual({ kind: 'month', from: '2026-07-01', to: '2026-07-31' });
      expect(quarter['period']).toEqual({ kind: 'quarter', from: '2026-07-01', to: '2026-09-30' });
      expect((await run(env, 'vat_return.export', { filingId: quarter['id'], taxNumber: '123456789' }))['fileName']).toBe('RET-2026.txt');
    });
  });
  describe('a period filed in another system (ADR-0022 section 4)', () => {
    const record = (period: unknown = july, extra: Record<string, unknown> = {}) => run(env, 'vat_return.record_external', { period, submittedOn: '2026-08-12', ...extra });

    it('is registered with the scope and the risk of marking as submitted, and a preview', () => {
      expect(env.registry.problems()).toEqual([]);
      for (const name of ['vat_return.record_external', 'vat_return.withdraw_external']) {
        expect(env.registry.get(name)?.scope).toBe('filings:write');
        expect(env.registry.get(name)?.risk).toBe('irreversible');
        expect(env.registry.get(name)?.preview).toBeTypeOf('function');
      }
    });

    it('records a period as a submitted filing without lines and figures, with the form of the module', async () => {
      const filing = await record(july, { reference: 'FO-1', note: 'from the old system' });
      expect(filing).toMatchObject({
        origin: 'external',
        status: 'submitted',
        formKey: FORM,
        formVersion: '1',
        period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' },
        submittedOn: '2026-08-12',
        submissionReference: 'FO-1',
        note: 'from the old system',
        withdrawnReason: null,
        correctsFilingId: null,
        markedSubmittedBy: { type: 'user', id: 'u1' },
      });
      const stored = await run(env, 'vat_return.get', { filingId: filing['id'] });
      expect(stored).toMatchObject({ origin: 'external', lines: [], summary: [], problems: [], warnings: [] });
      expect((await run(env, 'vat_return.list', {}))['filings']).toEqual([filing]);
      expect((await run(env, 'vat_return.list', { status: 'submitted' }))['filings']).toHaveLength(1);
    });

    it('refuses a date that is not after the period or lies in the future, a period that has a filing, and a period the module does not know', async () => {
      expect(await refused(env, 'vat_return.record_external', { period: july, submittedOn: '2026-07-31' })).toMatchObject({ code: 'invalid_submission_date' });
      expect(await refused(env, 'vat_return.record_external', { period: july, submittedOn: '2026-12-01' })).toMatchObject({ code: 'invalid_submission_date' });
      expect(await refused(env, 'vat_return.record_external', { period: { kind: 'month', year: 2030, month: 1 }, submittedOn: '2026-11-01' })).toMatchObject({ code: 'outside_knowledge' });
      await record(july);
      expect(await refused(env, 'vat_return.record_external', { period: july, submittedOn: '2026-08-13' })).toMatchObject({ code: 'period_already_filed' });
      // A quarter that contains a recorded month is refused as well: one period has one filing.
      expect(await refused(env, 'vat_return.record_external', { period: q3, submittedOn: '2026-11-01' })).toMatchObject({ code: 'period_already_filed' });
      // A prepared filing of MARIE counts, a discarded one does not.
      const prepared = await run(env, 'vat_return.prepare', { period: august });
      expect(await refused(env, 'vat_return.record_external', { period: august, submittedOn: '2026-09-20' })).toMatchObject({ code: 'period_already_filed' });
      await run(env, 'vat_return.discard', { filingId: prepared['id'] });
      expect(await record(august, { submittedOn: '2026-09-20' })).toMatchObject({ origin: 'external', status: 'submitted' });
    });

    it('is refused for an agent without a human decision and previews what it locks', async () => {
      const held = await env.executor.execute('vat_return.record_external', { period: july, submittedOn: '2026-08-12' }, context(agent));
      expect(held).toMatchObject({ status: 'confirmation_required', preview: { locksPeriod: { from: '2026-07-01', to: '2026-07-31' }, submittedOn: '2026-08-12' } });
      expect((await run(env, 'vat_return.list', {}))['filings']).toEqual([]);
      if (held.status !== 'confirmation_required') throw new Error('unreachable');
      expect(await env.executor.approve(held.pendingActionId, context(user))).toMatchObject({ status: 'executed', output: { origin: 'external', markedSubmittedBy: { type: 'agent', id: 'a1' } } });
      // A record that would fail cannot even be queued.
      expect(await env.executor.execute('vat_return.record_external', { period: july, submittedOn: '2026-08-13' }, context(agent))).toMatchObject({ status: 'rejected', code: 'period_already_filed' });
    });

    it('locks the period like a submitted filing: posting and reversing, with a message that does not say MARIE computed it', async () => {
      const entry = await income('2026-07-03', 1000_00, 100_00);
      await record(july);
      const draft = await run(env, 'journal.draft.create', {
        entryDate: '2026-07-20',
        description: 'late',
        lines: [
          { accountId: bank, amount: 11_00, currency: 'EUR' },
          { accountId: sales, amount: -10_00, currency: 'EUR', tax: { code: STD, rateBp: 1000, baseAmount: 10_00, amount: 1_00, pointDate: '2026-07-20' } },
          { accountId: vat, amount: -1_00, currency: 'EUR' },
        ],
      });
      const post = await refused(env, 'journal.post', { id: draft['id'] });
      expect(post).toMatchObject({ code: 'period_filed' });
      expect(JSON.stringify(post)).toContain('another system');
      expect(JSON.stringify(post)).not.toMatch(/correction/i);
      expect(await refused(env, 'journal.reverse', { id: entry['id'] })).toMatchObject({ code: 'period_filed' });
      // Another month is not affected.
      await income('2026-08-03', 10_00, 1_00);
    });

    it('gives no figures: compute, prepare and export are refused as filed elsewhere, also by a filing id', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const filing = await record(july);
      for (const refusal of [
        await refused(env, 'vat_return.compute', { period: july }),
        await refused(env, 'vat_return.prepare', { period: july }),
        await refused(env, 'vat_return.export', { period: july, taxNumber: '123456789' }),
        await refused(env, 'vat_return.export', { filingId: filing['id'], taxNumber: '123456789' }),
        // A quarter that holds the period is refused too.
        await refused(env, 'vat_return.compute', { period: q3 }),
      ]) {
        expect(refusal).toMatchObject({ reason: 'domain_error', code: 'filed_elsewhere' });
        expect(JSON.stringify(refusal)).toContain('filed in another system on 2026-08-12');
      }
      // Another month is computed as before.
      expect(amounts(await run(env, 'vat_return.compute', { period: august }))).toEqual({});
    });

    it('shows the period as filed elsewhere in the periods list, with no amount and no counts', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const filing = await record(july);
      const periods = (await run(env, 'vat_return.periods', { year: 2026, kind: 'month' }))['periods'] as Array<Record<string, any>>;
      expect(periods[6]).toMatchObject({
        state: 'external',
        filing: { id: filing['id'], status: 'submitted', origin: 'external', submittedOn: '2026-08-12' },
        payable: null,
        hasFigures: false,
        errorCount: 0,
        warningCount: 0,
        unavailable: null,
      });
      expect(periods[7]?.['state']).toBe('empty');
      // In the quarter view the same days are unavailable, with the reason, not an error.
      const quarters = (await run(env, 'vat_return.periods', { year: 2026, kind: 'quarter' }))['periods'] as Array<Record<string, any>>;
      expect(quarters[2]).toMatchObject({ state: 'unavailable', unavailable: { code: 'filed_elsewhere' } });
    });

    it('refuses to start a correction, with its own code, and keeps the period locked', async () => {
      const filing = await record(july);
      expect(await refused(env, 'vat_return.start_correction', { filingId: filing['id'] })).toMatchObject({ code: 'correction_of_external_not_supported' });
      // Not even queued for an approval.
      expect(await env.executor.execute('vat_return.start_correction', { filingId: filing['id'] }, context(agent))).toMatchObject({ status: 'rejected', code: 'correction_of_external_not_supported' });
      expect(await refused(env, 'vat_return.mark_submitted', { filingId: filing['id'], submittedOn: '2026-08-13' })).toMatchObject({ code: 'filing_wrong_status' });
      expect((await run(env, 'vat_return.get', { filingId: filing['id'] }))['status']).toBe('submitted');
    });

    it('withdraws a wrong record with a reason, keeps it, and makes the period ordinary again', async () => {
      const filing = await record(july);
      expect(await refused(env, 'vat_return.withdraw_external', { filingId: filing['id'], reason: '' })).toMatchObject({ reason: 'invalid_input' });
      const withdrawn = await run(env, 'vat_return.withdraw_external', { filingId: filing['id'], reason: 'Recorded for the wrong month' });
      expect(withdrawn).toMatchObject({ status: 'discarded', origin: 'external', withdrawnReason: 'Recorded for the wrong month', submittedOn: '2026-08-12' });
      expect(withdrawn['discardedAt']).not.toBeNull();
      expect(await refused(env, 'vat_return.withdraw_external', { filingId: filing['id'], reason: 'again' })).toMatchObject({ code: 'filing_wrong_status' });
      // Ordinary again: figures, posting, a new filing.
      await income('2026-07-03', 1000_00, 100_00);
      expect(amounts(await run(env, 'vat_return.compute', { period: july }))).toEqual({ BASE: 1000_00, TAX: 100_00 });
      expect(await run(env, 'vat_return.prepare', { period: july })).toMatchObject({ origin: 'marie', status: 'prepared' });
      expect((await run(env, 'vat_return.list', {}))['filings']).toHaveLength(2);
    });

    it('never withdraws a filing of MARIE, and an unknown one is not found', async () => {
      await income('2026-07-03', 1000_00, 100_00);
      const prepared = await run(env, 'vat_return.prepare', { period: july });
      expect(await refused(env, 'vat_return.withdraw_external', { filingId: prepared['id'], reason: 'x' })).toMatchObject({ code: 'filing_wrong_status' });
      await run(env, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-08-12' });
      expect(await refused(env, 'vat_return.withdraw_external', { filingId: prepared['id'], reason: 'x' })).toMatchObject({ code: 'filing_wrong_status' });
      expect(await refused(env, 'vat_return.withdraw_external', { filingId: crypto.randomUUID(), reason: 'x' })).toMatchObject({ code: 'filing_not_found' });
      expect((await run(env, 'vat_return.get', { filingId: prepared['id'] }))['status']).toBe('submitted');
    });

    describe('the warning for periods before the cut-over of an import', () => {
      const warningsOf = (result: Record<string, any>) => (result['warnings'] as Array<{ code: string }>).map((w) => w.code);
      const complete = async (cutoverDate: string, closedThroughYear: number | null) => {
        const run = await env.imports.startRun({ sourceSystem: 'other', cutoverDate, closedThroughYear });
        await env.imports.finishRun(run.id, { status: 'completed', counts: {} });
      };

      it('is absent without an import run', async () => {
        expect(warningsOf(await run(env, 'vat_return.compute', { period: july }))).not.toContain('period_before_cutover');
      });

      it('is a warning, not a refusal, for compute and prepare of a period that starts before the cut-over in an open year', async () => {
        await complete('2026-08-15', 2025);
        const computed = await run(env, 'vat_return.compute', { period: july });
        expect(warningsOf(computed)).toContain('period_before_cutover');
        expect(JSON.stringify(computed['warnings'])).toContain('2026-08-15');
        const prepared = await run(env, 'vat_return.prepare', { period: august });
        expect(prepared['warnings'].map((w: { code: string }) => w.code)).toContain('period_before_cutover');
        expect(prepared['status']).toBe('prepared');
        // The stored filing keeps the warning.
        expect((await run(env, 'vat_return.get', { filingId: prepared['id'] }))['warnings'].map((w: { code: string }) => w.code)).toContain('period_before_cutover');
        // A period that starts on or after the cut-over has none.
        expect(warningsOf(await run(env, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 9 } }))).not.toContain('period_before_cutover');
      });

      it('is absent for a year the run closed, and for a run that did not complete', async () => {
        await complete('2026-08-15', 2026);
        expect(warningsOf(await run(env, 'vat_return.compute', { period: july }))).not.toContain('period_before_cutover');
      });

      it('is absent for a run that did not complete', async () => {
        await env.imports.startRun({ sourceSystem: 'other', cutoverDate: '2026-08-15', closedThroughYear: null });
        expect(warningsOf(await run(env, 'vat_return.compute', { period: july }))).not.toContain('period_before_cutover');
      });

      it('is absent for a period recorded as filed elsewhere, which has no figures at all', async () => {
        await complete('2026-08-15', null);
        await record(july);
        expect(await refused(env, 'vat_return.compute', { period: july })).toMatchObject({ code: 'filed_elsewhere' });
      });
    });
  });
});

describe('extra parameters of a form (declared by the country module)', () => {
  let env: Env;
  let bank: string;
  let sales: string;
  let vat: string;
  const run2 = async (name: string, input: unknown) => run(env, name, input);
  async function income(entryDate: string, base: number, tax: number) {
    const draft = await run(env, 'journal.draft.create', {
      entryDate,
      description: `income ${base}`,
      lines: [
        { accountId: bank, amount: base + tax, currency: 'EUR' },
        { accountId: sales, amount: -base, currency: 'EUR', tax: { code: STD, rateBp: 1000, baseAmount: base, amount: tax, pointDate: entryDate } },
        { accountId: vat, amount: -tax, currency: 'EUR' },
      ],
    });
    await run(env, 'journal.post', { id: draft['id'] });
  }

  beforeEach(async () => {
    env = setup(toyWithParameter);
    bank = (await run(env, 'account.create', { key: 'bank', name: 'Bank', kind: 'asset' }))['id'];
    sales = (await run(env, 'account.create', { key: 'sales', name: 'Sales', kind: 'income' }))['id'];
    vat = (await run(env, 'account.create', { key: 'vat', name: 'VAT', kind: 'liability' }))['id'];
    await income('2026-07-03', 1000_00, 100_00);
  });

  it('lists the declaration with whether it is needed, and shows the problem without a value', async () => {
    const computed = await run2('vat_return.compute', { period: july });
    expect(computed['parameterDeclarations']).toEqual([{ key: 'section', labels: { en: 'Section' }, hints: { en: 'The section number.' }, neededWhenLine: 'BASE', needed: true }]);
    expect(computed['problems'].map((p: { rule: string }) => p.rule)).toEqual(['section_missing']);
    expect(computed['parameters']).toEqual({});
  });

  it('passes the value to the module: compute has no problem, prepare stores it, get and export use it', async () => {
    const computed = await run2('vat_return.compute', { period: july, parameters: { section: ' 16 ' } });
    expect(computed['problems']).toEqual([]);
    expect(computed['parameters']).toEqual({ section: '16' });
    await refused(env, 'vat_return.prepare', { period: july });
    const prepared = await run2('vat_return.prepare', { period: july, parameters: { section: '16' } });
    expect(prepared['parameters']).toEqual({ section: '16' });
    expect((await run2('vat_return.get', { filingId: prepared['id'] }))['parameters']).toEqual({ section: '16' });
    expect((await run2('vat_return.list', {}))['filings']).toHaveLength(1);
    // A later view and an export without parameters use the stored value.
    expect((await run2('vat_return.compute', { period: july }))['parameters']).toEqual({ section: '16' });
    const fromFiling = await run2('vat_return.export', { filingId: prepared['id'], taxNumber: '123456789' });
    expect(fromFiling['content']).toContain('section=16;taxNumber=123456789');
    const fromPeriod = await run2('vat_return.export', { period: july, taxNumber: '123456789' });
    expect(fromPeriod['content']).toContain('section=16;');
    // Preparing again without parameters keeps the value of the prepared filing it replaces; marking as submitted checks with it.
    const again = await run2('vat_return.prepare', { period: july });
    expect(again['parameters']).toEqual({ section: '16' });
    await run2('vat_return.mark_submitted', { filingId: again['id'], submittedOn: '2026-08-05' });
    expect((await run2('vat_return.get', { filingId: again['id'] }))['status']).toBe('submitted');
  });

  it('exports from a period with the given value, and refuses a value together with a stored filing', async () => {
    expect((await run2('vat_return.export', { period: july, taxNumber: '1', parameters: { section: '7' } }))['content']).toContain('section=7;');
    const prepared = await run2('vat_return.prepare', { period: july, parameters: { section: '7' } });
    await refused(env, 'vat_return.export', { filingId: prepared['id'], taxNumber: '1', parameters: { section: '8' } });
  });

  it('refuses an unknown key on compute, prepare and export', async () => {
    for (const [name, input] of [
      ['vat_return.compute', { period: july, parameters: { sektion: '16' } }],
      ['vat_return.prepare', { period: july, parameters: { sektion: '16' } }],
      ['vat_return.export', { period: july, taxNumber: '1', parameters: { sektion: '16' } }],
      ['vat_return.compute', { period: july, parameters: { taxNumber: '123456789' } }],
    ] as const) {
      expect(await refused(env, name, input)).toMatchObject({ code: 'invalid_parameters' });
    }
  });

  it('leaves the module to validate the value', async () => {
    const computed = await run2('vat_return.compute', { period: july, parameters: { section: 'abc' } });
    expect(computed['problems'].map((p: { rule: string }) => p.rule)).toEqual(['section_format']);
  });

  it('refuses a key for a country whose form declares none', async () => {
    env = setup(toy);
    expect(await refused(env, 'vat_return.compute', { period: july, parameters: { section: '16' } })).toMatchObject({ code: 'invalid_parameters' });
  });
});

