/**
 * Pure mapping of the bank's payloads (spike 0047, Berlin Group) to MARIE's types. Input is `unknown`; errors carry no values.
 * Where the notes do not say how an answer is shaped, a comment says what is assumed.
 */
import type { AccountAtBank, FetchedEntry, ParsedEntry } from '@marie/bank';
import { isObject, text, type Json } from './client.js';

export class MappingError extends Error {
  constructor(readonly code: 'bad_amount' | 'bad_booking_date' | 'bad_shape' | 'bad_currency' | 'bad_link') {
    super(`The bank's data could not be read (${code}).`);
    this.name = 'MappingError';
  }
}

const collapse = (value: unknown): string | null => {
  const raw = text(value);
  return raw === null ? null : raw.replace(/\s+/g, ' ').trim();
};
export const normaliseIban = (value: unknown): string | null => {
  const raw = text(value);
  return raw === null ? null : raw.replace(/\s+/g, '').toUpperCase();
};
const isoDate = (value: unknown): string | null => {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(value.trim()) : null;
  return match === null ? null : (match[1] as string);
};

/** A decimal string of up to three places as signed minor units (two decimals), without floating point. A third place other than 0 is refused. */
export function parseMinorUnits(value: unknown): number {
  const match = typeof value === 'string' ? /^([+-]?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(value.trim()) : null;
  if (match === null) throw new MappingError('bad_amount');
  const [, sign, whole, fraction] = match as unknown as [string, string, string, string | undefined];
  const minor = Number(whole) * 100 + Number((fraction ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) throw new MappingError('bad_amount');
  return sign === '-' && minor !== 0 ? -minor : minor;
}

function amountOf(value: unknown): { amount: number; currency: string } {
  if (!isObject(value)) throw new MappingError('bad_amount');
  const currency = text(value['currency'])?.trim().toUpperCase();
  if (currency === undefined) throw new MappingError('bad_currency');
  return { amount: parseMinorUnits(value['amount']), currency };
}

interface Side {
  name: string | null;
  iban: string | null;
}

const side = (item: Json, which: 'creditor' | 'debtor'): Side => {
  const account = item[`${which}Account`];
  return { name: collapse(item[`${which}Name`]), iban: isObject(account) ? normaliseIban(account['iban']) : null };
};

/**
 * The other side of a movement: the creditor for money leaving, the debtor for money arriving. The bank's own example does not keep sign and
 * side together, so a side that says nothing or names the own account gives way to the other one, unless that is the own account too.
 */
export function counterpartyOf(item: Json, amount: number, ownIban: string): Side {
  const first = side(item, amount < 0 ? 'creditor' : 'debtor');
  const unusable = (first.name === null && first.iban === null) || first.iban === ownIban;
  if (!unusable) return first;
  const second = side(item, amount < 0 ? 'debtor' : 'creditor');
  return second.iban === ownIban ? first : second;
}

function remittanceOf(item: Json): string | null {
  const unstructured = collapse(item['remittanceInformationUnstructured']);
  if (unstructured !== null) return unstructured;
  const array = item['remittanceInformationUnstructuredArray'];
  const joined = Array.isArray(array) ? collapse(array.filter((part): part is string => typeof part === 'string').join(' ')) : null;
  if (joined !== null) return joined;
  const structured = item['remittanceInformationStructured'];
  return (isObject(structured) ? collapse(structured['reference']) : null) ?? collapse(item['additionalInformation']);
}

/**
 * One booked entry. An entry without a readable booking date or amount throws: the whole fetch is refused.
 *
 * `entryReference` is the only reference given to the port. The port wants a reference that stays the same across fetches: the commands key a
 * transaction with a reference on that alone. `transactionId` is in the Berlin Group standard the handle for reading the details of an entry and
 * nothing read says it stays (ADR-0077, Consequences). If it changed, every fetch would store the overlapping days again; without a reference the
 * key is made of the content of the entry, which stays. So `transactionId` is not used; the probe reports whether it repeats.
 */
export function mapEntry(item: unknown, ownIban: string): FetchedEntry {
  if (!isObject(item)) throw new MappingError('bad_shape');
  const bookingDate = isoDate(item['bookingDate']);
  if (bookingDate === null) throw new MappingError('bad_booking_date');
  const { amount, currency } = amountOf(item['transactionAmount']);
  const other = counterpartyOf(item, amount, ownIban);
  const endToEndId = collapse(item['endToEndId']);
  const entry: ParsedEntry = {
    bookingDate,
    valueDate: isoDate(item['valueDate']),
    amount,
    currency,
    counterpartyName: other.name,
    counterpartyIban: other.iban,
    remittance: remittanceOf(item),
    endToEndId: endToEndId === 'NOTPROVIDED' ? null : endToEndId,
    bankReference: null,
    details: [],
  };
  return { entry, entryReference: collapse(item['entryReference']) };
}

/** A page of `/v1/accounts/{id}/transactions`. A list that is not there is an empty one. */
export function pageOf(payload: unknown): { booked: unknown[]; pending: number; next: string | null } {
  if (!isObject(payload) || !isObject(payload['transactions'])) throw new MappingError('bad_shape');
  const { booked = [], pending = [], _links: links } = payload['transactions'];
  if (!Array.isArray(booked) || !Array.isArray(pending)) throw new MappingError('bad_shape');
  const next = isObject(links) ? links['next'] : undefined;
  if (next === undefined || next === null) return { booked, pending: pending.length, next: null };
  const href = isObject(next) ? text(next['href']) : null;
  if (href === null) throw new MappingError('bad_link');
  return { booked, pending: pending.length, next: href };
}

export interface WalletAccount {
  resourceId: string;
  /** As the bank names it. */
  iban: string;
  currency: string | null;
  idp: string | null;
  name: string | null;
  ownerName: string | null;
  bic: string | null;
}

/** `accounts[]` of `/v1/accounts` and `/v1/account-details`. An account without IBAN or resource id cannot be asked for and is left out. */
export function walletAccounts(payload: unknown): WalletAccount[] {
  if (!isObject(payload) || !Array.isArray(payload['accounts'])) throw new MappingError('bad_shape');
  const accounts: WalletAccount[] = [];
  for (const item of payload['accounts']) {
    if (!isObject(item)) throw new MappingError('bad_shape');
    const iban = text(item['iban']);
    const resourceId = text(item['resourceId']);
    if (iban === null || resourceId === null) continue;
    const ext = item['_ext'];
    accounts.push({
      resourceId,
      iban,
      currency: text(item['currency'])?.trim().toUpperCase() ?? null,
      idp: isObject(ext) ? text(ext['identityProviderCode']) : null,
      name: collapse(item['name']) ?? collapse(item['product']),
      ownerName: collapse(item['ownerName']),
      bic: collapse(item['bic']),
    });
  }
  return accounts;
}

export interface Identity {
  idp: string;
  user: string;
  /** False when the bank says the token or the consent is over. */
  valid: boolean;
  authorized: string | null;
  estimatedExpiration: string | null;
  /** Resource ids and IBANs named by the identity's own list of accounts. */
  accountRefs: string[];
}

export const identityKey = (identity: { idp: string; user: string }): string => JSON.stringify([identity.idp, identity.user]);

/**
 * `/v1/identities`. The notes name the fields of one identity, not the property the list stands in nor the shape of its `accounts`. Assumed: the
 * list is the answer itself or its `identities`; an account in it is a string (resource id or IBAN) or an object with `resourceId` or `iban`.
 */
export function identitiesOf(payload: unknown): Identity[] {
  const list = Array.isArray(payload) ? payload : isObject(payload) ? payload['identities'] : undefined;
  if (!Array.isArray(list)) throw new MappingError('bad_shape');
  const identities: Identity[] = [];
  for (const item of list) {
    if (!isObject(item) || !isObject(item['userIdentity'])) throw new MappingError('bad_shape');
    const idp = text(item['userIdentity']['identityProviderCode']);
    const user = text(item['userIdentity']['userIdentification']);
    if (idp === null || user === null) throw new MappingError('bad_shape');
    const consent = isObject(item['consent']) ? item['consent'] : {};
    const accountRefs: string[] = [];
    for (const account of Array.isArray(item['accounts']) ? item['accounts'] : []) {
      for (const ref of isObject(account) ? [account['resourceId'], account['iban']] : [account]) {
        const value = text(ref);
        if (value !== null) accountRefs.push(value);
      }
    }
    identities.push({
      idp,
      user,
      valid: item['tokenValid'] !== false && text(consent['expiredAt']) === null && text(consent['revokedAt']) === null,
      authorized: text(consent['authorized']),
      estimatedExpiration: isoDate(consent['estimatedExpiration']),
      accountRefs,
    });
  }
  return identities;
}

/**
 * The accounts of one identity: those its own list names (by resource id or IBAN). Where that list names none of them and the identity is the
 * only one of its identity provider in the wallet, the accounts that carry the provider's code (assumption, see {@link identitiesOf}).
 */
export function accountsOf(identity: Identity, all: readonly Identity[], accounts: readonly WalletAccount[]): WalletAccount[] {
  const refs = new Set(identity.accountRefs.flatMap((ref) => [ref, normaliseIban(ref) ?? ref]));
  const named = accounts.filter((account) => refs.has(account.resourceId) || refs.has(normaliseIban(account.iban) ?? ''));
  if (named.length > 0) return named;
  if (all.filter((other) => other.idp === identity.idp).length !== 1) return [];
  return accounts.filter((account) => account.idp === identity.idp);
}

/** For the caller, which finds an account by IBAN and currency. An account without a currency takes the wanted one if it is the wanted account, else it is left out. */
export function accountsAtBank(accounts: readonly WalletAccount[], wanted: { iban: string; currency: string } | undefined): AccountAtBank[] {
  const wantedIban = wanted === undefined ? null : normaliseIban(wanted.iban);
  return accounts.flatMap((account) => {
    const currency = account.currency ?? (normaliseIban(account.iban) === wantedIban ? (wanted?.currency ?? null) : null);
    return currency === null ? [] : [{ iban: account.iban, currency, name: account.name, ownerName: account.ownerName, bic: account.bic }];
  });
}

/** Whether the account is the one asked for: IBAN, and the currency where the bank states one. */
export const isAccount = (account: WalletAccount, wanted: { iban: string; currency: string }): boolean =>
  normaliseIban(account.iban) === normaliseIban(wanted.iban) && (account.currency === null || account.currency === wanted.currency.toUpperCase());

/** `closingBooked`, else `interimBooked`, in the account's currency where one of that type is in it; the latest `referenceDate` first. */
export function bookedBalanceOf(payload: unknown, currency: string): { booked: number | null; currency: string } {
  if (!isObject(payload) || !Array.isArray(payload['balances'])) throw new MappingError('bad_shape');
  const balances = payload['balances'].filter(isObject);
  for (const type of ['closingBooked', 'interimBooked']) {
    const found = balances
      .filter((balance) => balance['balanceType'] === type)
      .map((balance) => ({ ...amountOf(balance['balanceAmount']), date: isoDate(balance['referenceDate']) ?? '' }))
      .sort((a, b) => Number(b.currency === currency) - Number(a.currency === currency) || b.date.localeCompare(a.date));
    const first = found[0];
    if (first !== undefined) return { booked: first.amount, currency: first.currency };
  }
  return { booked: null, currency };
}
