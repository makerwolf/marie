/**
 * Looks for the newest release of MARIE on GitHub (ADR-0064, point 2). One request, no data of the installation (a fixed `User-Agent`, no version, no
 * token), through the gate of external calls with a deadline, a bounded answer. The result lives in memory only. It runs at the start (in the background), then
 * once in 24 hours, and on demand at most once a minute; nothing runs while the setting is off.
 */
import { ExternalCallError, externalCalls, type ExternalCallGate } from '../external-calls.js';
import { isReleaseTag } from './versions.js';

export const DEFAULT_RELEASES_URL = 'https://api.github.com/repos/makerwolf/marie/releases?per_page=30';
export const RELEASE_URL_PREFIX = 'https://github.com/makerwolf/marie/';
export const MAX_RESPONSE_BYTES = 1_000_000;
export const MAX_NOTES_CHARS = 20_000;
export const CHECK_DEADLINE_MS = 15_000;
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MIN_ON_DEMAND_GAP_MS = 60_000;

export interface ReleaseInfo {
  readonly tag: string;
  readonly name: string;
  /** Plain text, shown as text only (never as HTML). */
  readonly notes: string;
  readonly url: string | null;
}

export type CheckErrorCode = 'busy' | 'deadline' | 'network' | 'http_error' | 'too_large' | 'invalid_response' | 'no_release' | 'invalid_tag';

export interface CheckState {
  readonly checkedAt: string | null;
  readonly error: CheckErrorCode | null;
  /** The newest release of the last successful look; kept when a later look fails. */
  readonly release: ReleaseInfo | null;
}

export type CheckOutcome = 'checked' | 'too_soon' | 'disabled';

export interface ReleaseCheckerOptions {
  readonly url?: string;
  readonly fetch?: typeof fetch;
  readonly gate?: ExternalCallGate;
  readonly clock?: () => Date;
  /** The setting of the installation; read before every look. */
  readonly enabled: () => Promise<boolean>;
  readonly log?: (line: string) => void;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** HTTPS only, except for a loopback address (tests). Throws on anything else. */
export function validateReleasesUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new Error('The releases address must use https.');
  return url;
}

class CheckFailure extends Error {
  readonly code: CheckErrorCode;
  constructor(code: CheckErrorCode) {
    super(code);
    this.code = code;
  }
}

async function readBounded(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new CheckFailure('too_large');
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new CheckFailure('too_large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The first release that is no draft (pre-releases count, as in `update.sh`), checked and cut. Throws a `CheckFailure` code. */
export function parseReleases(text: string): ReleaseInfo {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CheckFailure('invalid_response');
  }
  if (!Array.isArray(data)) throw new CheckFailure('invalid_response');
  for (const item of data as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    if (r['draft'] !== false) continue;
    const tag = r['tag_name'];
    if (!isReleaseTag(tag)) throw new CheckFailure('invalid_tag');
    const name = typeof r['name'] === 'string' && r['name'].trim() !== '' ? r['name'].trim().slice(0, 200) : tag;
    const body = typeof r['body'] === 'string' ? r['body'].slice(0, MAX_NOTES_CHARS) : '';
    const htmlUrl = r['html_url'];
    const url = typeof htmlUrl === 'string' && htmlUrl.length <= 500 && htmlUrl.startsWith(RELEASE_URL_PREFIX) ? htmlUrl : null;
    return { tag, name, notes: body, url };
  }
  throw new CheckFailure('no_release');
}

export class ReleaseChecker {
  readonly #o: ReleaseCheckerOptions;
  readonly #url: URL;
  readonly #fetch: typeof fetch;
  readonly #gate: ExternalCallGate;
  readonly #clock: () => Date;
  #state: CheckState = { checkedAt: null, error: null, release: null };
  #lastRunAt: number | undefined;
  #running: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: ReleaseCheckerOptions) {
    this.#o = options;
    this.#url = validateReleasesUrl(options.url ?? DEFAULT_RELEASES_URL);
    this.#fetch = options.fetch ?? fetch;
    this.#gate = options.gate ?? externalCalls;
    this.#clock = options.clock ?? (() => new Date());
  }

  get state(): CheckState {
    return this.#state;
  }

  /** A look now, in the background (failures are logged only), and then every 24 hours. */
  start(): void {
    void this.#run().catch((error: unknown) => this.#o.log?.(`[update] release check failed: ${String(error)}`));
    this.#timer = setInterval(() => void this.#run().catch((error: unknown) => this.#o.log?.(`[update] release check failed: ${String(error)}`)), CHECK_INTERVAL_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** On demand: at most once a minute (`too_soon`, nothing runs), never while the setting is off (`disabled`). Waits for the look. */
  async checkNow(): Promise<CheckOutcome> {
    if (!(await this.#o.enabled())) return 'disabled';
    if (this.#running !== undefined) {
      await this.#running;
      return 'checked';
    }
    if (this.#lastRunAt !== undefined && this.#clock().getTime() - this.#lastRunAt < MIN_ON_DEMAND_GAP_MS) return 'too_soon';
    await this.#run();
    return 'checked';
  }

  async #run(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    this.#running = this.#look().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #look(): Promise<void> {
    if (!(await this.#o.enabled())) return;
    this.#lastRunAt = this.#clock().getTime();
    const checkedAt = this.#clock().toISOString();
    try {
      const release = await this.#gate.run(CHECK_DEADLINE_MS, async (signal) => {
        const response = await this.#fetch(this.#url, {
          method: 'GET',
          headers: { 'User-Agent': 'marie', Accept: 'application/vnd.github+json' },
          redirect: 'error',
          signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new CheckFailure('http_error');
        }
        return parseReleases(await readBounded(response, MAX_RESPONSE_BYTES));
      });
      this.#state = { checkedAt, error: null, release };
    } catch (error) {
      const code: CheckErrorCode =
        error instanceof CheckFailure ? error.code : error instanceof ExternalCallError ? error.code : 'network';
      this.#state = { checkedAt, error: code, release: this.#state.release };
      this.#o.log?.(`[update] release check failed: ${code}`);
    }
  }
}
