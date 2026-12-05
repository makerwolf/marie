/**
 * The bank fetch of this installation (ADR-0032): the factory of the provider adapter for the key of an organization (the key is entered by a
 * person per organization and stored sealed; only the environment of the provider is a setting of the installation), the sealers of the key and of
 * the connection data (with `MARIE_SECRET_KEY`, like the mail password) and the gate of the calls to the provider (the capped slots of
 * `external-calls.ts` and a deadline). `@marie/bank` holds the commands and knows none of this.
 */
import { createHash } from 'node:crypto';
import { PROVIDER_DEADLINE_MS, type BankConnection, type BankConnectionCommandOptions, type BankConnectionSealer, type BankFetchKey, type BankFetchKeySealer, type ExternalCallRunner } from '@marie/bank';
import { createYaxiConnection } from '@marie/bank-yaxi';
import { externalCalls, type ExternalCallGate } from './external-calls.js';
import { bankConnectionAad, bankFetchKeyAad } from './web/keys.js';
import type { BankFetchSetting } from './web/config.js';
import type { SecretBox } from './web/secret-box.js';

export class SecretBoxBankFetchKeySealer implements BankFetchKeySealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(secret: string, organizationId: string): Uint8Array {
    return this.#secrets.seal(Buffer.from(secret, 'utf8'), bankFetchKeyAad(organizationId));
  }

  open(sealed: Uint8Array, organizationId: string): string {
    return this.#secrets.open(sealed, bankFetchKeyAad(organizationId)).toString('utf8');
  }
}

export class SecretBoxBankConnectionSealer implements BankConnectionSealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(connectionData: string, scope: { readonly organizationId: string; readonly bankAccountId: string }): Uint8Array {
    return this.#secrets.seal(Buffer.from(connectionData, 'utf8'), bankConnectionAad(scope.organizationId, scope.bankAccountId));
  }

  open(sealed: Uint8Array, scope: { readonly organizationId: string; readonly bankAccountId: string }): string {
    return this.#secrets.open(sealed, bankConnectionAad(scope.organizationId, scope.bankAccountId)).toString('utf8');
  }
}

/** Runs a call of the provider in a slot of the gate with the deadline; `busy` and `deadline` reach the command as errors with a `code`. */
export const gatedProviderCalls = (gate: ExternalCallGate = externalCalls): ExternalCallRunner => ({
  run: (call) => gate.run(PROVIDER_DEADLINE_MS, () => call()),
});

/** What the server needs to build the provider of an organization: the factory for a key and the environment of the installation. */
export interface BankFetchSetup {
  readonly connectionFor: (key: BankFetchKey) => BankConnection;
  readonly environment: 'production' | 'integration';
}

const CACHE_LIMIT = 50;

/**
 * The adapter of YAXI for a key. An adapter keeps the state of a connect flow in its memory (between `start` and `continue`), so the same key must
 * give the same adapter: built ones are kept by key id and a hash of the secret (the secret itself is not a map key). A replaced key is a new entry.
 */
export function yaxiConnectionFactory(environment: 'production' | 'integration', create: typeof createYaxiConnection = createYaxiConnection): (key: BankFetchKey) => BankConnection {
  const built = new Map<string, BankConnection>();
  return (key) => {
    const id = `${key.keyId}\n${createHash('sha256').update(key.secret).digest('hex')}`;
    const known = built.get(id);
    if (known !== undefined) return known;
    const connection = create({ keyId: key.keyId, secret: key.secret, environment });
    if (built.size >= CACHE_LIMIT) {
      const oldest = built.keys().next().value;
      if (oldest !== undefined) built.delete(oldest);
    }
    built.set(id, connection);
    return connection;
  };
}

/** What `createCommandRegistry` needs of the fetch: the provider factory, the sealers, the gate and where this installation can be reached. */
export function bankConnectionOptions(setup: BankFetchSetup, secrets: SecretBox, origin: () => string, gate?: ExternalCallGate): BankConnectionCommandOptions {
  return {
    provider: 'yaxi',
    connectionFor: setup.connectionFor,
    keySealer: new SecretBoxBankFetchKeySealer(secrets),
    environment: setup.environment,
    sealer: new SecretBoxBankConnectionSealer(secrets),
    external: gatedProviderCalls(gate),
    origin,
  };
}

export interface BankFetchStart {
  /** The setup, or undefined where the setting cannot be used (the commands of the fetch are then refused with `bank_fetch_off`). */
  readonly setup: BankFetchSetup | undefined;
  /** What the start prints: the state only, never a key id or a secret. */
  readonly line: string;
  readonly warning: boolean;
  /** Printed as a warning once: the variables of the first version that are ignored now (names only, never values). */
  readonly ignoredVariables: readonly string[];
}

/** The setup of the fetch from the setting of the installation. The key of an organization is not here: a person enters it (bank_fetch_key.set). */
export function startBankFetch(setting: BankFetchSetting): BankFetchStart {
  if (setting.state === 'invalid') return { setup: undefined, line: `Bank fetch: off. ${setting.reason}`, warning: true, ignoredVariables: setting.ignoredVariables };
  return {
    setup: { connectionFor: yaxiConnectionFactory(setting.environment), environment: setting.environment },
    line: `Bank fetch: YAXI key per organization (settings); environment ${setting.environment}`,
    warning: false,
    ignoredVariables: setting.ignoredVariables,
  };
}
