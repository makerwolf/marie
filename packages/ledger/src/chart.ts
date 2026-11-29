/**
 * Installing a chart template into an organization's ledger. The template is a
 * plain list of accounts supplied by the caller (a country module produces it);
 * the ledger never looks up a module itself and never interprets tax codes or
 * system roles.
 */
import { z } from 'zod';
import type { Account, AccountKind, LedgerRepository } from './repository.js';

const templateKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/, 'letters, digits, "_", ".", ":" or "-"');
const systemRole = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits or "_"');
const accountKind = z.enum(['asset', 'liability', 'equity', 'income', 'expense']);

/**
 * Structurally the same as the country interface's `ChartTemplateAccount`, so a
 * module's template can be passed as it is. Fields the ledger does not store
 * (report lines, sources) are dropped by the parser.
 */
const templateAccount = z.object({
  key: templateKey,
  kind: accountKind,
  labels: z.record(z.string().min(2).max(35), z.string().min(1).max(200)),
  parentKey: templateKey.optional(),
  systemRole: systemRole.optional(),
  defaultTaxCode: z.string().min(1).max(100).optional(),
  deductibleBasisPoints: z.int().min(0).max(10_000).optional(),
  visibleInSimpleMode: z.boolean(),
});

export const installTemplateInput = z
  .object({
    /** The label used as the account name. Every template account must have one. */
    locale: z.string().min(2).max(35),
    accounts: z.array(templateAccount).min(1).max(500),
    /** System role to template key, as the module reports it. Must agree with the accounts' `systemRole`. */
    systemAccounts: z.record(systemRole, templateKey),
  })
  .superRefine((value, ctx) => {
    for (const message of templateProblems(value)) ctx.addIssue({ code: 'custom', message });
  });

export type InstallTemplateInput = z.output<typeof installTemplateInput>;
type TemplateAccount = InstallTemplateInput['accounts'][number];

/** Problems that make a template uninstallable. Empty means it is consistent. */
export function templateProblems(template: InstallTemplateInput): string[] {
  const problems: string[] = [];
  const byKey = new Map<string, TemplateAccount>();
  const lowered = new Set<string>();
  for (const account of template.accounts) {
    if (byKey.has(account.key)) problems.push(`Key "${account.key}" appears twice.`);
    byKey.set(account.key, account);
    if (lowered.has(account.key.toLowerCase())) problems.push(`Key "${account.key}" differs from another only in letter case.`);
    lowered.add(account.key.toLowerCase());
    if ((account.labels[template.locale] ?? '').trim() === '') problems.push(`Account "${account.key}" has no label for ${template.locale}.`);
  }
  const roles = new Map<string, string>();
  for (const account of template.accounts) {
    if (account.parentKey !== undefined) {
      const parent = byKey.get(account.parentKey);
      if (parent === undefined) problems.push(`Parent "${account.parentKey}" of "${account.key}" is not in the template.`);
      else if (parent.kind !== account.kind) problems.push(`Account "${account.key}" and its parent have different kinds.`);
    }
    if (account.systemRole !== undefined) {
      const other = roles.get(account.systemRole);
      if (other !== undefined) problems.push(`Role "${account.systemRole}" is on "${other}" and "${account.key}".`);
      roles.set(account.systemRole, account.key);
    }
  }
  for (const [role, key] of Object.entries(template.systemAccounts)) {
    if (byKey.get(key)?.systemRole !== role) problems.push(`systemAccounts maps "${role}" to "${key}", which does not carry that role.`);
  }
  for (const [role, key] of roles) {
    if (template.systemAccounts[role] !== key) problems.push(`Account "${key}" has role "${role}" that systemAccounts does not list.`);
  }
  if (problems.length === 0 && installOrder(template.accounts) === undefined) problems.push('The parent chain has a cycle.');
  return problems;
}

