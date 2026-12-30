/**
 * The calls of Erste Connect (spike 0047): wallet, token and the authorised calls of the wallet and account APIs. No secret, token, IBAN,
 * address or response text appears in an error message; only the bank's own `text`/`detail` of the wallet and account APIs is kept, as the
 * message for the person, and dropped when it quotes anything of ours.
 */
import { randomUUID } from 'node:crypto';
import type { BankConnectionFailure, ErsteConnectCredentials, ErsteConnectWallet } from '@marie/bank';
import { TransportError, type Transport, type TransportResponse } from './transport.js';

const GATEWAY = 'https://webapi.developers.erstegroup.com/api/egb';
const IDP = {
  sandbox: `${GATEWAY}/sandbox/v1/sandbox-idp/wallets`,
  production: 'https://idp.developers.erstegroup.com/developeridp/api/wallets',
} as const;

export type ApiName = 'wallet' | 'aisp';

export const apiBase = (environment: 'sandbox' | 'production', api: ApiName): string => `${GATEWAY}/${environment}/v1/${api}`;

export class ErsteFailure extends Error {
  constructor(
    readonly reason: BankConnectionFailure,
    /** The bank's own text for the person, or null. */
    readonly bankMessage: string | null = null,
    /** The bank's error code (upper case letters), or null. */
    readonly code: string | null = null,
  ) {
    super(`The bank did not answer as needed (${reason}).`);
    this.name = 'ErsteFailure';
  }
}

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

function parse(answer: TransportResponse): unknown {
  try {
    return JSON.parse(answer.text) as unknown;
  } catch {
    return undefined;
  }
}

/** `{tppMessages: [{category, code, text}]}` or RFC 7807 (`type`, `title`, `detail`, `code`). */
function errorOf(body: unknown): { code: string | null; message: string | null } {
  if (!isObject(body)) return { code: null, message: null };
  const first = Array.isArray(body['tppMessages']) ? body['tppMessages'].find(isObject) : undefined;
  const code = text(first?.['code']) ?? text(body['code']);
  return {
    code: code !== null && /^[A-Z_]{1,60}$/.test(code) ? code : null,
    message: text(first?.['text']) ?? text(body['detail']),
  };
}

function reasonOf(status: number, code: string | null): BankConnectionFailure {
  if (status === 429 || status === 412 || code === 'ACCESS_EXCEEDED') return 'limit_reached';
  if (code !== null) {
    if (code.startsWith('CONSENT_') || code.startsWith('RESOURCE_') || code === 'PSU_CREDENTIALS_INVALID' || code === 'SERVICE_BLOCKED') return 'needs_person';
    if (code === 'PERIOD_INVALID') return 'period_out_of_bounds';
    if (code.startsWith('CERTIFICATE_') || code.startsWith('TOKEN_') || code.startsWith('KEY_')) return 'credentials_refused';
  } else if (status === 401 || status === 403) {
    // The gateway before the bank refuses without a code of the bank.
    return 'credentials_refused';
  }
  return 'provider_error';
}

export function transportFailure(error: unknown): ErsteFailure {
  if (error instanceof ErsteFailure) return error;
  return new ErsteFailure(error instanceof TransportError && error.code === 'client_certificate' ? 'credentials_refused' : 'provider_error');
}

