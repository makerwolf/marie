import {
  AGENT_GRANT_STORE,
  CommandExecutor,
  CommandRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  PENDING_ACTION_STORE,
  StoreRegistryHandle,
  type Actor,
  type AgentGrantRecord,
  type AgentGrantStore,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { InMemoryLedgerRepository, LEDGER_STORE, registerLedgerCommands } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { decideAgentDraft, withAgentDrafts } from './agent-drafts.js';

const ORG = 'org-1';
const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const other: Actor = { type: 'user', id: 'u2', scopes: SCOPES };
const agent: Actor = { type: 'agent', id: 'client', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: SCOPES };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-12-26T10:00:00Z') });

const GRANT: AgentGrantRecord = {
  id: 'g1', clientId: 'client', clientName: 'Client', scopes: [...SCOPES], grantedByUserId: 'u1', grantedByName: 'User', createdAt: '2026-12-01T00:00:00.000Z',
  lastUsedAt: null, expiresAt: null, revokedAt: '2026-12-20T00:00:00.000Z', autoApprove: [],
};

function setup() {
  let acting: Actor = user;
  const ledger = new InMemoryLedgerRepository(undefined, () => acting);
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const grants: AgentGrantStore = {
    list: async ({ userId }) => (userId === 'u1' ? [GRANT] : []),
    get: async (id) => (id === GRANT.id ? GRANT : undefined),
    revoke: async () => false,
    activity: async () => [],
  };
  const tx = new StoreRegistryHandle([
    [LEDGER_STORE, ledger],
    [AGENT_GRANT_STORE, grants],
    [PENDING_ACTION_STORE, pending],
  ]);
  const unitOfWork: UnitOfWork = {
    run: (ctx, work) => {
      acting = ctx.actor;
      return work({ audit, pending, tx, newId: () => crypto.randomUUID(), actAs: (actor) => void (acting = actor) });
    },
  };
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const list = (actor: Actor = user) =>
    unitOfWork.run(context(actor), async (scope) => withAgentDrafts(scope, context(actor), await pending.list(ORG, { status: 'pending' })));
  return { ledger, audit, pending, executor, list };
}

describe('drafts of an agent under approvals (ADR-0074)', () => {
  let s: ReturnType<typeof setup>;
  let lines: unknown[];

  beforeEach(async () => {
    s = setup();
    const bank = await s.ledger.createAccount({ key: 'bank', name: 'Bank', kind: 'asset' });
    const sales = await s.ledger.createAccount({ key: 'sales', name: 'Sales', kind: 'income' });
    lines = [
      { accountId: bank.id, amount: 5000, currency: 'EUR' },
      { accountId: sales.id, amount: -5000, currency: 'EUR' },
    ];
  });

  const run = async (name: string, input: unknown, actor: Actor = user) => {
    const result = await s.executor.execute(name, input, context(actor));
    if (result.status === 'rejected') throw new Error(JSON.stringify(result));
    return result;
  };
  const draft = async (actor: Actor): Promise<string> => {
    const result = await run('journal.draft.create', { entryDate: '2026-12-20', description: 'Invented sale', lines }, actor);
    return (result as { output: { id: string } }).output.id;
  };
  const askToPost = async (id: string): Promise<string> => ((await run('journal.post', { id }, agent)) as { pendingActionId: string }).pendingActionId;
  const decidedOf = async () => (await s.pending.list(ORG)).map((action) => [action.status, action.origin ?? 'request']);

  it('lists an agent draft once, not a person’s, and only for the grantor', async () => {
    const own = await draft(agent);
    await draft(user);
    expect(await s.list()).toMatchObject([{ id: own, command: 'journal.post', origin: 'draft', discardsDraft: true, preview: { wouldPost: { id: own } } }]);
    expect(await s.list(other)).toEqual([]);
    const request = await askToPost(own);
    expect(await s.list()).toMatchObject([{ id: request, discardsDraft: true }]);
  });

  it('posts the draft as the person and records the decision', async () => {
    const id = await draft(agent);
    expect(await decideAgentDraft(s.executor, id, 'approve', context(other))).toMatchObject({ reason: 'not_allowed_to_decide' });
    expect(await decideAgentDraft(s.executor, id, 'approve', context(user))).toMatchObject({ status: 'executed', output: { status: 'posted' } });
    expect(await decidedOf()).toEqual([['approved', 'draft']]);
    expect(s.audit.events(ORG).at(-1)).toMatchObject({ command: 'journal.post', actorType: 'user' });
    expect(await decideAgentDraft(s.executor, id, 'decline', context(user))).toMatchObject({ reason: 'not_pending' });
  });

  it('discards on decline and keeps the note', async () => {
    const id = await draft(agent);
    expect(await decideAgentDraft(s.executor, id, 'decline', context(user), ' Wrong category ')).toMatchObject({ status: 'declined' });
    expect(await s.ledger.getEntry(id)).toBeUndefined();
    expect((await s.pending.list(ORG))[0]).toMatchObject({ status: 'rejected', origin: 'draft', declineNote: 'Wrong category', requestedBy: { grantId: 'g1' } });
    expect(s.audit.events(ORG).at(-1)?.command).toBe('journal.draft.discard');
  });

  it('refuses a draft decision while a request waits, and for a person’s draft', async () => {
    const own = await draft(agent);
    await askToPost(own);
    expect(await decideAgentDraft(s.executor, own, 'approve', context(user))).toMatchObject({ reason: 'not_pending' });
    expect(await decideAgentDraft(s.executor, await draft(user), 'approve', context(user))).toMatchObject({ reason: 'not_pending' });
  });

  it('discards an agent draft when its request is declined, and keeps a person’s', async () => {
    const own = await draft(agent);
    const persons = await draft(user);
    const first = await askToPost(own);
    const second = await askToPost(persons);
    await s.executor.decline(first, context(user));
    await s.executor.decline(second, context(user));
    expect(await s.ledger.getEntry(own)).toBeUndefined();
    expect((await s.ledger.getEntry(persons))?.status).toBe('draft');
    expect(await s.list()).toEqual([]);
    expect(await decidedOf()).toEqual([['rejected', 'request'], ['rejected', 'request']]);
  });

  it.each([
    ['journal.post', 'approved'],
    ['journal.draft.discard', 'rejected'],
  ])('closes the waiting request when a person runs %s', async (command, status) => {
    const id = await draft(agent);
    const request = await askToPost(id);
    await run(command, { id });
    expect(await s.pending.get(request)).toMatchObject({ status, decidedByUserId: 'u1' });
  });
});
