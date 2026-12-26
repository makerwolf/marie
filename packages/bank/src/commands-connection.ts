/**
 * Connecting a bank account to its bank through a provider (ADR-0032, sections 1, 2, 4 and 5; slice 2a: the server side of connecting).
 * Country-neutral and free of network code: the provider arrives as a `BankConnection` through the options, and so does the sealer of the
 * connection data and the runner that gates the calls to the provider.
 *
 * Scopes: `bank:read` (`bank_connection.search_banks`, `bank_connection.list`) and `bank:write` (`start`, `renew`, `continue`, `end`). The search and the
 * writing commands are for people only: the step ends in the person's online banking, and an agent must not start or finish it.
 *
 * Where the organization has no key of its YAXI account (`bank_fetch_key.set`) or the installation has no options, every command but `bank_connection.list` and
 * `bank_connection.end` is refused with `bank_fetch_off`; the provider is found per organization inside the handler (`resolveBankFetch`). Ending needs no provider: it only clears the sealed connection data, so it works whatever the setting is now.
 *
 * The provider calls run inside the command's transaction (the executor opens it before the handler). `ExternalCallRunner` is the
 * gate of the server (a capped number of slots, a deadline); `busy` and `deadline` become failure reasons, not exceptions. Connection
 * data, flow handles and the redirect address never reach an output, the audit log or a log line: the redirect address goes to the
 * browser only, and `auditOutput` leaves it out of the log.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { BANK_ACCOUNT_STORE, type BankAccount } from '@marie/ledger';
import { z } from 'zod';
import { isSafeRedirectUrl, type AccountAtBank, type BankConnection, type BankConnectionFailure, type ConnectStep } from './connection.js';
import { BANK_FETCH_KEY_STORE, resolveBankFetch, type BankFetchKey, type BankFetchKeySealer, type ResolvedBankFetch } from './fetch-key.js';
import { BANK_CONNECTION_STORE, type BankConnectionRecord, type BankConnectionRepository, type BankProvider } from './connection-repository.js';
import { BankError } from './repository.js';
import { requireBankAccount } from './transactions.js';

const id = z.uuid();
const isoDate = z.iso.date();

/** How long the consent of the bank lasts at most (ADR-0032, section 5). */
export const CONSENT_DAYS = 180;
/** A started connection waits this long for the person to come back from the bank. */
export const CONNECT_FLOW_MINUTES = 15;
/** The longest a call to the provider may take. */
export const PROVIDER_DEADLINE_MS = 45_000;

/** Seals the connection data for storage; the associated data names what it belongs to. */
export interface BankConnectionSealer {
  seal(connectionData: string, scope: { readonly organizationId: string; readonly bankAccountId: string }): Uint8Array;
  /** The counterpart of `seal` with the same associated data. Throws for a value that does not open (another key, another account). */
  open(sealed: Uint8Array, scope: { readonly organizationId: string; readonly bankAccountId: string }): string;
}

/** Runs a call to the provider in a free slot with a deadline. Rejects with an `Error` whose `code` is `busy` or `deadline`; other errors pass through. The call gets the signal that is aborted at the deadline. */
export interface ExternalCallRunner {
  run<T>(call: (signal?: AbortSignal) => Promise<T>): Promise<T>;
}

export interface BankConnectionCommandOptions {
  readonly provider: BankProvider;
  /**
   * The provider for the key of one organization (ADR-0032, section 1: the key is entered by a person per organization, no longer set in the environment).
   * The server builds the adapter and may keep what it built; this package knows no network code.
   */
  readonly connectionFor: (key: BankFetchKey) => BankConnection;
  /**
   * An adapter for a key that is only being checked (`bank_fetch_key.set`): the server keeps none of it, so a key that fails does not push another
   * organization's adapter and its running connect flow out of the memory. Without it `connectionFor` is used.
   */
  readonly checkConnectionFor?: (key: BankFetchKey) => BankConnection;
  /** Seals the secret of the key of an organization for storage. */
  readonly keySealer: BankFetchKeySealer;
  /** Which environment of the provider this installation talks to (a setting of the installation); shown next to the key. */
  readonly environment: 'production' | 'integration';
  readonly sealer: BankConnectionSealer;
  readonly external: ExternalCallRunner;
  /** The public origin of this installation (`https://marie.example`, no path); read when a connection is started. */
  readonly origin: () => string;
}

