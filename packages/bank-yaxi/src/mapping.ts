/**
 * Pure mapping of YAXI's payloads (routex-models 0.3: `Transaction`, `Party`, `Account`, `Balances`) to MARIE's types.
 * Input is `unknown`: the payload is verified as to its origin, not as to its shape. Errors carry no values (no names, IBANs, amounts).
 */
import type { AccountAtBank, FetchedEntry, ParsedEntry, ParsedEntryDetail } from '@marie/bank';

export class MappingError extends Error {
  constructor(readonly code: 'bad_amount' | 'bad_booking_date' | 'bad_shape' | 'bad_currency') {
    super(`The provider's data could not be read (${code}).`);
    this.name = 'MappingError';
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const collapse = (value: unknown): string | null => {
  const raw = text(value);
  if (raw === null) return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned === '' ? null : cleaned;
};
const iban = (value: unknown): string | null => {
  const raw = text(value);
  return raw === null ? null : raw.replace(/\s+/g, '').toUpperCase();
};
/**
 * A date as `YYYY-MM-DD`. The token path gives strings; the refresh client's types say string too, but a decoded value could be a `Date`
 * (read as its UTC day) or a string with a time part (the date part counts).
 */
const isoDate = (value: unknown): string | null => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(value.trim());
  return match === null ? null : (match[1] as string);
};

/**
 * A decimal string such as "-19.99" as signed minor units, without floating point. Every currency is treated as having 2 decimals
 * (true for the Euro and the currencies of the accounts expected here; a currency with 0 or 3 decimals would be mapped wrongly).
 * More than 2 decimals is refused, except zeros after the second.
 */
export function parseMinorUnits(value: unknown): number {
  // Numbers stay refused on purpose: a float cannot be trusted with an amount.
  const match = typeof value === 'string' ? /^([+-]?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(value.trim()) : null;
  if (match === null) throw new MappingError('bad_amount');
  const [, sign, whole, fraction] = match as unknown as [string, string, string, string | undefined];
  const minor = Number(whole) * 100 + Number((fraction ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) throw new MappingError('bad_amount');
  return sign === '-' && minor !== 0 ? -minor : minor;
}

function party(value: unknown): { name: string | null; iban: string | null } {
  if (!isObject(value)) return { name: null, iban: null };
  return { name: collapse(value['name']), iban: iban(value['iban']) };
}

function remittance(value: unknown): string | null {
  if (typeof value === 'string') return collapse(value);
  return Array.isArray(value) ? collapse(value.filter((part): part is string => typeof part === 'string').join(' ')) : null;
}

function endToEnd(value: unknown): string | null {
  const id = collapse(value);
  return id === null || id === 'NOTPROVIDED' ? null : id;
}

/** The statuses that count as booked. Pending, invoiced, paid (card) and canceled entries are counted, not stored (ADR-0032 section 0). */
/**
 * The result token carries "Booked" (seen at the demo bank and a real bank, 2026-12-04); the types of routex-models name the value
 * "BOOKED", which is what the library makes of it. Both are accepted.
 */
const isBooked = (value: unknown): boolean => typeof value === 'string' && value.toUpperCase() === 'BOOKED';

function mapDetails(batch: unknown, counterparty: (source: Json) => { name: string | null; iban: string | null }): ParsedEntryDetail[] {
  if (!isObject(batch) || !Array.isArray(batch['transactions']) || batch['transactions'].length < 2) return [];
  return batch['transactions'].filter(isObject).map((detail) => {
    const other = counterparty(detail);
    return {
      // Whether the amount of a detail is signed is not known; it stays unset rather than guessed.
      amount: null,
      counterpartyName: other.name,
      counterpartyIban: other.iban,
      remittance: remittance(detail['remittanceInformation']),
      endToEndId: endToEnd(detail['endToEndId']),
    };
  });
}

/**
 * The entries of a transactions payload. Only booked entries become entries; every other one is counted in `pending`.
 * An entry without a readable booking date or amount throws a {@link MappingError}: the whole fetch is refused.
 */
export function mapTransactions(payload: unknown): { entries: FetchedEntry[]; pending: number } {
  if (!Array.isArray(payload)) throw new MappingError('bad_shape');
  const entries: FetchedEntry[] = [];
  let pending = 0;
  for (const item of payload) {
    if (!isObject(item)) throw new MappingError('bad_shape');
    if (!isBooked(item['status'])) {
      pending += 1;
      continue;
    }
    const bookingDate = isoDate(item['bookingDate']);
    if (bookingDate === null) throw new MappingError('bad_booking_date');
    const amountObject = item['amount'];
    if (!isObject(amountObject)) throw new MappingError('bad_amount');
    const amount = parseMinorUnits(amountObject['amount']);
    const currency = text(amountObject['currency'])?.toUpperCase() ?? null;
    if (currency === null) throw new MappingError('bad_currency');
    // The other side: the creditor for money leaving the account, the debtor for money arriving.
    const counterparty = (source: Json) => party(amount < 0 ? source['creditor'] : source['debtor']);
    const other = counterparty(item);
    const entry: ParsedEntry = {
      bookingDate,
      valueDate: isoDate(item['valueDate']),
      amount,
      currency,
      counterpartyName: other.name,
      counterpartyIban: other.iban,
      remittance: remittance(item['remittanceInformation']),
      endToEndId: endToEnd(item['endToEndId']),
      // Which fetched field holds the bank's reference is not known yet (ADR-0032 section 0).
      bankReference: null,
      details: mapDetails(item['batch'], counterparty),
    };
    entries.push({ entry, entryReference: collapse(item['entryReference']) });
  }
  return { entries, pending };
}

/** The accounts of an accounts payload that have an IBAN and a currency (without them no later call can name the account). */
export function mapAccounts(payload: unknown): AccountAtBank[] {
  if (!Array.isArray(payload)) throw new MappingError('bad_shape');
  const accounts: AccountAtBank[] = [];
  for (const item of payload) {
    if (!isObject(item)) throw new MappingError('bad_shape');
    // IBAN and currency go back to the provider exactly as it named them, so they are not normalised.
    const ibanText = text(item['iban']);
    const currency = text(item['currency']);
    if (ibanText === null || currency === null) continue;
    accounts.push({
      iban: ibanText,
      currency,
      name: collapse(item['displayName']) ?? collapse(item['name']) ?? collapse(item['productName']),
      ownerName: collapse(item['ownerName']),
      bic: collapse(item['bic']),
    });
  }
  return accounts;
}

/** The booked balance of an account from a balances payload, in minor units; null when the bank gave none. */
export function mapBookedBalance(payload: unknown, account: { iban: string; currency: string }): { booked: number | null; currency: string } {
  if (!isObject(payload) || !Array.isArray(payload['balances'])) throw new MappingError('bad_shape');
  const wanted = account.iban.replace(/\s+/g, '').toUpperCase();
  const perAccount = payload['balances'].filter(isObject);
  const ibanOf = (candidate: Record<string, unknown>): string | null => (isObject(candidate['account']) ? iban(candidate['account']['iban']) : null);
  // No entry for this IBAN: a single entry that names no IBAN at all is the account asked for; anything else is another account or unclear, so the balance is unknown
  const only = perAccount.length === 1 && perAccount[0] !== undefined && ibanOf(perAccount[0]) === null ? perAccount[0] : undefined;
  const own = perAccount.find((candidate) => ibanOf(candidate) === wanted) ?? only;
  const list = own !== undefined && Array.isArray(own['balances']) ? own['balances'].filter(isObject) : [];
  const booked = list.find((balance) => isBooked(balance['balanceType']));
  if (booked === undefined) return { booked: null, currency: account.currency };
  const currency = text(booked['currency'])?.toUpperCase() ?? null;
  if (currency === null) throw new MappingError('bad_currency');
  return { booked: parseMinorUnits(booked['amount']), currency };
}
