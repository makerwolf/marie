/**
 * The guided start (ADR-0033, sections 1 and 2): the answer to "move from sevdesk or start new", the dismissed set-up list, and the state of each
 * item of the list read from what exists. It lives here, in the composition root, because it reads across areas that do not know each other.
 * `setup.get` is read-only; an item whose own scope the caller lacks is null, as in `overview.get`.
 *
 * Scopes of the items: `invoices:read` (company data, as `organization_profile.get`), `bank:read` (bank accounts, connections),
 * `bank_fetch_key:read` and `mail_settings:read` (both people only). The import and the tax profile are `ledger:read`.
 */
import { BANK_CONNECTION_STORE, BANK_ERSTE_CONNECT_STORE, BANK_FETCH_KEY_STORE } from '@marie/bank';
import { defineCommand, type CommandRegistry } from '@marie/core';
import { MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE } from '@marie/invoicing';
import { BANK_ACCOUNT_STORE, IMPORT_STORE, ORGANIZATION_SETUP_STORE, TAX_PROFILE_STORE } from '@marie/ledger';
import { z } from 'zod';

const origin = z.enum(['sevdesk', 'new']);

const setupOutput = z.object({
  /** The answer to the first question; null until it was given. */
  origin: origin.nullable(),
  listDismissed: z.boolean(),
  /** A tax profile period exists. */
  taxProfile: z.boolean(),
  /** What exists; an item the caller may not see is null. */
  items: z.object({
    /** A stored organization profile with a legal name. */
    company: z.boolean().nullable(),
    /** A completed import run exists. */
    importCompleted: z.boolean().nullable(),
    /** Number of bank accounts. */
    bankAccounts: z.int().nullable(),
    /** The organization entered the key of its YAXI account. */
    bankFetchKey: z.boolean().nullable(),
    /** Number of bank connections that are not ended. */
    bankConnections: z.int().nullable(),
    /** Mail server settings are stored. */
    mail: z.boolean().nullable(),
  }),
});

const setOutput = z.object({ origin: origin.nullable(), listDismissed: z.boolean() });

export function registerSetupCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'setup.get',
      description:
        'The guided start of the organization (ADR-0033): the answer to "move from sevdesk or start new" (origin, null until given), whether the set-up list is dismissed, whether a tax profile exists, ' +
        'and what exists for each item of the list: company data (invoices:read), a completed import run, the number of bank accounts and of bank connections that are not ended (bank:read), ' +
        'whether a bank fetch key or credentials of Erste Connect are entered (bank_fetch_key:read) and whether mail settings are stored (mail_settings:read). An item the caller lacks the scope for is null. Read-only.',
      input: z.object({}),
      output: setupOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => {
        const scopes = context.actor.scopes;
        const state = await context.tx.get(ORGANIZATION_SETUP_STORE).get();
        const taxProfile = (await context.tx.get(TAX_PROFILE_STORE).list()).length > 0;
        const importCompleted = (await context.tx.get(IMPORT_STORE).listRuns({ limit: 100 })).some((run) => run.status === 'completed');
        const company = scopes.has('invoices:read') ? ((await context.tx.get(ORGANIZATION_PROFILE_STORE).current())?.legalName.trim() ?? '') !== '' : null;
        let bankAccounts: number | null = null;
        let bankConnections: number | null = null;
        if (scopes.has('bank:read')) {
          bankAccounts = (await context.tx.get(BANK_ACCOUNT_STORE).list()).length;
          bankConnections = ((await context.tx.tryGet?.(BANK_CONNECTION_STORE)?.list()) ?? []).filter((connection) => connection.status !== 'ended').length;
        }
        const bankFetchKey = scopes.has('bank_fetch_key:read') ? (await context.tx.tryGet?.(BANK_FETCH_KEY_STORE)?.current()) !== undefined || (await context.tx.tryGet?.(BANK_ERSTE_CONNECT_STORE)?.current()) !== undefined : null;
        const mail = scopes.has('mail_settings:read') ? (await context.tx.tryGet?.(MAIL_SETTINGS_STORE)?.current()) !== undefined : null;
        return { origin: state.origin, listDismissed: state.listDismissed, taxProfile, items: { company, importCompleted, bankAccounts, bankFetchKey, bankConnections, mail } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'setup.set_origin',
      description:
        'Answer the first question of the guided start: "sevdesk" (move from sevdesk) or "new" (start new). The answer only steers which screens are offered; it may be changed at any time and it undoes itself with the other value.',
      input: z.object({ origin }),
      output: setOutput,
      scope: 'setup:write',
      risk: 'draft',
      inverse: 'setup.set_origin',
      handler: async (input, context) => context.tx.get(ORGANIZATION_SETUP_STORE).setOrigin(input.origin),
    }),
  );

  registry.register(
    defineCommand({
      name: 'setup.set_list_dismissed',
      description: 'Hide (true) or show again (false) the set-up list on the overview. Only steers a screen; it undoes itself with the other value.',
      input: z.object({ dismissed: z.boolean() }),
      output: setOutput,
      scope: 'setup:write',
      risk: 'draft',
      inverse: 'setup.set_list_dismissed',
      handler: async (input, context) => context.tx.get(ORGANIZATION_SETUP_STORE).setListDismissed(input.dismissed),
    }),
  );
}
