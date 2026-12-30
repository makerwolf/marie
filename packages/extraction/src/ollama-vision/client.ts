/**
 * Minimal Ollama client with the locality guarantees of this extractor. It
 * talks to an Ollama on this machine, or, when asked for `network: 'private'`,
 * to one in the operator's own network:
 *
 *  - the base URL must be http (no credentials, no other scheme); there is no
 *    override;
 *  - `network: 'loopback'` (the default): only http://127.0.0.1, http://[::1]
 *    or http://localhost;
 *  - `network: 'private'`: also an IP literal in 10.0.0.0/8, 172.16.0.0/12,
 *    192.168.0.0/16, fc00::/7 or the shared range 100.64.0.0/10 (overlay
 *    networks such as Tailscale), or a host name that resolves to such an
 *    address (or to loopback). Link-local, IPv4-mapped and public addresses
 *    are refused;
 *  - node:http is used on purpose: no redirects are followed and proxy
 *    environment variables (HTTP_PROXY, NODE_USE_ENV_PROXY) are not consulted;
 *  - for a host name the connection's own DNS lookup is filtered, so a changed
 *    hosts file or a DNS answer cannot point it at an address outside the
 *    allowed ones;
 *  - model names containing "cloud" are refused, and so are models that
 *    Ollama's own metadata marks as remote (`remote_host` / `remote_model`) or
 *    that are not installed; no endpoint that downloads a model (/api/pull,
 *    /api/create, /api/copy) is ever called.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';

export class OllamaRefusal extends Error {
  override readonly name = 'OllamaRefusal';
}

export class OllamaError extends Error {
  override readonly name: string = 'OllamaError';
}

export class OllamaTimeout extends OllamaError {
  override readonly name = 'OllamaTimeout';
}

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

/** Where the Ollama may be: this machine only, or also a machine in a private network. */
export type OllamaNetwork = 'loopback' | 'private';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * True for an IP address in loopback (127.0.0.0/8, ::1) or in a private range
 * (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7) or in the shared range
 * 100.64.0.0/10. Everything else is false: 0.0.0.0, link-local, IPv4-mapped
 * IPv6 and public addresses. Accepts an IPv6 literal with or without brackets.
 */
export function isPrivateAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  if (isIPv4(bare)) {
    const [a, b] = bare.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIPv6(bare)) {
    if (bare === '::1') return true;
    const first = bare.slice(0, bare.indexOf(':'));
    if (first === '') return false; // "::" forms, including ::ffff:a.b.c.d (IPv4-mapped)
    return (parseInt(first, 16) & 0xfe00) === 0xfc00;
  }
  return false;
}

const reachText = (network: OllamaNetwork): string => (network === 'private' ? 'a loopback or private-network address' : 'a loopback address');

const allowedHostsText = (network: OllamaNetwork): string =>
  network === 'private'
    ? 'allowed: 127.0.0.1, [::1], localhost, an address in 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7 or the shared range 100.64.0.0/10 of an overlay network such as Tailscale, or a host name that resolves to one of those'
    : 'allowed: 127.0.0.1, [::1], localhost';

/** Checks the base URL for the given network mode. */
export function assertAllowedUrl(input: string, network: OllamaNetwork = 'loopback'): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new OllamaRefusal(`Ollama URL is not a valid URL: ${input}`);
  }
  if (url.protocol !== 'http:') throw new OllamaRefusal(`Ollama URL must use http://, got ${url.protocol}`);
  if (url.username !== '' || url.password !== '') throw new OllamaRefusal('Ollama URL must not contain credentials');
  const host = url.hostname;
  const literal = isIPv4(host) || (host.startsWith('[') && isIPv6(host.slice(1, -1)));
  // 127.0.0.1 and [::1] only; other loopback literals (127.0.0.2) stay refused.
  const ok = LOOPBACK_HOSTS.has(host) || (network === 'private' && (literal ? isPrivateAddress(host) && !host.startsWith('127.') : true));
  if (!ok) throw new OllamaRefusal(`Ollama host "${host}" is not ${reachText(network)} (${allowedHostsText(network)}). Documents are never sent anywhere else.`);
  return url;
}

export function assertNotCloudModelName(model: string): void {
  if (/cloud/i.test(model)) throw new OllamaRefusal(`Model "${model}" looks like an Ollama cloud model; only models served by your own Ollama are allowed.`);
  if (model.trim() === '') throw new OllamaRefusal('No model given.');
}

const isLoopbackAddress = (address: string): boolean => /^127\./.test(address) || address === '::1';

type ResolveAll = (hostname: string, options: { all: true; family?: number }, callback: (error: Error | null, addresses: { address: string; family: number }[]) => void) => void;

