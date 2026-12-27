import { COMMIT_HOOKS, CommandExecutor, CommandRegistry, CommitHookList, CountryRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository, InMemoryOrganizationRepository, ORGANIZATION_STORE, type BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerBankStatementCommands } from './commands.js';
import { registerBankConnectionCommands, type BankConnectionCommandOptions } from './commands-connection.js';
import { registerBankFetchCommands } from './commands-fetch.js';
import { BANK_FETCH_KEY_STORE, InMemoryBankFetchKeyRepository, type BankFetchKeySealer } from './fetch-key.js';
import { BANK_CONNECTION_STORE, InMemoryBankConnectionRepository, type BankConnectionRecord } from './connection-repository.js';
import type { BalanceOutcome, BankConnection, FetchOutcome, FetchedEntry } from './connection.js';
import { fetchedContentKey } from './helpers.js';
import { InMemoryBankStatementRepository } from './memory.js';
import { BANK_STATEMENT_STORE } from './repository.js';
import type { ParsedEntry } from './types.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const IBAN = 'FR1420041010050500013M02606';
const NOW = '2026-12-05';
const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write', 'files:read']) };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date(`${NOW}T10:00:00Z`) });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const entry = (bookingDate: string, amount: number, remittance: string | null, over: Partial<ParsedEntry> = {}): ParsedEntry => ({
  bookingDate,
  valueDate: bookingDate,
  amount,
  currency: 'EUR',
  counterpartyName: 'Muster GmbH',
  counterpartyIban: 'FR7630006000011234567890189',
  remittance,
  endToEndId: null,
  bankReference: null,
  details: [],
  ...over,
});
/** A fetched entry with the provider's reference (null: the provider gave none). */
const fe = (reference: string | null, bookingDate: string, amount: number, remittance: string | null = 'Rechnung', over: Partial<ParsedEntry> = {}): FetchedEntry => ({ entry: entry(bookingDate, amount, remittance, over), entryReference: reference });

type FetchAnswer = FetchOutcome | Error;
type BalanceAnswer = BalanceOutcome | Error;

