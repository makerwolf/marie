/**
 * Development bootstrap, run at every start-up and idempotent: it creates what
 * is missing and never changes what exists. DEVELOPMENT PREVIEW: the values
 * below are development defaults to get a usable ledger, not tax advice.
 *
 * It runs at start-up and not as a separate script, so that there is one
 * command less between "database migrated" and "agent connected", and so the
 * end-to-end test runs exactly what a developer runs. Everything after the
 * organization goes through the command layer, as the development user, so it
 * is validated and audited like any other change.
 */
import { type Actor, type CommandContext, type CommandExecutor, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { ensureOrganization, type createDatabase } from '@marie/db';

type Database = ReturnType<typeof createDatabase>;

/** Fixed development ids: the application role cannot search for organizations (row-level security), so it must know the id. */
export const DEV_ORGANIZATION_ID = '00000000-0000-7000-8000-0000000d0001';
export const DEV_USER_ID = '00000000-0000-7000-8000-0000000d0002';
/** What the development user types as user name on the sign-in page. */
export const DEV_LOGIN_NAME = 'dev';
export const DEV_COUNTRY = 'AT';
export const DEFAULT_VAT_SCHEME = 'AT:standard';
/** Start of the tax profile period the bootstrap sets. The Austrian module knows rules from 2026-01-01. */
export const DEV_PROFILE_FROM = '2026-01-01';

export function devUser(registry: CommandRegistry): Actor {
  const scopes = new Set(registry.list().map((command) => command.scope));
  return { type: 'user', id: DEV_USER_ID, scopes };
}

export function devContext(registry: CommandRegistry, now: Date = new Date()): CommandContext {
  return { actor: devUser(registry), channel: 'api', organizationId: DEV_ORGANIZATION_ID, now };
}

export interface BootstrapOptions {
  readonly db: Database;
  readonly executor: CommandExecutor;
  readonly registry: CommandRegistry;
  readonly countries: CountryRegistry;
  readonly vatScheme: string;
  readonly log: (line: string) => void;
}

async function run(options: BootstrapOptions, name: string, input: unknown): Promise<Record<string, unknown>> {
  const result = await options.executor.execute(name, input, devContext(options.registry));
  if (result.status !== 'executed') throw new Error(`Bootstrap: ${name} failed: ${JSON.stringify(result)}`);
  return result.output as Record<string, unknown>;
}

export async function ensureDevelopmentData(options: BootstrapOptions): Promise<void> {
  const { log } = options;
  const module = options.countries.get(DEV_COUNTRY);
  const scheme = module.taxProfile.schemes().find((candidate) => candidate.key === options.vatScheme);
  if (scheme === undefined) {
    const known = module.taxProfile.schemes().map((candidate) => candidate.key).join(', ');
    throw new Error(`MARIE_DEV_VAT_SCHEME "${options.vatScheme}" is not a scheme of ${DEV_COUNTRY}. Known: ${known}.`);
  }

  const organization = await ensureOrganization(options.db, {
    name: 'MARIE development organization',
    country: DEV_COUNTRY,
    baseCurrency: 'EUR',
    ownerEmail: 'dev@example.test',
    ownerName: 'Development user',
    ids: { organizationId: DEV_ORGANIZATION_ID, ownerUserId: DEV_USER_ID },
  });
  log(organization.created ? '[bootstrap] created the development organization and user' : '[bootstrap] development organization exists');

  // The chart is installed only into an organization without accounts: running the
  // command again would create nothing, but it would add an audit event per start.
  const accounts = (await run(options, 'account.list', { activeOnly: false }))['accounts'] as unknown[];
  if (accounts.length === 0) {
    const installed = await run(options, 'chart.install_template', {
      locale: 'de-AT',
      accounts: module.chart.template(options.vatScheme, DEV_PROFILE_FROM),
      systemAccounts: module.chart.systemAccounts(options.vatScheme),
    });
    log(`[bootstrap] installed the chart for ${options.vatScheme}: ${(installed['created'] as unknown[]).length} accounts`);
  }

  const periods = (await run(options, 'tax_profile.list', {}))['periods'] as Array<{ vatScheme: string }>;
  if (periods.length === 0) {
    // Development defaults, not advice: cash basis (Einnahmen-Ausgaben-Rechnung), VAT after payment, monthly
    // filing where the scheme charges VAT, and the net treatment of VAT in the profit calculation unless the scheme forces one.
    await run(options, 'tax_profile.set', {
      validFrom: DEV_PROFILE_FROM,
      vatScheme: options.vatScheme,
      vatBasis: 'cash',
      vatFilingFrequency: scheme.chargesVat ? 'monthly' : 'none',
      profitMethod: 'cash_basis',
      ...(scheme.forcedProfitVatTreatment === undefined && { profitVatTreatment: 'net' }),
    });
    log(`[bootstrap] set the tax profile from ${DEV_PROFILE_FROM}: ${options.vatScheme}`);
  } else if (periods.at(-1)?.vatScheme !== options.vatScheme) {
    log(
      `[bootstrap] WARNING: the tax profile uses ${periods.at(-1)?.vatScheme}, MARIE_DEV_VAT_SCHEME is ${options.vatScheme}. ` +
        'The bootstrap never changes existing data; use a fresh database to switch.',
    );
  }
}
