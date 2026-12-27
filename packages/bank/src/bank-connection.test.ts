import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository, type BankAccount } from '@marie/ledger';
import { describe, expect, it } from 'vitest';
import { registerBankConnectionCommands, type BankConnectionCommandOptions } from './commands-connection.js';
import { BANK_CONNECTION_STORE, InMemoryBankConnectionRepository } from './connection-repository.js';
import { BANK_FETCH_KEY_STORE, InMemoryBankFetchKeyRepository, type BankFetchKeySealer } from './fetch-key.js';
import type { AccountAtBank, BankConnection, ConnectStep } from './connection.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const IBAN = 'FR1420041010050500013M02606';
const SECRET_DATA = 'connection-data-that-must-stay-secret';
const FLOW = 'flow-handle-that-must-stay-secret';
const BANK_URL = 'https://bank.example/login?session=bank-session-secret';

const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
const other: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
const at = (time: string): CommandContext['now'] => new Date(`2026-12-04T${time}Z`);
const context = (actor: Actor, now = at('10:00:00')): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now });

const account = (iban = IBAN, currency = 'EUR'): AccountAtBank => ({ iban, currency, name: 'Konto', ownerName: null, bic: null });

/** A provider that answers what the test queues up and records what it was asked. */
function fakeConnection(steps: ConnectStep[]) {
  const calls: string[] = [];
  const connection: BankConnection = {
    searchBanks: async (term) => {
      calls.push(`search:${term}`);
      return [{ id: 'bank-1', name: 'Banque Exemple', country: 'FR', redirect: true, beta: true }];
    },
    startConnection: async ({ bankId, returnUrl }) => {
      calls.push(`start:${bankId}:${returnUrl}`);
      return steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null };
    },
    continueConnection: async (flow) => {
      calls.push(`continue:${flow}`);
      return steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null };
    },
    fetchTransactions: async () => Promise.reject(new Error('not used')),
    fetchBalance: async () => Promise.reject(new Error('not used')),
  };
  return { connection, calls, steps };
}

const keySealer: BankFetchKeySealer = {
  seal: (secret) => new TextEncoder().encode(`key:${secret}`),
  open: (sealed) => new TextDecoder().decode(sealed).replace(/^key:/u, ''),
};

