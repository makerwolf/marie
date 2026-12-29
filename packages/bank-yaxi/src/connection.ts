/**
 * The YAXI adapter of the `BankConnection` port (ADR-0032). The operator's own key signs short-lived tickets for the services Accounts,
 * Balances and Transactions; the result token of the connect flow is verified before its data is read (transactions and balances come
 * through the refresh client as plain data). The adapter logs nothing itself; `onFailure` hands the kind of a failure to the server's log. No secret,
 * ticket, token, connection data, IBAN, name or text of the bank appears in it or in an error message.
 */
import { randomUUID } from 'node:crypto';
import type {
  BalanceOutcome,
  BankConnection,
  BankConnectionFailure,
  BankListing,
  ConnectStep,
  FetchOutcome,
} from '@marie/bank';
import { isSafeRedirectUrl } from '@marie/bank';
import { createRoutexApi, type YaxiApi, type YaxiEnvironment, type YaxiRefresh, type YaxiStep } from './api.js';
import { classifyError, describeError } from './errors.js';
import { mapAccounts, mapBookedBalance, mapTransactions } from './mapping.js';
import { issueTicket, verifyResult, type IssuedTicket, type TicketService } from './ticket.js';

/** What the log may say about a failure: fixed words and YAXI's own ids, nothing of the bank or the person. */
export interface YaxiFailure {
  step: 'search' | 'info' | 'accounts' | 'confirm' | 'transactions' | 'balances';
  /** What MARIE made of it. */
  reason: BankConnectionFailure;
  /** The class of the exception, or MARIE's own word where the answer itself was of no use. */
  error: string;
  code: string | null;
  /** The id in the ticket of the call (not the ticket): YAXI keeps it with its traces. */
  ticketId: string;
  /** Hexadecimal; null where the client has none. */
  traceId: string | null;
}

/**
 * Fetches YAXI's diagnostic archive of a failed call: a text that only YAXI can decrypt and that may hold personal data. It works for the
 * lifetime of the ticket only (minutes), so whoever wants it asks at once.
 */
export type FetchYaxiArchive = () => Promise<string>;

export interface YaxiConnectionOptions {
  /** The id of the operator's YAXI key. */
  keyId: string;
  /** The secret of the key, base64. */
  secret: string;
  environment: YaxiEnvironment;
  /** Told about every failed call, for the log of the server; `archive` is null where there is none (refresh client, no answer, canceled by the person). */
  onFailure?: (failure: YaxiFailure, archive: FetchYaxiArchive | null) => void;
  /** Tests: a client per flow or call (default: the YAXI client for the environment). */
  clientFactory?: () => YaxiApi;
  /** Tests: milliseconds since the epoch (default: the clock). */
  now?: () => number;
  /** Tests: a fresh random id for tickets and flow handles (default: a UUID). */
  randomId?: () => string;
}

/** A connect flow may take this long from its start (the person needs time at the bank); the tickets of the flow live a little shorter. */
const FLOW_LIFETIME_MS = 15 * 60 * 1000;
const FLOW_TICKET_SECONDS = 14 * 60;
const CALL_TICKET_SECONDS = 5 * 60;
const DEFAULT_POLLING_SECONDS = 2;
/** At most this many connect flows wait in one adapter (one per bank account being connected, per organization of the key). */
const MAX_FLOWS = 100;

interface Flow {
  api: YaxiApi;
  ticket: IssuedTicket;
  returnUrl: string;
  startedAt: number;
  /** The context the next confirmation needs. */
  context: Uint8Array | null;
}

const failure = (reason: BankConnectionFailure, message: string | null = null): { kind: 'failed'; reason: BankConnectionFailure; message: string | null } => ({
  kind: 'failed',
  reason,
  message,
});

const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const decode = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));

