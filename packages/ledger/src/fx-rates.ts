/**
 * Exchange rates (ADR-0026, section 5). A rate is a decimal string: units of a currency for 1 unit of the base currency
 * of the organization (the way the European Central Bank quotes: "1.0850" is 1.0850 US dollars for 1 Euro). Rates are kept
 * per day and source: `ecb` rows are fetched from the public reference rates, `manual` rows are entered by a person.
 *
 * The lookup for a day takes the last rate on or before that day, at most `MAX_RATE_AGE_DAYS` back; on the same day a
 * manual rate beats a fetched one. When nothing is stored and a source is configured, the lookup asks the source for the
 * window, stores what it returns (source `ecb`) and looks again. A booking copies the rate it used; a later rate never
 * changes a booking.
 *
 * Scopes: `ledger:read` and `ledger:write`.
 */
import { defineCommand, storeKey, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { LedgerError } from './repository.js';
import { organizationOf } from './tax-profile.js';

export const FX_RATE_SOURCES = ['ecb', 'manual'] as const;
export type FxRateSourceName = (typeof FX_RATE_SOURCES)[number];

/** How many days before the day in question a rate may lie. A weekend or a bank holiday needs three or four. */
export const MAX_RATE_AGE_DAYS = 7;

export interface FxRateRecord {
  readonly currency: string;
  /** The day the rate is of. */
  readonly date: string;
  readonly source: FxRateSourceName;
  /** Decimal string with up to 8 decimals: units of the currency for 1 unit of the base currency. */
  readonly rate: string;
}

export interface FxRateFilter {
  readonly currency?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit: number;
}

/** Transaction-scoped repository of the rates of the organization of the unit of work. */
export interface FxRateRepository {
  /** Stores the rate for (currency, date, source); an existing row of that key gets the new number. */
  upsert(record: FxRateRecord): Promise<FxRateRecord>;
  /** Newest day first; on one day manual before ecb. */
  list(filter: FxRateFilter): Promise<readonly FxRateRecord[]>;
  /** The newest rate with a date from `notBefore` to `onOrBefore`; on that day a manual rate before a fetched one. */
  latest(currency: string, notBefore: string, onOrBefore: string): Promise<FxRateRecord | undefined>;
}

export const FX_RATE_STORE = storeKey<FxRateRepository>('fxRate');

/**
 * Where fetched rates come from. Not transactional and not database-backed: an adapter the composition root chooses.
 * Returns what it has for the days from `from` to `to` (both included); days without a rate are simply absent.
 * An implementation that cannot reach its source returns an empty list.
 */
export interface FxRateSource {
  /** The base currency its rates are quoted against (the ECB: EUR). The source is asked only for an organization with this base currency; absent: always. */
  readonly baseCurrency?: string | undefined;
  ratesFor(currency: string, from: string, to: string): Promise<ReadonlyArray<{ readonly date: string; readonly rate: string }>>;
}

export const FX_RATE_SOURCE = storeKey<FxRateSource>('fxRateSource');

const DAY = 86_400_000;

export function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);
}

/** A rate string as the database keeps it: a positive decimal with exactly 8 decimals; undefined if it is none. */
export function normalizeRate(rate: string): string | undefined {
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(rate) || /^0+(\.0+)?$/.test(rate)) return undefined;
  const [whole = '', fraction = ''] = rate.split('.');
  return `${whole}.${fraction.padEnd(8, '0')}`;
}

function sourceOf(context: HandlerContext): FxRateSource | undefined {
  try {
    return context.tx.get(FX_RATE_SOURCE);
  } catch {
    return undefined; // no source configured in this unit of work
  }
}

export interface FoundRate {
  readonly rate: string;
  readonly date: string;
  readonly source: FxRateSourceName;
}

interface RateLookup {
  /** The rate the lookup ends with, or undefined. */
  readonly found: FxRateRecord | undefined;
  /** Fetched rows that are not stored yet; only the booking path stores them. */
  readonly fetched: readonly FxRateRecord[];
}

/**
 * The rule in one place: the last rate on or before the day, at most `MAX_RATE_AGE_DAYS` back, manual before ecb on one day.
 * A stored rate of an earlier day is not enough to skip the source: the day itself may have a rate that was never fetched (an
 * older rate got stored for another booking). The source is asked unless the day itself is stored. Stores nothing.
 */
async function lookupFxRate(context: HandlerContext, currency: string, day: string): Promise<RateLookup> {
  const store = context.tx.get(FX_RATE_STORE);
  const notBefore = daysBefore(day, MAX_RATE_AGE_DAYS);
  const stored = await store.latest(currency, notBefore, day);
  const fetched: FxRateRecord[] = [];
  if (stored === undefined || stored.date < day) {
    const source = sourceOf(context);
    if (source !== undefined && (source.baseCurrency === undefined || source.baseCurrency === (await organizationOf(context)).baseCurrency)) {
      for (const entry of await source.ratesFor(currency, notBefore, day)) {
        const rate = normalizeRate(entry.rate);
        if (rate !== undefined && entry.date >= notBefore && entry.date <= day) fetched.push({ currency, date: entry.date, source: 'ecb', rate });
      }
    }
  }
  // What the store would hold after storing the fetched rows: the newest day; on that day a manual rate beats a fetched one.
  let found = stored;
  for (const candidate of fetched) {
    if (found === undefined || candidate.date > found.date || (candidate.date === found.date && found.source !== 'manual')) found = candidate;
  }
  return { found, fetched };
}

