/**
 * The credentials of the organization for Erste Connect (ADR-0077, section 2): a person enters them on the settings page of the bank fetch.
 *
 * Scopes: those of the YAXI key, `bank_fetch_key:read` (`bank_erste_connect.get`) and `bank_fetch_key:write` (`set`, `remove`): people only. The secrets are
 * sealed as one value with the key of the server, never returned by a command, never written to the audit log (`auditInput`), never named in an error.
 *
 * Saving makes the check at the bank through the gate (it creates the wallet unless the stored one is kept and asks for a token) and stores nothing
 * if it fails: `bank_erste_connect_refused` and the other codes of `REFUSAL_CODES`. Removing keeps the connections; their fetch pauses (`bank_fetch_off`) until credentials are entered again.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { isGateError, type BankConnectionCommandOptions } from './commands-connection.js';
import type { ErsteConnectCredentials, ErsteConnectRefusal } from './erste-connect.js';
import { BANK_ERSTE_CONNECT_STORE, openStoredErsteConnect, type ErsteConnectRecord, type ErsteConnectRepository } from './erste-connect-repository.js';
import { BankError } from './repository.js';

const environment = z.enum(['sandbox', 'production']);

const output = z.object({
  /** Whether this installation offers Erste Connect at all. */
  available: z.boolean(),
  /** Whether the organization entered credentials. */
  configured: z.boolean(),
  environment: environment.nullable(),
  clientId: z.string().nullable(),
  /** The day the client certificate ends. */
  certificateUntil: z.iso.date().nullable(),
  setAt: z.string().nullable(),
});

function toOutput(record: ErsteConnectRecord | undefined, options: BankConnectionCommandOptions | undefined): z.output<typeof output> {
  const available = options?.ersteConnect !== undefined;
  if (record === undefined) return { available, configured: false, environment: null, clientId: null, certificateUntil: null, setAt: null };
  return { available, configured: true, environment: record.environment, clientId: record.clientId, certificateUntil: record.certificateUntil, setAt: record.setAt };
}

/** A value that goes into a header or a request: printable ASCII without spaces. */
const token = (max: number) => z.string().trim().min(1).max(max).regex(/^[\x21-\x7e]+$/u, 'This value has no spaces and only plain characters.');
const pem = (label: RegExp, message: string) => z.string().trim().min(1).max(20_000).regex(label, message);

const setInput = z.object({
  environment,
  clientId: token(200),
  clientSecret: token(500),
  apiKey: token(500),
  certificate: pem(/-----BEGIN [A-Z0-9 ]*CERTIFICATE-----/u, 'The certificate is PEM text with the line BEGIN CERTIFICATE.'),
  privateKey: pem(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u, 'The private key is PEM text with the line BEGIN PRIVATE KEY.'),
});

const NOTHING_SAVED = 'Nothing was saved.';
const REFUSALS: Record<ErsteConnectRefusal, string> = {
  certificate_unreadable: `The certificate or the private key cannot be read. Both must be PEM text, and the private key must not be encrypted with a password. ${NOTHING_SAVED}`,
  certificate_mismatch: `The certificate and the private key do not belong together. ${NOTHING_SAVED}`,
  certificate_expired: `The certificate has expired. Create a new one in the developer portal of Erste Group. ${NOTHING_SAVED}`,
  refused: `Erste Connect did not accept the credentials. Check the client id, the client secret, the API key and the certificate, and that they belong to the chosen environment. ${NOTHING_SAVED}`,
  unreachable: `Erste Connect could not be reached or its answer could not be read. Try again later. ${NOTHING_SAVED}`,
};

/** One code per reason, so that the web app says it in the person's language. */
const REFUSAL_CODES = {
  certificate_unreadable: 'erste_connect_certificate_unreadable',
  certificate_mismatch: 'erste_connect_certificate_mismatch',
  certificate_expired: 'erste_connect_certificate_expired',
  refused: 'bank_erste_connect_refused',
  unreachable: 'erste_connect_unreachable',
} as const satisfies Record<ErsteConnectRefusal, string>;

