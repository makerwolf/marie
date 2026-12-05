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
import { beforeEach, describe, expect, it } from 'vitest';
import { registerBookingCommands } from './booking.js';
import { registerLedgerCommands } from './commands.js';
import { InMemoryLedgerRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository } from './memory.js';
import { LEDGER_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE, type Account } from './repository.js';
import { registerTaxProfileCommands } from './tax-profile.js';

const ORG = 'org-1';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };
const code = (key: string, extra: Partial<TaxCode> = {}): TaxCode => ({
  key,
  direction: 'both',
  category: 'taxable',
  rate: 1000,
  validFrom: '2026-01-01',
  source,
  ...extra,
});

/** What the posting policy asked the country module about tax points. */
const asked: TaxPointInput[] = [];
/** When set, the toy rule wants the invoice date on the input side, as the Austrian one does. */
let wantsInvoiceDate = false;

/** A country that is not any real one: ten percent VAT, and a scheme that forces the gross treatment. */
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2026-12-31' },
  taxProfile: {
    schemes: () => [
      { key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source },
      { key: 'XX:exempt', chargesVat: false, mayDeductInputVat: false, forcedProfitVatTreatment: { value: 'gross', source }, source },
    ],
  },
  tax: {
    codes: (on) => [
      code('XX:vat.std'),
      code('XX:vat.rc', { category: 'reverse_charge' }),
      // A rate that exists only from 2026-07-01.
      ...(on >= '2026-07-01' ? [code('XX:vat.low', { rate: 500, validFrom: '2026-07-01' })] : []),
    ],
    taxPointDate: (input) => {
      asked.push(input);
      // Stands in for a rule that needs the invoice date on the input side.
      return wantsInvoiceDate && input.side === 'input' && input.invoiceDate === undefined
        ? { date: input.paymentDate, assumed: true, missing: ['invoice_date'], source }
        : { date: input.paymentDate, assumed: false, source };
    },
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => {
      const date = input.supplyDate ?? input.paymentDate;
      if (date < '2026-01-01' || date > '2026-12-31') throw new OutsideKnowledgeError('XX', date, '2026-01-01', '2026-12-31');
      return { date, assumed: input.supplyDate === undefined, source };
    },
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  forms: { lineLabels: () => ({}), dueDate: () => undefined, versions: () => [], finalize: () => ({ lines: [], problems: [], summary: [] }), exportFile: () => { throw new Error('not needed'); } },
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: NO_INVOICING.identifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: () => '2030-12-31' },
  conformance: { fixtures: () => [] },
};

const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read', 'ledger:write', 'ledger:post']) };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: user.scopes };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup() {
  const ledger = new InMemoryLedgerRepository();
  const profiles = new InMemoryTaxProfileRepository();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit: new InMemoryAuditLog(),
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [TAX_PROFILE_STORE, profiles],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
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
  return { ledger, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}

type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};

/** A command a rule refused: the rejected result, not an exception. */
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