/**
 * The rate for a currency on a day: the stored one, else one fetched from the configured source (which is then stored). Throws
 * `fx_rate_missing` naming currency and day when there is none within the last `MAX_RATE_AGE_DAYS` days.
 */
export async function findFxRate(context: HandlerContext, currency: string, day: string): Promise<FoundRate> {
  const { found, fetched } = await lookupFxRate(context, currency, day);
  const store = context.tx.get(FX_RATE_STORE);
  for (const record of fetched) await store.upsert(record);
  if (found === undefined) {
    throw new LedgerError(
      'fx_rate_missing',
      `There is no ${currency} rate for ${day} or the ${MAX_RATE_AGE_DAYS} days before it. Enter one with fx_rate.set, or give the rate with the booking.`,
    );
  }
  return { rate: found.rate, date: found.date, source: found.source };
}

const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, upper case');

const fxRateOutput = z.object({
  currency: currencyCode,
  date: z.iso.date(),
  source: z.enum(FX_RATE_SOURCES),
  rate: z.string(),
});

export function registerFxRateCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'fx_rate.set',
      description:
        'Enter an exchange rate for one day by hand (source manual): units of the currency for 1 unit of the base currency, as a decimal string with up to 8 decimals ("1.0850" is 1.0850 US dollars for 1 Euro). ' +
        'A manual rate of a day beats a fetched one of the same day; setting it again for the same day and currency replaces it. A booking copies the rate it used, so a changed rate never changes an existing booking.',
      input: z.object({ currency: currencyCode, date: z.iso.date(), rate: z.string().max(30) }),
      output: z.object({ rate: fxRateOutput }),
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'fx_rate.set',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        if (input.currency === organization.baseCurrency) {
          throw new LedgerError('fx_rate_invalid', `${input.currency} is the currency of the organization; a rate is for another currency.`);
        }
        const rate = normalizeRate(input.rate);
        if (rate === undefined) {
          throw new LedgerError('fx_rate_invalid', `"${input.rate}" is not a rate: give a number greater than zero with at most 8 decimals, such as 1.0850.`);
        }
        const stored = await context.tx.get(FX_RATE_STORE).upsert({ currency: input.currency, date: input.date, source: 'manual', rate });
        return { rate: stored };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'fx_rate.find',
      description:
        'Look up the rate a booking would use for a currency on a day, without storing anything: the last rate on or before the day, at most 7 days back, a manual one before a fetched one; ' +
        'when the day itself is not stored the configured source is asked. Returns null when there is none.',
      input: z.object({ currency: currencyCode, date: z.iso.date() }),
      output: z.object({ rate: fxRateOutput.nullable() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        if (input.currency === organization.baseCurrency) {
          throw new LedgerError('fx_rate_invalid', `${input.currency} is the currency of the organization; a rate is for another currency.`);
        }
        const { found } = await lookupFxRate(context, input.currency, input.date);
        return { rate: found ?? null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'fx_rate.list',
      description: 'List the stored exchange rates (fetched and manual), newest day first. Filter by currency and by the days from and to.',
      input: z.object({ currency: currencyCode.optional(), from: z.iso.date().optional(), to: z.iso.date().optional(), limit: z.int().min(1).max(500).default(100) }),
      output: z.object({ rates: z.array(fxRateOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => ({ rates: [...(await context.tx.get(FX_RATE_STORE).list(input))] }),
    }),
  );
}

/** Repository over an array, for fast tests. */
export class InMemoryFxRateRepository implements FxRateRepository {
  readonly #rates: FxRateRecord[] = [];

  async upsert(record: FxRateRecord): Promise<FxRateRecord> {
    const index = this.#rates.findIndex((entry) => entry.currency === record.currency && entry.date === record.date && entry.source === record.source);
    if (index >= 0) this.#rates[index] = record;
    else this.#rates.push(record);
    return record;
  }

  async list(filter: FxRateFilter): Promise<readonly FxRateRecord[]> {
    return this.#rates
      .filter((entry) => (filter.currency === undefined || entry.currency === filter.currency) && (filter.from === undefined || entry.date >= filter.from) && (filter.to === undefined || entry.date <= filter.to))
      .sort((a, b) => (a.date === b.date ? (a.source === 'manual' ? -1 : b.source === 'manual' ? 1 : 0) : a.date < b.date ? 1 : -1))
      .slice(0, filter.limit);
  }

  async latest(currency: string, notBefore: string, onOrBefore: string): Promise<FxRateRecord | undefined> {
    return (await this.list({ currency, from: notBefore, to: onOrBefore, limit: 1 }))[0];
  }
}
