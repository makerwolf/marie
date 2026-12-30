/**
 * The Erste Connect adapter of the `BankConnection` port (ADR-0077). Account information and wallet APIs only. The bank does not send the person
 * back, so a connect flow is finished by comparing the wallet's identities with those before its start. Nothing is logged.
 */
import { randomUUID } from 'node:crypto';
import type { BalanceOutcome, BankConnection, BankConnectionFailure, BankListing, ConnectStep, FetchOutcome, FetchedEntry, StoredErsteConnect } from '@marie/bank';
import { isSafeRedirectUrl } from '@marie/bank';
import { apiBase, createClient, ErsteFailure, idInPath, ipv4, isObject, text, type ErsteClient } from './client.js';
import {
  accountsAtBank,
  accountsOf,
  bookedBalanceOf,
  identitiesOf,
  identityKey,
  isAccount,
  MappingError,
  mapEntry,
  normaliseIban,
  pageOf,
  walletAccounts,
  type Identity,
  type WalletAccount,
} from './mapping.js';
import { createHttpsTransport, type Transport } from './transport.js';

export interface ErsteConnectionOptions {
  credentials: StoredErsteConnect;
  /** Tests and the probe (default: HTTPS with the client certificate). */
  transport?: Transport;
  /** Tests: milliseconds since the epoch (default: the clock). */
  now?: () => number;
  /** Tests: a fresh random id for requests and flow handles (default: a UUID). */
  randomId?: () => string;
}

interface Bank {
  id: string;
  name: string;
  country: string;
  /** Other names a person may search for. */
  aliases: readonly string[];
}

/** The banks that can be added: the codes of Erste Connect. Only the Austrian one so far. */
const BANKS: readonly Bank[] = [{ id: 'EBOE', name: 'Erste Bank und Sparkassen', country: 'AT', aliases: ['George', 's Bank', 'Erste Connect'] }];

const FLOW_LIFETIME_MS = 15 * 60 * 1000;
const MAX_FLOWS = 100;
const POLL_SECONDS = 10;
const MAX_PAGES = 200;
/** A consent confirmed this recently is not renewed again: another account of the same person was renewed just now. */
const FRESH_MS = 24 * 60 * 60 * 1000;
/** `PSU-IP-Address` is mandatory on the two calls that add a bank; the bank's tutorial sends this where there is none. */
const NO_ADDRESS = '127.0.0.1';

interface Flow {
  startedAt: number;
  wanted: { iban: string; currency: string } | undefined;
  /** The identity that is renewed; undefined: a bank is added. */
  renewed: string | undefined;
  snapshot: ReadonlyMap<string, Identity>;
  /** False when the identities could not be read before the start: then every identity looks new, and only the wanted account finishes the flow. */
  snapshotKnown: boolean;
  personAddress: string | undefined;
}

type Failed = { kind: 'failed'; reason: BankConnectionFailure; message: string | null };

const failure = (reason: BankConnectionFailure, message: string | null = null): Failed => ({ kind: 'failed', reason, message });

/** What any error of a call means. Errors other than the adapter's own carry nothing to pass on. */
const failureOf = (error: unknown): Failed => (error instanceof ErsteFailure ? failure(error.reason, error.bankMessage) : failure('provider_error'));

/** Asking again, or asking for something else, does not help. */
const isFinal = (error: unknown): boolean => error instanceof ErsteFailure && (error.reason === 'limit_reached' || error.reason === 'credentials_refused');

function readConnectionData(connectionData: string): { idp: string; user: string } | undefined {
  try {
    const value = JSON.parse(connectionData) as unknown;
    if (!isObject(value) || value['v'] !== 1) return undefined;
    const idp = text(value['idp']);
    const user = text(value['user']);
    return idp === null || user === null || idp.length > 100 || user.length > 500 ? undefined : { idp, user };
  } catch {
    return undefined;
  }
}

/** The address of the next page: on the same host and below the path of this account, else the fetch fails. */
function nextPage(href: string, current: string, aisp: string, accountPath: string): string {
  let url: URL;
  try {
    // Assumption: a link that begins with the API's own "/v1/" is meant below the base of the account API, not below the host.
    url = new URL(href.startsWith('/v1/') ? `${aisp}${href}` : href, current);
  } catch {
    throw new MappingError('bad_link');
  }
  const base = new URL(aisp);
  if (url.origin !== base.origin || url.username !== '' || url.password !== '' || !url.pathname.startsWith(`${accountPath}/`)) throw new MappingError('bad_link');
  return url.href;
}

/** Today in Vienna, the bank's day. */
const bankDay = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna' }).format(new Date(ms));

