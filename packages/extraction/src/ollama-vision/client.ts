/**
 * Minimal Ollama client with the locality guarantees of this extractor. It can
 * only talk to a loopback Ollama:
 *
 *  - the base URL must be http://127.0.0.1, http://[::1] or http://localhost
 *    (no credentials, no other scheme); there is no override;
 *  - node:http is used on purpose: no redirects are followed and proxy
 *    environment variables (HTTP_PROXY, NODE_USE_ENV_PROXY) are not consulted;
 *  - for the name `localhost` the connection's DNS lookup is filtered, so a
 *    changed hosts file cannot point it at a non-loopback address;
 *  - model names containing "cloud" are refused, and so are models that
 *    Ollama's own metadata marks as remote (`remote_host` / `remote_model`) or
 *    that are not installed; no endpoint that downloads a model (/api/pull,
 *    /api/create, /api/copy) is ever called.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:http';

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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function assertLoopbackUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new OllamaRefusal(`Ollama URL is not a valid URL: ${input}`);
  }
  if (url.protocol !== 'http:') throw new OllamaRefusal(`Ollama URL must use http:// on a loopback address, got ${url.protocol}`);
  if (url.username !== '' || url.password !== '') throw new OllamaRefusal('Ollama URL must not contain credentials');
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new OllamaRefusal(`Ollama host "${url.hostname}" is not a loopback address (allowed: 127.0.0.1, [::1], localhost). Documents are never sent anywhere else.`);
  }
  return url;
}

export function assertNotCloudModelName(model: string): void {
  if (/cloud/i.test(model)) throw new OllamaRefusal(`Model "${model}" looks like an Ollama cloud model; only models running on this machine are allowed.`);
  if (model.trim() === '') throw new OllamaRefusal('No model given.');
}

const isLoopbackAddress = (address: string): boolean => /^127\./.test(address) || address === '::1';

/** DNS lookup that only ever returns loopback addresses. */
function loopbackLookup(hostname: string, options: { all?: boolean; family?: number }, callback: (...args: any[]) => void): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) return callback(error);
    const safe = addresses.filter((a) => isLoopbackAddress(a.address));
    if (safe.length === 0) return callback(new OllamaRefusal(`"${hostname}" does not resolve to a loopback address`));
    if (options.all === true) return callback(null, safe);
    const first = safe[0];
    return callback(null, first?.address, first?.family);
  });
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

  constructor(baseUrl: string) {
    this.url = assertLoopbackUrl(baseUrl);
  }

  private send(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number, onLine?: (line: string) => void): Promise<RawResponse> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const req = request(
        {
          host: this.url.hostname.replace(/^\[|\]$/g, ''),
          port: this.url.port === '' ? 80 : Number(this.url.port),
          path,
          method,
          agent: false,
          lookup: loopbackLookup as never,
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

  async version(): Promise<string> {
    const r = await this.json<{ version?: string }>('GET', '/api/version', undefined, 10_000);
    return r.version ?? 'unknown';
  }

  async tags(): Promise<TagEntry[]> {
    const r = await this.json<{ models?: TagEntry[] }>('GET', '/api/tags', undefined, 10_000);
    return r.models ?? [];
  }

  async show(model: string): Promise<ShowResponse | null> {
    const res = await this.send('POST', '/api/show', { model }, 15_000);
    if (res.status === 404) return null;
    if (res.status !== 200) throw new OllamaError(`Ollama /api/show answered ${res.status}: ${errorText(res.body)}`);
    return JSON.parse(res.body) as ShowResponse;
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

const hasRemoteMarker = (x: { remote_host?: unknown; remote_model?: unknown }): boolean =>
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
export async function verifyLocalModel(client: OllamaClient, model: string): Promise<VerifiedModel> {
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
  if (!capabilities.includes('vision')) throw new OllamaRefusal(`Model "${tag}" has no vision capability (capabilities: ${capabilities.join(', ') || 'none listed'}).`);
  const values = shown.thinking?.values;
  const sendThinkFalse = capabilities.includes('thinking') && (values === undefined || values.includes(false) || values.includes('false'));
  return { tag, digest: entry.digest ?? null, ollamaVersion, sendThinkFalse, capabilities };
}