/**
 * DNS lookup for the connection that only ever returns allowed addresses:
 * loopback only, or loopback and private ones. Answers outside are dropped;
 * when none is left the connection is refused. `resolve` is injectable for tests.
 */
export function filteredLookup(network: OllamaNetwork, resolve: ResolveAll = dnsLookup as ResolveAll) {
  const allowed = network === 'private' ? isPrivateAddress : isLoopbackAddress;
  return (hostname: string, options: { all?: boolean; family?: number }, callback: (...args: any[]) => void): void => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) return callback(error);
      const safe = addresses.filter((a) => allowed(a.address));
      if (safe.length === 0) return callback(new OllamaRefusal(`"${hostname}" does not resolve to ${reachText(network)}`));
      if (options.all === true) return callback(null, safe);
      const first = safe[0];
      return callback(null, first?.address, first?.family);
    });
  };
}

interface RawResponse {
  readonly status: number;
  readonly body: string;
}

export interface TagEntry {
  readonly name?: string;
  readonly model?: string;
  readonly digest?: string;
  readonly remote_host?: string;
  readonly remote_model?: string;
}

export interface ShowResponse {
  readonly capabilities?: readonly string[];
  readonly thinking?: { readonly values?: readonly (string | boolean)[] };
  readonly remote_host?: string;
  readonly remote_model?: string;
}

export interface ChatResult {
  readonly content: string;
  readonly doneReason: string | null;
  readonly promptEvalCount: number | null;
  readonly evalCount: number | null;
  readonly totalDurationNs: number | null;
}

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export class OllamaClient {
  readonly url: URL;

  readonly network: OllamaNetwork;
  private readonly lookup: ReturnType<typeof filteredLookup>;
  private readonly signal: AbortSignal | undefined;

  /** `signal` aborted: the request under way is closed and fails with a timeout, and no further one is made. */
  constructor(baseUrl: string, network: OllamaNetwork = 'loopback', signal?: AbortSignal) {
    this.signal = signal;
    this.url = assertAllowedUrl(baseUrl, network);
    this.network = network;
    this.lookup = filteredLookup(network);
  }

  private send(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number, onLine?: (line: string) => void): Promise<RawResponse> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const signal = this.signal;
      const abortedError = (): OllamaTimeout => new OllamaTimeout('the call was given up');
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
      const req = request(
        {
          host: this.url.hostname.replace(/^\[|\]$/g, ''),
          port: this.url.port === '' ? 80 : Number(this.url.port),
          path,
          method,
          agent: false,
          lookup: this.lookup as never,
          headers: { Accept: 'application/json', ...(payload === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }) },
        },
        (res) => {
          let size = 0;
          let buffered = '';
          const chunks: string[] = [];
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              req.destroy(new OllamaError('response too large'));
              return;
            }
            if (onLine !== undefined && (res.statusCode ?? 0) === 200) {
              buffered += chunk;
              let newline: number;
              while ((newline = buffered.indexOf('\n')) >= 0) {
                const line = buffered.slice(0, newline).trim();
                buffered = buffered.slice(newline + 1);
                if (line !== '') onLine(line);
              }
            } else chunks.push(chunk);
          });
          res.on('end', () => {
            if (onLine !== undefined && buffered.trim() !== '' && (res.statusCode ?? 0) === 200) onLine(buffered.trim());
            finish(() => resolve({ status: res.statusCode ?? 0, body: chunks.join('') }));
          });
          res.on('error', (e) => finish(() => reject(e)));
        },
      );
      const timer = setTimeout(() => {
        const error = new OllamaTimeout(`no complete answer within ${Math.round(timeoutMs / 1000)} s`);
        finish(() => reject(error));
        req.destroy();
      }, timeoutMs);
      req.on('error', (e) => finish(() => reject(e instanceof OllamaError || e instanceof OllamaRefusal ? e : new OllamaError(`Ollama request failed: ${e.message}`))));
      signal?.addEventListener('abort', abort, { once: true });
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  private async json<T>(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
    const res = await this.send(method, path, body, timeoutMs);
    if (res.status !== 200) throw new OllamaError(`Ollama ${path} answered ${res.status}: ${errorText(res.body)}`);
    try {
      return JSON.parse(res.body) as T;
    } catch {
      throw new OllamaError(`Ollama ${path} did not answer with JSON`);
    }
  }

  async version(timeoutMs = 10_000): Promise<string> {
    const r = await this.json<{ version?: string }>('GET', '/api/version', undefined, timeoutMs);
    return r.version ?? 'unknown';
  }

  async tags(timeoutMs = 10_000): Promise<TagEntry[]> {
    const r = await this.json<{ models?: TagEntry[] }>('GET', '/api/tags', undefined, timeoutMs);
    return r.models ?? [];
  }

  async show(model: string, timeoutMs = 15_000): Promise<ShowResponse | null> {
    const res = await this.send('POST', '/api/show', { model }, timeoutMs);
    if (res.status === 404) return null;
    if (res.status !== 200) throw new OllamaError(`Ollama /api/show answered ${res.status}: ${errorText(res.body)}`);
    try {
      return JSON.parse(res.body) as ShowResponse;
    } catch {
      throw new OllamaError('Ollama /api/show did not answer with JSON');
    }
  }

  /** One streamed chat call; the deadline covers the whole call. */
  async chat(body: Record<string, unknown>, timeoutMs: number): Promise<ChatResult> {
    let content = '';
    let last: Record<string, unknown> = {};
    let failure: string | null = null;
    const res = await this.send('POST', '/api/chat', { ...body, stream: true }, timeoutMs, (line) => {
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(line) as Record<string, unknown>;
      } catch {
        failure = 'unreadable stream chunk';
        return;
      }
      if (typeof chunk['error'] === 'string') failure = chunk['error'];
      const message = chunk['message'] as { content?: unknown } | undefined;
      if (typeof message?.content === 'string') content += message.content;
      if (chunk['done'] === true) last = chunk;
    });
    if (res.status !== 200) throw new OllamaError(`Ollama /api/chat answered ${res.status}: ${errorText(res.body)}`);
    if (failure !== null) throw new OllamaError(`Ollama error: ${failure}`);
    if (last['done'] !== true) throw new OllamaError('stream ended without a final chunk');
    const num = (k: string): number | null => (typeof last[k] === 'number' ? (last[k] as number) : null);
    return {
      content,
      doneReason: typeof last['done_reason'] === 'string' ? last['done_reason'] : null,
      promptEvalCount: num('prompt_eval_count'),
      evalCount: num('eval_count'),
      totalDurationNs: num('total_duration'),
    };
  }
}

