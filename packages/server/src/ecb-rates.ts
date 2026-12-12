/**
 * The reference rates of the European Central Bank as a source of exchange rates (ADR-0026, section 5): the public XML files
 * `eurofxref-hist-90d.xml` (the last 90 days) and `eurofxref-hist.xml` (since 1999). Nothing about the installation is sent: a plain GET with a
 * generic User-Agent. The files are cached in memory; a failed fetch answers with no rates and the booking stops with `fx_rate_missing`, so a
 * person can enter the rate by hand. Quoted against the Euro only.
 */
import type { FxRateSource } from '@marie/ledger';
import type { ExternalCallGate } from './external-calls.js';

export const ECB_LAST_90_DAYS_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
export const ECB_HISTORY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml';

/** day -> currency -> rate text as the file has it */
export type EcbRates = ReadonlyMap<string, ReadonlyMap<string, string>>;

const MAX_BYTES = 30 * 1024 * 1024;

/** Reads the cube structure of an ECB reference-rate file. Anything that is not such a file yields no rates. */
export function parseEcbRates(xml: string): EcbRates {
  const days = new Map<string, Map<string, string>>();
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return days;
  let current: Map<string, string> | undefined;
  for (const match of xml.matchAll(/<Cube\s+(?:time="(\d{4}-\d{2}-\d{2})"|currency="([A-Z]{3})"\s+rate="(\d+(?:\.\d+)?)")\s*\/?>/g)) {
    const [, time, currency, rate] = match;
    if (time !== undefined) {
      current = new Map();
      days.set(time, current);
    } else if (currency !== undefined && rate !== undefined && current !== undefined) {
      current.set(currency, rate);
    }
  }
  return days;
}

export interface EcbSourceOptions {
  /** Replaces `fetch` (tests). */
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  /** How long a downloaded file is kept, in milliseconds. Default 6 hours. */
  readonly cacheMs?: number;
  readonly log?: (line: string) => void;
  /** The gate of external calls: a booking waits for the download inside its transaction, so it must not use up the connections. */
  readonly gate?: ExternalCallGate;
}

const DAY = 86_400_000;

export class EcbFxRateSource implements FxRateSource {
  readonly baseCurrency = 'EUR';
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #cacheMs: number;
  readonly #log: (line: string) => void;
  readonly #gate: ExternalCallGate | undefined;
  /** One download per file at a time: callers that arrive meanwhile wait for the same one. */
  readonly #inFlight = new Map<string, Promise<EcbRates>>();
  readonly #cache = new Map<string, { readonly at: number; readonly rates: EcbRates }>();

  constructor(options: EcbSourceOptions = {}) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#cacheMs = options.cacheMs ?? 6 * 3_600_000;
    this.#log = options.log ?? (() => undefined);
    this.#gate = options.gate;
  }

  async ratesFor(currency: string, from: string, to: string): Promise<ReadonlyArray<{ readonly date: string; readonly rate: string }>> {
    // The short file holds about 90 days (60 working days); take the long one when the window starts earlier than 80 days ago.
    const horizon = new Date(this.#now().getTime() - 80 * DAY).toISOString().slice(0, 10);
    const rates = await this.#load(from >= horizon ? ECB_LAST_90_DAYS_URL : ECB_HISTORY_URL);
    const found: Array<{ date: string; rate: string }> = [];
    for (const [date, day] of rates) {
      const rate = day.get(currency);
      if (rate !== undefined && date >= from && date <= to) found.push({ date, rate });
    }
    return found;
  }

  async #load(url: string): Promise<EcbRates> {
    const cached = this.#cache.get(url);
    const now = this.#now().getTime();
    if (cached !== undefined && now - cached.at < this.#cacheMs) return cached.rates;
    const running = this.#inFlight.get(url);
    if (running !== undefined) return running;
    const download = this.#download(url, now, cached?.rates).finally(() => this.#inFlight.delete(url));
    this.#inFlight.set(url, download);
    return download;
  }

  async #download(url: string, now: number, stale: EcbRates | undefined): Promise<EcbRates> {
    try {
      // Status and body are read inside the gate, so the slot stays taken while the body is still coming in.
      const read = async (signal: AbortSignal): Promise<string> => {
        const response = await this.#fetch(url, { headers: { 'User-Agent': 'marie-fx-client', Accept: 'application/xml' }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      };
      const text = await (this.#gate === undefined ? read(new AbortController().signal) : this.#gate.run(12_000, read));
      if (text.length > MAX_BYTES) throw new Error('the file is larger than expected');
      const rates = parseEcbRates(text);
      if (rates.size === 0) throw new Error('no rates found in the file');
      this.#cache.set(url, { at: now, rates });
      return rates;
    } catch (error) {
      this.#log(`[fx] could not fetch ${url}: ${error instanceof Error ? error.message : String(error)}`);
      return stale ?? new Map();
    }
  }
}
