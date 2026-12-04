/** Configuration of `pnpm server` from the environment. Documented in .env.example. */
import { join, resolve } from 'node:path';

/**
 * The extraction provider of this installation (ADR-0030 section 2). A wrong setting never stops the server: it is `invalid`, with the
 * reason, and the provider stays off.
 */
export type ExtractionSetting =
  | { readonly state: 'off' }
  | { readonly state: 'ollama'; readonly model: string; /** Absent: the default address of Ollama on this machine (loopback). */ readonly url: string | undefined }
  | { readonly state: 'invalid'; readonly reason: string };

/**
 * The fetch of bank transactions of this installation (ADR-0032 section 1). Off by default. A wrong setting never stops the server: it is
 * `invalid`, with a reason that never contains the secret, and the fetch stays off.
 */
export type BankFetchSetting =
  | { readonly state: 'off' }
  | { readonly state: 'yaxi'; readonly keyId: string; /** Base64, as the operator's YAXI account shows it. Never log it. */ readonly secret: string; readonly environment: 'production' | 'integration' }
  | { readonly state: 'invalid'; readonly reason: string };

export interface ServeConfig {
  readonly databaseUrl: string;
  readonly publicOrigin: string | undefined;
  readonly host: string;
  readonly port: number;
  readonly fileDirectory: string;
  readonly maxFileBytes: number;
  readonly webDirectory: string | undefined;
  readonly trustedProxies: number;
  readonly idleSeconds: number;
  readonly absoluteSeconds: number;
  readonly issuer: string;
  readonly agentClientId: string | undefined;
  readonly agentDynamicRegistration: boolean;
  readonly agentRegistrationToken: string | undefined;
  readonly agentGrantSeconds: number;
  /** Mails are written here as `.eml` files and not sent (tests, e2e). */
  readonly mailCaptureDirectory: string | undefined;
  /** Whether SMTP may connect to loopback/private/CGNAT addresses (e.g. a local or Tailscale relay). Off by default. */
  readonly mailAllowPrivateAddresses: boolean;
  /** The folder the exports of another system are put in for the import (ADR-0024); without it the import in the web app is off. */
  readonly importDirectory: string | undefined;
  /** Whether the server may fetch the reference exchange rates of the ECB (ADR-0026); off with MARIE_FX_FETCH=off. */
  readonly fxFetch: boolean;
  /** MARIE_EXTRACTION, MARIE_OLLAMA_MODEL, MARIE_OLLAMA_URL: whether a local model reads documents. Off by default. */
  readonly extraction: ExtractionSetting;
  /** MARIE_BANK_FETCH, MARIE_YAXI_KEY_ID, MARIE_YAXI_SECRET, MARIE_YAXI_ENVIRONMENT: whether bank transactions are fetched through YAXI. Off by default. */
  readonly bankFetch: BankFetchSetting;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function number(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new ConfigError(`${name}=${raw} is not usable (a number from ${min} to ${max}).`);
  return value;
}

function flag(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'off') return false;
  throw new ConfigError(`${name}=${raw} is not usable (use 1 or leave unset).`);
}

export function readExtractionSetting(env: NodeJS.ProcessEnv): ExtractionSetting {
  const provider = env['MARIE_EXTRACTION']?.trim().toLowerCase();
  if (provider === undefined || provider === '' || provider === 'off') return { state: 'off' };
  if (provider !== 'ollama') return { state: 'invalid', reason: `MARIE_EXTRACTION=${env['MARIE_EXTRACTION']} is not known (use ollama, or leave it unset or off).` };
  const model = env['MARIE_OLLAMA_MODEL']?.trim();
  if (model === undefined || model === '') {
    return { state: 'invalid', reason: 'MARIE_EXTRACTION=ollama needs MARIE_OLLAMA_MODEL, the tag of a vision model installed in Ollama (there is no default).' };
  }
  const url = env['MARIE_OLLAMA_URL']?.trim();
  return { state: 'ollama', model, url: url === undefined || url === '' ? undefined : url };
}

