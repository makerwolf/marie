/**
 * The bank fetch of this installation (ADR-0032): the factory of the provider adapter for the key of an organization (the key is entered by a
 * person per organization and stored sealed; only the environment of the provider is a setting of the installation), the sealers of the key and of
 * the connection data (with `MARIE_SECRET_KEY`, like the mail password) and the gate of the calls to the provider (the capped slots of
 * `external-calls.ts` and a deadline). `@marie/bank` holds the commands and knows none of this.
 */
import { createHash } from 'node:crypto';
import { PROVIDER_DEADLINE_MS, type BankConnection, type BankConnectionCommandOptions, type BankConnectionSealer, type BankFetchKey, type BankFetchKeySealer, type ErsteConnectOptions, type ErsteConnectSealer, type ExternalCallRunner, type StoredErsteConnect } from '@marie/bank';
import { createErsteChecker, createErsteConnection } from '@marie/bank-erste';
import { createYaxiConnection, type FetchYaxiArchive, type YaxiFailure } from '@marie/bank-yaxi';
import { externalCalls, type ExternalCallGate } from './external-calls.js';
import { bankConnectionAad, bankFetchKeyAad, ersteConnectAad, extractionTokenAad } from './web/keys.js';
import type { ExtractionTokenSealer } from '@marie/receipts';
import type { BankFetchSetting } from './web/config.js';
import type { SecretBox } from './web/secret-box.js';
import type { YaxiArchives } from './yaxi-archives.js';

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

/** Seals the credentials of Erste Connect (ADR-0077) with the key of the server; the organization is the associated data. */
export class SecretBoxErsteConnectSealer implements ErsteConnectSealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(secret: string, organizationId: string): Uint8Array {
    return this.#secrets.seal(Buffer.from(secret, 'utf8'), ersteConnectAad(organizationId));
  }

  open(sealed: Uint8Array, organizationId: string): string {
    return this.#secrets.open(sealed, ersteConnectAad(organizationId)).toString('utf8');
  }
}

/** Seals the token of an OpenAI-compatible provider (ADR-0063) with the key of the server; the organization is the associated data. */
export class SecretBoxExtractionTokenSealer implements ExtractionTokenSealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(token: string, organizationId: string): Uint8Array {
    return this.#secrets.seal(Buffer.from(token, 'utf8'), extractionTokenAad(organizationId));
  }

  open(sealed: Uint8Array, organizationId: string): string {
    return this.#secrets.open(sealed, extractionTokenAad(organizationId)).toString('utf8');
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
  run: (call) => gate.run(PROVIDER_DEADLINE_MS, call),
});

/** What the server needs to build the provider of an organization: the factory for a key and the environment of the installation. */
export interface BankFetchSetup {
  readonly connectionFor: (key: BankFetchKey) => BankConnection;
  /** An adapter that is not kept, for checking a key before it is saved. */
  readonly checkConnectionFor?: (key: BankFetchKey) => BankConnection;
  readonly environment: 'production' | 'integration';
  /** Erste Connect (ADR-0077): the check and the factory of the adapter (the environment comes with the credentials). Absent: the provider is off. */
  readonly ersteConnect?: Pick<ErsteConnectOptions, 'check' | 'connectionFor'>;
  /** The diagnostic archives of failed YAXI calls, for the download on the settings page. Absent: this server keeps none. */
  readonly yaxiArchives?: YaxiArchives;
}

/** Writes one line; tests pass their own. */
export type BankFetchLog = (line: string) => void;

/** The log line of a failed call to YAXI: fixed words and ids only (the ticket id and the trace are what YAXI's support asks for). */
export function yaxiFailureLine(failure: YaxiFailure, organizationId: string | undefined): string {
  const where = organizationId === undefined ? '' : ` organization ${organizationId},`;
  const code = failure.code === null ? '' : ` ${failure.code}`;
  const trace = failure.traceId === null ? '' : `, trace ${failure.traceId}`;
  return `[bank-yaxi]${where} ${failure.step}: ${failure.error}${code} (${failure.reason}), ticket ${failure.ticketId}${trace}`;
}

/** The log line at once; the diagnostic archive (where the server keeps them) in the background, so that nobody waits for it. */
const failureLogger = (log: BankFetchLog | undefined, key: BankFetchKey, archives?: YaxiArchives): { onFailure?: (failure: YaxiFailure, archive: FetchYaxiArchive | null) => void } =>
  log === undefined
    ? {}
    : {
        onFailure: (failure, archive) => {
          log(yaxiFailureLine(failure, key.organizationId));
          if (archive !== null) void archives?.keep(failure.ticketId, key.organizationId, archive);
        },
      };

/** Adapters kept at most (one per organization that has a key); only a key that was saved gets a slot. */
const CACHE_LIMIT = 500;

