import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type CountryRegistry, type UnitOfWork } from '@marie/core';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository, type BankAccount } from '@marie/ledger';
import { describe, expect, it } from 'vitest';
import { registerErsteConnectCommands } from './commands-erste-connect.js';
import { registerBankConnectionCommands, type BankConnectionCommandOptions } from './commands-connection.js';
import { registerBankFetchCommands } from './commands-fetch.js';
import { BANK_CONNECTION_STORE, InMemoryBankConnectionRepository } from './connection-repository.js';
import type { BankConnection, ConnectStep, FetchOutcome } from './connection.js';
import { BANK_ERSTE_CONNECT_STORE, InMemoryErsteConnectRepository, type ErsteConnectSealer } from './erste-connect-repository.js';
import type { ErsteConnectCheck, ErsteConnectWallet, StoredErsteConnect } from './erste-connect.js';
import { BANK_FETCH_KEY_STORE, InMemoryBankFetchKeyRepository } from './fetch-key.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const IBAN = 'FR1420041010050500013M02606';
const PERSON = '203.0.113.7';
const CREDENTIALS = {
  environment: 'sandbox',
  clientId: 'client-1',
  clientSecret: 'secret-client-value',
  apiKey: 'secret-api-key',
  certificate: '-----BEGIN CERTIFICATE-----\nsecretcertificate\n-----END CERTIFICATE-----',
  privateKey: '-----BEGIN PRIVATE KEY-----\nsecretprivatekey\n-----END PRIVATE KEY-----',
} as const;
const SECRETS = ['secret-client-value', 'secret-api-key', 'secretcertificate', 'secretprivatekey', 'wallet-secret', PERSON];