/** Why a step of connecting failed: the provider's reasons, and what the server adds. */
export type ConnectFailureReason = BankConnectionFailure | 'busy' | 'deadline' | 'account_not_found';

const failureReasons = ['canceled', 'unsupported_bank', 'expired', 'needs_person', 'limit_reached', 'period_out_of_bounds', 'credentials_refused', 'provider_error', 'busy', 'deadline', 'account_not_found'] as const satisfies readonly ConnectFailureReason[];

export const failureOutput = z.object({ reason: z.enum(failureReasons), /** Text of the bank or the provider meant for the person, or of MARIE. */ message: z.string().nullable() });

export const connectionOutput = z.object({
  id,
  bankAccountId: id,
  provider: z.enum(['yaxi']),
  bankName: z.string(),
  status: z.enum(['active', 'needs_person', 'ended']),
  fetchedFrom: isoDate,
  consentUntil: isoDate,
  lastDay: isoDate.nullable(),
  /** What the last fetch did: when and a short code (fetched, nothing_new, or the reason it failed); null before the first fetch. */
  lastFetchAt: z.string().nullable(),
  lastFetchResult: z.string().nullable(),
  /** The newest booking date ever fetched; null before the first fetch that stored something. */
  lastBookingDate: isoDate.nullable(),
});

/** What a connection shows: never the connection data and never the account as the bank names it. */
function toConnection(record: BankConnectionRecord): z.output<typeof connectionOutput> {
  return {
    id: record.id,
    bankAccountId: record.bankAccountId,
    provider: record.provider,
    bankName: record.bankName,
    status: record.status,
    fetchedFrom: record.fetchedFrom,
    consentUntil: record.consentUntil,
    lastDay: record.lastDay,
    lastFetchAt: record.lastFetchAt,
    lastFetchResult: record.lastFetchResult,
    lastBookingDate: record.lastBookingDate,
  };
}

const stepOutput = z.object({
  /** redirect: send the person to `redirectUrl`; waiting: call `bank_connection.continue` after `retryAfterSeconds`; connected: done; failed: see `failure`. */
  status: z.enum(['redirect', 'waiting', 'connected', 'failed']),
  /** True when the flow was a renewal (`bank_connection.renew`): `connected` then means the existing connection got new data and a new end of the consent. */
  renewed: z.boolean(),
  redirectUrl: z.string().nullable(),
  retryAfterSeconds: z.int().nullable(),
  connection: connectionOutput.nullable(),
  failure: failureOutput.nullable(),
});
type StepOutput = z.output<typeof stepOutput>;

const failed = (reason: ConnectFailureReason, message: string | null = null): StepOutput => ({ status: 'failed', renewed: false, redirectUrl: null, retryAfterSeconds: null, connection: null, failure: { reason, message } });

/** The redirect address belongs to the browser: it can carry the bank's session, so the audit log does not keep it. */
const auditStep = (output: StepOutput): unknown => ({ ...output, redirectUrl: output.redirectUrl === null ? null : '(not logged)' });

const normaliseIban = (iban: string): string => iban.replace(/\s+/gu, '').toUpperCase();

export function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface PendingFlow {
  flow: string;
  readonly bankId: string;
  readonly bankName: string;
  readonly fetchedFrom: string;
  readonly startedBy: string;
  readonly startedAt: number;
  /** Set when the flow renews this connection instead of making a new one. */
  readonly renewConnectionId?: string;
}

export const isGateError = (error: unknown): error is Error & { code: 'busy' | 'deadline' } =>
  error instanceof Error && ((error as { code?: unknown }).code === 'busy' || (error as { code?: unknown }).code === 'deadline');

export const BUSY_MESSAGE = 'Too many calls to the bank provider are running at the moment. Try again in a minute.';
export const DEADLINE_MESSAGE = 'The bank provider did not answer in time. Try again.';

