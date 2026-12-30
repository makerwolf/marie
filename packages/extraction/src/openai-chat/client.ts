/**
 * A small client for an OpenAI-compatible API (`GET {base}/models`, `POST {base}/chat/completions`), ADR-0063.
 * It reaches a host in the person's own network over plain http, or a public host over https, and nothing else:
 *
 *  - `network: 'loopback'`: 127.0.0.1, [::1] or localhost only; `'private'`: also the private ranges of the Ollama client
 *    (`isPrivateAddress`); both may use http or https. `'public'`: https only, and the connection's own DNS lookup drops
 *    every answer in a private, loopback, link-local or otherwise non-public range (the mirror of the Ollama client's filter),
 *    so a public name cannot be turned towards the inside;
 *  - node:http(s) is used on purpose: no redirect is followed and proxy variables are not consulted;
 *  - the answer is capped; one deadline covers a call with its retries;
 *  - the bearer token goes into the `Authorization` header and nowhere else: not into an error, a log line or a result.
 *    Errors carry a code and a short message of the provider with the token cut out.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { isPrivateAddress } from '../ollama-vision/client.js';

export type OpenAiErrorCode =
  | 'address_not_allowed'
  | 'provider_auth'
  | 'model_unavailable'
  | 'provider_budget'
  | 'rate_limited'
  | 'request_too_large'
  | 'bad_request'
  | 'provider_unavailable'
  | 'timeout'
  | 'answer_cut'
  | 'not_json';

export class OpenAiChatError extends Error {
  override readonly name = 'OpenAiChatError';
  /** What the provider reported for a request that was answered but gave no usable result (billed all the same); never set for a request that failed before an answer. */
  usage: ChatUsage | undefined;
  constructor(
    readonly code: OpenAiErrorCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(`${code}: ${message}`);
  }
}

/** The error with the usage of the answer that caused it. */
export function withUsage(error: OpenAiChatError, usage: ChatUsage): OpenAiChatError {
  error.usage = usage;
  return error;
}

/** Where the server may be. */
export type OpenAiNetwork = 'public' | 'private' | 'loopback';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** IPv6 ranges that are not the open internet and that the first group alone does not tell: NAT64 (it reaches any IPv4, also a private one), site-local, discard and documentation. */
const RESERVED_IPV6 = new BlockList();
for (const [network, prefix] of [['64:ff9b::', 96], ['64:ff9b:1::', 48], ['fec0::', 10], ['100::', 64], ['2001:db8::', 32]] as const) RESERVED_IPV6.addSubnet(network, prefix, 'ipv6');

/** True for an address a public host may resolve to: not loopback, private, shared, link-local, unspecified, multicast, reserved or IPv4-mapped. */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  if (isIPv4(bare)) {
    if (isPrivateAddress(bare)) return false;
    const [a, b] = bare.split('.').map(Number) as [number, number];
    return !(a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)));
  }
  if (isIPv6(bare)) {
    if (isPrivateAddress(bare) || RESERVED_IPV6.check(bare, 'ipv6')) return false;
    const first = bare.slice(0, bare.indexOf(':'));
    if (first === '') return false; // "::", "::1", IPv4-mapped forms
    const high = parseInt(first, 16);
    return !((high & 0xffc0) === 0xfe80 || (high & 0xff00) === 0xff00 || high === 0);
  }
  return false;
}

type ResolveAll = (hostname: string, options: { all: true; family?: number }, callback: (error: Error | null, addresses: { address: string; family: number }[]) => void) => void;

/** DNS lookup for the connection that only returns addresses the network mode allows; when none is left the connection is refused. `resolve` is injectable for tests. */
export function filteredLookup(allowed: (address: string) => boolean, describe: string, resolve: ResolveAll = dnsLookup as ResolveAll) {
  return (hostname: string, options: { all?: boolean; family?: number }, callback: (...args: any[]) => void): void => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) return callback(error);
      const safe = addresses.filter((a) => allowed(a.address));
      if (safe.length === 0) return callback(new OpenAiChatError('address_not_allowed', `"${hostname}" does not resolve to ${describe}`));
      if (options.all === true) return callback(null, safe);
      const first = safe[0];
      return callback(null, first?.address, first?.family);
    });
  };
}