const scopes = new Set(['bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const user: Actor = { type: 'user', id: 'u1', scopes };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes };
const NOW = new Date('2026-12-04T10:00:00Z');

const sealer: ErsteConnectSealer = {
  seal: (secret) => new TextEncoder().encode(`erste:${secret}`),
  open: (sealed) => {
    const text = new TextDecoder().decode(sealed);
    if (!text.startsWith('erste:')) throw new Error('does not open');
    return text.slice('erste:'.length);
  },
};

function provider(name: string, steps: ConnectStep[], fetches: FetchOutcome[] = [], search: 'ok' | 'fails' = 'ok') {
  const calls: Array<{ method: string; input: any }> = [];
  const connection: BankConnection = {
    searchBanks: async (term) => {
      calls.push({ method: 'search', input: term });
      if (search === 'fails') throw new Error('down');
      return [{ id: `${name}-bank`, name: `${name} Bank`, country: 'FR', redirect: true, beta: false }];
    },
    startConnection: async (input) => {
      calls.push({ method: 'start', input });
      return steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null };
    },
    continueConnection: async (flow) => {
      calls.push({ method: 'continue', input: flow });
      return steps.shift() ?? { kind: 'failed', reason: 'provider_error', message: null };
    },
    fetchTransactions: async (input) => {
      calls.push({ method: 'fetch', input });
      return fetches.shift() ?? { kind: 'failed', reason: 'provider_error', message: null, connectionData: null };
    },
    fetchBalance: async () => Promise.reject(new Error('not used')),
  };
  return { connection, calls };
}

function setup(over: { steps?: ConnectStep[]; fetches?: FetchOutcome[]; yaxi?: boolean; yaxiSearch?: 'ok' | 'fails'; check?: ErsteConnectCheck | Error; off?: boolean } = {}) {
  const yaxi = provider('yaxi', [], [], over.yaxiSearch);
  const erste = provider('erste', over.steps ?? [], over.fetches);
  const checks: Array<{ wallet: ErsteConnectWallet | undefined }> = [];
  const built: StoredErsteConnect[] = [];
  const connections = new InMemoryBankConnectionRepository();
  const keys = new InMemoryBankFetchKeyRepository();
  if (over.yaxi === true) void keys.save('key-1', new TextEncoder().encode('c2VjcmV0'));
  const credentials = new InMemoryErsteConnectRepository();
  const banks = new InMemoryBankAccountRepository(async () => ({ oldSystemAfter: 0, fileOnOrBefore: 0, oldSystemStatements: 0 }));
  const audit = new InMemoryAuditLog();
  const tx = new StoreRegistryHandle([
    [BANK_ACCOUNT_STORE, banks],
    [BANK_CONNECTION_STORE, connections],
    [BANK_FETCH_KEY_STORE, keys],
    [BANK_ERSTE_CONNECT_STORE, credentials],
  ]);
  const unitOfWork: UnitOfWork = { run: (_context, work) => work({ audit, pending: new InMemoryPendingActionStore(), tx, newId: () => crypto.randomUUID(), actAs: () => undefined }) };
  const options: BankConnectionCommandOptions = {
    provider: 'yaxi',
    connectionFor: () => yaxi.connection,
    keySealer: { seal: (secret) => new TextEncoder().encode(secret), open: (sealed) => new TextDecoder().decode(sealed) },
    environment: 'integration',
    sealer: { seal: (data) => new TextEncoder().encode(`sealed:${data}`), open: (sealed) => new TextDecoder().decode(sealed).replace(/^sealed:/u, '') },
    external: { run: (call) => call() },
    origin: () => 'https://marie.example',
    ...(over.off !== true && {
      ersteConnect: {
        check: async (_credentials, wallet) => {
          checks.push({ wallet });
          if (over.check instanceof Error) throw over.check;
          return over.check ?? { kind: 'ok', wallet: wallet ?? { walletId: `wallet-${checks.length}`, walletSecret: 'wallet-secret' }, certificateUntil: '2027-12-01' };
        },
        connectionFor: (stored) => {
          built.push(stored);
          return erste.connection;
        },
        sealer,
      },
    }),
  };
  const registry = new CommandRegistry();
  registerErsteConnectCommands(registry, options);
  registerBankConnectionCommands(registry, options);
  registerBankFetchCommands(registry, {} as CountryRegistry, options);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const execute = (name: string, input: unknown, actor: Actor = user, personAddress: string | undefined = PERSON) =>
    executor.execute(name, input, { actor, channel: 'api', organizationId: ORG, now: NOW, personAddress } satisfies CommandContext);
  const run = async (name: string, input: unknown, actor?: Actor) => {
    const result = await execute(name, input, actor);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as any;
  };
  const addAccount = (): Promise<BankAccount> => banks.insert({ name: 'Girokonto', iban: IBAN, currency: 'EUR', ledgerAccountId: crypto.randomUUID(), startDate: '2025-01-01', seamDate: null });
  return { yaxi, erste, checks, built, connections, credentials, audit, execute, run, addAccount };
}

const connected = (consentUntil?: string): ConnectStep => ({ kind: 'connected', accounts: [{ iban: IBAN, currency: 'EUR', name: null, ownerName: null, bic: null }], connectionData: 'data-1', ...(consentUntil !== undefined && { consentUntil }) });
const redirect: ConnectStep = { kind: 'redirect', flow: 'flow-1', url: 'https://bank.example/login', returns: false };

describe('the credentials of Erste Connect (ADR-0077)', () => {
  it('stores them sealed after the check and shows no secret, also not in the audit log', async () => {
    const env = setup();
    expect(await env.run('bank_erste_connect.get', {})).toEqual({ available: true, configured: false, environment: null, clientId: null, certificateUntil: null, setAt: null });
    const saved = await env.run('bank_erste_connect.set', CREDENTIALS);
    expect(saved).toMatchObject({ configured: true, environment: 'sandbox', clientId: 'client-1', certificateUntil: '2027-12-01' });
    const shown = JSON.stringify([saved, await env.run('bank_erste_connect.get', {}), env.audit]);
    for (const secret of [...SECRETS, 'wallet-1']) expect(shown).not.toContain(secret);
    const stored = JSON.parse(sealer.open((await env.credentials.current())!.secretSealed, ORG));
    expect(stored).toEqual({ ...CREDENTIALS, walletId: 'wallet-1', walletSecret: 'wallet-secret' });
  });

  it('keeps the wallet for the same client and environment only', async () => {
    const env = setup();
    await env.run('bank_erste_connect.set', CREDENTIALS);
    await env.run('bank_erste_connect.set', { ...CREDENTIALS, clientSecret: 'another' });
    await env.run('bank_erste_connect.set', { ...CREDENTIALS, environment: 'production' });
    expect(env.checks.map((check) => check.wallet?.walletId)).toEqual([undefined, 'wallet-1', undefined]);
  });

  it('stores nothing after a refusal and says what is wrong', async () => {
    for (const [check, words, code] of [
      [{ kind: 'refused', reason: 'certificate_mismatch' }, 'do not belong together', 'erste_connect_certificate_mismatch'],
      [{ kind: 'refused', reason: 'certificate_expired' }, 'expired', 'erste_connect_certificate_expired'],
      [{ kind: 'refused', reason: 'refused' }, 'did not accept', 'bank_erste_connect_refused'],
      [Object.assign(new Error('x'), { code: 'busy' }), 'Too many calls', 'erste_connect_unreachable'],
      [new Error('secret-client-value'), 'could not be reached', 'erste_connect_unreachable'],
    ] as const) {
      const env = setup({ check });
      const result = await env.execute('bank_erste_connect.set', CREDENTIALS);
      expect(result).toMatchObject({ status: 'rejected', code });
      expect(JSON.stringify(result)).toContain(words);
      expect(JSON.stringify(result)).not.toContain('secret-client-value');
      expect(await env.credentials.current()).toBeUndefined();
    }
  });

  it('is refused where the installation does not offer it, for a value without PEM and for an agent; removing works', async () => {
    expect(await setup({ off: true }).execute('bank_erste_connect.set', CREDENTIALS)).toMatchObject({ code: 'bank_fetch_off' });
    const env = setup();
    expect(await env.execute('bank_erste_connect.set', { ...CREDENTIALS, privateKey: 'no key' })).toMatchObject({ reason: 'invalid_input' });
    expect((await env.execute('bank_erste_connect.set', CREDENTIALS, agent)).status).toBe('rejected');
    await env.run('bank_erste_connect.set', CREDENTIALS);
    expect(await env.run('bank_erste_connect.remove', {})).toMatchObject({ configured: false });
    expect(await env.credentials.current()).toBeUndefined();
  });
});

describe('two providers of the bank fetch', () => {
  it('asks both for banks, and one that fails does not hide the other', async () => {
    const env = setup({ yaxi: true, yaxiSearch: 'fails' });
    await env.run('bank_erste_connect.set', CREDENTIALS);
    const result = await env.run('bank_connection.search_banks', { term: 'Bank' });
    expect(result.banks.map((bank: any) => [bank.provider, bank.id])).toEqual([['erste_connect', 'erste-bank']]);
    expect(result.failure).toMatchObject({ reason: 'provider_error' });
    expect(await env.run('bank_connection.list', {})).toMatchObject({ available: true, providers: ['yaxi', 'erste_connect'] });
  });

  it('refuses without any provider', async () => {
    const env = setup();
    expect(await env.execute('bank_connection.search_banks', { term: 'Bank' })).toMatchObject({ code: 'bank_fetch_off' });
  });

  it('connects with Erste Connect without a way back, with the wanted account and the address, and keeps the consent of the bank', async () => {
    const env = setup({ steps: [redirect, connected('2027-03-01')] });
    await env.run('bank_erste_connect.set', CREDENTIALS);
    const account = await env.addAccount();
    const started = await env.run('bank_connection.start', { bankAccountId: account.id, provider: 'erste_connect', bankId: 'erste-bank', fetchedFrom: '2026-12-04' });
    expect(started).toMatchObject({ status: 'redirect', personReturns: false });
    expect(env.erste.calls.at(-1)?.input).toMatchObject({ wanted: { iban: IBAN, currency: 'EUR' }, personAddress: PERSON });
    const done = await env.run('bank_connection.continue', { bankAccountId: account.id });
    expect(done).toMatchObject({ status: 'connected', personReturns: true, connection: { provider: 'erste_connect', consentUntil: '2027-03-01' } });
    expect(env.yaxi.calls).toEqual([]);
    expect(JSON.stringify(env.audit)).not.toContain(PERSON);
  });

  it('takes 180 days where the bank states no usable end', async () => {
    for (const stated of [undefined, '2026-12-03', '2028-06-01', '2027-02-30']) {
      const env = setup({ steps: [connected(stated)] });
      await env.run('bank_erste_connect.set', CREDENTIALS);
      const account = await env.addAccount();
      const done = await env.run('bank_connection.start', { bankAccountId: account.id, provider: 'erste_connect', bankId: 'erste-bank', fetchedFrom: '2026-12-04' });
      expect(done.connection.consentUntil, String(stated)).toBe('2027-06-02');
    }
  });

  it('renews with the stored data, and without it where it does not open', async () => {
    const env = setup({ steps: [connected(), redirect, redirect] });
    await env.run('bank_erste_connect.set', CREDENTIALS);
    const account = await env.addAccount();
    await env.run('bank_connection.start', { bankAccountId: account.id, provider: 'erste_connect', bankId: 'erste-bank', fetchedFrom: '2026-12-04' });
    await env.run('bank_connection.renew', { bankAccountId: account.id });
    expect(env.erste.calls.at(-1)?.input).toMatchObject({ renew: { connectionData: 'data-1' }, personAddress: PERSON });
    expect(env.yaxi.calls).toEqual([]);
  });

  it('fetches with the provider of the connection, with the address for a person only; refused credentials keep the status', async () => {
    const refusedFetch: FetchOutcome = { kind: 'failed', reason: 'credentials_refused', message: null, connectionData: null };
    const env = setup({ steps: [connected()], fetches: [refusedFetch, refusedFetch] });
    await env.run('bank_erste_connect.set', CREDENTIALS);
    const account = await env.addAccount();
    await env.run('bank_connection.start', { bankAccountId: account.id, provider: 'erste_connect', bankId: 'erste-bank', fetchedFrom: '2026-12-04' });
    expect(await env.run('bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ status: 'failed', failure: { reason: 'credentials_refused' } });
    expect(env.erste.calls.at(-1)?.input).toMatchObject({ userPresent: true, personAddress: PERSON });
    await env.run('bank_connection.fetch', { bankAccountId: account.id }, agent);
    expect(env.erste.calls.at(-1)?.input).toMatchObject({ userPresent: false, personAddress: undefined });
    expect(env.connections.all()[0]).toMatchObject({ status: 'active', lastFetchResult: 'credentials_refused' });
    await env.run('bank_erste_connect.remove', {});
    expect(await env.execute('bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ code: 'bank_fetch_off' });
  });
});
