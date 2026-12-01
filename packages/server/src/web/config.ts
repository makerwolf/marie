/** Configuration of `pnpm server` from the environment. Documented in .env.example. */
import { join, resolve } from 'node:path';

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
  /** The folder the exports of another system are put in for the import (ADR-0024); without it the import in the web app is off. */
  readonly importDirectory: string | undefined;
  /** Whether the server may fetch the reference exchange rates of the ECB (ADR-0026); off with MARIE_FX_FETCH=off. */
  readonly fxFetch: boolean;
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
    importDirectory: env['MARIE_IMPORT_DIR'] === undefined || env['MARIE_IMPORT_DIR'] === '' ? undefined : resolve(env['MARIE_IMPORT_DIR']),
    fxFetch: env['MARIE_FX_FETCH']?.toLowerCase() !== 'off',
    issuer: env['MARIE_TOTP_ISSUER'] === undefined || env['MARIE_TOTP_ISSUER'] === '' ? 'MARIE' : env['MARIE_TOTP_ISSUER'],
  };
}