/** Checks a base URL against the network mode; no credentials, no query. The path (for example `/v1`) is kept. */
export function assertAllowedBaseUrl(input: string, network: OpenAiNetwork): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new OpenAiChatError('address_not_allowed', 'the base URL is not a valid URL');
  }
  if (url.username !== '' || url.password !== '') throw new OpenAiChatError('address_not_allowed', 'the base URL must not contain credentials');
  if (url.search !== '' || url.hash !== '') throw new OpenAiChatError('address_not_allowed', 'the base URL must not contain a query or fragment');
  const host = url.hostname;
  const literal = isIPv4(host) || (host.startsWith('[') && isIPv6(host.slice(1, -1)));
  if (network === 'public') {
    if (url.protocol !== 'https:') throw new OpenAiChatError('address_not_allowed', 'a public host needs https://');
    if (LOOPBACK_HOSTS.has(host) || host === '' || (literal && !isPublicAddress(host))) throw new OpenAiChatError('address_not_allowed', `"${host}" is not a public address`);
    return url;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new OpenAiChatError('address_not_allowed', `the base URL must use http:// or https://, got ${url.protocol}`);
  const ok = LOOPBACK_HOSTS.has(host) || (network === 'private' && (literal ? isPrivateAddress(host) && !host.startsWith('127.') : true));
  if (!ok) throw new OpenAiChatError('address_not_allowed', `"${host}" is not ${network === 'private' ? 'a loopback or private-network address' : 'a loopback address'}`);
  return url;
}

export interface OpenAiClientOptions {
  readonly baseUrl: string;
  readonly network: OpenAiNetwork;
  /** The bearer token; absent for a server without authentication (a vLLM in the own network). */
  readonly token?: string;
  /** For tests: the DNS resolver behind the connection's lookup. */
  readonly resolve?: ResolveAll;
  /** For tests: the wait between retries. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Aborted: the request under way is closed and fails with `timeout`, and no further one is made. */
  readonly signal?: AbortSignal;
}

export interface ChatUsage {
  readonly promptTokens: number | null;
  readonly cachedTokens: number | null;
  readonly completionTokens: number | null;
  readonly reasoningTokens: number | null;
}

export interface ChatResult {
  readonly content: string;
  readonly finishReason: string | null;
  readonly usage: ChatUsage;
  /** Requests that were made for this answer, the first one included. */
  readonly attempts: number;
}

export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_DEADLINE_MS = 180_000;
/** Retries after the first request: rate limit and 5xx only. */
export const MAX_RETRIES = 2;
/** The longest wait for one retry, whatever `Retry-After` says. */
export const MAX_RETRY_WAIT_MS = 20_000;
const DEFAULT_BACKOFF_MS = [1_000, 3_000];

interface RawResponse {
  readonly status: number;
  readonly body: string;
  readonly retryAfter: string | undefined;
}