/**
 * The adapter of YAXI for a key. An adapter keeps the state of a connect flow in its memory (between `start` and `continue`), so the same key must
 * give the same adapter. One slot per organization (a hash of the secret tells whether the key is still the same; the secret itself is not kept as a
 * key): a replaced key takes the slot over. A key without an organization is kept by key id and hash. Only keys that are stored come here.
 */
export function yaxiConnectionFactory(environment: 'production' | 'integration', create: typeof createYaxiConnection = createYaxiConnection, log?: BankFetchLog, archives?: YaxiArchives): (key: BankFetchKey) => BankConnection {
  const built = new Map<string, { readonly hash: string; readonly connection: BankConnection }>();
  return (key) => {
    const hash = `${key.keyId}\n${createHash('sha256').update(key.secret).digest('hex')}`;
    const slot = key.organizationId ?? hash;
    const known = built.get(slot);
    if (known !== undefined && known.hash === hash) return known.connection;
    const connection = create({ keyId: key.keyId, secret: key.secret, environment, ...failureLogger(log, key, archives) });
    built.delete(slot);
    if (built.size >= CACHE_LIMIT) {
      const oldest = built.keys().next().value;
      if (oldest !== undefined) built.delete(oldest);
    }
    built.set(slot, { hash, connection });
    return connection;
  };
}

/** An adapter that nothing keeps: for the one call that checks a key before it is saved (a failing key must not push others out of the cache). */
export function yaxiCheckFactory(environment: 'production' | 'integration', create: typeof createYaxiConnection = createYaxiConnection, log?: BankFetchLog, archives?: YaxiArchives): (key: BankFetchKey) => BankConnection {
  return (key) => create({ keyId: key.keyId, secret: key.secret, environment, ...failureLogger(log, key, archives) });
}

/** The adapter of Erste Connect for stored credentials: one slot per organization, kept as long as the credentials stay the same (see `yaxiConnectionFactory`). */
export function ersteConnectionFactory(create: typeof createErsteConnection = createErsteConnection): (credentials: StoredErsteConnect, organizationId: string) => BankConnection {
  const built = new Map<string, { readonly hash: string; readonly connection: BankConnection }>();
  return (credentials, organizationId) => {
    const { environment, clientId, clientSecret, apiKey, certificate, privateKey, walletId, walletSecret } = credentials;
    const hash = createHash('sha256').update(JSON.stringify([environment, clientId, clientSecret, apiKey, certificate, privateKey, walletId, walletSecret])).digest('hex');
    const known = built.get(organizationId);
    if (known !== undefined && known.hash === hash) return known.connection;
    const connection = create({ credentials });
    built.delete(organizationId);
    if (built.size >= CACHE_LIMIT) {
      const oldest = built.keys().next().value;
      if (oldest !== undefined) built.delete(oldest);
    }
    built.set(organizationId, { hash, connection });
    return connection;
  };
}

/** What `createCommandRegistry` needs of the fetch: the provider factory, the sealers, the gate and where this installation can be reached. */
export function bankConnectionOptions(setup: BankFetchSetup, secrets: SecretBox, origin: () => string, gate?: ExternalCallGate): BankConnectionCommandOptions {
  return {
    provider: 'yaxi',
    connectionFor: setup.connectionFor,
    ...(setup.checkConnectionFor !== undefined && { checkConnectionFor: setup.checkConnectionFor }),
    keySealer: new SecretBoxBankFetchKeySealer(secrets),
    environment: setup.environment,
    sealer: new SecretBoxBankConnectionSealer(secrets),
    external: gatedProviderCalls(gate),
    origin,
    ...(setup.ersteConnect !== undefined && { ersteConnect: { ...setup.ersteConnect, sealer: new SecretBoxErsteConnectSealer(secrets) } }),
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
export function startBankFetch(setting: BankFetchSetting, log: BankFetchLog = (line) => console.warn(line), archives?: YaxiArchives): BankFetchStart {
  if (setting.state === 'invalid') return { setup: undefined, line: `Bank fetch: off. ${setting.reason}`, warning: true, ignoredVariables: setting.ignoredVariables };
  return {
    setup: { connectionFor: yaxiConnectionFactory(setting.environment, createYaxiConnection, log, archives), checkConnectionFor: yaxiCheckFactory(setting.environment, createYaxiConnection, log, archives), environment: setting.environment, ersteConnect: { check: createErsteChecker(), connectionFor: ersteConnectionFactory() }, ...(archives !== undefined && { yaxiArchives: archives }) },
    line: `Bank fetch: YAXI key or Erste Connect credentials per organization (settings); YAXI environment ${setting.environment}`,
    warning: false,
    ignoredVariables: setting.ignoredVariables,
  };
}