export function readBankFetchSetting(env: NodeJS.ProcessEnv): BankFetchSetting {
  const provider = env['MARIE_BANK_FETCH']?.trim().toLowerCase();
  if (provider === undefined || provider === '' || provider === 'off') return { state: 'off' };
  if (provider !== 'yaxi') return { state: 'invalid', reason: `MARIE_BANK_FETCH=${env['MARIE_BANK_FETCH']} is not known (use yaxi, or leave it unset or off).` };
  const keyId = env['MARIE_YAXI_KEY_ID']?.trim();
  if (keyId === undefined || keyId === '') return { state: 'invalid', reason: 'MARIE_BANK_FETCH=yaxi needs MARIE_YAXI_KEY_ID, the id of the key of your own YAXI account.' };
  const secret = env['MARIE_YAXI_SECRET']?.trim();
  if (secret === undefined || secret === '') return { state: 'invalid', reason: 'MARIE_BANK_FETCH=yaxi needs MARIE_YAXI_SECRET, the secret of that key (base64).' };
  // The reason names the variable only, never its value.
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/u.test(secret) || Buffer.from(secret, 'base64').length === 0) {
    return { state: 'invalid', reason: 'MARIE_YAXI_SECRET is not usable (the secret is base64 text, as the YAXI portal shows it).' };
  }
  const environment = env['MARIE_YAXI_ENVIRONMENT']?.trim().toLowerCase();
  if (environment !== undefined && environment !== '' && environment !== 'production' && environment !== 'integration') {
    return { state: 'invalid', reason: 'MARIE_YAXI_ENVIRONMENT is not known (use production, or integration for development).' };
  }
  return { state: 'yaxi', keyId, secret, environment: environment === 'integration' ? 'integration' : 'production' };
}

/** `repositoryRoot` is where `.data/files` lives by default (the `MARIE_FILE_DIR` default). */
export function readServeConfig(env: NodeJS.ProcessEnv, repositoryRoot: string): ServeConfig {
  const databaseUrl = env['MARIE_DATABASE_URL'];
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new ConfigError('MARIE_DATABASE_URL must be set to the application role URL (see .env.example). Run pnpm db:migrate first.');
  }
  const publicOrigin = env['MARIE_PUBLIC_ORIGIN'] === '' ? undefined : env['MARIE_PUBLIC_ORIGIN'];
  if (publicOrigin !== undefined && !/^https?:\/\/[^/\s]+$/u.test(publicOrigin)) {
    throw new ConfigError(`MARIE_PUBLIC_ORIGIN=${publicOrigin} must look like https://marie.example (scheme and host, no path, no trailing slash).`);
  }
  const port = number(env, 'MARIE_PORT', 3940, 1, 65_535);
  if (port === 3920 || port === 3930) throw new ConfigError(`MARIE_PORT ${port} is reserved (the owner's development tools).`);
  const web = env['MARIE_WEB_DIR'];
  return {
    databaseUrl,
    publicOrigin,
    host: env['MARIE_BIND'] === undefined || env['MARIE_BIND'] === '' ? '127.0.0.1' : env['MARIE_BIND'],
    port,
    fileDirectory: resolve(env['MARIE_FILE_DIR'] ?? join(repositoryRoot, '.data', 'files')),
    maxFileBytes: Math.floor(number(env, 'MARIE_MAX_FILE_MB', 20, 0.001, 200) * 1024 * 1024),
    webDirectory: web === undefined || web === '' ? undefined : resolve(web),
    trustedProxies: Math.floor(number(env, 'MARIE_TRUSTED_PROXIES', 0, 0, 10)),
    idleSeconds: Math.floor(number(env, 'MARIE_SESSION_IDLE_MINUTES', 240, 5, 24 * 60) * 60),
    absoluteSeconds: Math.floor(number(env, 'MARIE_SESSION_MAX_DAYS', 7, 1, 90) * 86_400),
    agentClientId: env['MARIE_AGENT_CLIENT_ID'] === '' ? undefined : env['MARIE_AGENT_CLIENT_ID'],
    agentDynamicRegistration: env['MARIE_AGENT_DCR'] === '1',
    agentRegistrationToken: env['MARIE_AGENT_DCR_TOKEN'] === '' ? undefined : env['MARIE_AGENT_DCR_TOKEN'],
    agentGrantSeconds: Math.floor(number(env, 'MARIE_AGENT_GRANT_DAYS', 90, 1, 365) * 86_400),
    mailCaptureDirectory: env['MARIE_MAIL_CAPTURE_DIR'] === undefined || env['MARIE_MAIL_CAPTURE_DIR'] === '' ? undefined : resolve(env['MARIE_MAIL_CAPTURE_DIR']),
    mailAllowPrivateAddresses: flag(env, 'MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES', false),
    importDirectory: env['MARIE_IMPORT_DIR'] === undefined || env['MARIE_IMPORT_DIR'] === '' ? undefined : resolve(env['MARIE_IMPORT_DIR']),
    fxFetch: env['MARIE_FX_FETCH']?.toLowerCase() !== 'off',
    extraction: readExtractionSetting(env),
    bankFetch: readBankFetchSetting(env),
    issuer: env['MARIE_TOTP_ISSUER'] === undefined || env['MARIE_TOTP_ISSUER'] === '' ? 'MARIE' : env['MARIE_TOTP_ISSUER'],
  };
}