function setup(options: { off?: boolean; noKey?: boolean; replaces?: boolean; external?: BankConnectionCommandOptions['external']; holdCommit?: Promise<void> } = {}) {
  const asked: Array<{ from: string; connectionData: string; account: { iban: string; currency: string }; bankId: string }> = [];
  const balanceAsked: string[] = [];
  /** Whether the person was said to be present, per call of the provider. */
  const presence: Array<{ service: 'transactions' | 'balance'; userPresent: boolean }> = [];
  const fetches: FetchAnswer[] = [];
  const balances: BalanceAnswer[] = [];
  const provider: BankConnection = {
    ...(options.replaces === true && { newConsentMayReplaceOld: true }),
    searchBanks: async () => [],
    startConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
    continueConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
    fetchTransactions: async (input) => {
      presence.push({ service: 'transactions', userPresent: input.userPresent });
      asked.push({ from: input.from, connectionData: input.connectionData, account: input.account, bankId: input.bankId });
      const next = fetches.shift();
      if (next === undefined) throw new Error('no answer queued');
      if (next instanceof Error) throw next;
      return next;
    },
    fetchBalance: async (input) => {
      presence.push({ service: 'balance', userPresent: input.userPresent });
      balanceAsked.push(input.connectionData);
      const next = balances.shift() ?? { kind: 'failed' as const, reason: 'provider_error' as const, message: null, connectionData: null };
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const statements = new InMemoryBankStatementRepository();
  const banks = new InMemoryBankAccountRepository((bankAccountId, seam) => statements.seamConflicts(bankAccountId, seam));
  const connections = new InMemoryBankConnectionRepository();
  const keySealer: BankFetchKeySealer = { seal: (secret) => enc(`key:${secret}`), open: (sealed) => new TextDecoder().decode(sealed).replace(/^key:/u, '') };
  const keys = new InMemoryBankFetchKeyRepository();
  if (options.noKey !== true) void keys.save('key-1', keySealer.seal('c2VjcmV0LWtleQ==', ORG));
  const files = new InMemoryFileStore();
  const tx = new StoreRegistryHandle([
    [BANK_ACCOUNT_STORE, banks],
    [BANK_STATEMENT_STORE, statements],
    [BANK_CONNECTION_STORE, connections],
    [BANK_FETCH_KEY_STORE, keys],
    [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
    [FILE_STORE, files],
    [FILE_ACCESS_LOG, new InMemoryFileAccessLog(ORG)],
    [FILE_LOCATOR, { locate: async (fileId: string) => statements.locateFile(fileId) }],
  ]);
  const audit = new InMemoryAuditLog();
  const plainUnit: UnitOfWork = { run: (_context, work) => work({ audit, pending: new InMemoryPendingActionStore(), tx, newId: () => crypto.randomUUID(), actAs: () => undefined }) };
  // With `holdCommit` the unit of work behaves like the database one: hooks run after the commit, and the commit can be held back.
  const unitOfWork: UnitOfWork =
    options.holdCommit === undefined
      ? plainUnit
      : {
          run: async (_context, work) => {
            const hooks = new CommitHookList();
            const scoped = new StoreRegistryHandle([[COMMIT_HOOKS, hooks], [BANK_ACCOUNT_STORE, banks], [BANK_STATEMENT_STORE, statements], [BANK_CONNECTION_STORE, connections], [BANK_FETCH_KEY_STORE, keys], [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })], [FILE_STORE, files], [FILE_ACCESS_LOG, new InMemoryFileAccessLog(ORG)], [FILE_LOCATOR, { locate: async (fileId: string) => statements.locateFile(fileId) }]]);
            try {
              const value = await work({ audit, pending: new InMemoryPendingActionStore(), tx: scoped, newId: () => crypto.randomUUID(), actAs: () => undefined });
              await options.holdCommit;
              hooks.committed();
              return value;
            } catch (error) {
              hooks.rolledBack();
              throw error;
            }
          },
        };
  const countries = new CountryRegistry();
  countries.register({ meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2026-12-31' }, retention: { retainUntil: () => '2036-12-31' } } as unknown as Parameters<CountryRegistry['register']>[0]);
  const sealedWith: string[] = [];
  const on: BankConnectionCommandOptions = {
    provider: 'yaxi',
    connectionFor: () => provider,
    keySealer,
    environment: 'integration',
    sealer: {
      seal: (data) => {
        sealedWith.push(data);
        return enc(`sealed:${data}`);
      },
      open: (sealed) => new TextDecoder().decode(sealed).replace(/^sealed:/u, ''),
    },
    external: options.external ?? { run: (call) => call() },
    origin: () => 'https://marie.example',
  };
  const registry = new CommandRegistry();
  registerBankStatementCommands(registry, countries);
  registerBankConnectionCommands(registry, options.off === true ? undefined : on);
  registerBankFetchCommands(registry, countries, options.off === true ? undefined : on);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const addAccount = (extra: { seamDate?: string | null; iban?: string | null } = {}): Promise<BankAccount> =>
    banks.insert({ name: 'Girokonto', iban: extra.iban === undefined ? IBAN : extra.iban, currency: 'EUR', ledgerAccountId: crypto.randomUUID(), startDate: '2025-01-01', seamDate: extra.seamDate ?? null });
  const connect = (bankAccountId: string, extra: { fetchedFrom?: string; data?: string } = {}): Promise<BankConnectionRecord> =>
    connections.insert({ bankAccountId, provider: 'yaxi', providerBankId: 'bank-1', bankName: 'Banque Exemple', iban: IBAN, currency: 'EUR', connectionSealed: enc(`sealed:${extra.data ?? 'data-0'}`), fetchedFrom: extra.fetchedFrom ?? '2026-11-01', consentUntil: '2027-06-02' });
  return { keys, asked, balanceAsked, presence, fetches, balances, statements, banks, connections, files, audit, sealedWith, executor, addAccount, connect };
}
type Env = ReturnType<typeof setup>;

const exec = (env: Env, name: string, input: unknown, actor: Actor = user) => env.executor.execute(name, input, context(actor));
const run = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await exec(env, name, input, actor);
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const refusedWith = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await exec(env, name, input, actor);
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return (result as { code?: string }).code;
};

const delivered = (entries: FetchedEntry[], over: { pending?: number; connectionData?: string } = {}): FetchOutcome => ({
  kind: 'fetched',
  entries,
  pending: over.pending ?? 0,
  raw: enc(JSON.stringify({ entries: entries.map((item) => item.entryReference) })),
  connectionData: over.connectionData ?? 'data-0',
});
const balanceOf = (booked: number | null, connectionData = 'data-0', currency = 'EUR'): BalanceOutcome => ({ kind: 'balance', booked, currency, connectionData });
const list = async (env: Env) => (await run(env, 'bank_transaction.list', { limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
const connectionOf = async (env: Env, bankAccountId: string) => ((await run(env, 'bank_connection.list', {}))['accounts'] as Array<Record<string, any>>).find((entryOfAccount) => entryOfAccount['bankAccountId'] === bankAccountId)?.['connection'];

describe('bank_connection.fetch (in memory)', () => {
  let env: Env;
  let account: BankAccount;

  beforeEach(async () => {
    env = setup();
    account = await env.addAccount();
    await env.connect(account.id);
  });
  const fetch = (actor: Actor = user) => run(env, 'bank_connection.fetch', { bankAccountId: account.id }, actor);

  it('stores a first fetch as a statement of its own format with its file, from the first day of the connection', async () => {
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000, 'Miete'), fe('r2', '2026-11-20', 25000, 'Zahlung RE-1')], { pending: 2 }));
    env.balances.push(balanceOf(24000));
    const out = await fetch();
    expect(env.asked).toEqual([{ from: '2026-11-01', connectionData: 'data-0', account: { iban: IBAN, currency: 'EUR' }, bankId: 'bank-1' }]);
    expect(out).toMatchObject({ status: 'fetched', counts: { new: 2, known: 0, pending: 2, beforeFirstDay: 0, skippedBeforeSeam: 0, skippedZero: 0 }, failure: null });
    expect(out['statementId']).toEqual(expect.any(String));
    // the same transaction list as for a file
    const transactions = await list(env);
    expect(transactions.map((t) => [t['bookingDate'], t['amount'], t['state'], t['remittance']])).toEqual([
      ['2026-11-03', -1000, 'open', 'Miete'],
      ['2026-11-20', 25000, 'open', 'Zahlung RE-1'],
    ]);
    const statement = (await run(env, 'bank_statement.list', {}))['statements'][0];
    expect(statement).toMatchObject({ format: 'fetched', status: 'imported', periodFrom: '2026-11-03', periodTo: '2026-11-20', openingBalance: null, closingBalance: null, entryCount: 2, addedCount: 2, duplicateCount: 0, skippedPending: 2 });
    expect(statement['fileName']).toMatch(/^fetch-.*\.json$/u);
    expect(env.files.size).toBe(1);
    expect(await connectionOf(env, account.id)).toMatchObject({ lastFetchResult: 'fetched', lastBookingDate: '2026-11-20', status: 'active' });
    expect((await run(env, 'bank_statement.preview', { id: statement['id'] }))['preview']).toMatchObject({ format: 'fetched', statements: [] });
  });

  it('asks again from five days before the newest booking date and sends the connection data the last answer returned; overlap is only counted', async () => {
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000), fe('r2', '2026-11-20', 500)], { connectionData: 'data-1' }));
    env.balances.push(balanceOf(null, 'data-2'));
    await fetch();
    expect(env.balanceAsked).toEqual(['data-1']);
    env.fetches.push(delivered([fe('r2', '2026-11-20', 500), fe('r3', '2026-11-25', -200)], { connectionData: 'data-3' }));
    env.balances.push(balanceOf(null, 'data-3'));
    const second = await fetch();
    expect(env.asked[1]).toMatchObject({ from: '2026-11-15', connectionData: 'data-2' });
    expect(second).toMatchObject({ status: 'fetched', counts: { new: 1, known: 1 } });
    expect((await list(env)).map((t) => t['bookingDate'])).toEqual(['2026-11-03', '2026-11-20', '2026-11-25']);
    expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:data-3'));
    expect(await connectionOf(env, account.id)).toMatchObject({ lastBookingDate: '2026-11-25' });
  });

  it('tells the provider a person is present only when a person fetches (an agent and the schedule are not)', async () => {
    const system: Actor = { type: 'system', id: 'bank-fetch-schedule', scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write']) };
    for (const actor of [user, agent, system]) {
      env.fetches.push(delivered([]));
      env.balances.push(balanceOf(null));
      await fetch(actor);
    }
    expect(env.presence).toEqual([
      { service: 'transactions', userPresent: true },
      { service: 'balance', userPresent: true },
      { service: 'transactions', userPresent: false },
      { service: 'balance', userPresent: false },
      { service: 'transactions', userPresent: false },
      { service: 'balance', userPresent: false },
    ]);
  });

  it('never asks for more than 89 days back', async () => {
    const long = setup();
    const longAccount = await long.addAccount();
    await long.connect(longAccount.id, { fetchedFrom: '2025-01-01' });
    long.fetches.push(delivered([]));
    await run(long, 'bank_connection.fetch', { bankAccountId: longAccount.id });
    expect(long.asked[0]?.from).toBe('2026-09-07');
  });

  it('stores nothing and makes no statement or file when nothing is new, and says so on the connection', async () => {
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
    await fetch();
    const statementsBefore = (await run(env, 'bank_statement.list', {}))['statements'].length;
    const filesBefore = env.files.size;
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
    const out = await fetch();
    expect(out).toMatchObject({ status: 'nothing_new', statementId: null, counts: { new: 0, known: 1 } });
    expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(statementsBefore);
    expect(env.files.size).toBe(filesBefore);
    expect(await connectionOf(env, account.id)).toMatchObject({ lastFetchResult: 'nothing_new' });
  });

  it('leaves out entries before the first day, before the seam, and of amount 0, and counts them', async () => {
    const seamedEnv = setup();
    const seamed = await seamedEnv.addAccount({ seamDate: '2026-11-04' });
    await seamedEnv.connect(seamed.id, { fetchedFrom: '2026-11-01' });
    seamedEnv.fetches.push(delivered([fe('a', '2026-10-30', -1), fe('b', '2026-11-03', -2), fe('c', '2026-11-10', 0), fe('d', '2026-11-11', -4)]));
    const out = await run(seamedEnv, 'bank_connection.fetch', { bankAccountId: seamed.id });
    expect(out).toMatchObject({ status: 'fetched', counts: { new: 1, beforeFirstDay: 1, skippedBeforeSeam: 1, skippedZero: 1 } });
  });

  it('keys an entry without a reference by its content: spacing and punctuation of the text do not matter, identical ones are told apart by position', async () => {
    env.fetches.push(delivered([fe(null, '2026-11-03', -1000, 'RE 2026-001, Muster GmbH'), fe(null, '2026-11-03', -1000, 'RE 2026-001, Muster GmbH')]));
    expect(await fetch()).toMatchObject({ counts: { new: 2, known: 0 } });
    // the same movements, the text spaced and punctuated differently
    env.fetches.push(delivered([fe(null, '2026-11-03', -1000, 're2026001 MusterGmbH'), fe(null, '2026-11-03', -1000, 'RE-2026/001  Muster GmbH.')]));
    expect(await fetch()).toMatchObject({ status: 'nothing_new', counts: { new: 0, known: 2 } });
    expect(await list(env)).toHaveLength(2);
    expect(fetchedContentKey('a', entry('2026-11-03', -1, 'A b-C'), 0)).toBe(fetchedContentKey('a', entry('2026-11-03', -1, 'abc'), 0));
    expect(fetchedContentKey('a', entry('2026-11-03', -1, 'abc'), 0)).not.toBe(fetchedContentKey('a', entry('2026-11-03', -1, 'abc'), 1));
  });

  it('stores an entry under a new reference that equals a stored transaction, with the warning possible_duplicate', async () => {
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000, 'Miete November')]));
    await fetch();
    env.fetches.push(delivered([fe('r1-new', '2026-11-03', -1000, 'Miete  November.')]));
    const out = await fetch();
    expect(out).toMatchObject({ status: 'fetched', counts: { new: 1 }, warnings: [{ code: 'possible_duplicate' }] });
    expect(out['warnings'][0].message).toContain('1 new entry');
    expect(await list(env)).toHaveLength(2);
    expect((await run(env, 'bank_statement.list', { bankAccountId: account.id }))['statements'][0]['warnings']).toEqual([expect.objectContaining({ code: 'possible_duplicate' })]);
  });

  describe('failures', () => {
    it.each(['canceled', 'unsupported_bank', 'expired', 'limit_reached', 'period_out_of_bounds', 'provider_error'] as const)('records %s, keeps the connection and stores the data the provider returned', async (reason) => {
      env.fetches.push({ kind: 'failed', reason, message: 'Text der Bank', connectionData: 'rotated' });
      const out = await fetch();
      expect(out).toMatchObject({ status: 'failed', statementId: null, failure: { reason, message: 'Text der Bank' } });
      expect(await connectionOf(env, account.id)).toMatchObject({ status: 'active', lastFetchResult: reason });
      expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:rotated'));
    });

    it('puts the connection into needs_person, stores the returned data, and refuses the next fetch', async () => {
      env.fetches.push({ kind: 'failed', reason: 'needs_person', message: null, connectionData: 'rotated' });
      expect(await fetch()).toMatchObject({ status: 'failed', failure: { reason: 'needs_person' } });
      expect(await connectionOf(env, account.id)).toMatchObject({ status: 'needs_person', lastFetchResult: 'needs_person' });
      expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:rotated'));
      expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: account.id })).toBe('bank_connection_needs_person');
      expect(env.asked).toHaveLength(1);
    });

    it('treats an error thrown by the provider as a failure and keeps the old data', async () => {
      env.fetches.push(new Error('socket hang up with a secret in it'));
      const out = await fetch();
      expect(out).toMatchObject({ status: 'failed', failure: { reason: 'provider_error', message: null } });
      expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:data-0'));
    });

    it.each(['busy', 'deadline'] as const)('%s: nothing is stored but the record of the attempt', async (code) => {
      const gated = setup({ external: { run: () => Promise.reject(Object.assign(new Error(code), { code })) } });
      const gatedAccount = await gated.addAccount();
      await gated.connect(gatedAccount.id);
      const out = await run(gated, 'bank_connection.fetch', { bankAccountId: gatedAccount.id });
      expect(out).toMatchObject({ status: 'failed', failure: { reason: code } });
      expect(gated.asked).toHaveLength(0);
      expect(await connectionOf(gated, gatedAccount.id)).toMatchObject({ status: 'active', lastFetchResult: code, lastBookingDate: null });
      expect(gated.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:data-0'));
    });

    it('commits the new connection data even when storing the entries fails', async () => {
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)], { connectionData: 'rotated' }));
      env.statements.insertTransactions = async () => {
        throw new Error('disk full');
      };
      const out = await fetch();
      expect(out).toMatchObject({ status: 'failed', failure: { reason: 'store_failed' } });
      expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:rotated'));
      // the newest booking date did not advance: the next fetch asks again from the first day
      expect(await connectionOf(env, account.id)).toMatchObject({ lastFetchResult: 'store_failed', lastBookingDate: null });
    });

    it('is refused while the fetch is off, without a connection, and for an ended one', async () => {
      const off = setup({ off: true });
      const offAccount = await off.addAccount();
      expect(await refusedWith(off, 'bank_connection.fetch', { bankAccountId: offAccount.id })).toBe('bank_fetch_off');
      // an organization without a key is refused the same way, and its connection stays
      const keyless = setup({ noKey: true });
      const keylessAccount = await keyless.addAccount();
      await keyless.connect(keylessAccount.id);
      expect(await refusedWith(keyless, 'bank_connection.fetch', { bankAccountId: keylessAccount.id })).toBe('bank_fetch_off');
      expect(keyless.asked).toEqual([]);
      expect((await keyless.connections.findOpen(keylessAccount.id))?.status).toBe('active');
      const bare = await env.addAccount({ iban: null });
      expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: bare.id })).toBe('unknown_bank_connection');
      await run(env, 'bank_connection.end', { bankAccountId: account.id, lastDay: '2026-12-01' });
      expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: account.id })).toBe('unknown_bank_connection');
    });
  });

  describe('the balance', () => {
    const closed = async (closing: number, periodTo = '2026-10-31') => {
      // an earlier statement with a closing balance, as a file would leave it
      const file = await env.statements.insertFile({ sha256: 'a'.repeat(64), size: 1, mimeType: 'application/xml', originalName: 'a.xml', storageKey: 'k', source: 'upload', retainUntil: '2036-12-31' });
      const created = await env.statements.insertStatement({ bankAccountId: account.id, fileId: file.id, format: 'camt.053.001.02', periodFrom: '2026-10-01', periodTo, openingBalance: 0, closingBalance: closing });
      await env.statements.markImported(created.id, { periodFrom: '2026-10-01', periodTo, openingBalance: 0, closingBalance: closing, entryCount: 0, addedCount: 0, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    };

    it('is equal when the earlier closing balance plus the stored and the new transactions is the bank figure', async () => {
      await closed(10000);
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000), fe('r2', '2026-11-04', 500)]));
      env.balances.push(balanceOf(9500));
      expect((await fetch())['balance']).toEqual({ status: 'equal', difference: 0, note: null });
    });

    it('differs: a warning with the difference on the fetched statement, and in the output', async () => {
      await closed(10000);
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
      env.balances.push(balanceOf(9500));
      const out = await fetch();
      expect(out['balance']).toEqual({ status: 'differs', difference: 500, note: null });
      expect(out['warnings']).toEqual([expect.objectContaining({ code: 'balance_differs' })]);
      expect(out['warnings'][0].message).toContain('5.00');
      expect((await run(env, 'bank_statement.list', { bankAccountId: account.id }))['statements'][0]['warnings']).toEqual([expect.objectContaining({ code: 'balance_differs' })]);
    });

    it('differs without a new entry: the warning is in the output only', async () => {
      await closed(10000);
      env.fetches.push(delivered([]));
      env.balances.push(balanceOf(9000));
      const out = await fetch();
      expect(out).toMatchObject({ status: 'nothing_new', statementId: null, balance: { status: 'differs', difference: -1000 }, warnings: [{ code: 'balance_differs' }] });
    });

    it('is not compared without an earlier statement with a closing balance', async () => {
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
      env.balances.push(balanceOf(9500));
      expect((await fetch())['balance']).toEqual({ status: 'not_compared', difference: null, note: 'no_earlier_statement' });
    });

    it('is a note, never a failure, when the balance call fails, and the data it returned is still stored', async () => {
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
      env.balances.push({ kind: 'failed', reason: 'limit_reached', message: 'Text', connectionData: 'rotated-by-balance' });
      const out = await fetch();
      expect(out).toMatchObject({ status: 'fetched', failure: null, balance: { status: 'unavailable', note: 'limit_reached' } });
      expect(env.connections.all()[0]?.connectionSealed).toEqual(enc('sealed:rotated-by-balance'));
    });

    it('survives an error thrown by the balance call', async () => {
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
      env.balances.push(new Error('boom'));
      expect(await fetch()).toMatchObject({ status: 'fetched', balance: { status: 'unavailable', note: 'provider_error' } });
    });
  });

  it('may be triggered by an agent, and the audit log keeps counts and codes only', async () => {
    env.fetches.push(delivered([fe('r1', '2026-11-03', -1000, 'Geheimer Verwendungszweck')], { connectionData: 'secret-new-data' }));
    await fetch(agent);
    const text = JSON.stringify(env.audit.events(ORG));
    expect(text).not.toContain('Geheimer Verwendungszweck');
    expect(text).not.toContain('secret-new-data');
    expect(text).not.toContain(IBAN);
  });

  describe('discarding', () => {
    it('refuses to discard a fetched statement once a later fetch stored one, and takes the newest booking date back when the newest is discarded', async () => {
      env.fetches.push(delivered([fe('r1', '2026-11-03', -1000)]));
      const first = (await fetch())['statementId'] as string;
      env.fetches.push(delivered([fe('r2', '2026-11-20', 500)]));
      const second = (await fetch())['statementId'] as string;
      expect(await refusedWith(env, 'bank_statement.discard', { id: first })).toBe('bank_statement_fetch_followed');
      await run(env, 'bank_statement.discard', { id: second });
      expect(await connectionOf(env, account.id)).toMatchObject({ lastBookingDate: '2026-11-19' });
      await run(env, 'bank_statement.discard', { id: first });
      expect(await list(env)).toHaveLength(0);
    });
  });
});