export function createYaxiConnection(options: YaxiConnectionOptions): BankConnection {
  if (options.keyId.trim() === '') throw new Error('The YAXI key id is empty.');
  const secret = new Uint8Array(Buffer.from(options.secret, 'base64'));
  if (secret.length === 0) throw new Error('The YAXI secret is empty or not base64.');
  const now = options.now ?? Date.now;
  const randomId = options.randomId ?? randomUUID;
  const newApi = options.clientFactory ?? (() => createRoutexApi(options.environment));
  const flows = new Map<string, Flow>();

  const ticketFor = (service: TicketService, data: unknown, lifetimeSeconds: number): IssuedTicket =>
    issueTicket({ keyId: options.keyId, secret, service, id: randomId(), data, nowSeconds: Math.floor(now() / 1000), lifetimeSeconds });
  const verified = (jwt: string, ticket: IssuedTicket): unknown =>
    verifyResult({ jwt, secret, ticketId: ticket.id, nowSeconds: Math.floor(now() / 1000) });

  /** Never throws: a failing log must not change the outcome of a call. */
  function report(step: YaxiFailure['step'], reason: BankConnectionFailure, what: { error: string; code: string | null }, ticket: IssuedTicket, api?: YaxiApi): void {
    try {
      const trace = api?.traceId?.();
      const archive = trace === undefined || api?.trace === undefined || reason === 'canceled' ? null : async () => (await api.trace?.(ticket.jwt, trace)) ?? '';
      options.onFailure?.({ step, reason, ...what, ticketId: ticket.id, traceId: trace === undefined ? null : Buffer.from(trace).toString('hex') }, archive);
    } catch {
      // nothing to do
    }
  }

  const sweep = (): void => {
    for (const [handle, flow] of flows) if (now() - flow.startedAt > FLOW_LIFETIME_MS) flows.delete(handle);
    // A hard cap as well: the oldest flows go first (a Map keeps the order of insertion).
    while (flows.size >= MAX_FLOWS) {
      const oldest = flows.keys().next().value;
      if (oldest === undefined) break;
      flows.delete(oldest);
    }
  };

  /** The address goes to the person's browser: only https (or http to this machine) is passed on, anything else ends the flow. */
  function redirectStep(step: YaxiFailure['step'], handle: string, flow: Flow, context: Uint8Array, url: string): ConnectStep {
    if (!isSafeRedirectUrl(url)) {
      flows.delete(handle);
      report(step, 'provider_error', { error: 'UnsafeRedirect', code: null }, flow.ticket, flow.api);
      return failure('provider_error');
    }
    flow.context = context;
    return { kind: 'redirect', flow: handle, url };
  }

  /** Turns an answer of the accounts service into the next step; ends the flow when there is no next one. */
  async function advance(step: YaxiFailure['step'], handle: string, flow: Flow, answer: YaxiStep): Promise<ConnectStep> {
    switch (answer.kind) {
      case 'result': {
        flows.delete(handle);
        const accounts = mapAccounts(verified(answer.jwt, flow.ticket));
        // Without connection data nothing could be fetched later: the connection is of no use.
        if (answer.connectionData === undefined) {
          report(step, 'provider_error', { error: 'NoConnectionData', code: null }, flow.ticket, flow.api);
          return failure('provider_error');
        }
        return { kind: 'connected', accounts, connectionData: encode(answer.connectionData) };
      }
      case 'redirect':
        return redirectStep(step, handle, flow, answer.context, answer.url);
      case 'redirect_handle': {
        const url = await flow.api.registerRedirect({ ticket: flow.ticket.jwt, handle: answer.handle, redirectUri: flow.returnUrl });
        return redirectStep(step, handle, flow, answer.context, url);
      }
      case 'confirmation':
        flow.context = answer.context;
        return { kind: 'waiting', flow: handle, retryAfterSeconds: answer.pollingDelaySeconds ?? DEFAULT_POLLING_SECONDS };
      case 'input':
        // MARIE never asks for credentials, a TAN method or a TAN.
        flows.delete(handle);
        report(step, 'unsupported_bank', { error: 'InputRequired', code: null }, flow.ticket, flow.api);
        return failure('unsupported_bank');
    }
  }

  /**
   * Runs one call of the refresh client. It returns decoded plain data without a signed token, so nothing is verified here; a bank that
   * wants the person again comes as an exception (InterruptError, Unauthorized), which `classifyError` maps to `needs_person`.
   */
  async function callRefresh(
    step: 'transactions' | 'balances',
    ticket: IssuedTicket,
    call: (api: YaxiApi) => Promise<YaxiRefresh>,
  ): Promise<{ kind: 'ok'; payload: unknown; connectionData: Uint8Array | undefined } | ReturnType<typeof failure>> {
    const api = newApi();
    try {
      const answer = await call(api);
      return { kind: 'ok', payload: answer.result, connectionData: answer.connectionData };
    } catch (error) {
      const { reason, message } = classifyError(error);
      report(step, reason, describeError(error), ticket, api);
      return failure(reason, message);
    }
  }

  return {
    newConsentMayReplaceOld: true,

    async searchBanks(term, signal): Promise<BankListing[]> {
      signal?.throwIfAborted();
      const api = newApi();
      const ticket = ticketFor('Accounts', null, CALL_TICKET_SECONDS);
      const found = await api.search(ticket.jwt, term).catch((error: unknown) => {
        report('search', classifyError(error).reason, describeError(error), ticket, api);
        throw error;
      });
      return found.map((bank) => ({
        id: bank.id,
        name: bank.displayName,
        country: bank.countries[0] ?? null,
        redirect: bank.redirectOnly,
        beta: bank.labels.some((label) => label.toLowerCase() === 'beta'),
      }));
    },

    async startConnection({ bankId, returnUrl }): Promise<ConnectStep> {
      sweep();
      const api = newApi();
      let step: 'info' | 'accounts' = 'info';
      let ticket = ticketFor('Accounts', null, CALL_TICKET_SECONDS);
      try {
        const bank = await api.info(ticket.jwt, bankId);
        if (!bank.redirectOnly) return failure('unsupported_bank');
        api.setRedirectUri(returnUrl);
        step = 'accounts';
        ticket = ticketFor('Accounts', null, FLOW_TICKET_SECONDS);
        const flow: Flow = { api, ticket, returnUrl, startedAt: now(), context: null };
        const handle = randomId();
        flows.set(handle, flow);
        try {
          return await advance('accounts', handle, flow, await api.accounts({ ticket: flow.ticket.jwt, bankId }));
        } catch (error) {
          flows.delete(handle);
          throw error;
        }
      } catch (error) {
        const { reason, message } = classifyError(error);
        report(step, reason, describeError(error), ticket, api);
        return failure(reason, message);
      }
    },

    dropFlow(handle): void {
      flows.delete(handle);
    },

    async continueConnection(handle): Promise<ConnectStep> {
      sweep();
      const flow = flows.get(handle);
      if (flow === undefined) return failure('expired');
      if (flow.context === null) {
        flows.delete(handle);
        return failure('provider_error');
      }
      try {
        return await advance('confirm', handle, flow, await flow.api.confirmAccounts({ ticket: flow.ticket.jwt, context: flow.context }));
      } catch (error) {
        flows.delete(handle);
        const { reason, message } = classifyError(error);
        report('confirm', reason, describeError(error), flow.ticket, flow.api);
        return failure(reason, message);
      }
    },

    async fetchTransactions({ connectionData, account, from, to, userPresent, signal }): Promise<FetchOutcome> {
      // The YAXI client cannot be cancelled once it runs; at least nothing starts after the deadline.
      if (signal?.aborted === true) return { ...failure('provider_error'), connectionData };
      const ticket = ticketFor(
        'Transactions',
        { account: { iban: account.iban, currency: account.currency }, range: to === undefined ? { from } : { from, to } },
        CALL_TICKET_SECONDS,
      );
      const outcome = await callRefresh('transactions', ticket, (api) => api.transactions({ ticket: ticket.jwt, connectionData: decode(connectionData), userPresent }));
      if (outcome.kind !== 'ok') return { ...outcome, connectionData };
      const newest = outcome.connectionData === undefined ? connectionData : encode(outcome.connectionData);
      try {
        // `null` is a legal answer of the library (no transactions); it is stored as an empty list.
        const payload = outcome.payload ?? [];
        const { entries, pending } = mapTransactions(payload);
        return { kind: 'fetched', entries, pending, raw: new TextEncoder().encode(JSON.stringify(payload)), connectionData: newest };
      } catch (error) {
        report('transactions', 'provider_error', describeError(error), ticket);
        return { ...failure('provider_error'), connectionData: newest };
      }
    },

    async fetchBalance({ connectionData, account, userPresent, signal }): Promise<BalanceOutcome> {
      if (signal?.aborted === true) return { ...failure('provider_error'), connectionData };
      const ticket = ticketFor('Balances', null, CALL_TICKET_SECONDS);
      const outcome = await callRefresh('balances', ticket, (api) =>
        api.balances({ ticket: ticket.jwt, connectionData: decode(connectionData), account: { iban: account.iban, currency: account.currency }, userPresent }),
      );
      if (outcome.kind !== 'ok') return { ...outcome, connectionData };
      const newest = outcome.connectionData === undefined ? connectionData : encode(outcome.connectionData);
      try {
        return { kind: 'balance', ...mapBookedBalance(outcome.payload, account), connectionData: newest };
      } catch (error) {
        report('balances', 'provider_error', describeError(error), ticket);
        return { ...failure('provider_error'), connectionData: newest };
      }
    },
  };
}