const store = (context: HandlerContext): ErsteConnectRepository | undefined => context.tx.tryGet?.(BANK_ERSTE_CONNECT_STORE);

export function registerErsteConnectCommands(registry: CommandRegistry, options?: BankConnectionCommandOptions): void {
  registry.register(
    defineCommand({
      name: 'bank_erste_connect.get',
      description:
        'Read whether the organization entered credentials for Erste Connect (people only): available (this installation offers it), configured, the environment (sandbox or production), the client id, the day the certificate ends and when they were set. ' +
        'No secret, no certificate and no wallet id is ever returned.',
      input: z.object({}),
      output,
      scope: 'bank_fetch_key:read',
      risk: 'read',
      actors: ['user'],
      handler: async (_input, context) => toOutput(await store(context)?.current(), options),
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_erste_connect.set',
      description:
        'Enter or replace the credentials of the organization for Erste Connect (people only): environment (sandbox or production), client id, client secret, API key, client certificate and its private key (both PEM, the key not encrypted). ' +
        'They are stored sealed and never returned or logged. Saving checks them at the bank and creates the wallet for the accounts (entering them again with the same client id and environment keeps the wallet); if that fails nothing is stored (bank_erste_connect_refused, erste_connect_unreachable, erste_connect_certificate_unreadable, erste_connect_certificate_mismatch, erste_connect_certificate_expired). ' +
        'Existing connections stay as they are when the client or the environment changes. Refused with bank_fetch_off where the installation does not offer Erste Connect.',
      input: setInput,
      output,
      scope: 'bank_fetch_key:write',
      risk: 'irreversible',
      actors: ['user'],
      // No secret reaches the audit log: it says only that they were given.
      auditInput: (input) => ({ environment: input.environment, clientId: input.clientId, clientSecret: '(not logged)', apiKey: '(not logged)', certificate: '(not logged)', privateKey: '(not logged)' }),
      handler: async (input, context) => {
        const erste = options?.ersteConnect;
        const credentialStore = store(context);
        if (options === undefined || erste === undefined || credentialStore === undefined) throw new BankError('bank_fetch_off', 'Erste Connect is not set up in this installation.');
        const credentials: ErsteConnectCredentials = input;
        const current = await credentialStore.current();
        // The same client in the same environment keeps its wallet: a new certificate must not lose the accounts.
        const stored = current !== undefined && current.clientId === input.clientId && current.environment === input.environment ? openStoredErsteConnect(erste.sealer, current.secretSealed, context.organizationId) : undefined;
        const wallet = stored === undefined ? undefined : { walletId: stored.walletId, walletSecret: stored.walletSecret };
        let check;
        try {
          check = await options.external.run((signal) => erste.check(credentials, wallet, signal));
        } catch (error) {
          // The text of an error is not passed on: it may quote what was sent.
          if (isGateError(error)) {
            throw new BankError(REFUSAL_CODES.unreachable, error.code === 'busy' ? `Too many calls to the bank provider are running at the moment. ${NOTHING_SAVED} Try again in a minute.` : `Erste Connect did not answer in time. ${NOTHING_SAVED} Try again.`);
          }
          throw new BankError(REFUSAL_CODES.unreachable, REFUSALS.unreachable);
        }
        if (check.kind === 'refused') throw new BankError(REFUSAL_CODES[check.reason], REFUSALS[check.reason]);
        const secret = JSON.stringify({ ...credentials, walletId: check.wallet.walletId, walletSecret: check.wallet.walletSecret });
        const record = await credentialStore.save({ environment: input.environment, clientId: input.clientId, certificateUntil: check.certificateUntil, secretSealed: erste.sealer.seal(secret, context.organizationId) });
        return toOutput(record, options);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_erste_connect.remove',
      description:
        'Remove the credentials of the organization for Erste Connect (people only). The connections stay, but their fetch (also the scheduled one) pauses with bank_fetch_off until credentials are entered again, and each account is then renewed at the bank once: the wallet is lost. It cannot be taken back.',
      input: z.object({}),
      output,
      scope: 'bank_fetch_key:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        await store(context)?.remove();
        return toOutput(undefined, options);
      },
    }),
  );
}