export interface Call {
  method: 'GET' | 'POST';
  url: string;
  body?: unknown;
  /** Sent as `PSU-IP-Address`: the person is there. */
  personAddress?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface ErsteClient {
  /** A call of the wallet or account API with a token; returns the decoded JSON of a 2xx answer, else throws {@link ErsteFailure}. */
  call(input: Call): Promise<unknown>;
  /** Asks for a token (or uses the cached one). */
  authorize(): Promise<void>;
}

/** An id of the bank as one step of an address: `.` and `..` would name another address, and `encodeURIComponent` leaves them as they are. */
export function idInPath(id: string): string {
  if (/^\.{1,2}$/.test(id)) throw new ErsteFailure('provider_error');
  return encodeURIComponent(id);
}

/** Only an IPv4 address is told to the bank. */
export const ipv4 = (address: string | undefined): string | undefined =>
  address !== undefined && /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(address) ? address : undefined;

/** A token is renewed this long before its end. */
const TOKEN_MARGIN_MS = 60_000;

/** The calls without a token carry no `web-api-key`: with one the sandbox refuses them (403, `KEY_UNAUTHORIZED`; tried on 2026-12-26). */
const IDP_HEADERS = { accept: 'application/json', 'content-type': 'application/json' } as const;

async function post(transport: Transport, url: string, body: unknown, signal: AbortSignal | undefined): Promise<Json> {
  let answer: TransportResponse;
  try {
    answer = await transport({ method: 'POST', url, headers: IDP_HEADERS, body: JSON.stringify(body), signal });
  } catch (error) {
    throw transportFailure(error);
  }
  const decoded = parse(answer);
  if (answer.status < 200 || answer.status >= 300) {
    const { code } = errorOf(decoded);
    // The identity provider's texts are never passed on: it was sent the secrets.
    throw new ErsteFailure(answer.status === 401 || answer.status === 403 || code?.startsWith('CERTIFICATE_') === true ? 'credentials_refused' : answer.status === 429 ? 'limit_reached' : 'provider_error');
  }
  if (!isObject(decoded)) throw new ErsteFailure('provider_error');
  return decoded;
}

export async function createWallet(transport: Transport, credentials: ErsteConnectCredentials, signal?: AbortSignal): Promise<ErsteConnectWallet> {
  const answer = await post(transport, IDP[credentials.environment], { clientId: credentials.clientId, clientSecret: credentials.clientSecret }, signal);
  const walletId = text(answer['walletId']);
  const walletSecret = text(answer['walletSecret']);
  if (walletId === null || walletSecret === null) throw new ErsteFailure('provider_error');
  return { walletId, walletSecret };
}

export function createClient(input: {
  credentials: ErsteConnectCredentials & ErsteConnectWallet;
  transport: Transport;
  now: () => number;
  randomId?: () => string;
}): ErsteClient {
  const { credentials, transport, now } = input;
  const requestId = input.randomId ?? randomUUID;
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;

  async function requestToken(): Promise<string> {
    const asked = now();
    const url = `${IDP[credentials.environment]}/${idInPath(credentials.walletId)}/tokens`;
    // No signal of a caller: the request is shared by everyone who waits for it (the transport has its own deadline).
    const answer = await post(transport, url, { clientId: credentials.clientId, clientSecret: credentials.clientSecret, walletSecret: credentials.walletSecret }, undefined);
    const token = text(answer['accessToken']);
    const seconds = answer['expiresIn'];
    if (token === null || typeof seconds !== 'number' || !Number.isFinite(seconds)) throw new ErsteFailure('provider_error');
    cached = { token, until: asked + seconds * 1000 - TOKEN_MARGIN_MS };
    return token;
  }

  function token(): Promise<string> {
    if (cached !== undefined && now() < cached.until) return Promise.resolve(cached.token);
    pending ??= requestToken().finally(() => {
      pending = undefined;
    });
    return pending;
  }

  /** The bank's text, unless it quotes something that must not be shown or stored. */
  function safeMessage(message: string | null, used: string): string | null {
    if (message === null) return null;
    const cleaned = message.replace(/\s+/g, ' ').trim().slice(0, 300);
    const secrets = [used, credentials.clientSecret, credentials.walletSecret, credentials.apiKey, credentials.clientId, credentials.walletId];
    if (cleaned === '' || secrets.some((secret) => secret !== '' && message.includes(secret))) return null;
    return /https?:\/\/|\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/i.test(cleaned) ? null : cleaned;
  }

  async function call({ method, url, body, personAddress, signal }: Call): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const used = await token();
      let answer: TransportResponse;
      try {
        answer = await transport({
          method,
          url,
          headers: {
            accept: 'application/json',
            'web-api-key': credentials.apiKey,
            authorization: `Bearer ${used}`,
            'x-request-id': requestId(),
            ...(body !== undefined && { 'content-type': 'application/json' }),
            ...(personAddress !== undefined && { 'psu-ip-address': personAddress }),
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
          signal,
        });
      } catch (error) {
        throw transportFailure(error);
      }
      const decoded = parse(answer);
      if (answer.status >= 200 && answer.status < 300) {
        if (decoded === undefined) throw new ErsteFailure('provider_error');
        return decoded;
      }
      const { code, message } = errorOf(decoded);
      if (answer.status === 401 && code?.startsWith('TOKEN_') === true && attempt === 0) {
        // Only the token that was refused is dropped: another call may have fetched a new one already.
        if (cached?.token === used) cached = undefined;
        continue;
      }
      throw new ErsteFailure(reasonOf(answer.status, code), safeMessage(message, used), code);
    }
  }

  return {
    call,
    async authorize(): Promise<void> {
      await token();
    },
  };
}
