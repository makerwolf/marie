/** Configuration of `pnpm server` from the environment. Documented in .env.example. */
import { join, resolve } from 'node:path';

/**
 * The bank fetch of this installation (ADR-0032 section 1, amended 2026-12-05). The key of the YAXI account is not a setting of the installation: a person
 * enters it per organization (settings page, `bank_fetch_key.set`). What is left here is the environment of the provider. The variables of the first version
 * (`MARIE_BANK_FETCH`, `MARIE_YAXI_KEY_ID`, `MARIE_YAXI_SECRET`) are ignored; `ignoredVariables` names those that are still set (never their values).
 * A wrong setting never stops the server: it is `invalid`, with a reason, and the commands of the fetch are refused.
 */
export type BankFetchSetting =
  | { readonly state: 'ready'; readonly environment: 'production' | 'integration'; readonly ignoredVariables: readonly string[] }
  | { readonly state: 'invalid'; readonly reason: string; readonly ignoredVariables: readonly string[] };

export interface ServeConfig {
  readonly databaseUrl: string;
  readonly publicOrigin: string | undefined;
  readonly host: string;
  readonly port: number;
  readonly fileDirectory: string;
  /** The folder with the model files of the text recognition for scans and photos (`MARIE_OCR_DIR`, ADR-0059); they may be missing. */
  readonly ocrDirectory: string;
  readonly maxFileBytes: number;
  readonly webDirectory: string | undefined;
  readonly trustedProxies: number;
  readonly idleSeconds: number;
  readonly absoluteSeconds: number;
  /** Lifetime of a session made with "stay signed in". */
  readonly rememberSeconds: number;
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
  /** The volume shared with the backup worker (MARIE_BACKUP_DIR); without it the web app starts no backups. */
  readonly backupDirectory: string | undefined;
  /** The volume shared with the update service of the host (MARIE_UPDATE_DIR, ADR-0064); without it the page offers the command for the host only. */
  readonly updateDirectory: string | undefined;
  /** The version of this image (MARIE_VERSION); undefined in development. */
  readonly installedVersion: string | undefined;
  /** Where the releases are listed (MARIE_RELEASES_URL), for tests; undefined: GitHub. */
  readonly releasesUrl: string | undefined;
  /** The largest archive that may be uploaded for a restore (MARIE_BACKUP_UPLOAD_MAX_MB, default 20480). */
  readonly backupUploadMaxBytes: number;
  /** Whether the server may fetch the reference exchange rates of the ECB (ADR-0026); off with MARIE_FX_FETCH=off. */
  readonly fxFetch: boolean;
  /** MARIE_YAXI_ENVIRONMENT: which environment of YAXI the bank fetch talks to (the key itself is entered per organization). */
  readonly bankFetch: BankFetchSetting;
  /** Where the diagnostic archives of failed YAXI calls are kept (MARIE_DIAGNOSTICS_DIR, ADR-0032); without it none is fetched. */
  readonly diagnosticsDirectory: string | undefined;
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

/** The variables of extraction of before ADR-0056: they are no longer read, extraction is set up per organization in the web app. */
export const IGNORED_EXTRACTION_VARIABLES = ['MARIE_EXTRACTION', 'MARIE_OLLAMA_MODEL', 'MARIE_OLLAMA_URL'] as const;

/** Which of them are still set (never their values). */
export const ignoredExtractionVariables = (env: NodeJS.ProcessEnv): string[] => IGNORED_EXTRACTION_VARIABLES.filter((name) => (env[name] ?? '').trim() !== '');

/** The variables of the first version of the bank fetch, which are ignored now. */
export const IGNORED_BANK_FETCH_VARIABLES = ['MARIE_BANK_FETCH', 'MARIE_YAXI_KEY_ID', 'MARIE_YAXI_SECRET'] as const;

export function readBankFetchSetting(env: NodeJS.ProcessEnv): BankFetchSetting {
  const ignoredVariables = IGNORED_BANK_FETCH_VARIABLES.filter((name) => (env[name] ?? '').trim() !== '');
  const environment = env['MARIE_YAXI_ENVIRONMENT']?.trim().toLowerCase();
  if (environment !== undefined && environment !== '' && environment !== 'production' && environment !== 'integration') {
    return { state: 'invalid', reason: 'MARIE_YAXI_ENVIRONMENT is not known (use production, or integration for development).', ignoredVariables };
  }
  return { state: 'ready', environment: environment === 'integration' ? 'integration' : 'production', ignoredVariables };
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
    ocrDirectory: resolve(env['MARIE_OCR_DIR'] ?? join(repositoryRoot, '.tools', 'ocr')),
    maxFileBytes: Math.floor(number(env, 'MARIE_MAX_FILE_MB', 20, 0.001, 200) * 1024 * 1024),
    webDirectory: web === undefined || web === '' ? undefined : resolve(web),
    trustedProxies: Math.floor(number(env, 'MARIE_TRUSTED_PROXIES', 0, 0, 10)),
    idleSeconds: Math.floor(number(env, 'MARIE_SESSION_IDLE_MINUTES', 240, 5, 24 * 60) * 60),
    absoluteSeconds: Math.floor(number(env, 'MARIE_SESSION_MAX_DAYS', 7, 1, 90) * 86_400),
    rememberSeconds: Math.floor(number(env, 'MARIE_SESSION_REMEMBER_DAYS', 30, 1, 90) * 86_400),
    agentClientId: env['MARIE_AGENT_CLIENT_ID'] === '' ? undefined : env['MARIE_AGENT_CLIENT_ID'],
    agentDynamicRegistration: env['MARIE_AGENT_DCR'] === '1',
    agentRegistrationToken: env['MARIE_AGENT_DCR_TOKEN'] === '' ? undefined : env['MARIE_AGENT_DCR_TOKEN'],
    agentGrantSeconds: Math.floor(number(env, 'MARIE_AGENT_GRANT_DAYS', 90, 1, 365) * 86_400),
    mailCaptureDirectory: env['MARIE_MAIL_CAPTURE_DIR'] === undefined || env['MARIE_MAIL_CAPTURE_DIR'] === '' ? undefined : resolve(env['MARIE_MAIL_CAPTURE_DIR']),
    mailAllowPrivateAddresses: flag(env, 'MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES', false),
    importDirectory: env['MARIE_IMPORT_DIR'] === undefined || env['MARIE_IMPORT_DIR'] === '' ? undefined : resolve(env['MARIE_IMPORT_DIR']),
    backupDirectory: env['MARIE_BACKUP_DIR'] === undefined || env['MARIE_BACKUP_DIR'] === '' ? undefined : resolve(env['MARIE_BACKUP_DIR']),
    updateDirectory: env['MARIE_UPDATE_DIR'] === undefined || env['MARIE_UPDATE_DIR'] === '' ? undefined : resolve(env['MARIE_UPDATE_DIR']),
    installedVersion: env['MARIE_VERSION'] === undefined || env['MARIE_VERSION'] === '' ? undefined : env['MARIE_VERSION'],
    releasesUrl: env['MARIE_RELEASES_URL'] === undefined || env['MARIE_RELEASES_URL'] === '' ? undefined : env['MARIE_RELEASES_URL'],
    backupUploadMaxBytes: Math.floor(number(env, 'MARIE_BACKUP_UPLOAD_MAX_MB', 20_480, 1, 1_048_576) * 1024 * 1024),
    fxFetch: env['MARIE_FX_FETCH']?.toLowerCase() !== 'off',
    bankFetch: readBankFetchSetting(env),
    diagnosticsDirectory: env['MARIE_DIAGNOSTICS_DIR'] === undefined || env['MARIE_DIAGNOSTICS_DIR'] === '' ? undefined : resolve(env['MARIE_DIAGNOSTICS_DIR']),
    issuer: env['MARIE_TOTP_ISSUER'] === undefined || env['MARIE_TOTP_ISSUER'] === '' ? 'MARIE' : env['MARIE_TOTP_ISSUER'],
  };
}