export function createErsteConnection(options: ErsteConnectionOptions): BankConnection {
  const { credentials } = options;
  const now = options.now ?? Date.now;
  const randomId = options.randomId ?? randomUUID;
  const transport = options.transport ?? createHttpsTransport(credentials);
  const client: ErsteClient = createClient({ credentials, transport, now, randomId });
  const aisp = apiBase(credentials.environment, 'aisp');
  const wallet = apiBase(credentials.environment, 'wallet');
  const flows = new Map<string, Flow>();

  const read = (path: string, personAddress: string | undefined, signal?: AbortSignal): Promise<unknown> =>
    client.call({ method: 'GET', url: `${aisp}${path}`, personAddress, signal });
  const identities = async (personAddress: string | undefined): Promise<Identity[]> => identitiesOf(await read('/v1/identities', personAddress));
  const details = async (personAddress: string | undefined): Promise<WalletAccount[]> => walletAccounts(await read('/v1/account-details', personAddress));

  const sweep = (): void => {
    for (const [handle, flow] of flows) if (now() - flow.startedAt > FLOW_LIFETIME_MS) flows.delete(handle);
    while (flows.size >= MAX_FLOWS) {
      const oldest = flows.keys().next().value;
      if (oldest === undefined) break;
      flows.delete(oldest);
    }
  };

  function connected(identity: Identity, accounts: readonly WalletAccount[], wanted: Flow['wanted']): ConnectStep {
    return {
      kind: 'connected',
      accounts: accountsAtBank(accounts, wanted),
      connectionData: JSON.stringify({ v: 1, idp: identity.idp, user: identity.user }),
      ...(identity.estimatedExpiration !== null && { consentUntil: identity.estimatedExpiration }),
    };
  }

  /** Sends the person to the bank: to add it, or to renew one identity. */
  async function toBank(path: '/v1/banks' | '/v1/reconnect', body: unknown, flow: Flow): Promise<ConnectStep> {
    const answer = await client.call({ method: 'POST', url: `${wallet}${path}`, body, personAddress: flow.personAddress ?? NO_ADDRESS });
    const url = isObject(answer) ? text(answer['loginUrl']) : null;
    if (url === null || !isSafeRedirectUrl(url)) return failure('provider_error');
    const handle = randomId();
    flows.set(handle, flow);
    return { kind: 'redirect', flow: handle, url, returns: false };
  }

  /** The identity that finishes the flow, with its accounts; undefined while there is none. */
  async function finished(flow: Flow, current: readonly Identity[]): Promise<ConnectStep | undefined> {
    const changed = current.filter((identity) => {
      const before = flow.snapshot.get(identityKey(identity));
      if (flow.renewed !== undefined && identityKey(identity) !== flow.renewed) return false;
      if (before === undefined) return true;
      const newer = identity.authorized !== null && (before.authorized === null || Date.parse(identity.authorized) > Date.parse(before.authorized));
      const revived = identity.valid && !before.valid;
      // A renewal needs the person's new confirmation; a new bank may also add accounts to an identity the wallet has.
      return newer || revived || (flow.renewed === undefined && identity.accountRefs.length !== before.accountRefs.length);
    });
    const usable = changed.filter((identity) => identity.valid);
    if (usable.length === 0) return undefined;
    const accounts = await details(flow.personAddress);
    const found = usable.map((identity) => ({ identity, own: accountsOf(identity, current, accounts) }));
    const wanted = flow.wanted;
    const done =
      (wanted !== undefined ? found.find(({ own }) => own.some((account) => isAccount(account, wanted))) : undefined) ??
      // Signed in, but the wanted account is not among what the bank put into the wallet: the caller says so.
      (flow.snapshotKnown || wanted === undefined ? found.find(({ own }) => own.length > 0) : undefined);
    return done === undefined ? undefined : connected(done.identity, done.own, wanted);
  }

  async function findAccount(connection: { idp: string }, account: { iban: string; currency: string }, personAddress: string | undefined, signal: AbortSignal | undefined): Promise<WalletAccount | undefined> {
    const matching = walletAccounts(await read('/v1/accounts', personAddress, signal)).filter((candidate) => isAccount(candidate, account));
    const rank = (candidate: WalletAccount): number => (candidate.idp === connection.idp ? 2 : 0) + (candidate.currency === null ? 0 : 1);
    return matching.sort((a, b) => rank(b) - rank(a))[0];
  }

  return {
    async searchBanks(term, signal): Promise<BankListing[]> {
      signal?.throwIfAborted();
      const words = term.toLowerCase().split(/\s+/).filter((word) => word.length >= 2);
      return BANKS.filter((bank) => {
        const names = [bank.name, ...bank.aliases].map((name) => name.toLowerCase());
        return words.some((word) => names.some((name) => name.includes(word)));
      }).map((bank) => ({ id: bank.id, name: bank.name, country: bank.country, redirect: true, beta: false }));
    },

    async startConnection({ bankId, wanted, renew, personAddress }): Promise<ConnectStep> {
      sweep();
      if (!BANKS.some((bank) => bank.id === bankId)) return failure('unsupported_bank');
      const connection = renew === undefined ? undefined : readConnectionData(renew.connectionData);
      if (renew !== undefined && connection === undefined) return failure('needs_person');
      const address = ipv4(personAddress);
      try {
        // Neither may keep the person from the bank: how an empty wallet answers is not documented, and the details come from the bank, which refuses
        // them once the consent has ended, the very case a renewal is for.
        let snapshotKnown = true;
        const before = await identities(address).catch((error: unknown): Identity[] => {
          if (isFinal(error)) throw error;
          snapshotKnown = false;
          return [];
        });
        const accounts = await details(address).catch((error: unknown): WalletAccount[] => {
          if (isFinal(error)) throw error;
          return [];
        });
        const flow: Flow = {
          startedAt: now(),
          wanted,
          renewed: undefined,
          snapshot: new Map(before.map((identity) => [identityKey(identity), identity])),
          snapshotKnown,
          personAddress: address,
        };
        if (connection === undefined) {
          if (wanted !== undefined) {
            for (const identity of before) {
              const own = accountsOf(identity, before, accounts);
              if (identity.valid && own.some((account) => isAccount(account, wanted))) return connected(identity, own, wanted);
            }
          }
          return await toBank('/v1/banks', { idpCode: bankId }, flow);
        }
        const known = flow.snapshot.get(identityKey(connection));
        // A new wallet (new credentials) does not know the identity: the bank is added again.
        if (known === undefined) return await toBank('/v1/banks', { idpCode: bankId }, flow);
        if (known.valid && known.authorized !== null && now() - Date.parse(known.authorized) < FRESH_MS) {
          const own = accountsOf(known, before, accounts);
          // An account that is not among them needs the person at the bank, however fresh the consent is.
          if (own.length > 0 && (wanted === undefined || own.some((account) => isAccount(account, wanted)))) return connected(known, own, wanted);
        }
        return await toBank('/v1/reconnect', { userIdentity: { identityProviderCode: known.idp, userIdentification: known.user } }, { ...flow, renewed: identityKey(known) });
      } catch (error) {
        return failureOf(error);
      }
    },

    dropFlow(handle): void {
      flows.delete(handle);
    },

    async continueConnection(handle): Promise<ConnectStep> {
      sweep();
      const flow = flows.get(handle);
      if (flow === undefined) return failure('expired');
      const waiting: ConnectStep = { kind: 'waiting', flow: handle, retryAfterSeconds: POLL_SECONDS };
      try {
        const step = await finished(flow, await identities(flow.personAddress));
        if (step === undefined) return waiting;
        flows.delete(handle);
        return step;
      } catch (error) {
        // The person may be at the bank right now: a call that did not work is tried again until the flow is over.
        if (!isFinal(error)) return waiting;
        flows.delete(handle);
        return failureOf(error);
      }
    },

    async fetchTransactions({ connectionData, account, from, to, userPresent, personAddress, signal }): Promise<FetchOutcome> {
      const connection = readConnectionData(connectionData);
      if (connection === undefined) return { ...failure('needs_person'), connectionData };
      const address = userPresent ? ipv4(personAddress) : undefined;
      try {
        const found = await findAccount(connection, account, address, signal);
        if (found === undefined) return { ...failure('needs_person'), connectionData };
        const accountUrl = `${aisp}/v1/accounts/${idInPath(found.resourceId)}`;
        const accountPath = new URL(accountUrl).pathname;
        const ownIban = normaliseIban(found.iban) ?? '';
        const query = new URLSearchParams({ bookingStatus: 'both', dateFrom: from, dateTo: to ?? bankDay(now()) });
        let url: string | null = `${accountUrl}/transactions?${query.toString()}`;
        const seen = new Set<string>();
        const pages: unknown[] = [];
        const entries: FetchedEntry[] = [];
        let pending = 0;
        while (url !== null) {
          if (seen.has(url) || seen.size >= MAX_PAGES) throw new MappingError('bad_link');
          seen.add(url);
          const payload: unknown = await client.call({ method: 'GET', url, personAddress: address, signal });
          const page = pageOf(payload);
          pages.push(payload);
          for (const item of page.booked) entries.push(mapEntry(item, ownIban));
          pending += page.pending;
          url = page.next === null ? null : nextPage(page.next, url, aisp, accountPath);
        }
        return { kind: 'fetched', entries, pending, raw: new TextEncoder().encode(JSON.stringify(pages)), connectionData };
      } catch (error) {
        return { ...failureOf(error), connectionData };
      }
    },

    async fetchBalance({ connectionData, account, userPresent, personAddress, signal }): Promise<BalanceOutcome> {
      const connection = readConnectionData(connectionData);
      if (connection === undefined) return { ...failure('needs_person'), connectionData };
      const address = userPresent ? ipv4(personAddress) : undefined;
      try {
        const found = await findAccount(connection, account, address, signal);
        if (found === undefined) return { ...failure('needs_person'), connectionData };
        const payload = await read(`/v1/accounts/${idInPath(found.resourceId)}/balances`, address, signal);
        return { kind: 'balance', ...bookedBalanceOf(payload, account.currency.toUpperCase()), connectionData };
      } catch (error) {
        return { ...failureOf(error), connectionData };
      }
    },
  };
}