function setup(over: Partial<BankConnectionCommandOptions> | 'off' | 'nokey' = {}, steps: ConnectStep[] = []) {
  const fake = fakeConnection(steps);
  const banks = new InMemoryBankAccountRepository(async () => ({ oldSystemAfter: 0, fileOnOrBefore: 0, oldSystemStatements: 0 }));
  const connections = new InMemoryBankConnectionRepository();
  const keys = new InMemoryBankFetchKeyRepository();
  // The key of the organization (the in-memory save completes at once).
  if (over !== 'nokey') void keys.save('key-1', keySealer.seal('c2VjcmV0LWtleQ==', ORG));
  const sealed: Array<{ data: string; scope: unknown }> = [];
  const audit = new InMemoryAuditLog();
  const tx = new StoreRegistryHandle([
    [BANK_ACCOUNT_STORE, banks],
    [BANK_CONNECTION_STORE, connections],
    [BANK_FETCH_KEY_STORE, keys],
  ]);
  const unitOfWork: UnitOfWork = { run: (_context, work) => work({ audit, pending: new InMemoryPendingActionStore(), tx, newId: () => crypto.randomUUID(), actAs: () => undefined }) };
  const options: BankConnectionCommandOptions = {
    provider: 'yaxi',
    connectionFor: () => fake.connection,
    keySealer,
    environment: 'integration',
    sealer: {
      seal: (data, scope) => {
        sealed.push({ data, scope });
        return new TextEncoder().encode(`sealed:${data}`);
      },
      open: (sealed) => new TextDecoder().decode(sealed).replace(/^sealed:/u, ''),
    },
    external: { run: (call) => call() },
    origin: () => 'https://marie.example/',
    ...(over === 'off' || over === 'nokey' ? {} : over),
  };
  const registry = new CommandRegistry();
  registerBankConnectionCommands(registry, over === 'off' ? undefined : options);
  const addAccount = (extra: Partial<{ iban: string | null; currency: string }> = {}): Promise<BankAccount> =>
    banks.insert({ name: 'Girokonto', iban: extra.iban === undefined ? IBAN : extra.iban, currency: extra.currency ?? 'EUR', ledgerAccountId: crypto.randomUUID(), startDate: '2025-01-01', seamDate: null });
  const executor = new CommandExecutor({ registry, unitOfWork });
  return { ...fake, banks, connections, keys, sealed, audit, registry, addAccount, executor };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user, now = at('10:00:00')) => {
  const result = await env.executor.execute(name, input, context(actor, now));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

const redirect: ConnectStep = { kind: 'redirect', flow: FLOW, url: BANK_URL };
const connected = (accounts: AccountAtBank[] = [account()]): ConnectStep => ({ kind: 'connected', accounts, connectionData: SECRET_DATA });
const startInput = (bankAccountId: string) => ({ bankAccountId, bankId: 'bank-1', fetchedFrom: '2026-12-05' });

describe('connecting a bank account (ADR-0032, slice 2a)', () => {
  it('searches banks and lists them with the flags', async () => {
    const env = setup();
    const result = await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });
    expect(result).toEqual({ banks: [{ provider: 'yaxi', id: 'bank-1', name: 'Banque Exemple', country: 'FR', redirect: true, beta: true }], failure: null });
    expect(env.calls).toEqual(['search:Beispiel']);
  });

  it('registers scopes and risks as documented', () => {
    const env = setup();
    const byName = Object.fromEntries(env.registry.list().map((command) => [command.name, [command.scope, command.risk]]));
    expect(byName).toEqual({
      'bank_connection.search_banks': ['bank_connections:write', 'read'],
      'bank_connection.start': ['bank_connections:write', 'draft'],
      'bank_connection.renew': ['bank_connections:write', 'irreversible'],
      'bank_connection.continue': ['bank_connections:write', 'draft'],
      'bank_connection.end': ['bank_connections:write', 'irreversible'],
      'bank_connection.list': ['bank:read', 'read'],
    });
    expect(env.registry.problems()).toEqual([]);
  });

  it('does not pass on a redirect address that is not https (or http to this machine), and stores no flow for it', async () => {
    for (const url of ['javascript:alert(1)', 'http://bank.example/login', 'data:text/html,x', 'not a url']) {
      const env = setup({}, [{ kind: 'redirect', flow: FLOW, url }]);
      const bankAccount = await env.addAccount();
      await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });
      const started = await run(env, 'bank_connection.start', startInput(bankAccount.id));
      expect(started).toMatchObject({ status: 'failed', redirectUrl: null, failure: { reason: 'provider_error' } });
    }
  });

  it('lets the provider drop the flow whose redirect address was refused', async () => {
    const dropped: string[] = [];
    const base = fakeConnection([{ kind: 'redirect', flow: FLOW, url: 'javascript:alert(1)' }]);
    const env = setup({ connectionFor: () => ({ ...base.connection, dropFlow: (flow: string) => void dropped.push(flow) }) });
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    expect(dropped).toEqual([FLOW]);
  });

  it('starts with the return url of the server, and binds the account when the bank confirms', async () => {
    const env = setup({}, [redirect, connected([account('XX00OTHER'), account('FR14 2004 1010 0505 0001 3m02 606')])]);
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });

    const started = await run(env, 'bank_connection.start', startInput(bankAccount.id));
    expect(started).toEqual({ status: 'redirect', renewed: false, personReturns: true, redirectUrl: BANK_URL, retryAfterSeconds: null, connection: null, alsoRenewed: [], failure: null });
    expect(env.calls.at(-1)).toBe(`start:bank-1:https://marie.example/bank/connection/return?account=${bankAccount.id}`);

    const done = await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id }, user, at('10:05:00'));
    expect(done['status']).toBe('connected');
    expect(done['connection']).toEqual({
      id: expect.any(String),
      bankAccountId: bankAccount.id,
      provider: 'yaxi',
      bankName: 'Banque Exemple',
      status: 'active',
      fetchedFrom: '2026-12-05',
      consentUntil: '2027-06-02',
      lastDay: null,
      lastFetchAt: null,
      lastFetchResult: null,
      lastBookingDate: null,
    });
    // the account as the bank wrote it, and the data sealed for this organization and bank account
    const stored = env.connections.all()[0];
    expect(stored?.iban).toBe('FR14 2004 1010 0505 0001 3m02 606');
    expect(new TextDecoder().decode(stored?.connectionSealed ?? new Uint8Array())).toBe(`sealed:${SECRET_DATA}`);
    expect(env.sealed).toEqual([{ data: SECRET_DATA, scope: { organizationId: ORG, bankAccountId: bankAccount.id } }]);
    expect(env.calls.at(-1)).toBe(`continue:${FLOW}`);
  });

  it('returns waiting with the delay, and redirect again, from continue', async () => {
    const env = setup({}, [redirect, { kind: 'waiting', flow: FLOW, retryAfterSeconds: 3 }, { kind: 'redirect', flow: FLOW, url: 'https://bank.example/again' }, connected()]);
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'waiting', retryAfterSeconds: 3 });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'redirect', redirectUrl: 'https://bank.example/again' });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'connected' });
  });

  it('keeps nothing when no account of the bank has the IBAN and the currency (also when only the currency differs)', async () => {
    for (const reported of [[account('DE89370400440532013000')], [account(IBAN, 'USD')]]) {
      const env = setup({}, [redirect, connected(reported)]);
      const bankAccount = await env.addAccount();
      await run(env, 'bank_connection.start', startInput(bankAccount.id));
      const result = await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
      expect(result).toMatchObject({ status: 'failed', connection: null, failure: { reason: 'account_not_found' } });
      expect(env.connections.all()).toEqual([]);
      expect(env.sealed).toEqual([]);
      // the flow is gone: the next continue says so
      expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ failure: { reason: 'expired' } });
    }
  });

  it('passes a failure of the provider on as a result', async () => {
    const env = setup({}, [redirect, { kind: 'failed', reason: 'canceled', message: 'Abgebrochen' }]);
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'failed', failure: { reason: 'canceled', message: 'Abgebrochen' } });
    const unsupported = setup({}, [{ kind: 'failed', reason: 'unsupported_bank', message: null }]);
    const second = await unsupported.addAccount();
    expect(await run(unsupported, 'bank_connection.start', startInput(second.id))).toMatchObject({ status: 'failed', failure: { reason: 'unsupported_bank' } });
  });

  it('refuses everything but list and end when the installation has no fetch', async () => {
    const env = setup('off');
    const bankAccount = await env.addAccount();
    for (const [name, input] of [
      ['bank_connection.search_banks', { term: 'Beispiel' }],
      ['bank_connection.start', startInput(bankAccount.id)],
      ['bank_connection.renew', { bankAccountId: bankAccount.id }],
      ['bank_connection.continue', { bankAccountId: bankAccount.id }],
    ] as const) {
      expect(await refused(env, name, input), name).toMatchObject({ reason: 'domain_error', code: 'bank_fetch_off' });
    }
    expect(await run(env, 'bank_connection.list', {})).toEqual({ available: false, providers: [], accounts: [{ bankAccountId: bankAccount.id, connection: null }] });
    expect(await refused(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' })).toMatchObject({ code: 'unknown_bank_connection' });
  });

  it('refuses the same commands for an organization without a key, and lists the fetch as not available', async () => {
    const env = setup('nokey');
    const bankAccount = await env.addAccount();
    for (const [name, input] of [
      ['bank_connection.search_banks', { term: 'Beispiel' }],
      ['bank_connection.start', startInput(bankAccount.id)],
      ['bank_connection.renew', { bankAccountId: bankAccount.id }],
      ['bank_connection.continue', { bankAccountId: bankAccount.id }],
    ] as const) {
      expect(await refused(env, name, input), name).toMatchObject({ reason: 'domain_error', code: 'bank_fetch_off' });
    }
    expect(env.calls).toEqual([]);
    expect(await run(env, 'bank_connection.list', {})).toMatchObject({ available: false });
    await env.keys.save('key-1', keySealer.seal('c2VjcmV0LWtleQ==', ORG));
    expect(await run(env, 'bank_connection.list', {})).toMatchObject({ available: true });
  });

  it('opens the secret of the key for the factory and hands it nothing else', async () => {
    const seen: Array<{ keyId: string; secret: string }> = [];
    const env = setup({ connectionFor: (key) => (seen.push(key), fakeConnection([]).connection) });
    await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });
    expect(seen).toEqual([{ keyId: 'key-1', secret: 'c2VjcmV0LWtleQ==', organizationId: ORG }]);
  });

  it('is for people only: an agent cannot search, start, continue or end', async () => {
    const env = setup({}, [redirect]);
    const bankAccount = await env.addAccount();
    for (const [name, input] of [
      ['bank_connection.search_banks', { term: 'bank' }],
      ['bank_connection.start', startInput(bankAccount.id)],
      ['bank_connection.renew', { bankAccountId: bankAccount.id }],
      ['bank_connection.continue', { bankAccountId: bankAccount.id }],
      ['bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' }],
    ] as const) {
      expect(await refused(env, name, input, agent), name).toMatchObject({ reason: 'forbidden' });
    }
    expect(env.calls).toEqual([]);
    expect(env.registry.listFor(agent.scopes, { actorType: 'agent' }).map((command) => command.name)).toEqual(['bank_connection.list']);
  });

  it('refuses a second connection, a bad date and an account without an IBAN', async () => {
    const env = setup({}, [redirect, connected(), redirect]);
    const bankAccount = await env.addAccount();
    expect(await refused(env, 'bank_connection.start', { ...startInput(bankAccount.id), fetchedFrom: '05.12.2026' })).toMatchObject({ reason: 'invalid_input' });
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
    expect(await refused(env, 'bank_connection.start', startInput(bankAccount.id))).toMatchObject({ code: 'bank_connection_exists' });
    expect(await refused(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ code: 'bank_connection_exists' });

    const noIban = await env.addAccount({ iban: null });
    expect(await refused(env, 'bank_connection.start', startInput(noIban.id))).toMatchObject({ code: 'bank_account_iban_missing' });
    expect(await refused(env, 'bank_connection.start', startInput(crypto.randomUUID()))).toMatchObject({ code: 'unknown_bank_account' });
  });

  it('lets a started connection expire after 15 minutes, and a restart or another person lose it', async () => {
    const env = setup({}, [redirect, redirect]);
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id }, other)).toMatchObject({ failure: { reason: 'expired' } });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id }, user, at('10:16:00'))).toMatchObject({ failure: { reason: 'expired' } });
    expect(env.calls.filter((call) => call.startsWith('continue:'))).toEqual([]);
    // never started (a fresh process)
    const fresh = setup({});
    expect(await run(fresh, 'bank_connection.continue', { bankAccountId: (await fresh.addAccount()).id })).toMatchObject({ failure: { reason: 'expired' } });
  });

  it('turns a busy gate and a deadline into failure reasons and keeps the flow', async () => {
    let mode: 'ok' | 'busy' | 'deadline' = 'ok';
    const external = {
      run: async <T>(call: () => Promise<T>): Promise<T> => {
        if (mode !== 'ok') throw Object.assign(new Error('gate'), { code: mode });
        return call();
      },
    };
    const env = setup({ external }, [redirect, connected()]);
    const bankAccount = await env.addAccount();
    mode = 'busy';
    expect(await run(env, 'bank_connection.start', startInput(bankAccount.id))).toMatchObject({ status: 'failed', failure: { reason: 'busy' } });
    expect(await run(env, 'bank_connection.search_banks', { term: 'Beispiel' })).toMatchObject({ banks: [], failure: { reason: 'busy' } });
    mode = 'ok';
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    mode = 'deadline';
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'failed', failure: { reason: 'deadline' } });
    mode = 'ok';
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'connected' });
  });

  it('turns an unexpected error of the provider into provider_error without its text', async () => {
    const env = setup({ connectionFor: () => ({ ...fakeConnection([]).connection, searchBanks: async () => Promise.reject(new Error('ticket-secret leaked in a message')) }) });
    const result = await run(env, 'bank_connection.search_banks', { term: 'Beispiel' });
    expect(result).toEqual({ banks: [], failure: { reason: 'provider_error', message: null } });
  });

  it('ends a connection with its last day, clears the data and allows a new one', async () => {
    const env = setup({}, [redirect, connected(), redirect, connected()]);
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
    const ended = await run(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' });
    expect(ended['connection']).toMatchObject({ status: 'ended', lastDay: '2026-12-31' });
    expect(env.connections.all()[0]?.connectionSealed).toBeNull();
    expect(await refused(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' })).toMatchObject({ code: 'unknown_bank_connection' });
    expect(await refused(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: 'x' })).toMatchObject({ reason: 'invalid_input' });

    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
    const list = await run(env, 'bank_connection.list', {});
    expect(list).toEqual({ available: true, providers: ['yaxi'], accounts: [{ bankAccountId: bankAccount.id, connection: expect.objectContaining({ status: 'active', lastDay: null }) }] });
  });

  it('never shows connection data, the flow handle, the bank-named account or the redirect address outside the redirect result and never in the audit log', async () => {
    const env = setup({}, [redirect, connected([account('FR14 2004 1010 0505 0001 3m02 606')])]);
    const bankAccount = await env.addAccount();
    const outputs = [
      await run(env, 'bank_connection.start', startInput(bankAccount.id)),
      await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id }),
      await run(env, 'bank_connection.list', {}),
      await run(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' }),
    ];
    const shown = JSON.stringify(outputs.slice(1));
    for (const secret of [SECRET_DATA, FLOW, 'bank-session-secret', '3m02', 'sealed:']) expect(shown).not.toContain(secret);
    expect(JSON.stringify(outputs[0])).not.toContain(SECRET_DATA);
    expect(JSON.stringify(outputs[0])).not.toContain(FLOW);

    const logged = JSON.stringify(env.audit.events(ORG));
    for (const secret of [SECRET_DATA, FLOW, 'bank-session-secret', '3m02']) expect(logged).not.toContain(secret);
  });
});