describe('a statement file next to a fetch (in memory)', () => {
  let env: Env;
  let account: BankAccount;

  const ntry = (date: string, amount: string, ref: string): string =>
    `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Muster</Nm></Dbtr><DbtrAcct><Id><IBAN>XX11FAKE11111111</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>T</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
  const camt = (entries: Array<[string, string, string]>): string =>
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-11-30T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-10-01T00:00:00</FrDtTm><ToDtTm>2026-12-04T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `${entries.map(([date, amount, ref]) => ntry(date, amount, ref)).join('')}</Stmt></BkToCstmrStmt></Document>`;
  const importFile = async (text: string) => {
    const uploaded = await run(env, 'bank_statement.upload', { fileName: 'a.xml', contentBase64: encodeBase64(enc(text)), bankAccountId: account.id });
    const preview = uploaded['preview'];
    const out = await run(env, 'bank_statement.import', { id: uploaded['statement'].id });
    return { preview, out };
  };

  beforeEach(async () => {
    env = setup();
    account = await env.addAccount();
  });

  const file = (): string =>
    camt([
      ['2026-10-10', '1.00', 'A'],
      ['2026-10-31', '2.00', 'B'],
      ['2026-11-01', '3.00', 'C'],
      ['2026-11-15', '4.00', 'D'],
      ['2026-12-02', '5.00', 'E'],
    ]);

  it('stores only the days before the first day of an open connection and counts the others as covered', async () => {
    await env.connect(account.id, { fetchedFrom: '2026-11-01' });
    const { preview, out } = await importFile(file());
    expect(preview.statements[0].coveredByFetch).toBe(3);
    expect(out['counts']).toMatchObject({ added: 2, coveredByFetch: 3 });
    expect(out['statement']['warnings']).toEqual([expect.objectContaining({ code: 'covered_by_fetch' })]);
    expect((await list(env)).map((t) => t['bookingDate'])).toEqual(['2026-10-10', '2026-10-31']);
  });

  it('covers only the days of an ended connection, from its first to its last day; files take over after it', async () => {
    const open = await env.connect(account.id, { fetchedFrom: '2026-11-01' });
    await env.connections.end(open.id, '2026-11-30');
    const { out } = await importFile(file());
    expect(out['counts']).toMatchObject({ added: 3, coveredByFetch: 2 });
    expect((await list(env)).map((t) => t['bookingDate'])).toEqual(['2026-10-10', '2026-10-31', '2026-12-02']);
  });

  it('imports nothing and says so when every entry is covered', async () => {
    await env.connect(account.id, { fetchedFrom: '2026-10-01' });
    const { out } = await importFile(file());
    expect(out['counts']).toMatchObject({ added: 0, coveredByFetch: 5 });
    expect(out['statement']['warnings']).toEqual([expect.objectContaining({ code: 'covered_by_fetch', message: expect.stringContaining('Nothing was imported') })]);
    expect(await list(env)).toHaveLength(0);
  });

  it('is unchanged without any connection', async () => {
    const { out } = await importFile(file());
    expect(out['counts']).toMatchObject({ added: 5, coveredByFetch: 0 });
  });
});

describe('bank_connection.fetch, one at a time', () => {
  it('keeps the place until the commit: a second fetch before the commit would read the old connection data', async () => {
    let commit: () => void = () => undefined;
    const env = setup({ holdCommit: new Promise<void>((resolve) => (commit = resolve)) });
    const account = await env.addAccount();
    await env.connect(account.id);
    env.fetches.push(delivered([]));
    const first = exec(env, 'bank_connection.fetch', { bankAccountId: account.id });
    // the handler is done, the transaction is not committed yet
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.asked).toHaveLength(1);
    expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: account.id }, agent)).toBe('bank_fetch_running');
    commit();
    expect(await first).toMatchObject({ status: 'executed' });
    env.fetches.push(delivered([]));
    expect(await run(env, 'bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ status: 'nothing_new' });
  });

  it('refuses a second fetch of the same account while one runs, and takes the place back afterwards', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let waiting = false;
    const env = setup({ external: { run: async (call) => { if (!waiting) { waiting = true; await gate; } return call(); } } });
    const account = await env.addAccount();
    await env.connect(account.id);
    const other = await env.addAccount({ iban: 'DE89370400440532013000' });
    await env.connect(other.id);
    env.fetches.push(delivered([]), delivered([]));
    const first = exec(env, 'bank_connection.fetch', { bankAccountId: account.id });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // the same account is refused with a clear code, another account is not
    expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: account.id }, agent)).toBe('bank_fetch_running');
    expect(await run(env, 'bank_connection.fetch', { bankAccountId: other.id })).toMatchObject({ status: 'nothing_new' });
    release();
    expect(await first).toMatchObject({ status: 'executed' });
    // after the end of the first fetch the place is free again
    env.fetches.push(delivered([]));
    expect(await run(env, 'bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ status: 'nothing_new' });
  });

  it('gives the place back when the fetch is refused or fails', async () => {
    const env = setup();
    const account = await env.addAccount();
    expect(await refusedWith(env, 'bank_connection.fetch', { bankAccountId: account.id })).toBe('unknown_bank_connection');
    await env.connect(account.id);
    env.fetches.push(new Error('boom'));
    expect(await run(env, 'bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ status: 'failed' });
    env.fetches.push(delivered([]));
    expect(await run(env, 'bank_connection.fetch', { bankAccountId: account.id })).toMatchObject({ status: 'nothing_new' });
  });
});

describe('connections that share one consent (ADR-0032, section 5)', () => {
  const data = async (env: Env, bankAccountId: string): Promise<string> => new TextDecoder().decode((await env.connections.findOpen(bankAccountId))?.connectionSealed ?? new Uint8Array());
  const rotated: FetchOutcome = { kind: 'fetched', entries: [], pending: 0, raw: enc('[]'), connectionData: 'data-1' };

  it('hands newer connection data to the connections that hold the same data, and to no other', async () => {
    const env = setup({ replaces: true });
    const [first, sharing, own] = [await env.addAccount(), await env.addAccount({ iban: 'DE89370400440532013000' }), await env.addAccount({ iban: 'NL91ABNA0417164300' })];
    await env.connect(first.id, { data: 'data-0' });
    await env.connect(sharing.id, { data: 'data-0' });
    await env.connect(own.id, { data: 'own-data' });
    env.fetches.push(rotated);
    await run(env, 'bank_connection.fetch', { bankAccountId: first.id });
    expect(await data(env, first.id)).toBe('sealed:data-1');
    expect(await data(env, sharing.id)).toBe('sealed:data-1');
    expect((await env.connections.findOpen(sharing.id))?.lastFetchAt).toBeNull();
    expect(await data(env, own.id)).toBe('sealed:own-data');
  });

  it('does nothing of it at a provider whose consents stand side by side', async () => {
    const env = setup();
    const [first, second] = [await env.addAccount(), await env.addAccount({ iban: 'DE89370400440532013000' })];
    await env.connect(first.id, { data: 'data-0' });
    await env.connect(second.id, { data: 'data-0' });
    env.fetches.push(rotated);
    await run(env, 'bank_connection.fetch', { bankAccountId: first.id });
    expect(await data(env, second.id)).toBe('sealed:data-0');
  });
});
