import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, HUMAN_ONLY_SCOPES, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { describe, expect, it } from 'vitest';
import { registerBankFetchKeyCommands } from './commands-fetch-key.js';
import { registerBankConnectionCommands, type BankConnectionCommandOptions } from './commands-connection.js';
import { BANK_FETCH_KEY_STORE, InMemoryBankFetchKeyRepository, type BankFetchKey, type BankFetchKeySealer } from './fetch-key.js';
import { BANK_CONNECTION_STORE, InMemoryBankConnectionRepository } from './connection-repository.js';
import type { BankConnection } from './connection.js';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository } from '@marie/ledger';

const ORG = '00000000-0000-7000-8000-000000000001';
const OTHER_ORG = '00000000-0000-7000-8000-000000000002';
const SECRET = Buffer.from('yaxi-secret-that-must-stay-secret').toString('base64');
const SCOPES = new Set(['bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: SCOPES };
const context = (actor: Actor, organizationId = ORG): CommandContext => ({ actor, channel: 'api', organizationId, now: new Date('2026-12-05T10:00:00Z') });

const keySealer: BankFetchKeySealer = {
  seal: (secret, organizationId) => new TextEncoder().encode(`sealed:${organizationId}:${secret}`),
  open: (sealed, organizationId) => {
    const text = new TextDecoder().decode(sealed);
    if (!text.startsWith(`sealed:${organizationId}:`)) throw new Error('does not open');
    return text.slice(`sealed:${organizationId}:`.length);
  },
};

function setup(check: (key: BankFetchKey) => Promise<void> | void = () => undefined, over: Partial<BankConnectionCommandOptions> = {}) {
  const asked: BankFetchKey[] = [];
  const searches: string[] = [];
  const options: BankConnectionCommandOptions = {
    provider: 'yaxi',
    connectionFor: (key) => {
      asked.push(key);
      const connection: BankConnection = {
        searchBanks: async (term) => {
          searches.push(term);
          await check(key);
          return [];
        },
        startConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
        continueConnection: async () => ({ kind: 'failed', reason: 'provider_error', message: null }),
        fetchTransactions: async () => Promise.reject(new Error('not used')),
        fetchBalance: async () => Promise.reject(new Error('not used')),
      };
      return connection;
    },
    keySealer,
    environment: 'integration',
    sealer: { seal: (data) => new TextEncoder().encode(data), open: (sealed) => new TextDecoder().decode(sealed) },
    external: { run: (call) => call() },
    origin: () => 'https://marie.example',
    ...over,
  };
  const keysByOrg = new Map<string, InMemoryBankFetchKeyRepository>();
  const keysOf = (organizationId: string): InMemoryBankFetchKeyRepository => {
    let keys = keysByOrg.get(organizationId);
    if (keys === undefined) keysByOrg.set(organizationId, (keys = new InMemoryBankFetchKeyRepository({ type: 'user', id: 'u1' }, () => new Date('2026-12-05T10:00:00Z'))));
    return keys;
  };
  const audit = new InMemoryAuditLog();
  const banks = new InMemoryBankAccountRepository(async () => ({ oldSystemAfter: 0, fileOnOrBefore: 0, oldSystemStatements: 0 }));
  const connections = new InMemoryBankConnectionRepository();
  const unitOfWork: UnitOfWork = {
    run: (ctx, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [BANK_FETCH_KEY_STORE, keysOf(ctx.organizationId)],
          [BANK_ACCOUNT_STORE, banks],
          [BANK_CONNECTION_STORE, connections],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const registry = new CommandRegistry();
  registerBankFetchKeyCommands(registry, options);
  registerBankConnectionCommands(registry, options);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const run = async (name: string, input: unknown, actor: Actor = user, organizationId = ORG) => {
    const result = await executor.execute(name, input, context(actor, organizationId));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown, actor: Actor = user, organizationId = ORG) => {
    const result = await executor.execute(name, input, context(actor, organizationId));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  return { asked, searches, audit, registry, keysOf, run, refused };
}

describe('the YAXI key of an organization (ADR-0032, section 1)', () => {
  it('is not configured at first, and set stores it sealed and answers without the secret', async () => {
    const env = setup();
    expect(await env.run('bank_fetch_key.get', {})).toEqual({ configured: false, provider: null, keyId: null, setAt: null, environment: 'integration' });
    const saved = await env.run('bank_fetch_key.set', { keyId: ' key-1 ', secret: SECRET });
    expect(saved).toEqual({ configured: true, provider: 'yaxi', keyId: 'key-1', setAt: '2026-12-05T10:00:00.000Z', environment: 'integration' });
    expect(await env.run('bank_fetch_key.get', {})).toEqual(saved);
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    const stored = await env.keysOf(ORG).current();
    expect(new TextDecoder().decode(stored?.secretSealed)).toContain(SECRET.slice(0, 5));
    // it was opened for the check with the organization's own associated data
    expect(env.asked).toEqual([{ keyId: 'key-1', secret: SECRET, organizationId: ORG }]);
  });

  it('checks a key with an adapter that is not kept, so a failing key cannot push others out of the cache', async () => {
    const kept: BankFetchKey[] = [];
    const checked: BankFetchKey[] = [];
    const env = setup(() => undefined, {
      connectionFor: (key) => (kept.push(key), { searchBanks: async () => [] } as never),
      checkConnectionFor: (key) => (checked.push(key), { searchBanks: async () => Promise.reject(new Error('refused')) } as never),
    });
    expect(await env.refused('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET })).toMatchObject({ code: 'bank_fetch_key_refused' });
    expect(checked).toHaveLength(1);
    expect(kept).toHaveLength(0);
  });

  it('hands the gate\'s signal to the check call, so a deadline can stop it', async () => {
    let seen: AbortSignal | undefined;
    const env = setup(() => undefined, {
      external: { run: (call) => call(new AbortController().signal) },
      connectionFor: () => ({ searchBanks: async (_term: string, signal?: AbortSignal) => ((seen = signal), []) }) as never,
    });
    await env.run('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    expect(seen).toBeInstanceOf(AbortSignal);
  });

  it('makes one check call through the gate and stores nothing when the provider refuses', async () => {
    const env = setup(() => {
      throw new Error(`the key ${SECRET} is wrong`);
    });
    const result = await env.refused('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    expect(result).toMatchObject({ reason: 'domain_error', code: 'bank_fetch_key_refused' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(env.searches).toHaveLength(1);
    expect(await env.keysOf(ORG).current()).toBeUndefined();
    expect(await env.run('bank_fetch_key.get', {})).toMatchObject({ configured: false });
  });

  it('keeps the old key when a new one is refused, and refuses on busy and deadline too', async () => {
    let mode: 'ok' | 'busy' | 'deadline' | 'fail' = 'ok';
    const external: BankConnectionCommandOptions['external'] = {
      run: (call) => {
        if (mode === 'busy' || mode === 'deadline') return Promise.reject(Object.assign(new Error(mode), { code: mode }));
        if (mode === 'fail') return Promise.reject(new Error('refused'));
        return call();
      },
    };
    const env = setup(() => undefined, { external });
    await env.run('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    for (const next of ['busy', 'deadline', 'fail'] as const) {
      mode = next;
      expect(await env.refused('bank_fetch_key.set', { keyId: 'key-2', secret: SECRET })).toMatchObject({ code: 'bank_fetch_key_refused' });
    }
    expect(await env.run('bank_fetch_key.get', {})).toMatchObject({ keyId: 'key-1' });
  });

  it('replaces the key, and remove deletes it while the connections stay', async () => {
    const env = setup();
    await env.run('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    expect(await env.run('bank_fetch_key.set', { keyId: 'key-2', secret: SECRET })).toMatchObject({ keyId: 'key-2' });
    expect(await env.run('bank_fetch_key.remove', {})).toMatchObject({ configured: false });
    expect(await env.keysOf(ORG).current()).toBeUndefined();
    // removing it again is not an error
    expect(await env.run('bank_fetch_key.remove', {})).toMatchObject({ configured: false });
  });

  it('refuses a secret that is not base64 text and an empty key id, without a call to the provider', async () => {
    const env = setup();
    expect(await env.refused('bank_fetch_key.set', { keyId: 'key-1', secret: 'not base64 !!' })).toMatchObject({ reason: 'invalid_input' });
    expect(await env.refused('bank_fetch_key.set', { keyId: '  ', secret: SECRET })).toMatchObject({ reason: 'invalid_input' });
    expect(env.searches).toEqual([]);
  });

  it('keeps the secret out of the audit log', async () => {
    const env = setup();
    await env.run('bank_fetch_key.set', { keyId: 'key-1', secret: SECRET });
    await env.run('bank_fetch_key.get', {});
    await env.run('bank_fetch_key.remove', {});
    const text = JSON.stringify(env.audit.events(ORG));
    expect(text).toContain('bank_fetch_key.set');
    expect(text).toContain('key-1');
    expect(text).not.toContain(SECRET);
  });

  it('is for people only: an agent is refused, and the scopes are human-only', async () => {
    const env = setup();
    for (const [name, input] of [
      ['bank_fetch_key.get', {}],
      ['bank_fetch_key.set', { keyId: 'key-1', secret: SECRET }],
      ['bank_fetch_key.remove', {}],
    ] as const) {
      expect(await env.refused(name, input, agent), name).toMatchObject({ reason: 'forbidden' });
    }
    expect(env.searches).toEqual([]);
    expect(HUMAN_ONLY_SCOPES.has('bank_fetch_key:read')).toBe(true);
    expect(HUMAN_ONLY_SCOPES.has('bank_fetch_key:write')).toBe(true);
    const byName = Object.fromEntries(env.registry.list().map((command) => [command.name, [command.scope, command.risk]]));
    expect(byName['bank_fetch_key.get']).toEqual(['bank_fetch_key:read', 'read']);
    expect(byName['bank_fetch_key.set']).toEqual(['bank_fetch_key:write', 'irreversible']);
    expect(byName['bank_fetch_key.remove']).toEqual(['bank_fetch_key:write', 'irreversible']);
    expect(env.registry.problems()).toEqual([]);
  });

  it('resolves the provider per organization: each uses its own key, one without a key is refused', async () => {
    const env = setup();
    await env.run('bank_fetch_key.set', { keyId: 'key-a', secret: SECRET }, user, ORG);
    const secretB = Buffer.from('the-other-organizations-secret').toString('base64');
    await env.run('bank_fetch_key.set', { keyId: 'key-b', secret: secretB }, user, OTHER_ORG);
    env.asked.length = 0;
    await env.run('bank_connection.search_banks', { term: 'Bank' }, user, ORG);
    await env.run('bank_connection.search_banks', { term: 'Bank' }, user, OTHER_ORG);
    expect(env.asked).toEqual([
      { keyId: 'key-a', secret: SECRET, organizationId: ORG },
      { keyId: 'key-b', secret: secretB, organizationId: OTHER_ORG },
    ]);
    expect(await env.run('bank_connection.list', {}, user, ORG)).toMatchObject({ available: true });
    await env.run('bank_fetch_key.remove', {}, user, OTHER_ORG);
    expect(await env.refused('bank_connection.search_banks', { term: 'Bank' }, user, OTHER_ORG)).toMatchObject({ code: 'bank_fetch_off' });
    expect(await env.run('bank_connection.list', {}, user, OTHER_ORG)).toMatchObject({ available: false });
    expect(await env.run('bank_connection.list', {}, user, ORG)).toMatchObject({ available: true });
  });

  it('is refused with bank_fetch_off when the stored secret no longer opens', async () => {
    const env = setup();
    await env.run('bank_fetch_key.set', { keyId: 'key-a', secret: SECRET });
    // the secret was sealed for another organization (stands for another MARIE_SECRET_KEY)
    await env.keysOf(ORG).save('key-a', keySealer.seal(SECRET, OTHER_ORG));
    const result = await env.refused('bank_connection.search_banks', { term: 'Bank' });
    expect(result).toMatchObject({ code: 'bank_fetch_off' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});
