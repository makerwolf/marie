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
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type SourceRef, type TaxCode } from '@marie/country-api';
import { beforeEach, describe, expect, it } from 'vitest';
import { isValidIban, normalizeIban, registerBankAccountCommands } from './bank-account.js';
import { registerBookingCommands } from './booking.js';
import { registerLedgerCommands } from './commands.js';
import { registerImportCommands, IMPORT_STORE } from './imports.js';
import { InMemoryBankAccountRepository, InMemoryImportRepository, InMemoryLedgerRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository } from './memory.js';
import { BANK_ACCOUNT_STORE, LEDGER_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE, type Account } from './repository.js';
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
    codes: (on) => [
      code('XX:vat.std'),
      code('XX:vat.rc', { category: 'reverse_charge' }),
      // A rate that exists only from 2026-07-01.
      ...(on >= '2026-07-01' ? [code('XX:vat.low', { rate: 500, validFrom: '2026-07-01' })] : []),
    ],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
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

const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['import:write', 'ledger:read', 'ledger:write', 'ledger:post', 'bank:read', 'bank:write']) };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup() {
  const ledger = new InMemoryLedgerRepository();
  const banks = new InMemoryBankAccountRepository();
  const profiles = new InMemoryTaxProfileRepository();
  const audit = new InMemoryAuditLog();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [BANK_ACCOUNT_STORE, banks],
          [TAX_PROFILE_STORE, profiles],
          [IMPORT_STORE, new InMemoryImportRepository()],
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
  registerBankAccountCommands(registry);
  registerBookingCommands(registry, countries);
  registerImportCommands(registry, countries);
  return { audit, ledger, registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown) => {
  const result = await env.executor.execute(name, input, context(user));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown) => {
  const result = await env.executor.execute(name, input, context(user));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const IBAN = 'AT61 1904 3002 3457 3201';
const IBAN_NORMAL = 'AT611904300234573201';

describe('bank accounts and bookings that name one (in memory)', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  const id = (key: string) => (accounts[key] as Account).id;

  beforeEach(async () => {
    env = setup();
    for (const [key, kind, systemRole] of [
      ['cost', 'expense', undefined],
      ['bank', 'asset', 'bank'],
      ['cash', 'asset', 'cash'],
      ['vat_input', 'asset', 'vat_input'],
      ['vat_payable', 'liability', 'vat_payable'],
    ] as const) {
      accounts[key] = await env.ledger.createAccount({ key, name: key, kind, ...(systemRole !== undefined && { systemRole }) });
    }
    await run(env, 'tax_profile.set', { vatBasis: 'cash', vatFilingFrequency: 'quarterly', validFrom: '2026-01-01', vatScheme: 'XX:standard', profitVatTreatment: 'gross' });
  });

  const expense = (extra: Record<string, unknown> = {}) => ({
    paymentDate: '2026-03-15',
    paymentAccount: 'bank',
    description: 'Paper',
    lines: [{ accountId: id('cost'), taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }],
    ...extra,
  });
  const moneyLine = (out: Record<string, any>) => out['entry'].lines.at(-1) as { accountId: string; amount: number };

  it('registers consistently and the scopes are bank:read for the list and bank:write for the rest', () => {
    expect(env.registry.problems()).toEqual([]);
    const scopes = Object.fromEntries(env.registry.list().filter((c) => c.name.startsWith('bank_account.')).map((c) => [c.name, c.scope]));
    expect(scopes).toEqual({ 'bank_account.create': 'bank:write', 'bank_account.update': 'bank:write', 'bank_account.list': 'bank:read' });
  });

  it('the first bank account takes the account with the system role bank, the second gets bank.2, the third bank.3', async () => {
    const first = (await run(env, 'bank_account.create', { name: 'Girokonto', iban: IBAN, startDate: '2026-01-01' }))['bankAccount'];
    expect(first).toMatchObject({ name: 'Girokonto', iban: IBAN_NORMAL, currency: 'EUR', ledgerAccountId: id('bank'), active: true, csvMapping: null, startDate: '2026-01-01' });
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-02-01' }))['bankAccount'];
    expect(second).toMatchObject({ iban: null, currency: 'EUR' });
    const third = (await run(env, 'bank_account.create', { name: 'Kreditkarte', startDate: '2026-02-01' }))['bankAccount'];
    const created = (await env.ledger.listAccounts({ activeOnly: false })).filter((a) => a.key.startsWith('bank.'));
    expect(created.map((a) => [a.key, a.name, a.kind, a.active, a.systemRole])).toEqual([
      ['bank.2', 'PayPal', 'asset', true, null],
      ['bank.3', 'Kreditkarte', 'asset', true, null],
    ]);
    expect(second.ledgerAccountId).toBe(created[0]?.id);
    expect(third.ledgerAccountId).toBe(created[1]?.id);
    expect((await run(env, 'bank_account.list', {}))['bankAccounts'].map((b: { name: string }) => b.name)).toEqual(['Girokonto', 'PayPal', 'Kreditkarte']);
  });

  it('skips a key a person already used', async () => {
    await env.ledger.createAccount({ key: 'bank.2', name: 'mine', kind: 'asset' });
    await run(env, 'bank_account.create', { name: 'A', startDate: '2026-01-01' });
    await run(env, 'bank_account.create', { name: 'B', startDate: '2026-01-01' });
    expect((await env.ledger.listAccounts({ activeOnly: false })).map((a) => a.key)).toContain('bank.3');
  });

  it('refuses the first bank account when the chart has no bank role account', async () => {
    const bare = setup();
    expect(await refused(bare, 'bank_account.create', { name: 'X', startDate: '2026-01-01' })).toMatchObject({ reason: 'domain_error', code: 'no_bank_ledger_account' });
  });

  it('checks the IBAN: layout and check digits, normalised, unique per organization', async () => {
    expect(await refused(env, 'bank_account.create', { name: 'X', iban: 'AT00 1904 3002 3457 3201', startDate: '2026-01-01' })).toMatchObject({ code: 'invalid_iban' });
    expect(await refused(env, 'bank_account.create', { name: 'X', iban: 'nonsense', startDate: '2026-01-01' })).toMatchObject({ code: 'invalid_iban' });
    await run(env, 'bank_account.create', { name: 'A', iban: IBAN.toLowerCase(), startDate: '2026-01-01' });
    expect(await refused(env, 'bank_account.create', { name: 'B', iban: IBAN_NORMAL, startDate: '2026-01-01' })).toMatchObject({ code: 'duplicate_iban' });
    expect(isValidIban(normalizeIban(' de89 3704 0044 0532 0130 00 '))).toBe(true);
    expect((await env.ledger.listAccounts({ activeOnly: false })).some((a) => a.key === 'bank.2')).toBe(false);
  });

  it('updates name, IBAN, start date and active, and leaves the ledger account alone', async () => {
    const first = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
    const changed = (await run(env, 'bank_account.update', { id: second.id, name: 'PayPal Business', iban: IBAN, startDate: '2026-03-01', active: false }))['bankAccount'];
    expect(changed).toMatchObject({ name: 'PayPal Business', iban: IBAN_NORMAL, startDate: '2026-03-01', active: false, ledgerAccountId: second.ledgerAccountId });
    expect((await env.ledger.listAccounts({ activeOnly: true })).some((a) => a.id === second.ledgerAccountId)).toBe(true);
    expect((await run(env, 'bank_account.update', { id: second.id, iban: null }))['bankAccount']).toMatchObject({ iban: null, name: 'PayPal Business' });
    await run(env, 'bank_account.update', { id: first.id, iban: IBAN });
    expect(await refused(env, 'bank_account.update', { id: second.id, iban: IBAN })).toMatchObject({ code: 'duplicate_iban' });
    expect(await refused(env, 'bank_account.update', { id: crypto.randomUUID(), name: 'x' })).toMatchObject({ code: 'unknown_bank_account' });
  });

  it('an expense and an income on a second bank account move the money on its ledger account', async () => {
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
    const out = await run(env, 'booking.record_expense', expense({ bankAccountId: second.id }));
    expect(out['entry'].lines.map((l: { accountId: string; amount: number }) => [l.accountId, l.amount])).toEqual([
      [id('cost'), 100_00],
      [id('vat_input'), 10_00],
      [second.ledgerAccountId, -110_00],
    ]);
    const sales = await env.ledger.createAccount({ key: 'sales', name: 'sales', kind: 'income' });
    const income = await run(env, 'booking.record_income', {
      paymentDate: '2026-03-15',
      paymentAccount: 'bank',
      bankAccountId: second.id,
      description: 'Sale',
      lines: [{ accountId: sales.id, taxCodeKey: 'XX:vat.std', net: 100_00, tax: 10_00 }],
    });
    expect(moneyLine(income)).toMatchObject({ accountId: second.ledgerAccountId, amount: 110_00 });
  });

  it('without bankAccountId the role account is used, whether or not bank accounts exist', async () => {
    expect(moneyLine(await run(env, 'booking.record_expense', expense())).accountId).toBe(id('bank'));
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' });
    expect(moneyLine(await run(env, 'booking.record_expense', expense())).accountId).toBe(id('bank'));
    const first = (await run(env, 'bank_account.list', {}))['bankAccounts'][0];
    expect(moneyLine(await run(env, 'booking.record_expense', expense({ bankAccountId: first.id }))).accountId).toBe(id('bank'));
  });

  it('rejects a bank account with cash or private, an unknown one and a deactivated one, with codes that stay', async () => {
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
    for (const account of ['cash', 'private']) {
      const result = await refused(env, 'booking.record_expense', expense({ paymentAccount: account, bankAccountId: second.id }));
      expect(result).toMatchObject({ reason: 'domain_error', code: 'bank_account_needs_bank_role' });
      expect(JSON.stringify(result)).toContain('Leave bankAccountId out');
    }
    expect(await refused(env, 'booking.record_expense', expense({ bankAccountId: crypto.randomUUID() }))).toMatchObject({ code: 'unknown_bank_account' });
    await run(env, 'bank_account.update', { id: second.id, active: false });
    const inactive = await refused(env, 'booking.record_expense', expense({ bankAccountId: second.id }));
    expect(inactive).toMatchObject({ code: 'bank_account_inactive' });
    expect(JSON.stringify(inactive)).toContain('PayPal');
    expect(await env.ledger.listEntries({ limit: 10 })).toEqual([]);
  });

  it('the posting policy refuses a payment account that is archived', async () => {
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
    await env.ledger.setAccountActive(second.ledgerAccountId, false);
    expect(await refused(env, 'booking.record_expense', expense({ bankAccountId: second.id }))).toMatchObject({ code: 'invalid_payment_account' });
  });

  it('import.bank_account keeps the name and the IBAN out of the audit log', async () => {
    const result = await run(env, 'import.bank_account', {
      sourceSystem: 'old',
      sourceKind: 'check_account',
      sourceId: '42',
      name: 'Geheimkonto Meier',
      iban: IBAN,
      startDate: '2026-01-01',
    });
    expect(result['created']).toBe(true);
    const events = env.audit.events(ORG).filter((event) => event.command === 'import.bank_account');
    expect(events).toHaveLength(1);
    const text = JSON.stringify(events);
    expect(text).not.toContain('Geheimkonto');
    expect(text).not.toContain(IBAN_NORMAL);
    expect(text).not.toContain('AT61');
    expect(events[0]?.input).toMatchObject({ sourceId: '42', nameGiven: true, ibanGiven: true });
  });
});