export function registerBankConnectionCommands(registry: CommandRegistry, options?: BankConnectionCommandOptions): void {
  /** Started connections wait here, by organization and bank account: in the memory of this process only. */
  const flows = new Map<string, PendingFlow>();
  /** The names of the banks the last searches listed, so that `start` can store the name next to the id. */
  const names = new Map<string, string>();
  const flowKey = (context: HandlerContext, bankAccountId: string): string => `${context.organizationId}:${bankAccountId}`;

  const sweep = (now: number): void => {
    for (const [key, flow] of flows) if (now - flow.startedAt > CONNECT_FLOW_MINUTES * 60_000) flows.delete(key);
  };

  /** Remembers a flow; the flow it replaces (a second start for the same account) is dropped at the provider's adapter too, so it does not wait for its timeout. */
  function keepFlow(on: ResolvedBankFetch, key: string, flow: PendingFlow): void {
    const old = flows.get(key);
    if (old !== undefined && old.flow !== flow.flow) on.connection.dropFlow?.(old.flow);
    flows.set(key, flow);
  }

  /** A call to the provider through the gate. `busy`, `deadline` and an error of the provider become a failure, never an exception. */
  async function callProvider<T>(on: ResolvedBankFetch, call: (signal?: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: ConnectFailureReason; message: string | null }> {
    try {
      return { ok: true, value: await on.external.run(call) };
    } catch (error) {
      if (isGateError(error)) return { ok: false, reason: error.code, message: error.code === 'busy' ? BUSY_MESSAGE : DEADLINE_MESSAGE };
      // The text of an error of the provider is not passed on: it is not written for the person and may quote what was sent.
      return { ok: false, reason: 'provider_error', message: null };
    }
  }

  /** Turns a step of the provider into the output; keeps or drops the flow; stores the connection when it is done. */
  async function handleStep(on: ResolvedBankFetch, step: ConnectStep, started: Omit<PendingFlow, 'flow'>, account: BankAccount, context: HandlerContext): Promise<StepOutput> {
    const key = flowKey(context, account.id);
    switch (step.kind) {
      case 'redirect':
        // The address goes to the person's browser: only a safe one is passed on (the adapter checks too; this is the second line).
        if (!isSafeRedirectUrl(step.url)) {
          // The provider's own flow state would otherwise stay in the adapter for good.
          on.connection.dropFlow?.(step.flow);
          flows.delete(key);
          return failed('provider_error');
        }
        keepFlow(on, key, { ...started, flow: step.flow });
        return { status: 'redirect', renewed: false, redirectUrl: step.url, retryAfterSeconds: null, connection: null, failure: null };
      case 'waiting':
        keepFlow(on, key, { ...started, flow: step.flow });
        return { status: 'waiting', renewed: false, redirectUrl: null, retryAfterSeconds: step.retryAfterSeconds, connection: null, failure: null };
      case 'failed':
        flows.delete(key);
        return failed(step.reason, step.message);
      case 'connected': {
        flows.delete(key);
        if (started.renewConnectionId !== undefined) return finishRenewal(on, step.accounts, step.connectionData, started.renewConnectionId, account, context);
        const currency = account.currency.toUpperCase();
        const found = account.iban === null ? undefined : step.accounts.find((candidate) => normaliseIban(candidate.iban) === normaliseIban(account.iban ?? '') && candidate.currency.toUpperCase() === currency);
        if (found === undefined) {
          return failed('account_not_found', `None of the accounts the bank reported has the IBAN and the currency of the bank account "${account.name}". Nothing was kept.`);
        }
        const store = context.tx.get(BANK_CONNECTION_STORE);
        if ((await store.findOpen(account.id)) !== undefined) throw new BankError('bank_connection_exists', 'This bank account has a connection already. End it first.');
        const record = await store.insert({
          bankAccountId: account.id,
          provider: on.provider,
          providerBankId: started.bankId,
          bankName: started.bankName,
          iban: found.iban,
          currency: found.currency,
          connectionSealed: on.sealer.seal(step.connectionData, { organizationId: context.organizationId, bankAccountId: account.id }),
          fetchedFrom: started.fetchedFrom,
          consentUntil: addDays(context.now.toISOString().slice(0, 10), CONSENT_DAYS),
        });
        return { status: 'connected', renewed: false, redirectUrl: null, retryAfterSeconds: null, connection: toConnection(record), failure: null };
      }
    }
  }

  /**
   * The person confirmed again at the bank. The account the connection is bound to (IBAN and currency as the bank named them) must be among the
   * accounts the bank reports now; otherwise nothing changes. On success the connection data is replaced and the consent runs 180 days from today.
   */
  async function finishRenewal(on: ResolvedBankFetch, accounts: readonly AccountAtBank[], connectionData: string, connectionId: string, account: BankAccount, context: HandlerContext): Promise<StepOutput> {
    const store = context.tx.get(BANK_CONNECTION_STORE);
    const open = await store.findOpen(account.id);
    if (open === undefined || open.id !== connectionId) return failed('expired', 'The connection changed while the renewal was open. Start it again.');
    const found = accounts.find((candidate) => normaliseIban(candidate.iban) === normaliseIban(open.iban) && candidate.currency.toUpperCase() === open.currency.toUpperCase());
    if (found === undefined) {
      return failed('account_not_found', `None of the accounts the bank reported has the IBAN and the currency of the connection of the bank account "${account.name}". The connection was not changed.`);
    }
    const record = await store.renew(open.id, {
      at: context.now,
      connectionSealed: on.sealer.seal(connectionData, { organizationId: context.organizationId, bankAccountId: account.id }),
      consentUntil: addDays(context.now.toISOString().slice(0, 10), CONSENT_DAYS),
    });
    return { status: 'connected', renewed: true, redirectUrl: null, retryAfterSeconds: null, connection: toConnection(record), failure: null };
  }

  async function requireConnectable(context: HandlerContext, bankAccountId: string): Promise<BankAccount> {
    const account = await requireBankAccount(context, bankAccountId);
    if (account.iban === null) {
      throw new BankError('bank_account_iban_missing', `The bank account "${account.name}" has no IBAN. Enter it (bank_account.update) before connecting the bank: the connection is bound to the account by its IBAN.`);
    }
    if ((await context.tx.get(BANK_CONNECTION_STORE).findOpen(bankAccountId)) !== undefined) {
      throw new BankError('bank_connection_exists', `The bank account "${account.name}" has a connection already. End it (bank_connection.end) before connecting again.`);
    }
    return account;
  }

  async function requireRenewable(context: HandlerContext, bankAccountId: string): Promise<BankAccount> {
    const account = await requireBankAccount(context, bankAccountId);
    if ((await context.tx.get(BANK_CONNECTION_STORE).findOpen(bankAccountId)) === undefined) {
      throw new BankError('unknown_bank_connection', 'This bank account has no connection that is not ended.');
    }
    return account;
  }

  registry.register(
    defineCommand({
      name: 'bank_connection.search_banks',
      description:
        'Search the banks the provider can connect to by name, BIC or bank code (people only). Each listing has the provider id (bankId for bank_connection.start), the name, the country, whether the person signs in at the bank\'s own page (redirect: only these can be connected) and whether the provider marks it as beta. ' +
        'Refused with bank_fetch_off where the organization has not entered its YAXI key. A failure (busy, deadline, provider_error) is in `failure`, not an error.',
      input: z.object({ term: z.string().trim().min(2).max(100) }),
      output: z.object({
        banks: z.array(z.object({ id: z.string(), name: z.string(), country: z.string().nullable(), redirect: z.boolean(), beta: z.boolean() })),
        failure: failureOutput.nullable(),
      }),
      // The scope of starting a connection, not `bank:read`: a search is a call on the operator's account with the provider, which an advisor must not trigger.
      scope: 'bank_connections:write',
      // A read in this scope makes it a mixed one (`roleScopes` then leaves it out of both advisor roles as a whole, which is what is wanted here).
      risk: 'read',
      // People only: every search is a call on the operator's account with the provider, and only a person connects a bank.
      actors: ['user'],
      auditOutput: (output) => ({ banks: output.banks.length, failure: output.failure }),
      handler: async (input, context) => {
        const on = await resolveBankFetch(options, context);
        const result = await callProvider(on, (signal) => on.connection.searchBanks(input.term, signal));
        if (!result.ok) return { banks: [], failure: { reason: result.reason, message: result.message } };
        const banks = result.value.slice(0, 100);
        if (names.size > 2000) names.clear();
        for (const bank of banks) names.set(bank.id, bank.name);
        return { banks: banks.map(({ id: bankId, name, country, redirect, beta }) => ({ id: bankId, name, country, redirect, beta })), failure: null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_connection.start',
      description:
        'Start connecting a bank account to its bank (people only; the step ends in the person\'s online banking). bankId comes from bank_connection.search_banks, fetchedFrom is the first booking day the fetch is the source for (statement files then cover the days before it). ' +
        'Returns status redirect with the address to send the person to; the bank sends them back to <origin>/bank/connection/return?account=<bankAccountId>, where bank_connection.continue finishes it. ' +
        'Refused when the account already has a connection that is not ended (bank_connection_exists) or has no IBAN. A started connection waits 15 minutes in the memory of the server.',
      input: z.object({ bankAccountId: id, bankId: z.string().trim().min(1).max(200), fetchedFrom: isoDate }),
      output: stepOutput,
      scope: 'bank_connections:write',
      risk: 'draft',
      inverse: 'bank_connection.end',
      actors: ['user'],
      auditOutput: auditStep,
      handler: async (input, context) => {
        const on = await resolveBankFetch(options, context);
        const account = await requireConnectable(context, input.bankAccountId);
        sweep(context.now.getTime());
        const started = { bankId: input.bankId, bankName: names.get(input.bankId) ?? input.bankId, fetchedFrom: input.fetchedFrom, startedBy: context.actor.id, startedAt: context.now.getTime() };
        const returnUrl = `${on.origin().replace(/\/+$/u, '')}/bank/connection/return?account=${account.id}`;
        // A new start replaces a connection that was started before and not finished.
        flows.delete(flowKey(context, account.id));
        const result = await callProvider(on, () => on.connection.startConnection({ bankId: input.bankId, returnUrl }));
        if (!result.ok) return failed(result.reason, result.message);
        return handleStep(on, result.value, started, account, context);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_connection.renew',
      description:
        'Renew the connection of a bank account (people only; the step ends in the person\'s online banking). Works while the connection is active or the bank asks for the person again (needs_person): ' +
        'it goes to the same bank like bank_connection.start, and bank_connection.continue finishes it. The account as the bank named it must be among the accounts the bank reports, else account_not_found and nothing changes. ' +
        'On success the connection data is replaced, the status is active, the consent runs 180 days from today and the first day of the fetch stays. Refused with unknown_bank_connection when the account has no connection that is not ended.',
      input: z.object({ bankAccountId: id }),
      output: stepOutput,
      scope: 'bank_connections:write',
      // The connection data it replaces cannot be brought back, so there is no inverse.
      risk: 'irreversible',
      actors: ['user'],
      auditOutput: auditStep,
      handler: async (input, context) => {
        const on = await resolveBankFetch(options, context);
        const account = await requireRenewable(context, input.bankAccountId);
        const open = await context.tx.get(BANK_CONNECTION_STORE).findOpen(account.id);
        if (open === undefined) throw new BankError('unknown_bank_connection', 'This bank account has no connection that is not ended.');
        sweep(context.now.getTime());
        const started = { bankId: open.providerBankId, bankName: open.bankName, fetchedFrom: open.fetchedFrom, startedBy: context.actor.id, startedAt: context.now.getTime(), renewConnectionId: open.id };
        const returnUrl = `${on.origin().replace(/\/+$/u, '')}/bank/connection/return?account=${account.id}`;
        flows.delete(flowKey(context, account.id));
        const result = await callProvider(on, () => on.connection.startConnection({ bankId: open.providerBankId, returnUrl }));
        if (!result.ok) return failed(result.reason, result.message);
        return handleStep(on, result.value, started, account, context);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_connection.continue',
      description:
        'Continue a started connection after the person came back from the bank (people only, the person who started it). Returns status waiting (call again after retryAfterSeconds), redirect (send the person to the address again), ' +
        'connected (the connection is stored; the account is the one of this bank account by IBAN and currency) or failed (failure.reason and failure.message). ' +
        'With no matching account the reason is account_not_found and nothing is kept. It also finishes a renewal started with bank_connection.renew (the output then has renewed true). A connection that was not started, took longer than 15 minutes or was lost by a restart is failed with reason expired.',
      input: z.object({ bankAccountId: id }),
      output: stepOutput,
      scope: 'bank_connections:write',
      risk: 'draft',
      inverse: 'bank_connection.end',
      actors: ['user'],
      auditOutput: auditStep,
      handler: async (input, context) => {
        const on = await resolveBankFetch(options, context);
        // A renewal finishes on a connection that exists; a new connection needs one that does not.
        const renewing = flows.get(flowKey(context, input.bankAccountId))?.renewConnectionId !== undefined;
        const account = renewing ? await requireRenewable(context, input.bankAccountId) : await requireConnectable(context, input.bankAccountId);
        sweep(context.now.getTime());
        const pending = flows.get(flowKey(context, account.id));
        if (pending === undefined) return failed('expired', 'No connection was started for this bank account, it took longer than 15 minutes, or the server was restarted. Start it again.');
        if (pending.startedBy !== context.actor.id) return failed('expired', 'The connection was started by someone else. Start it again.');
        const { flow, ...started } = pending;
        const result = await callProvider(on, () => on.connection.continueConnection(flow));
        // A busy gate or a deadline keeps the flow: the person can try again.
        if (!result.ok) return failed(result.reason, result.message);
        return handleStep(on, result.value, started, account, context);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_connection.end',
      description:
        'End the connection of a bank account (people only): sets the last day the fetch was the source for (statement files take over after it) and clears the stored connection data. It cannot be taken back: connect again to fetch again. ' +
        'Works also without a key of the organization. Refused when the account has no connection that is not ended (unknown_bank_connection).',
      input: z.object({ bankAccountId: id, lastDay: isoDate }),
      output: z.object({ connection: connectionOutput }),
      scope: 'bank_connections:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (input, context) => {
        await requireBankAccount(context, input.bankAccountId);
        const store: BankConnectionRepository = context.tx.get(BANK_CONNECTION_STORE);
        const open = await store.findOpen(input.bankAccountId);
        if (open === undefined) throw new BankError('unknown_bank_connection', 'This bank account has no connection that is not ended.');
        flows.delete(flowKey(context, input.bankAccountId));
        return { connection: toConnection(await store.end(open.id, input.lastDay)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_connection.list',
      description:
        'Per bank account its connection (status, bank name, fetchedFrom, consentUntil, lastDay, lastFetchAt, lastFetchResult, lastBookingDate): the one that is not ended, else the newest ended one, else null. `available` says whether this organization has entered the key of its YAXI account (bank_fetch_key.get), without which the fetch is off. ' +
        'Never returns the connection data nor the IBAN as the bank names it.',
      input: z.object({}),
      output: z.object({ available: z.boolean(), accounts: z.array(z.object({ bankAccountId: id, connection: connectionOutput.nullable() })) }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (_input, context) => {
        const records = await context.tx.get(BANK_CONNECTION_STORE).list();
        const accounts = await context.tx.get(BANK_ACCOUNT_STORE).list();
        const current = (bankAccountId: string): BankConnectionRecord | undefined => {
          const mine = records.filter((record) => record.bankAccountId === bankAccountId);
          return mine.find((record) => record.status !== 'ended') ?? mine[0];
        };
        return {
          available: options !== undefined && (await context.tx.tryGet?.(BANK_FETCH_KEY_STORE)?.current()) !== undefined,
          accounts: accounts
            .map((account) => ({ bankAccountId: account.id, connection: current(account.id), active: account.active }))
            .filter((entry) => entry.active || entry.connection !== undefined)
            .map((entry) => ({ bankAccountId: entry.bankAccountId, connection: entry.connection === undefined ? null : toConnection(entry.connection) })),
        };
      },
    }),
  );
}
