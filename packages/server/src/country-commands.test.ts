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
import { describe, expect, it } from 'vitest';

const ORG = 'org-1';
const owner: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read', 'ledger:write', 'ledger:post']) };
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
    expect(again).toEqual({ created: 0, existing: first['created'] });
  });

  it('refuses a scheme the country does not have', async () => {
    const result = await setup().executor.execute('chart.install_country_template', { vatScheme: 'DE:standard', on: '2026-01-01' }, context);
    expect(result.status).toBe('rejected');
    expect(result).toMatchObject({ reason: 'domain_error', code: 'tax_profile_invalid' });
  });
});
