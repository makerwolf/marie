/**
 * The two commands the web app's first-run set-up needs, so that no country rule lives in the browser:
 * `tax_profile.options` (the schemes of the organization's country module with their defaults) and
 * `chart.install_country_template` (the module's chart template, installed by the server).
 * In memory, with the real Austrian module.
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
import { austria } from '@marie/country-at';
import {
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerLedgerCommands,
  registerTaxProfileCommands,
} from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';

const ORG = 'org-1';
const owner: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read']) };
const context: CommandContext = { actor: owner, channel: 'ui', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') };

function setup() {
  const ledger = new InMemoryLedgerRepository();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit: new InMemoryAuditLog(),
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'AT', baseCurrency: 'EUR' })],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(austria);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerReceiptCommands(registry, countries);
  return { registry, executor: new CommandExecutor({ registry, unitOfWork }) };
}

const run = async (env: ReturnType<typeof setup>, name: string, input: unknown) => {
  const result = await env.executor.execute(name, input, context);
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};

describe('first-run commands from the country module', () => {
  it('registers consistently (risk classes have inverses)', () => {
    expect(setup().registry.problems()).toEqual([]);
  });

  it('tax_profile.options lists the schemes of the country with consequences and defaults', async () => {
    const options = await run(setup(), 'tax_profile.options', {});
    expect(options['country']).toBe('AT');
    expect(options['knowledgeFrom']).toBe(austria.meta.knowledgeFrom);
    const schemes = options['schemes'] as Array<Record<string, any>>;
    expect(schemes.map((scheme) => scheme['key']).sort()).toEqual(['AT:small_business', 'AT:standard']);
    const standard = schemes.find((scheme) => scheme['key'] === 'AT:standard') as Record<string, any>;
    expect(standard['chargesVat']).toBe(true);
    expect(standard['defaults']).toEqual({ vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' });
    const small = schemes.find((scheme) => scheme['key'] === 'AT:small_business') as Record<string, any>;
    expect(small['chargesVat']).toBe(false);
    expect(small['defaults']['vatFilingFrequency']).toBe('none');
    // A scheme that forces a treatment says so, and its default is that treatment.
    if (small['forcedProfitVatTreatment'] !== null) expect(small['defaults']['profitVatTreatment']).toBe(small['forcedProfitVatTreatment']);
  });

  it('the defaults it offers are accepted by tax_profile.set, for every scheme', async () => {
    const options = await run(setup(), 'tax_profile.options', {});
    for (const scheme of options['schemes'] as Array<Record<string, any>>) {
      const env = setup();
      const period = await run(env, 'tax_profile.set', { validFrom: options['knowledgeFrom'], vatScheme: scheme['key'], ...scheme['defaults'] });
      expect(period['vatScheme']).toBe(scheme['key']);
    }
  });

  it('chart.install_country_template installs the chart of the module, once', async () => {
    const env = setup();
    const first = await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: austria.meta.knowledgeFrom });
    expect(first['created']).toBeGreaterThan(20);
    expect(first['existing']).toBe(0);
    const accounts = (await run(env, 'account.list', { activeOnly: false }))['accounts'] as Array<Record<string, any>>;
    expect(accounts).toHaveLength(first['created']);
    // German labels: the first locale of the module.
    expect(accounts.some((account) => /[a-zäöü]/u.test(account['name']))).toBe(true);
    const again = await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: austria.meta.knowledgeFrom });
    expect(again).toEqual({ created: 0, existing: first['created'], updated: 0 });
  });

  it('refuses a scheme the country does not have', async () => {
    const result = await setup().executor.execute('chart.install_country_template', { vatScheme: 'DE:standard', on: '2026-01-01' }, context);
    expect(result.status).toBe('rejected');
    expect(result).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
  });
});

describe('commands of the receipt review screen', () => {
  it('tax_code.list gives the codes valid on a date, with rate and deductibility; empty outside the knowledge range', async () => {
    const env = setup();
    const { codes } = (await run(env, 'tax_code.list', { on: '2026-03-15' })) as { codes: Array<Record<string, any>> };
    const standard = codes.find((code) => code['key'] === 'AT:vat.standard');
    expect(standard).toMatchObject({ rateBp: 2000, inputDeductible: true });
    expect(codes.every((code) => code['validFrom'] <= '2026-03-15')).toBe(true);
    const early = await run(env, 'tax_code.list', { on: '1999-01-01' });
    expect(early['codes']).toEqual([]);
    expect(early).toMatchObject({ knownFrom: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), knownUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it('receipt.derive_amounts: server numbers for two rates entered gross, a code warning, a total hint', async () => {
    const env = setup();
    const result = await run(env, 'receipt.derive_amounts', {
      on: '2026-03-15',
      lines: [
        { amount: '12,00', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false, taxCodeKey: 'AT:vat.standard' },
        { amount: '5,50', mode: 'gross', rate: '10', rateTyped: true, tax: '', taxTyped: false, taxCodeKey: 'AT:vat.standard' },
      ],
      override: { net: '', tax: '', gross: '20,00' },
    });
    expect(result['sums']).toEqual({ net: 1500, tax: 250, gross: 1750 });
    expect(result['totals']).toMatchObject({ gross: 2000 });
    expect(result['lines'][0]).toMatchObject({ net: 1000, tax: 200, rateBp: 2000, codeRateBp: 2000 });
    expect(result['warnings']).toEqual(
      expect.arrayContaining([{ code: 'rate_differs_from_code', line: 1 }, { code: 'total_differs', field: 'gross' }]),
    );
    expect(result['ok']).toBe(true);
  });

  it.each(['AT:vat.reverse_charge.foreign_service', 'AT:vat.intra_community_acquisition'])('receipt.derive_amounts: %s expects 0 % on the document, warns only when tax is shown', async (taxCodeKey) => {
    const env = setup();
    const line = (rate: string) => ({ amount: '100,00', mode: 'net', rate, rateTyped: true, tax: '', taxTyped: false, taxCodeKey });
    const none = await run(env, 'receipt.derive_amounts', { on: '2026-03-15', lines: [line('0')] });
    expect(none['warnings']).toEqual([]);
    expect(none['lines'][0]).toMatchObject({ rateBp: 0, codeRateBp: 2000 });
    const shown = await run(env, 'receipt.derive_amounts', { on: '2026-03-15', lines: [line('20')] });
    expect(shown['warnings']).toEqual([{ code: 'tax_shown_reverse_charge', line: 0 }]);
  });

  it('receipt.derive_amounts changes nothing and refuses a bare 1.234 with a code', async () => {
    const result = await run(setup(), 'receipt.derive_amounts', { lines: [{ amount: '1.234', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false }] });
    expect(result['lines'][0]['errors']).toEqual({ amount: 'ambiguousAmount' });
    expect(result['ok']).toBe(false);
  });

  it('receipt.derive_amounts accepts only the given currency and refuses foreign currencies or unmarked symbols', async () => {
    const env = setup();
    const withoutCurrency = await run(env, 'receipt.derive_amounts', { lines: [{ amount: '12,00 €', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false }] });
    expect(withoutCurrency['lines'][0]['errors']).toEqual({ amount: 'invalidAmount' });
    expect(withoutCurrency['ok']).toBe(false);

    const eurOk = await run(env, 'receipt.derive_amounts', {
      currency: 'EUR',
      lines: [{ amount: '12,00 €', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false }],
    });
    expect(eurOk['ok']).toBe(true);
    expect(eurOk['lines'][0]).toMatchObject({ net: 1000, tax: 200, gross: 1200 });

    const foreignRejected = await run(env, 'receipt.derive_amounts', {
      currency: 'EUR',
      lines: [{ amount: '$12.00', mode: 'gross', rate: '20', rateTyped: true, tax: '', taxTyped: false }],
    });
    expect(foreignRejected['lines'][0]['errors']).toEqual({ amount: 'invalidAmount' });
    expect(foreignRejected['ok']).toBe(false);
  });

  it('journal.list: newest first on request, with debit totals and the source record', async () => {
    const env = setup();
    await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: austria.meta.knowledgeFrom });
    const accounts = (await run(env, 'account.list', { activeOnly: true }))['accounts'] as Array<Record<string, any>>;
    const expense = accounts.find((account) => account['kind'] === 'expense') as Record<string, any>;
    const asset = accounts.find((account) => account['kind'] === 'asset') as Record<string, any>;
    for (const [date, cents] of [['2026-03-01', 1000], ['2026-03-02', 2500], ['2026-03-03', 400]] as const) {
      const draft = await run(env, 'journal.draft.create', {
        entryDate: date,
        description: `E ${date}`,
        lines: [
          { accountId: expense['id'], amount: cents, currency: 'EUR' },
          { accountId: asset['id'], amount: -cents, currency: 'EUR' },
        ],
      });
      await run(env, 'journal.post', { id: draft['id'] });
    }
    const oldest = (await run(env, 'journal.list', {}))['entries'] as Array<Record<string, any>>;
    expect(oldest.map((entry) => entry['description'])).toEqual(['E 2026-03-01', 'E 2026-03-02', 'E 2026-03-03']);
    expect(oldest[1]).toMatchObject({ debitTotals: [{ currency: 'EUR', amount: 2500 }], sourceId: null });
    const page = await run(env, 'journal.list', { order: 'newest', limit: 2 });
    expect((page['entries'] as Array<Record<string, any>>).map((entry) => entry['description'])).toEqual(['E 2026-03-03', 'E 2026-03-02']);
    // A late-booked entry with an older date still sorts by its date.
    const late = await run(env, 'journal.draft.create', {
      entryDate: '2026-02-15',
      description: 'E late',
      lines: [
        { accountId: expense['id'], amount: 100, currency: 'EUR' },
        { accountId: asset['id'], amount: -100, currency: 'EUR' },
      ],
    });
    await run(env, 'journal.post', { id: late['id'] });
    const byDate = await run(env, 'journal.list', { order: 'date', limit: 2 });
    expect((byDate['entries'] as Array<Record<string, any>>).map((entry) => entry['description'])).toEqual(['E 2026-03-03', 'E 2026-03-02']);
    const byDateNext = await run(env, 'journal.list', { order: 'date', limit: 2, afterId: byDate['nextAfterId'] });
    expect((byDateNext['entries'] as Array<Record<string, any>>).map((entry) => entry['description'])).toEqual(['E 2026-03-01', 'E late']);
    const next = await run(env, 'journal.list', { order: 'newest', limit: 2, afterId: page['nextAfterId'] });
    expect((next['entries'] as Array<Record<string, any>>).map((entry) => entry['description'])).toEqual(['E 2026-03-01']);
  });
});
