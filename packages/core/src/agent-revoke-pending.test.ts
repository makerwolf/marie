import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_GRANT_STORE,
  CommandExecutor,
  CommandRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  InMemoryUnitOfWork,
  PENDING_ACTION_STORE,
  StoreRegistryHandle,
  defineCommand,
  registerAgentCommands,
  rejectPendingOfUser,
  type Actor,
  type AgentGrantRecord,
  type AgentGrantStore,
  type CommandContext,
  type UnitOfWork,
} from './index.js';

const ORG = 'org-1';
const NOW = new Date('2026-12-10T10:00:00Z');
const GRANT_A = '0198f5c0-0000-7000-8000-00000000000a';
const GRANT_B = '0198f5c0-0000-7000-8000-00000000000b';

const grant = (id: string): AgentGrantRecord => ({
  id,
  clientId: 'c',
  clientName: 'Client',
  scopes: ['notes:post'],
  grantedByUserId: 'user-1',
  grantedByName: 'User',
  createdAt: '2026-12-10T09:00:00.000Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  autoApprove: [],
});

describe('revoking a grant ends its pending actions', () => {
  it('rejects them in the same unit of work and leaves other grants alone', async () => {
    const registry = new CommandRegistry();
    registerAgentCommands(registry);
    registry.register(
      defineCommand({
        name: 'notes.post',
        description: 'Post a note',
        input: z.object({ text: z.string() }),
        output: z.object({ ok: z.boolean() }),
        scope: 'notes:post',
        risk: 'irreversible',
        handler: () => ({ ok: true }),
      }),
    );
    const audit = new InMemoryAuditLog();
    const pending = new InMemoryPendingActionStore();
    const grants = new Map([GRANT_A, GRANT_B].map((id) => [id, grant(id)]));
    const grantStore: AgentGrantStore = {
      list: async () => [...grants.values()],
      get: async (id) => grants.get(id),
      revoke: async (id, now) => {
        const g = grants.get(id);
        if (g === undefined || g.revokedAt !== null) return false;
        grants.set(id, { ...g, revokedAt: now.toISOString() });
        return true;
      },
      activity: async () => [],
    };
    const base = new InMemoryUnitOfWork(audit, pending, () => crypto.randomUUID());
    const unitOfWork: UnitOfWork = {
      run: (context, work) =>
        base.run(context, (scope) =>
          work({ ...scope, tx: new StoreRegistryHandle([[AGENT_GRANT_STORE, grantStore], [PENDING_ACTION_STORE, pending]]) }),
        ),
    };
    const executor = new CommandExecutor({ registry, unitOfWork });
    const agent = (grantId: string): Actor => ({ type: 'agent', id: `agent-${grantId}`, onBehalfOfUserId: 'user-1', grantId, scopes: new Set(['notes:post']) });
    const user: Actor = { type: 'user', id: 'user-1', scopes: new Set(['agents:write', 'notes:post']) };
    const as = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: NOW });

    const heldA = await executor.execute('notes.post', { text: 'a' }, as(agent(GRANT_A)));
    const heldB = await executor.execute('notes.post', { text: 'b' }, as(agent(GRANT_B)));
    if (heldA.status !== 'confirmation_required' || heldB.status !== 'confirmation_required') throw new Error('expected held actions');

    expect(await executor.execute('agent.revoke_grant', { id: GRANT_A }, as(user))).toMatchObject({ status: 'executed' });

    expect(pending.get(heldA.pendingActionId)).toMatchObject({ status: 'rejected', decidedByUserId: 'user-1', decidedAt: NOW.toISOString() });
    expect(pending.get(heldB.pendingActionId)?.status).toBe('pending');
    expect(await executor.approve(heldA.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'not_pending' });
  });

  it('the in-memory unit of work offers the pending store to handlers', async () => {
    const pending = new InMemoryPendingActionStore();
    const unit = new InMemoryUnitOfWork(new InMemoryAuditLog(), pending, () => 'id');
    const seen = await unit.run({ actor: { type: 'user', id: 'u', scopes: new Set() }, channel: 'api', organizationId: ORG, now: NOW }, async (scope) => scope.tx.get(PENDING_ACTION_STORE));
    expect(seen).toBe(pending);
  });
});

describe('a lowered role and held agent actions', () => {
  const build = (seen: string[][]) => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({
        name: 'notes.post',
        description: 'Post a note',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        scope: 'notes:post',
        risk: 'irreversible',
        handler: (_input, context) => {
          seen.push([...context.actor.scopes].sort());
          return { ok: true };
        },
      }),
    );
    registry.register(
      defineCommand({
        name: 'role.lower',
        description: 'Stand-in for member.update with a role change',
        input: z.object({}),
        output: z.object({ declined: z.number() }),
        scope: 'agents:write',
        risk: 'draft',
        handler: async (_input, context) => ({ declined: await rejectPendingOfUser(context, 'user-1') }),
      }),
    );
    const pending = new InMemoryPendingActionStore();
    const g = { ...grant(GRANT_A), scopes: ['notes:post', 'notes:write'] };
    const grantStore: AgentGrantStore = { list: async () => [g], get: async () => g, revoke: async () => false, activity: async () => [] };
    const base = new InMemoryUnitOfWork(new InMemoryAuditLog(), pending, () => crypto.randomUUID());
    const unitOfWork: UnitOfWork = {
      run: (context, work) => base.run(context, (scope) => work({ ...scope, tx: new StoreRegistryHandle([[AGENT_GRANT_STORE, grantStore], [PENDING_ACTION_STORE, pending]]) })),
    };
    return { executor: new CommandExecutor({ registry, unitOfWork }), pending };
  };
  const agent: Actor = { type: 'agent', id: 'agent-a', onBehalfOfUserId: 'user-1', grantId: GRANT_A, scopes: new Set(['notes:post', 'notes:write']) };
  const as = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: NOW });

  it('runs an approved action with the scopes its person holds now, not the ones of the request', async () => {
    const seen: string[][] = [];
    const { executor } = build(seen);
    const held = await executor.execute('notes.post', {}, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    const lowered: Actor = { type: 'user', id: 'user-1', scopes: new Set(['notes:post']) };
    expect(await executor.approve(held.pendingActionId, as(lowered))).toMatchObject({ status: 'executed' });
    expect(seen).toEqual([['notes:post']]);
  });

  it('declines the held actions of a person\'s grants without revoking them', async () => {
    const { executor, pending } = build([]);
    const held = await executor.execute('notes.post', {}, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    const user: Actor = { type: 'user', id: 'user-1', scopes: new Set(['agents:write', 'notes:post']) };
    expect(await executor.execute('role.lower', {}, as(user))).toMatchObject({ status: 'executed', output: { declined: 1 } });
    expect(pending.get(held.pendingActionId)).toMatchObject({ status: 'rejected', decidedByUserId: 'user-1' });
  });
});