describe('tax profile and booking commands (in memory, toy country)', () => {
  let env: Env;
  const profile = { vatBasis: 'cash', vatFilingFrequency: 'quarterly' } as const;

  beforeEach(() => {
    env = setup();
  });

  it('registers consistently: every draft and book command has an inverse', () => {
    expect(env.registry.problems()).toEqual([]);
  });

  it('sets a first period, closes it when the next one starts, and answers by date with an exclusive end', async () => {
    const first = await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt' });
    expect(first).toMatchObject({ validFrom: '2026-01-01', validTo: null, profitVatTreatment: 'gross', profitMethod: 'cash_basis' });
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2027-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' });

    const list = (await run(env, 'tax_profile.list', {}))['periods'] as Array<Record<string, unknown>>;
    expect(list.map((p) => [p['validFrom'], p['validTo'], p['vatScheme']])).toEqual([
      ['2026-01-01', '2027-01-01', 'XX:exempt'],
      ['2027-01-01', null, 'XX:standard'],
    ]);
    const at = async (date: string) => ((await run(env, 'tax_profile.get', { date }))['period'] as { vatScheme: string } | null)?.vatScheme ?? null;
    expect(await at('2025-12-31')).toBeNull();
    expect(await at('2026-12-31')).toBe('XX:exempt');
    expect(await at('2027-01-01')).toBe('XX:standard');
  });

  it('rejects a period that does not start after the latest one, or inside a closed one', async () => {
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'XX:exempt' });
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'XX:exempt' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_overlap' });
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_overlap' });
  });

  it('checks the scheme against the country module and the forced treatment', async () => {
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:nope' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt', profitVatTreatment: 'net' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
    expect(await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt', profitVatTreatment: 'gross' })).toMatchObject({ profitVatTreatment: 'gross' });
  });

  it('refuses a change of the profit VAT treatment inside a year, also without postings, but not the first period', async () => {
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' });
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-07-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' })).toMatchObject({
      reason: 'domain_error',
      code: 'profit_vat_treatment_change_mid_year',
    });
    // The same method may start on any date.
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-07-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' });
    // A change on 1 January is allowed while nothing is posted.
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2027-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
  });

  it('refuses a change of the profit VAT treatment once an entry is posted, but keeps the method of old years', async () => {
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' });
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2027-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
    const bank = await env.ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset' });
    const sales = await env.ledger.createAccount({ key: 'sales', name: 'Sales', kind: 'income' });
    const draft = await env.ledger.createDraft({
      entryDate: '2026-03-01',
      description: 'sale',
      sourceType: 'manual',
      lines: [{ accountId: bank.id, amount: 100, currency: 'EUR' }, { accountId: sales.id, amount: -100, currency: 'EUR' }],
    });
    await env.ledger.postEntry(draft.id);
    expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2028-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' })).toMatchObject({
      reason: 'domain_error',
      code: 'profit_vat_treatment_change_unsupported',
    });
    // The same method may continue (also a forced gross after gross), and the old periods are untouched.
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2028-01-01', vatScheme: 'XX:exempt' });
    const list = (await run(env, 'tax_profile.list', {}))['periods'] as Array<Record<string, unknown>>;
    expect(list.map((p) => [p['validFrom'], p['profitVatTreatment']])).toEqual([
      ['2026-01-01', 'net'],
      ['2027-01-01', 'gross'],
      ['2028-01-01', 'gross'],
    ]);
  });

  it('an agent needs a confirmation to set a profile', async () => {
    const result = await env.executor.execute('tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt' }, context(agent));
    expect(result.status).toBe('confirmation_required');
  });

  describe('booking', () => {
    const accounts: Record<string, Account> = {};
    beforeEach(async () => {
      for (const [key, kind, systemRole] of [
        ['cost', 'expense', undefined],
        ['sales', 'income', undefined],
        ['bank', 'asset', 'bank'],
        ['vat_input', 'asset', 'vat_input'],
        ['vat_payable', 'liability', 'vat_payable'],
      ] as const) {
        accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
      }
    });
    const id = (key: string) => (accounts[key] as Account).id;

    it('needs a tax profile for the payment date', async () => {
      expect(await refused(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] })).toMatchObject({ reason: 'domain_error', code: 'no_tax_profile' });
    });

    it('records an expense as a draft with VAT lines and returns the warnings', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const out = await run(env, 'booking.record_expense', {
        paymentDate: '2026-03-15',
        paymentAccount: 'bank',
        description: 'Paper',
        lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 9_00 }],
      });
      expect(out['entry']).toMatchObject({ status: 'draft', entryDate: '2026-03-15', description: 'Paper', sourceType: 'manual' });
      expect(out['entry'].lines.map((l: { accountId: string; amount: number }) => [l.accountId, l.amount])).toEqual([
        [id('cost'), 100_00],
        [id('vat_input'), 9_00],
        [id('bank'), -109_00],
      ]);
      expect(out['warnings']).toEqual([expect.objectContaining({ code: 'tax_differs_from_rate', lineIndex: 0 })]);
      expect(await env.ledger.getEntry(out['entry'].id)).toMatchObject({ status: 'draft' });
    });

    it('asks for the tax point with the side, the invoice date and whether the line reduces the consideration', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      asked.length = 0;
      wantsInvoiceDate = true;
      const line = (net: number) => [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net, tax: net / 10 }];
      const out = await run(env, 'booking.record_expense', { paymentDate: '2026-03-15', invoiceDate: '2026-03-01', paymentAccount: 'bank', description: 'Paper', lines: line(100_00) });
      expect(out['warnings']).toEqual([]);
      await run(env, 'booking.record_expense', { paymentDate: '2026-03-15', invoiceDate: '2026-03-10', paymentAccount: 'bank', description: 'Credit note', lines: line(-20_00) });
      const noDate = await run(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'No date', lines: line(10_00) });
      expect(noDate['warnings']).toEqual([expect.objectContaining({ code: 'tax_point_assumed', message: expect.stringContaining('the date of the invoice') })]);
      await run(env, 'booking.record_income', { paymentDate: '2026-03-15', invoiceDate: '2026-03-01', paymentAccount: 'bank', description: 'Sale', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      expect(asked.map((a) => [a.side, a.invoiceDate, a.considerationChange])).toEqual([
        ['input', '2026-03-01', undefined],
        ['input', '2026-03-10', true],
        ['input', undefined, undefined],
        ['output', undefined, undefined],
      ]);
      wantsInvoiceDate = false;
    });

    it('records income, and a scheme without VAT refuses a taxable code', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const out = await run(env, 'booking.record_income', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'Sale', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      expect(out['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([-100_00, -10_00, 110_00]);

      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-07-01', vatScheme: 'XX:exempt' });
      expect(await refused(env, 'booking.record_income', { paymentDate: '2026-08-01', paymentAccount: 'bank', description: 'Sale', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] })).toMatchObject({ reason: 'domain_error', code: 'scheme_does_not_charge_vat' });
    });

    describe('rate date', () => {
      const line = (taxCodeKey: string, tax: number) => [{ accountId: id('cost'), taxCodeKey, net: 100_00, tax }];
      const expenseInput = (extra: Record<string, unknown>, lines: unknown) => ({ paymentDate: '2026-07-05', paymentAccount: 'bank', description: 'x', lines, ...extra });
      const expense = (extra: Record<string, unknown>, lines = line('XX:vat.low', 5_00)) => run(env, 'booking.record_expense', expenseInput(extra, lines));
      const refusedExpense = (extra: Record<string, unknown>, lines = line('XX:vat.low', 5_00)) => refused(env, 'booking.record_expense', expenseInput(extra, lines));
      beforeEach(async () => {
        await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      });

      it('takes the tax codes of the supply date, not of the payment date', async () => {
        expect(await refusedExpense({ supplyDate: '2026-06-30' })).toMatchObject({ reason: 'domain_error', code: 'tax_code_not_valid' });
        const out = await expense({ supplyDate: '2026-07-01' });
        expect(out['warnings']).toEqual([]);
        expect(out['entry']).toMatchObject({ entryDate: '2026-07-05' });
      });

      it('applies to income as well', async () => {
        expect(await refused(env, 'booking.record_income', { paymentDate: '2026-07-05', supplyDate: '2026-06-30', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.low', net: 100_00, tax: 5_00 }] })).toMatchObject({ reason: 'domain_error', code: 'tax_code_not_valid' });
      });

      it('falls back to the payment date and warns when that could matter', async () => {
        const out = await expense({});
        expect(out['warnings']).toEqual([expect.objectContaining({ code: 'rate_date_assumed', lineIndex: 0 })]);
      });

      it('does not warn when the code is the same a month before payment, or when the supply date is given', async () => {
        expect((await expense({}, line('XX:vat.std', 10_00)))['warnings']).toEqual([]);
        expect((await expense({ paymentDate: '2026-09-05' }))['warnings']).toEqual([]);
        expect((await expense({ supplyDate: '2026-07-02' }))['warnings']).toEqual([]);
      });

      it('returns the typed error when the supply date is outside the module knowledge', async () => {
        expect(await refusedExpense({ supplyDate: '2025-12-31' }, line('XX:vat.std', 10_00))).toMatchObject({ reason: 'domain_error', code: 'outside_knowledge' });
        expect(await refusedExpense({ paymentDate: '2026-01-10', supplyDate: '2025-12-20' }, line('XX:vat.std', 10_00))).toMatchObject({ reason: 'domain_error', code: 'outside_knowledge' });
      });
    });

    it('refuses foreign currency', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const base = { paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] };
      expect(await refused(env, 'booking.record_expense', { ...base, paymentDate: '2026-03-15', currency: 'USD' })).toMatchObject({ reason: 'domain_error', code: 'foreign_currency_unsupported' });
    });

    it('does not touch the ledger when the booking fails', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      expect(await refused(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:unknown', net: 100_00, tax: 0 }] })).toMatchObject({ reason: 'domain_error', code: 'tax_code_not_valid' });
      expect(await env.ledger.listEntries({ limit: 10 })).toEqual([]);
    });

    it('a posted entry with tax blocks a profile that starts on or before its date', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const out = await run(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-10', vatScheme: 'XX:exempt' }); // the entry is still a draft: allowed
      await run(env, 'journal.post', { id: out['entry'].id });
      expect(await refused(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-15', vatScheme: 'XX:standard', profitVatTreatment: 'gross' })).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-16', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
    });
  });
});