describe('renewing a connection (ADR-0032, slice 4)', () => {
  const NEW_DATA = 'renewed-connection-data';
  const renewed = (accounts: AccountAtBank[] = [account()]): ConnectStep => ({ kind: 'connected', accounts, connectionData: NEW_DATA });

  /** An account with a connection that is active, or asks for the person (the record is set the way a failed fetch leaves it). */
  async function connectedAccount(env: Env, asking = false) {
    const bankAccount = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
    const first = env.connections.all()[0];
    if (asking && first !== undefined) await env.connections.recordFetch(first.id, { at: new Date('2026-12-04T09:00:00Z'), result: 'needs_person', status: 'needs_person' });
    return bankAccount;
  }

  it('takes a connection that asks for the person back to active with new data and a new end of the consent', async () => {
    const env = setup({}, [redirect, connected(), redirect, renewed()]);
    const bankAccount = await connectedAccount(env, true);
    expect(env.connections.all()[0]?.status).toBe('needs_person');

    const later = new Date('2027-01-10T08:00:00Z');
    const laterContext = (minutes: number): CommandContext => ({ actor: user, channel: 'api', organizationId: ORG, now: new Date(later.getTime() + minutes * 60_000) });
    const started = (await env.executor.execute('bank_connection.renew', { bankAccountId: bankAccount.id }, laterContext(0))) as { output: unknown };
    expect(started.output).toEqual({ status: 'redirect', renewed: false, personReturns: true, redirectUrl: BANK_URL, retryAfterSeconds: null, connection: null, alsoRenewed: [], failure: null });
    // the same bank, the same return page
    expect(env.calls.at(-1)).toBe(`start:bank-1:https://marie.example/bank/connection/return?account=${bankAccount.id}`);
    // nothing changes before the bank confirms
    expect(env.connections.all()[0]?.status).toBe('needs_person');

    const done = await env.executor.execute('bank_connection.continue', { bankAccountId: bankAccount.id }, laterContext(5));
    expect(done).toMatchObject({ status: 'executed', output: { status: 'connected', renewed: true, connection: { status: 'active', fetchedFrom: '2026-12-05', consentUntil: '2027-07-09', lastFetchResult: 'renewed' } } });
    expect(env.connections.all()).toHaveLength(1);
    expect(new TextDecoder().decode(env.connections.all()[0]?.connectionSealed ?? new Uint8Array())).toBe(`sealed:${NEW_DATA}`);
    expect(JSON.stringify(done)).not.toContain(NEW_DATA);
  });

  it('also renews an active connection, before the consent ends', async () => {
    const env = setup({}, [redirect, connected(), redirect, renewed()]);
    const bankAccount = await connectedAccount(env);
    await run(env, 'bank_connection.renew', { bankAccountId: bankAccount.id });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'connected', renewed: true });
    expect(env.connections.all()[0]?.status).toBe('active');
  });

  it('changes nothing when the bank does not report the account of the connection', async () => {
    const env = setup({}, [redirect, connected(), redirect, renewed([account('DE89370400440532013000')])]);
    const bankAccount = await connectedAccount(env, true);
    const before = env.connections.all()[0];
    await run(env, 'bank_connection.renew', { bankAccountId: bankAccount.id });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ status: 'failed', renewed: false, failure: { reason: 'account_not_found' } });
    expect(env.connections.all()).toEqual([before]);
    // the flow is gone: a continue is a plain one now, and the account has a connection
    expect(await refused(env, 'bank_connection.continue', { bankAccountId: bankAccount.id })).toMatchObject({ code: 'bank_connection_exists' });
  });

  it('is refused for an agent, without a connection, and for an ended one; start still refuses an open connection', async () => {
    const env = setup({}, [redirect, connected()]);
    const bankAccount = await env.addAccount();
    expect(await refused(env, 'bank_connection.renew', { bankAccountId: bankAccount.id })).toMatchObject({ code: 'unknown_bank_connection' });
    await run(env, 'bank_connection.start', startInput(bankAccount.id));
    await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id });
    expect(await refused(env, 'bank_connection.renew', { bankAccountId: bankAccount.id }, agent)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'bank_connection.start', startInput(bankAccount.id))).toMatchObject({ code: 'bank_connection_exists' });
    await run(env, 'bank_connection.end', { bankAccountId: bankAccount.id, lastDay: '2026-12-31' });
    expect(await refused(env, 'bank_connection.renew', { bankAccountId: bankAccount.id })).toMatchObject({ code: 'unknown_bank_connection' });
  });

  it('is finished by the person who started it only', async () => {
    const env = setup({}, [redirect, connected(), redirect, renewed()]);
    const bankAccount = await connectedAccount(env, true);
    await run(env, 'bank_connection.renew', { bankAccountId: bankAccount.id });
    expect(await run(env, 'bank_connection.continue', { bankAccountId: bankAccount.id }, other)).toMatchObject({ status: 'failed', failure: { reason: 'expired' } });
    expect(env.connections.all()[0]?.status).toBe('needs_person');
  });
});

