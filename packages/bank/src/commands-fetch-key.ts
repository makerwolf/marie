/**
 * The key of the organization's own YAXI account (ADR-0032, section 1, amended 2026-12-05): a person enters the key id and the secret on a settings page;
 * without them no command of the bank fetch calls the provider.
 *
 * Scopes: `bank_fetch_key:read` (`bank_fetch_key.get`) and `bank_fetch_key:write` (`set`, `remove`). Both are people only, like the mail server settings:
 * they are part of `HUMAN_ONLY_SCOPES`, and the commands say `actors: ['user']` as well. The secret is sealed with the key of the server, never returned by a
 * command, never written to the audit log (`auditInput`), never named in an error.
 *
 * Saving makes one call to the provider through the gate (a search for banks with a short term) and stores nothing if it fails: `bank_fetch_key_refused`.
 * Removing the key keeps the connections; their fetch pauses (`bank_fetch_off`) until a key is entered again.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import type { BankConnectionCommandOptions } from './commands-connection.js';
import { isGateError } from './commands-connection.js';
import { BANK_FETCH_KEY_STORE, type BankFetchKeyRecord, type BankFetchKeyRepository } from './fetch-key.js';
import { BankError } from './repository.js';

/** The secret is base64 text as the YAXI portal shows it (standard or URL-safe alphabet). */
export const isUsableSecret = (secret: string): boolean => /^[A-Za-z0-9+/_-]+={0,2}$/u.test(secret) && Buffer.from(secret, 'base64').length > 0;

const keyOutput = z.object({
  /** Whether the organization entered a key. */
  configured: z.boolean(),
  provider: z.enum(['yaxi']).nullable(),
  keyId: z.string().nullable(),
  setAt: z.string().nullable(),
  /** The environment of the provider this installation talks to (a setting of the installation, not of the organization). */
  environment: z.enum(['production', 'integration']),
});

function toKeyOutput(record: BankFetchKeyRecord | undefined, options: BankConnectionCommandOptions | undefined): z.output<typeof keyOutput> {
  const environment = options?.environment ?? 'production';
  if (record === undefined) return { configured: false, provider: null, keyId: null, setAt: null, environment };
  return { configured: true, provider: record.provider, keyId: record.keyId, setAt: record.setAt, environment };
}

const setInput = z.object({
  keyId: z.string().trim().min(1).max(200),
  secret: z.string().trim().min(8).max(2000).refine(isUsableSecret, { message: 'The secret is base64 text, as the YAXI portal shows it.' }),
});

const store = (context: HandlerContext): BankFetchKeyRepository | undefined => context.tx.tryGet?.(BANK_FETCH_KEY_STORE);

export function registerBankFetchKeyCommands(registry: CommandRegistry, options?: BankConnectionCommandOptions): void {
  registry.register(
    defineCommand({
      name: 'bank_fetch_key.get',
      description:
        'Read whether the organization entered the key of its own YAXI account for the bank fetch (people only): configured, the provider, the key id, when it was set and the environment of the installation (production or integration). ' +
        'The secret is never returned.',
      input: z.object({}),
      output: keyOutput,
      scope: 'bank_fetch_key:read',
      risk: 'read',
      actors: ['user'],
      handler: async (_input, context) => toKeyOutput(await store(context)?.current(), options),
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_fetch_key.set',
      description:
        'Enter or replace the key of the organization\'s own YAXI account (people only): the key id and the secret (base64, as the YAXI portal shows it). The secret is stored sealed and never returned or logged. ' +
        'Saving makes one call to YAXI to check the key; if that fails nothing is stored (bank_fetch_key_refused). Without a key the commands of the bank fetch are refused with bank_fetch_off. Refused with bank_fetch_off where the installation has no fetch.',
      input: setInput,
      output: keyOutput,
      scope: 'bank_fetch_key:write',
      risk: 'irreversible',
      actors: ['user'],
      // The secret never reaches the audit log: it says only that one was given.
      auditInput: (input) => ({ keyId: input.keyId, secret: '(not logged)' }),
      handler: async (input, context) => {
        if (options === undefined) throw new BankError('bank_fetch_off', 'The automatic fetch of bank transactions is not set up in this installation.');
        const keys = store(context);
        if (keys === undefined) throw new BankError('bank_fetch_off', 'The automatic fetch of bank transactions is not set up in this installation.');
        try {
          const connection = (options.checkConnectionFor ?? options.connectionFor)({ keyId: input.keyId, secret: input.secret, organizationId: context.organizationId });
          // One call that needs the key and costs nothing at a bank: a search for banks.
          await options.external.run((signal) => connection.searchBanks('Bank', signal));
        } catch (error) {
          // The text of an error of the provider is not passed on: it may quote what was sent.
          if (isGateError(error)) {
            throw new BankError('bank_fetch_key_refused', error.code === 'busy' ? 'Too many calls to the bank provider are running at the moment. The key was not saved; try again in a minute.' : 'The bank provider did not answer in time. The key was not saved; try again.');
          }
          throw new BankError('bank_fetch_key_refused', 'The provider did not accept the key. Check the key id and the secret in your YAXI account and that the key is meant for the environment this installation uses. Nothing was saved.');
        }
        const record = await keys.save(input.keyId, options.keySealer.seal(input.secret, context.organizationId));
        return toKeyOutput(record, options);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_fetch_key.remove',
      description:
        'Remove the key of the organization\'s YAXI account (people only). The connections stay, but their fetch (also the scheduled one) pauses with bank_fetch_off until a key is entered again. It cannot be taken back: enter the key again.',
      input: z.object({}),
      output: keyOutput,
      scope: 'bank_fetch_key:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        await store(context)?.remove();
        return toKeyOutput(undefined, options);
      },
    }),
  );
}
