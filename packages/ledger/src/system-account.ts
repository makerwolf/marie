/**
 * A hidden system account that may not exist yet in an organization whose chart was installed before the role was added
 * (`opening_balance` by ADR-0027, `fixed_assets` by ADR-0028). It is created the first time it is needed, from the template of
 * the country module (same key and template key as a later template install, which then finds it).
 */
import type { CountryRegistry, HandlerContext } from '@marie/core';
import type { SystemRole } from '@marie/country-api';
import { LEDGER_STORE, LedgerError, TAX_PROFILE_STORE, type Account, type LedgerErrorCode } from './repository.js';
import { organizationOf } from './tax-profile.js';

export async function ensureSystemAccount(
  context: HandlerContext,
  countries: CountryRegistry,
  role: SystemRole,
  on: string,
  missingCode: LedgerErrorCode,
): Promise<Account> {
  const ledger = context.tx.get(LEDGER_STORE);
  const accounts = await ledger.listAccounts({ activeOnly: false });
  const found = accounts.find((account) => account.systemRole === role);
  if (found !== undefined) return found;
  const organization = await organizationOf(context);
  const profiles = context.tx.get(TAX_PROFILE_STORE);
  const profile = (await profiles.at(on)) ?? (await profiles.list()).at(-1);
  if (profile === undefined) throw new LedgerError('tax_profile_missing', 'The organization has no tax profile yet; the chart of accounts comes from it. Set the tax profile first.');
  const module = countries.get(organization.country);
  const spec = module.chart.template(profile.vatScheme, on).find((account) => account.systemRole === role);
  if (spec === undefined) throw new LedgerError(missingCode, `The chart template of the country module has no account with the system role "${role}".`);
  const locale = module.meta.locales.find((candidate) => spec.labels[candidate] !== undefined) ?? Object.keys(spec.labels)[0];
  const name = locale === undefined ? undefined : spec.labels[locale];
  if (name === undefined) throw new LedgerError(missingCode, `The template account for the role "${role}" has no label.`);
  if (accounts.some((account) => account.templateKey === spec.key)) {
    throw new LedgerError(missingCode, `The account "${spec.key}" is installed but does not have the system role "${role}".`);
  }
  return ledger.createAccount({ key: spec.key.toLowerCase(), name, kind: spec.kind, templateKey: spec.key, systemRole: role, visibleInSimpleMode: false });
}

/**
 * A visible category of the country template that may not exist yet in an organization whose chart was installed before it was added
 * (ADR-0028, slice 3: the book value of a disposed asset, the proceeds of a sale). Created the first time it is needed, with the
 * template's key, default tax code and deductible share, so that a later template install finds it.
 */
export async function ensureTemplateCategory(
  context: HandlerContext,
  countries: CountryRegistry,
  templateKey: string,
  on: string,
  missingCode: LedgerErrorCode,
): Promise<Account> {
  const ledger = context.tx.get(LEDGER_STORE);
  const accounts = await ledger.listAccounts({ activeOnly: false });
  const found = accounts.find((account) => account.templateKey === templateKey);
  if (found !== undefined) return found;
  const organization = await organizationOf(context);
  const profiles = context.tx.get(TAX_PROFILE_STORE);
  const profile = (await profiles.at(on)) ?? (await profiles.list()).at(-1);
  if (profile === undefined) throw new LedgerError('tax_profile_missing', 'The organization has no tax profile yet; the chart of accounts comes from it. Set the tax profile first.');
  const module = countries.get(organization.country);
  const spec = module.chart.template(profile.vatScheme, on).find((account) => account.key === templateKey);
  if (spec === undefined) throw new LedgerError(missingCode, `The chart template of the country module has no account "${templateKey}".`);
  const locale = module.meta.locales.find((candidate) => spec.labels[candidate] !== undefined) ?? Object.keys(spec.labels)[0];
  const name = locale === undefined ? undefined : spec.labels[locale];
  if (name === undefined) throw new LedgerError(missingCode, `The template account "${templateKey}" has no label.`);
  return ledger.createAccount({
    key: spec.key.toLowerCase(),
    name,
    kind: spec.kind,
    templateKey: spec.key,
    defaultTaxCode: spec.defaultTaxCode,
    deductibleBp: spec.deductibleBasisPoints,
    visibleInSimpleMode: spec.visibleInSimpleMode,
  });
}
