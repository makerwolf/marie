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
import type { CountryModule, SourceRef, TaxCode } from '@marie/country-api';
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
    codes: () => [code('XX:vat.std'), code('XX:vat.rc', { category: 'reverse_charge' })],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  forms: { versions: () => [] },
  thresholds: { monitors: () => [], evaluate: () => ({ status: 'within', messageKey: 'k' }) },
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
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-07-01', vatScheme: 'XX:standard', profitVatTreatment: 'net' });

    const list = (await run(env, 'tax_profile.list', {}))['periods'] as Array<Record<string, unknown>>;
    expect(list.map((p) => [p['validFrom'], p['validTo'], p['vatScheme']])).toEqual([
      ['2026-01-01', '2026-07-01', 'XX:exempt'],
      ['2026-07-01', null, 'XX:standard'],
    ]);
    const at = async (date: string) => ((await run(env, 'tax_profile.get', { date }))['period'] as { vatScheme: string } | null)?.vatScheme ?? null;
    expect(await at('2025-12-31')).toBeNull();
    expect(await at('2026-06-30')).toBe('XX:exempt');
    expect(await at('2026-07-01')).toBe('XX:standard');
  });

  it('rejects a period that does not start after the latest one, or inside a closed one', async () => {
    await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'XX:exempt' });
    await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-01', vatScheme: 'XX:exempt' })).rejects.toMatchObject({ code: 'tax_profile_overlap' });
    await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt' })).rejects.toMatchObject({ code: 'tax_profile_overlap' });
  });

  it('checks the scheme against the country module and the forced treatment', async () => {
    await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:nope' })).rejects.toMatchObject({ code: 'tax_profile_invalid' });
    await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt', profitVatTreatment: 'net' })).rejects.toMatchObject({ code: 'tax_profile_invalid' });
    await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard' })).rejects.toMatchObject({ code: 'tax_profile_invalid' });
    expect(await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:exempt', profitVatTreatment: 'gross' })).toMatchObject({ profitVatTreatment: 'gross' });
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
      await expect(
        run(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] }),
      ).rejects.toMatchObject({ code: 'no_tax_profile' });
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

    it('records income, and a scheme without VAT refuses a taxable code', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const out = await run(env, 'booking.record_income', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'Sale', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      expect(out['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([-100_00, -10_00, 110_00]);

      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-07-01', vatScheme: 'XX:exempt' });
      await expect(
        run(env, 'booking.record_income', { paymentDate: '2026-08-01', paymentAccount: 'bank', description: 'Sale', lines: [{ accountId: id('sales'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] }),
      ).rejects.toMatchObject({ code: 'scheme_does_not_charge_vat' });
    });

    it('refuses foreign currency', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const base = { paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] };
      await expect(run(env, 'booking.record_expense', { ...base, paymentDate: '2026-03-15', currency: 'USD' })).rejects.toMatchObject({ code: 'foreign_currency_unsupported' });
    });

    it('does not touch the ledger when the booking fails', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      await expect(
        run(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:unknown', net: 100_00, tax: 0 }] }),
      ).rejects.toMatchObject({ code: 'tax_code_not_valid' });
      expect(await env.ledger.listEntries({ limit: 10 })).toEqual([]);
    });

    it('a posted entry with tax blocks a profile that starts on or before its date', async () => {
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
      const out = await run(env, 'booking.record_expense', { paymentDate: '2026-03-15', paymentAccount: 'bank', description: 'x', lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }] });
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-10', vatScheme: 'XX:exempt' }); // the entry is still a draft: allowed
      await run(env, 'journal.post', { id: out['entry'].id });
      await expect(run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-15', vatScheme: 'XX:standard', profitVatTreatment: 'net' })).rejects.toMatchObject({ code: 'tax_profile_invalid' });
      await run(env, 'tax_profile.set', { ...profile, validFrom: '2026-03-16', vatScheme: 'XX:standard', profitVatTreatment: 'net' });
    });
  });
});