/** Parents before children; undefined if the parent links form a cycle. Assumes every parent key exists. */
export function installOrder(accounts: readonly TemplateAccount[]): readonly TemplateAccount[] | undefined {
  const byKey = new Map(accounts.map((account) => [account.key, account]));
  const ordered: TemplateAccount[] = [];
  const done = new Set<string>();
  for (const start of accounts) {
    const chain: TemplateAccount[] = [];
    const inChain = new Set<string>();
    for (let at: TemplateAccount | undefined = start; at !== undefined && !done.has(at.key); at = at.parentKey === undefined ? undefined : byKey.get(at.parentKey)) {
      if (inChain.has(at.key)) return undefined;
      inChain.add(at.key);
      chain.push(at);
    }
    for (const account of chain.reverse()) {
      ordered.push(account);
      done.add(account.key);
    }
  }
  return ordered;
}

export interface InstallResult {
  /** Accounts that did not exist yet, in the order they were created. */
  readonly created: readonly Account[];
  /** Template accounts that were already installed (the ones that got a default tax code are counted here too). */
  readonly existing: number;
  /** Installed accounts that had no default tax code and got the one the template names now. */
  readonly updated: readonly Account[];
}

/**
 * Creates the template accounts that are missing, parents first. Accounts that
 * exist (matched by template key, archived ones included) are left alone: not
 * renamed, not reactivated. One exception: an installed account that has no default
 * tax code gets the one the template names now (a template that gains a default
 * reaches organizations that installed it earlier). A default that is set is never
 * replaced, and no command lets a person change it. The account key is the template key in lower case,
 * because account keys are lower case.
 */
export async function installTemplate(repository: LedgerRepository, template: InstallTemplateInput): Promise<InstallResult> {
  const order = installOrder(template.accounts);
  if (order === undefined) throw new Error('Template was validated; parent chain cannot cycle.');
  const present = new Map<string, Account>();
  for (const account of await repository.listAccounts({ activeOnly: false })) {
    if (account.templateKey !== null) present.set(account.templateKey, account);
  }
  const created: Account[] = [];
  const updated: Account[] = [];
  let existing = 0;
  for (const spec of order) {
    const installed = present.get(spec.key);
    if (installed !== undefined) {
      existing += 1;
      if (spec.defaultTaxCode !== undefined && installed.defaultTaxCode === null) {
        const changed = await repository.setDefaultTaxCode(installed.id, spec.defaultTaxCode);
        present.set(spec.key, changed);
        updated.push(changed);
      }
      continue;
    }
    const parent = spec.parentKey === undefined ? undefined : present.get(spec.parentKey);
    const account = await repository.createAccount({
      key: spec.key.toLowerCase(),
      name: spec.labels[template.locale] as string,
      kind: spec.kind as AccountKind,
      templateKey: spec.key,
      systemRole: spec.systemRole,
      defaultTaxCode: spec.defaultTaxCode,
      deductibleBp: spec.deductibleBasisPoints,
      visibleInSimpleMode: spec.visibleInSimpleMode,
      parentId: parent?.id,
    });
    present.set(spec.key, account);
    created.push(account);
  }
  return { created, existing, updated };
}

/** Read-only: what `installTemplate` would create, for the confirmation shown before an agent's install runs. */
export async function previewInstall(
  repository: LedgerRepository,
  template: InstallTemplateInput,
): Promise<{ wouldCreate: Array<{ key: string; name: string; kind: string }>; existing: number; wouldUpdate: Array<{ key: string; defaultTaxCode: string }> }> {
  const present = new Set<string>();
  const wouldUpdate: Array<{ key: string; defaultTaxCode: string }> = [];
  const defaults = new Map(template.accounts.map((spec) => [spec.key, spec.defaultTaxCode]));
  for (const account of await repository.listAccounts({ activeOnly: false })) {
    if (account.templateKey === null) continue;
    present.add(account.templateKey);
    const wanted = defaults.get(account.templateKey);
    if (wanted !== undefined && account.defaultTaxCode === null) wouldUpdate.push({ key: account.key, defaultTaxCode: wanted });
  }
  const missing = (installOrder(template.accounts) ?? []).filter((spec) => !present.has(spec.key));
  return {
    wouldCreate: missing.map((spec) => ({ key: spec.key.toLowerCase(), name: spec.labels[template.locale] as string, kind: spec.kind })),
    existing: template.accounts.length - missing.length,
    wouldUpdate,
  };
}
