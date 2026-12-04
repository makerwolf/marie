/**
 * The bank fetch of this installation (ADR-0032): the provider adapter chosen by the setting, the sealer of the connection data
 * (with `MARIE_SECRET_KEY`, like the mail password) and the gate of the calls to the provider (the capped slots of
 * `external-calls.ts` and a deadline). `@marie/bank` holds the commands and knows none of this.
 */
import { PROVIDER_DEADLINE_MS, type BankConnection, type BankConnectionCommandOptions, type BankConnectionSealer, type ExternalCallRunner } from '@marie/bank';
import { createYaxiConnection } from '@marie/bank-yaxi';
import { externalCalls, type ExternalCallGate } from './external-calls.js';
import { bankConnectionAad } from './web/keys.js';
import type { BankFetchSetting } from './web/config.js';
import type { SecretBox } from './web/secret-box.js';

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

/** What `createCommandRegistry` needs of the fetch: the provider, the sealer, the gate and where this installation can be reached. */
export function bankConnectionOptions(connection: BankConnection, secrets: SecretBox, origin: () => string, gate?: ExternalCallGate): BankConnectionCommandOptions {
  return { provider: 'yaxi', connection, sealer: new SecretBoxBankConnectionSealer(secrets), external: gatedProviderCalls(gate), origin };
}

export interface BankFetchStart {
  /** The provider, or undefined where the fetch is off. */
  readonly connection: BankConnection | undefined;
  /** What the start prints: the state only, never the key id or the secret. */
  readonly line: string;
  readonly warning: boolean;
}

/** Creates the provider from the setting. A setting that cannot be used leaves the fetch off, with a reason that never names a value. */
export function startBankFetch(setting: BankFetchSetting): BankFetchStart {
  if (setting.state === 'off') {
    return { connection: undefined, line: 'Bank fetch: off (MARIE_BANK_FETCH is not set; bank statements are imported from files)', warning: false };
  }
  if (setting.state === 'invalid') return { connection: undefined, line: `Bank fetch: off. ${setting.reason}`, warning: true };
  try {
    const connection = createYaxiConnection({ keyId: setting.keyId, secret: setting.secret, environment: setting.environment });
    return {
      connection,
      line:
        setting.environment === 'integration'
          ? 'Bank fetch: YAXI, integration environment (development only: demo banks, no real accounts)'
          : 'Bank fetch: YAXI (bank data of a connected account passes through YAXI; the connection starts from the bank page)',
      warning: false,
    };
  } catch {
    // The text of the error is not printed: it could name a setting's value.
    return { connection: undefined, line: 'Bank fetch: off. The YAXI key or secret cannot be used (MARIE_YAXI_KEY_ID, MARIE_YAXI_SECRET).', warning: true };
  }
}