/** One short line of the provider's error body (JSON `{"error":{"message":…}}`, `{"error":"…"}`, `{"message":…}` or plain text). */
export function errorMessageOf(body: string): string {
  let text = body;
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown } | null;
    const error = parsed?.error;
    if (typeof error === 'string') text = error;
    else if (error !== null && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') text = (error as { message: string }).message;
    else if (typeof parsed?.message === 'string') text = parsed.message;
  } catch {
    // plain text
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Seconds from a `Retry-After` header; null when absent or not a number of seconds. */
export function retryAfterMs(header: string | undefined): number | null {
  if (header === undefined || !/^\d+(\.\d+)?$/.test(header.trim())) return null;
  return Math.min(MAX_RETRY_WAIT_MS, Math.round(Number(header) * 1000));
}

/** The two meanings of a 429 differ in the text only (ADR-0063 section 2): a consumption cap is a budget, anything else a rate limit. */
export function isBudgetText(message: string): boolean {
  return /token limit|consumption|budget|\bcap\b|quota|credit|spending/i.test(message) && !/rate limit/i.test(message);
}

const abortedError = (): OpenAiChatError => new OpenAiChatError('timeout', 'the call was given up');

export class OpenAiClient {
  readonly url: URL;
  readonly network: OpenAiNetwork;
  readonly #token: string | undefined;
  readonly #lookup: ReturnType<typeof filteredLookup>;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #signal: AbortSignal | undefined;

  constructor(options: OpenAiClientOptions) {
    this.#signal = options.signal;
    this.url = assertAllowedBaseUrl(options.baseUrl, options.network);
    this.network = options.network;
    this.#token = options.token === undefined || options.token === '' ? undefined : options.token;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#lookup =
      options.network === 'public'
        ? filteredLookup(isPublicAddress, 'a public address', options.resolve)
        : options.network === 'private'
          ? filteredLookup(isPrivateAddress, 'a loopback or private-network address', options.resolve)
          : filteredLookup((a) => /^127\./.test(a) || a === '::1', 'a loopback address', options.resolve);
  }

  get host(): string {
    return this.url.host;
  }

  /** A provider's text with the token cut out and control characters gone; the token never leaves the client. */
  #clean(text: string): string {
    const token = this.#token;
    return (token === undefined ? text : text.split(token).join('[token]')).replace(/[\u0000-\u001f]+/g, ' ');
  }

  #path(suffix: string): string {
    return `${this.url.pathname.replace(/\/+$/, '')}${suffix}`;
  }

  #send(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<RawResponse> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const secure = this.url.protocol === 'https:';
    return new Promise((resolve, reject) => {
      const signal = this.#signal;
      if (signal?.aborted === true) return reject(abortedError());
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        fn();
      };
      const abort = (): void => {
        finish(() => reject(abortedError()));
        req.destroy();
      };
      const req = (secure ? httpsRequest : httpRequest)(
        {
          host: this.url.hostname.replace(/^\[|\]$/g, ''),
          port: this.url.port === '' ? (secure ? 443 : 80) : Number(this.url.port),
          path,
          method,
          agent: false,
          lookup: this.#lookup as never,
          headers: {
            Accept: 'application/json',
            ...(this.#token === undefined ? {} : { Authorization: `Bearer ${this.#token}` }),
            ...(payload === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          },
        },
        (res) => {
          let size = 0;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              req.destroy(new OpenAiChatError('provider_unavailable', 'the answer is larger than the allowed size'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const retryAfter = res.headers['retry-after'];
            finish(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), retryAfter: Array.isArray(retryAfter) ? retryAfter[0] : retryAfter }));
          });
          res.on('error', (e) => finish(() => reject(e)));
        },
      );
      const timer = setTimeout(() => {
        finish(() => reject(new OpenAiChatError('timeout', `no complete answer within ${Math.max(1, Math.round(timeoutMs / 1000))} s`)));
        req.destroy();
      }, timeoutMs);
      req.on('error', (e) => finish(() => reject(e instanceof OpenAiChatError ? e : new OpenAiChatError('provider_unavailable', `the request failed: ${this.#clean(e.message).slice(0, 120)}`))));
      signal?.addEventListener('abort', abort, { once: true });
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  /** Maps a status that is no success to an error. A 401 is `provider_auth` here; `chat` refines it. */
  #failure(res: RawResponse): OpenAiChatError {
    const message = this.#clean(errorMessageOf(res.body));
    const text = message === '' ? `status ${res.status}` : message;
    switch (true) {
      case res.status === 401:
        return new OpenAiChatError('provider_auth', text, 401);
      case res.status === 404:
        return new OpenAiChatError('model_unavailable', text, 404);
      case res.status === 413:
        return new OpenAiChatError('request_too_large', text, 413);
      case res.status === 429:
        return new OpenAiChatError(isBudgetText(message) ? 'provider_budget' : 'rate_limited', text, 429);
      case res.status >= 500:
        return new OpenAiChatError('provider_unavailable', text, res.status);
      case res.status >= 300 && res.status < 400:
        return new OpenAiChatError('provider_unavailable', `the server answered ${res.status}, a redirect; redirects are not followed`, res.status);
      default:
        return new OpenAiChatError('bad_request', text, res.status);
    }
  }

  /** One call with at most two retries (rate limit and 5xx), inside one deadline. */
  async #call(method: 'GET' | 'POST', suffix: string, body: unknown, timeoutMs: number): Promise<{ res: RawResponse; attempts: number }> {
    const deadline = Date.now() + timeoutMs;
    for (let attempt = 1; ; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new OpenAiChatError('timeout', `no complete answer within ${Math.round(timeoutMs / 1000)} s`);
      const res = await this.#send(method, this.#path(suffix), body, remaining);
      if (res.status >= 200 && res.status < 300) return { res, attempts: attempt };
      const error = this.#failure(res);
      const retryable = error.code === 'rate_limited' || (error.status !== null && error.status >= 500);
      if (!retryable || attempt > MAX_RETRIES) throw error;
      const wait = retryAfterMs(res.retryAfter) ?? DEFAULT_BACKOFF_MS[attempt - 1] ?? 3_000;
      if (wait >= deadline - Date.now()) throw error;
      await this.#sleep(wait);
    }
  }

  /** `GET /models`: the ids the token may use. */
  async models(timeoutMs = 15_000): Promise<string[]> {
    return (await this.modelEntries(timeoutMs)).map((entry) => entry.id);
  }

  /** `GET /models` with the `root` of each entry (two ids of one model share it); null when the provider names none. */
  async modelEntries(timeoutMs = 15_000): Promise<{ id: string; root: string | null }[]> {
    const { res } = await this.#call('GET', '/models', undefined, timeoutMs);
    let parsed: { data?: unknown };
    try {
      parsed = JSON.parse(res.body) as { data?: unknown };
    } catch {
      throw new OpenAiChatError('not_json', 'the model list is not JSON');
    }
    if (parsed === null || typeof parsed !== 'object') throw new OpenAiChatError('not_json', 'the model list is not a JSON object');
    if (!Array.isArray(parsed.data)) throw new OpenAiChatError('not_json', 'the model list has no "data" array');
    return parsed.data.flatMap((m: unknown) => {
      if (m === null || typeof m !== 'object' || typeof (m as { id?: unknown }).id !== 'string') return [];
      const root = (m as { root?: unknown }).root;
      return [{ id: (m as { id: string }).id, root: typeof root === 'string' && root !== '' ? root : null }];
    });
  }

  /**
   * A 401 is a bad token or an unknown model name (Hetzner answers both so). When the model list can be read with the
   * same token the token is fine and the model is gone: `model_unavailable`. Else `provider_auth`.
   */
  async refineUnauthorised(error: OpenAiChatError): Promise<OpenAiChatError> {
    if (error.code !== 'provider_auth' || error.status !== 401) return error;
    try {
      await this.models();
      return new OpenAiChatError('model_unavailable', 'the token is valid but the model is not served (an unknown model name answers 401)', 401);
    } catch {
      return error;
    }
  }

  /** `POST /chat/completions` without streaming. */
  async chat(body: Record<string, unknown>, timeoutMs = DEFAULT_DEADLINE_MS): Promise<ChatResult> {
    let call: { res: RawResponse; attempts: number };
    try {
      call = await this.#call('POST', '/chat/completions', { ...body, stream: false }, timeoutMs);
    } catch (error) {
      throw error instanceof OpenAiChatError ? await this.refineUnauthorised(error) : error;
    }
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(call.res.body) as Record<string, any>;
    } catch {
      throw new OpenAiChatError('not_json', 'the answer of the server is not JSON');
    }
    if (parsed === null || typeof parsed !== 'object') throw new OpenAiChatError('not_json', 'the answer of the server is not a JSON object');
    const choice = Array.isArray(parsed['choices']) ? (parsed['choices'][0] as Record<string, any> | undefined) : undefined;
    const raw = choice?.['message']?.['content'];
    const content = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
    const finishReason = typeof choice?.['finish_reason'] === 'string' ? (choice['finish_reason'] as string) : null;
    const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const usage = parsed['usage'] as Record<string, any> | undefined;
    const result: ChatResult = {
      content,
      finishReason,
      usage: {
        promptTokens: num(usage?.['prompt_tokens']),
        cachedTokens: num(usage?.['prompt_tokens_details']?.['cached_tokens']),
        completionTokens: num(usage?.['completion_tokens']),
        reasoningTokens: num(usage?.['completion_tokens_details']?.['reasoning_tokens']),
      },
      attempts: call.attempts,
    };
    if (finishReason === 'length') throw withUsage(new OpenAiChatError('answer_cut', 'the answer was cut off at the token limit (reasoning counts against it)'), result.usage);
    if (content.trim() === '') throw withUsage(new OpenAiChatError('not_json', 'the answer is empty'), result.usage);
    return result;
  }
}