function errorText(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === 'string') return parsed.error.slice(0, 300);
  } catch {
    // not JSON
  }
  return body.slice(0, 200);
}

export interface VerifiedModel {
  readonly tag: string;
  readonly digest: string | null;
  readonly ollamaVersion: string;
  /** Send `think: false`: the model has a thinking mode that can be switched off. */
  readonly sendThinkFalse: boolean;
  readonly capabilities: readonly string[];
}

export const hasRemoteMarker = (x: { remote_host?: unknown; remote_model?: unknown }): boolean =>
  (typeof x.remote_host === 'string' && x.remote_host !== '') || (typeof x.remote_model === 'string' && x.remote_model !== '');

/** `qwen3-vl` means `qwen3-vl:latest`. */
export function withDefaultTag(model: string): string {
  const lastSegment = model.slice(model.lastIndexOf('/') + 1);
  return lastSegment.includes(':') ? model : `${model}:latest`;
}

/**
 * Before the first request: the model must be installed here and must not be a
 * remote (cloud) model. Never pulls anything.
 */
export async function verifyLocalModel(client: OllamaClient, model: string, needs: { readonly vision: boolean } = { vision: true }): Promise<VerifiedModel> {
  assertNotCloudModelName(model);
  const tag = withDefaultTag(model);
  const ollamaVersion = await client.version();
  const entry = (await client.tags()).find((m) => m.name === tag || m.model === tag);
  if (entry === undefined) throw new OllamaRefusal(`Model "${tag}" is not installed locally. This extractor never pulls models; run "ollama pull ${tag}" yourself.`);
  if (hasRemoteMarker(entry) || /cloud/i.test(entry.name ?? '') || /cloud/i.test(entry.model ?? '')) {
    throw new OllamaRefusal(`Model "${tag}" is a remote (cloud) model according to Ollama (remote_host / remote_model); refused.`);
  }
  const shown = await client.show(tag);
  if (shown === null) throw new OllamaRefusal(`Ollama does not know model "${tag}" locally.`);
  if (hasRemoteMarker(shown)) throw new OllamaRefusal(`Model "${tag}" is a remote (cloud) model according to /api/show; refused.`);
  const capabilities = shown.capabilities ?? [];
  if (needs.vision && !capabilities.includes('vision')) throw new OllamaRefusal(`Model "${tag}" has no vision capability (capabilities: ${capabilities.join(', ') || 'none listed'}).`);
  const values = shown.thinking?.values;
  const sendThinkFalse = capabilities.includes('thinking') && (values === undefined || values.includes(false) || values.includes('false'));
  return { tag, digest: entry.digest ?? null, ollamaVersion, sendThinkFalse, capabilities };
}