describe('another account at the same bank (ADR-0032, section 5: a new consent may replace the old one)', () => {
  const OTHER_IBAN = 'DE89370400440532013000';
  const decode = (sealed: Uint8Array | null | undefined): string => new TextDecoder().decode(sealed ?? new Uint8Array());

  /** The first account is connected; the steps after it are what the second flow gets. */
  async function connectedFirst(steps: ConnectStep[], replaces = true, bankId = 'bank-1') {
    const fake = fakeConnection([redirect, connected(), redirect, ...steps]);
    const env = setup({ connectionFor: () => ({ ...fake.connection, ...(replaces && { newConsentMayReplaceOld: true }) }) });
    const first = await env.addAccount();
    await run(env, 'bank_connection.start', startInput(first.id));
    await run(env, 'bank_connection.continue', { bankAccountId: first.id });
    const second = await env.addAccount({ iban: OTHER_IBAN });
    await run(env, 'bank_connection.start', { ...startInput(second.id), bankId });
    const done = await run(env, 'bank_connection.continue', { bankAccountId: second.id }, user, at('10:05:00'));
    return { env, first, second, done, kept: await env.connections.findOpen(first.id) };
  }
  const answer = (accounts: AccountAtBank[]): ConnectStep => ({ kind: 'connected', accounts, connectionData: 'new-consent' });

  it('gives the new consent to the first connection although the account itself is not found', async () => {
    const { env, first, second, done, kept } = await connectedFirst([answer([account()])]);
    expect(done).toMatchObject({ status: 'failed', alsoRenewed: [first.id], failure: { reason: 'account_not_found' } });
    expect(decode(kept?.connectionSealed)).toBe('sealed:new-consent');
    expect(kept).toMatchObject({ status: 'active', lastFetchResult: 'renewed' });
    expect(env.sealed.at(-1)?.scope).toEqual({ organizationId: ORG, bankAccountId: first.id });
    expect(await env.connections.findOpen(second.id)).toBeUndefined();
  });

  it('gives it to both when the second account is connected', async () => {
    const { env, first, second, done, kept } = await connectedFirst([answer([account(), account(OTHER_IBAN)])]);
    expect(done).toMatchObject({ status: 'connected', renewed: false, alsoRenewed: [first.id] });
    expect(decode(kept?.connectionSealed)).toBe('sealed:new-consent');
    expect(decode((await env.connections.findOpen(second.id))?.connectionSealed)).toBe('sealed:new-consent');
  });

  it('leaves the first connection alone when the bank did not report its account, at another bank, and at a provider whose consents stand side by side', async () => {
    const both = [account(), account(OTHER_IBAN)];
    for (const { done, kept } of [
      await connectedFirst([answer([account(OTHER_IBAN)])]),
      await connectedFirst([answer(both)], true, 'bank-2'),
      await connectedFirst([answer(both)], false),
    ]) {
      expect(done).toMatchObject({ status: 'connected', alsoRenewed: [] });
      expect(decode(kept?.connectionSealed)).toBe(`sealed:${SECRET_DATA}`);
    }
  });

  it('leaves the first connection alone when the flow fails', async () => {
    const { done, kept } = await connectedFirst([{ kind: 'failed', reason: 'canceled', message: null }]);
    expect(done).toMatchObject({ status: 'failed', alsoRenewed: [] });
    expect(decode(kept?.connectionSealed)).toBe(`sealed:${SECRET_DATA}`);
  });
});
