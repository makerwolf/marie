/**
 * The port of an automatic fetch of bank transactions (ADR-0032). Types only: an adapter (such as `@marie/bank-yaxi`) implements it and
 * only `@marie/server` composes the adapter. This package stays free of network code.
 */
import type { ParsedEntry } from './types.js';

/** A bank the provider can connect to. */
export interface BankListing {
  /** The provider's identifier of the connection; opaque. */
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 code of the first country the provider lists, or null. */
  country: string | null;
  /** True when the person signs in at the bank's own page (no user id or password passes through the application). Only these can be connected. */
  redirect: boolean;
  /** The provider marks the connection as not yet fully proven. */
  beta: boolean;
}

/** An account as the bank names it; IBAN and currency go back to the provider unchanged. */
export interface AccountAtBank {
  iban: string;
  currency: string;
  name: string | null;
  ownerName: string | null;
  bic: string | null;
}

/** Why a step of a connection or a fetch did not work. */
export type BankConnectionFailure =
  /** The person (or the bank) cancelled. */
  | 'canceled'
  /** The bank cannot be connected this way (it wants credentials in the application, or the provider does not support the product). */
  | 'unsupported_bank'
  /** The connect flow ran out of time or is unknown (for example after a restart). */
  | 'expired'
  /** The bank wants the person again: the consent ended, or the call needs a confirmation. */
  | 'needs_person'
  /** The bank's limit of fetches without the person is used up. */
  | 'limit_reached'
  /** The asked period lies outside what the bank allows. */
  | 'period_out_of_bounds'
  /** The provider refuses the credentials of the organization themselves (key, client certificate): a person enters them again. */
  | 'credentials_refused'
  /** Anything else, including an answer that could not be trusted or read. */
  | 'provider_error';

/** One step of connecting a bank. The flow handle is chosen by the adapter and kept in its memory only. */
export type ConnectStep =
  /**
   * Send the person to `url`; afterwards call `continueConnection(flow)`. `returns` false: the bank ends on a page of its own and does not send the
   * person back (ADR-0077, section 3), so the caller keeps its own page open and asks until the flow is done. Absent: the person comes back.
   */
  | { kind: 'redirect'; flow: string; url: string; returns?: boolean }
  /** Call `continueConnection(flow)` again after `retryAfterSeconds`. */
  | { kind: 'waiting'; flow: string; retryAfterSeconds: number }
  /** Done. `connectionData` is opaque; keep it (sealed) and pass it to every later fetch. */
  | { kind: 'connected'; accounts: AccountAtBank[]; connectionData: string; /** ISO date the bank states as the end of the consent, where it states one. */ consentUntil?: string }
  | { kind: 'failed'; reason: BankConnectionFailure; /** Text of the bank or provider meant for the person, when there is one. */ message: string | null };

/** An entry of a fetch with the provider's own reference for it. */
export interface FetchedEntry {
  entry: ParsedEntry;
  /** The provider's reference of the entry (stable across fetches at the bank tried so far), or null. */
  entryReference: string | null;
}

export type FetchOutcome =
  | {
      kind: 'fetched';
      /** Booked entries only. */
      entries: FetchedEntry[];
      /** Entries that were not booked (pending, invoiced, canceled, ...) and were left out. */
      pending: number;
      /** UTF-8 JSON of what the provider delivered for this fetch (the decoded result; the refresh path has no signed token). Personal data. */
      raw: Uint8Array;
      /** The newest connection data the provider returned, else the one passed in. */
      connectionData: string;
    }
  | { kind: 'failed'; reason: BankConnectionFailure; message: string | null; /** The newest connection data known, or null. */ connectionData: string | null };

export type BalanceOutcome =
  | {
      kind: 'balance';
      /** Booked balance in signed minor units, or null when the bank gave none. */
      booked: number | null;
      currency: string;
      connectionData: string;
    }
  | { kind: 'failed'; reason: BankConnectionFailure; message: string | null; connectionData: string | null };

export interface BankConnection {
  /**
   * True where the bank may let a new consent of the same person replace the earlier ones, so that their connection data stops working. The caller
   * then hands the new connection data to every other connection of the same bank whose account the bank reported (ADR-0032, section 5).
   */
  readonly newConsentMayReplaceOld?: boolean;
  /** Searches the provider's banks by name, BIC or bank code. */
  searchBanks(term: string, signal?: AbortSignal): Promise<BankListing[]>;
  /** Starts connecting a bank (redirect banks only). `returnUrl` is where the bank sends the person back to. */
  startConnection(input: {
    bankId: string;
    returnUrl: string;
    /** The account the caller wants to connect. A provider that has it already with a valid consent may answer `connected` at once. */
    wanted?: { iban: string; currency: string };
    /** Set when an existing connection is renewed: its connection data. */
    renew?: { connectionData: string };
    /** The IPv4 address the person's request came from, where it is known (see `fetchTransactions`). */
    personAddress?: string | undefined;
  }): Promise<ConnectStep>;
  /** Continues a flow after a redirect or a waiting step. An unknown or timed-out flow is `failed` with `expired`. */
  continueConnection(flow: string): Promise<ConnectStep>;
  /** Forgets a started flow that will not be continued (replaced by a new start). Optional: an adapter without memory per flow has nothing to do. */
  dropFlow?(flow: string): void;
  /** Booked entries of the account from `from` (ISO date) to `to` (ISO date, inclusive; default: now). Needs no person while the consent holds. */
  fetchTransactions(input: {
    bankId: string;
    connectionData: string;
    account: { iban: string; currency: string };
    from: string;
    to?: string;
    /** Aborted when the deadline of the call passed: the adapter starts no further call then. */
    signal?: AbortSignal | undefined;
    /** A person triggered this fetch and is in session (the bank's limit for fetches without the person does not apply). */
    userPresent: boolean;
    /** The IPv4 address the person's request came from; only with `userPresent`. Some banks take it as the sign that the person is there. */
    personAddress?: string | undefined;
  }): Promise<FetchOutcome>;
  /** The booked balance at the time of the call. */
  fetchBalance(input: {
    bankId: string;
    connectionData: string;
    account: { iban: string; currency: string };
    /** See `fetchTransactions`. */
    userPresent: boolean;
    personAddress?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<BalanceOutcome>;
}

/**
 * Whether an address the provider gave for the person's browser may be followed: https, or http to this machine (development and tests).
 * Anything else (javascript:, data:, a plain http address elsewhere) would send the person, or their bank session, somewhere unsafe.
 */
export function isSafeRedirectUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
}
