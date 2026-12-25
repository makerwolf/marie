import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_GRANT_STORE,
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  add,
  applyBasisPoints,
  canonicalJson,
  DomainError,
  defineCommand,
  findBrokenLink,
  isBalanced,
  money,
  type Actor,
  type AgentGrantRecord,
  type AgentGrantStore,
  type CommandContext,
  type UnitOfWork,
} from './index.js';

const ORG = 'org-1';
const NOW = new Date('2026-11-25T10:00:00Z');

function setup() {
  const registry = new CommandRegistry();
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const notes: string[] = [];

  registry.register(
    defineCommand({
      name: 'notes.list',
      description: 'List notes',
      input: z.object({}),
      output: z.object({ notes: z.array(z.string()) }),
      scope: 'notes:read',
      risk: 'read',
      handler: () => ({ notes: [...notes] }),
    }),
  );
  registry.register(
    defineCommand({
      name: 'notes.post',
      description: 'Post a note',
      input: z.object({ text: z.string().min(1) }),
      output: z.object({ index: z.number().int() }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'notes.reverse',
      handler: ({ text }) => ({ index: notes.push(text) - 1 }),
    }),
  );
  registry.register(
    defineCommand({
      name: 'notes.reverse',
      description: 'Reverse a note',
      input: z.object({ index: z.number().int() }),
      output: z.object({ index: z.number().int() }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'notes.post',
      handler: ({ index }) => ({ index: notes.push(`reversal of ${index}`) - 1 }),
    }),
  );
  registry.register(
    defineCommand({
      name: 'notes.seal',
      description: 'Seal the notebook',
      input: z.object({}),
      output: z.object({ sealed: z.literal(true) }),
      scope: 'notes:post',
      risk: 'irreversible',
      handler: () => ({ sealed: true as const }),
    }),
  );

  return { registry, audit, pending, notes, executor: new CommandExecutor({ registry, audit, pending }) };
}

const user: Actor = { type: 'user', id: 'user-1', scopes: new Set(['notes:read', 'notes:post']) };
const agent: Actor = {
  type: 'agent',
  id: 'agent-1',
  onBehalfOfUserId: 'user-1',
  grantId: 'grant-1',
  scopes: new Set(['notes:read', 'notes:post']),
};

const as = (actor: Actor): CommandContext => ({
  actor,
  channel: actor.type === 'agent' ? 'mcp' : 'ui',
  organizationId: ORG,
  now: NOW,
});

describe('command layer', () => {
  it('has no registry problems for a complete set of commands', () => {
    expect(setup().registry.problems()).toEqual([]);
  });

  it('reports a booking command without an inverse', () => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({
        name: 'x.post',
        description: '',
        input: z.object({}),
        output: z.object({}),
        scope: 'x',
        risk: 'book',
        handler: () => ({}),
      }),
    );
    expect(registry.problems()).toHaveLength(1);
  });

  it('executes a user command and writes one audit event', async () => {
    const { executor, audit, notes } = setup();
    const result = await executor.execute('notes.post', { text: 'hello' }, as(user));
    expect(result).toMatchObject({ status: 'executed', auditSeq: 1 });
    expect(notes).toEqual(['hello']);
    expect(audit.events(ORG)).toHaveLength(1);
  });

  it('does not put reads into the audit chain', async () => {
    const { executor, audit } = setup();
    const result = await executor.execute('notes.list', {}, as(user));
    expect(result).toMatchObject({ status: 'executed', auditSeq: null });
    expect(audit.events(ORG)).toHaveLength(0);
  });

  it('rejects a missing scope, an unknown command and invalid input', async () => {
    const { executor } = setup();
    const reader: Actor = { ...user, scopes: new Set(['notes:read']) };
    expect(await executor.execute('notes.post', { text: 'x' }, as(reader))).toMatchObject({ reason: 'forbidden' });
    expect(await executor.execute('notes.nope', {}, as(user))).toMatchObject({ reason: 'unknown_command' });
    expect(await executor.execute('notes.post', { text: '' }, as(user))).toMatchObject({ reason: 'invalid_input' });
  });

  it('holds an agent booking until the granting user approves it', async () => {
    const { executor, audit, notes } = setup();
    const held = await executor.execute('notes.post', { text: 'by agent' }, as(agent));
    expect(held.status).toBe('confirmation_required');
    expect(notes).toEqual([]);
    expect(audit.events(ORG)).toHaveLength(0);

    if (held.status !== 'confirmation_required') throw new Error('unreachable');
    const done = await executor.approve(held.pendingActionId, as(user));
    expect(done).toMatchObject({ status: 'executed', auditSeq: 1 });
    expect(notes).toEqual(['by agent']);
    expect(audit.events(ORG)[0]).toMatchObject({
      actorType: 'agent',
      actorId: 'agent-1',
      grantId: 'grant-1',
      confirmedByUserId: 'user-1',
      channel: 'mcp',
    });
  });

  it('lets nobody but the granting user decide, and only once', async () => {
    const { executor } = setup();
    const held = await executor.execute('notes.post', { text: 'x' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');

    const other: Actor = { ...user, id: 'user-2' };
    expect(await executor.approve(held.pendingActionId, as(other))).toMatchObject({ reason: 'not_allowed_to_decide' });
    expect(await executor.approve(held.pendingActionId, as(agent))).toMatchObject({ reason: 'not_allowed_to_decide' });

    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'executed' });
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ reason: 'not_pending' });
  });

  it('does nothing when the user declines', async () => {
    const { executor, notes, audit } = setup();
    const held = await executor.execute('notes.post', { text: 'x' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');
    expect(await executor.decline(held.pendingActionId, as(user))).toMatchObject({ status: 'declined' });
    expect(notes).toEqual([]);
    expect(audit.events(ORG)).toHaveLength(0);
  });

  it('lets a user relax confirmation for a booking command but never for an irreversible one', async () => {
    const { executor } = setup();
    const trusted: Actor = { ...agent, autoApprove: new Set(['notes.post', 'notes.seal']) };
    expect(await executor.execute('notes.post', { text: 'x' }, as(trusted))).toMatchObject({ status: 'executed' });
    expect(await executor.execute('notes.seal', {}, as(trusted))).toMatchObject({ status: 'confirmation_required' });
  });

  it('refuses to queue an agent action that has no granting user', async () => {
    const { executor, pending } = setup();
    const orphan: Actor = { type: 'agent', id: 'agent-orphan', scopes: new Set(['notes:post']) };
    expect(await executor.execute('notes.post', { text: 'x' }, as(orphan))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(pending.list(ORG)).toEqual([]);
  });

  it('refuses approval when the user no longer holds the command scope, while still allowing decline', async () => {
    const { executor, pending } = setup();
    const held = await executor.execute('notes.post', { text: 'x' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');

    const downgraded: Actor = { ...user, scopes: new Set(['notes:read']) };
    expect(await executor.approve(held.pendingActionId, as(downgraded))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(pending.get(held.pendingActionId)?.status).toBe('pending');
    expect(await executor.decline(held.pendingActionId, as(downgraded))).toMatchObject({ status: 'declined' });
  });

  it('re-validates the stored input on approval and refuses stale shapes', async () => {
    const { executor, pending } = setup();
    const held = await executor.execute('notes.post', { text: 'x' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');

    const stored = pending.get(held.pendingActionId);
    if (stored === undefined) throw new Error('unreachable');
    pending.save({ ...stored, input: { text: '' } });

    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
    expect(pending.get(held.pendingActionId)?.status).toBe('pending');
  });

  it('checks the agent grant on approval and restores the approving actor before saving the pending action', async () => {
    const { registry } = setup();
    const audit = new InMemoryAuditLog();
    const pending = new InMemoryPendingActionStore();
    const actAsOrder: string[] = [];
    let currentActorId = '';
    let saveSeenActorId = '';
    const grantsById = new Map<string, AgentGrantRecord>();
    const grantStore: AgentGrantStore = {
      list: async () => [],
      get: async (id) => grantsById.get(id),
      revoke: async () => false,
      activity: async () => [],
    };
    const unitOfWork: UnitOfWork = {
      run: async (context, work) => {
        currentActorId = context.actor.id;
        return work({
          audit,
          pending: {
            save: (action) => {
              saveSeenActorId = currentActorId;
              pending.save(action);
            },
            get: (id) => pending.get(id),
            list: (org, filter) => pending.list(org, filter),
          },
          tx: new StoreRegistryHandle([[AGENT_GRANT_STORE, grantStore]]),
          newId: () => crypto.randomUUID(),
          actAs: (actor) => {
            currentActorId = actor.id;
            actAsOrder.push(actor.id);
          },
        });
      },
    };
    const executor = new CommandExecutor({ registry, unitOfWork });

    const baseGrant: AgentGrantRecord = {
      id: 'grant-1',
      clientId: 'c1',
      clientName: 'Client',
      scopes: ['notes:post'],
      grantedByUserId: 'user-1',
      grantedByName: 'User 1',
      createdAt: '2026-11-25T09:00:00.000Z',
      lastUsedAt: null,
      expiresAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
      autoApprove: [],
    };

    const held = await executor.execute('notes.post', { text: 'checked' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');

    // Missing grant
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });

    // Revoked grant
    grantsById.set('grant-1', { ...baseGrant, revokedAt: '2026-11-25T09:30:00.000Z' });
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });

    // Expired grant
    grantsById.set('grant-1', { ...baseGrant, expiresAt: NOW.toISOString() });
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });

    // Grant without command scope
    grantsById.set('grant-1', { ...baseGrant, scopes: ['notes:read'] });
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });

    // Active grant: succeeds and saves pending action as the approving user
    grantsById.set('grant-1', baseGrant);
    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'executed' });
    expect(actAsOrder).toEqual(['agent-1', 'user-1']);
    expect(saveSeenActorId).toBe('user-1');

    // Agent pending action without grantId or blank grantId: refused fail-closed even without store lookup
    const noGrantActor: Actor = { type: 'agent', id: 'agent-no-grant', onBehalfOfUserId: 'user-1', scopes: new Set(['notes:post']) };
    const heldNoGrant = await executor.execute('notes.post', { text: 'no grant' }, as(noGrantActor));
    if (heldNoGrant.status !== 'confirmation_required') throw new Error('unreachable');
    expect(await executor.approve(heldNoGrant.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });

    const blankGrantActor: Actor = { type: 'agent', id: 'agent-blank-grant', onBehalfOfUserId: 'user-1', grantId: '   ', scopes: new Set(['notes:post']) };
    const heldBlankGrant = await executor.execute('notes.post', { text: 'blank grant' }, as(blankGrantActor));
    if (heldBlankGrant.status !== 'confirmation_required') throw new Error('unreachable');
    expect(await executor.approve(heldBlankGrant.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
  });

  it('refuses approval when an agent pending action lacks grantId even when AGENT_GRANT_STORE is absent', async () => {
    const { executor, notes, pending } = setup();
    const noGrantAgent: Actor = { type: 'agent', id: 'agent-no-grant', onBehalfOfUserId: 'user-1', scopes: new Set(['notes:post']) };
    const held = await executor.execute('notes.post', { text: 'no grant' }, as(noGrantAgent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');

    expect(await executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(notes).toEqual([]);
    expect(pending.get(held.pendingActionId)?.status).toBe('pending');
  });

  it('lists only the commands a token may call', () => {
    const { registry } = setup();
    expect(registry.listFor(new Set(['notes:read'])).map((c) => c.name)).toEqual(['notes.list']);
  });
});

describe('preview of pending actions', () => {
  function withPreview(preview: (input: { text: string }) => unknown) {
    const ctx = setup();
    const calls: Array<{ input: unknown; actor: string }> = [];
    ctx.registry.register(
      defineCommand({
        name: 'notes.stamp',
        description: 'Post a stamped note',
        input: z.object({ text: z.string().min(1) }),
        output: z.object({ index: z.number().int() }),
        scope: 'notes:post',
        risk: 'book',
        inverse: 'notes.reverse',
        handler: ({ text }) => ({ index: ctx.notes.push(text) - 1 }),
        preview: (input, context) => {
          calls.push({ input, actor: context.actor.id });
          return preview(input);
        },
      }),
    );
    return { ...ctx, calls };
  }

  it('stores the preview on the pending action and returns it, without changing state', async () => {
    const { executor, pending, notes, audit, calls } = withPreview(({ text }) => ({ wouldPost: [text] }));
    const held = await executor.execute('notes.stamp', { text: 'x' }, as(agent));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldPost: ['x'] } });
    if (held.status !== 'confirmation_required') throw new Error('unreachable');
    expect(pending.get(held.pendingActionId)?.preview).toEqual({ wouldPost: ['x'] });
    expect(calls).toEqual([{ input: { text: 'x' }, actor: 'agent-1' }]);
    expect(notes).toEqual([]);
    expect(audit.events(ORG)).toHaveLength(0);
  });

  it('computes the preview from the parsed input, not from what the agent sent', async () => {
    const { executor, pending } = withPreview((input) => input);
    // zod strips unknown keys, so an agent cannot smuggle text into the preview.
    const held = await executor.execute('notes.stamp', { text: 'x', preview: 'forged', extra: 1 }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');
    expect(held.preview).toEqual({ text: 'x' });
    expect(pending.get(held.pendingActionId)?.input).toEqual({ text: 'x' });
  });

  it('does not call the preview for a user, for auto-approved commands or for invalid input', async () => {
    const { executor, calls } = withPreview(() => 'p');
    await executor.execute('notes.stamp', { text: 'x' }, as(user));
    await executor.execute('notes.stamp', { text: 'x' }, as({ ...agent, autoApprove: new Set(['notes.stamp']) }));
    await executor.execute('notes.stamp', { text: '' }, as(agent));
    expect(calls).toEqual([]);
  });

  it('does not hold the command when the preview throws', async () => {
    const { executor, pending, notes } = withPreview(() => {
      throw new DomainError('unknown_account', 'no such account');
    });
    const result = await executor.execute('notes.stamp', { text: 'x' }, as(agent));
    expect(result).toEqual({ status: 'rejected', reason: 'preview_failed', code: 'unknown_account', details: 'no such account' });
    expect(pending.list(ORG)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it('lets an unexpected preview error propagate instead of reporting its message', async () => {
    const { executor, pending } = withPreview(() => {
      throw new Error('connection reset by 10.0.0.1');
    });
    await expect(executor.execute('notes.stamp', { text: 'x' }, as(agent))).rejects.toThrow('connection reset');
    expect(pending.list(ORG)).toEqual([]);
  });

  it('holds a command without a preview, with no preview field', async () => {
    const { executor, pending } = setup();
    const held = await executor.execute('notes.post', { text: 'x' }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('unreachable');
    expect('preview' in held).toBe(false);
    expect('preview' in (pending.get(held.pendingActionId) ?? {})).toBe(false);
  });
});

describe('listing pending actions', () => {
  it('lists an organization\'s actions oldest first and filters by status and grant', async () => {
    const { executor, pending } = setup();
    const other: Actor = { ...agent, id: 'agent-2', grantId: 'grant-2' };
    const at = (minute: number): CommandContext => ({ ...as(agent), now: new Date(Date.UTC(2026, 10, 25, 10, minute)) });
    // Queued out of time order on purpose: the list sorts by request time.
    const c = await executor.execute('notes.post', { text: 'c' }, at(30));
    const a = await executor.execute('notes.post', { text: 'a' }, at(10));
    const b = await executor.execute('notes.post', { text: 'b' }, { ...as(other), now: new Date(Date.UTC(2026, 10, 25, 10, 20)) });
    await executor.execute('notes.post', { text: 'elsewhere' }, { ...as(agent), organizationId: 'org-2' });
    const ids = [a, b, c].map((r) => (r.status === 'confirmation_required' ? r.pendingActionId : ''));

    expect(pending.list(ORG).map((x) => x.id)).toEqual(ids);
    expect(pending.list('org-none')).toEqual([]);
    expect(pending.list(ORG, { grantId: 'grant-2' }).map((x) => x.id)).toEqual([ids[1]]);

    await executor.decline(ids[0] ?? '', as(user));
    expect(pending.list(ORG, { status: 'rejected' }).map((x) => x.id)).toEqual([ids[0]]);
    expect(pending.list(ORG, { status: 'pending' }).map((x) => x.id)).toEqual([ids[1], ids[2]]);
    expect(pending.list(ORG, { status: 'pending', grantId: 'grant-1' }).map((x) => x.id)).toEqual([ids[2]]);
  });
});

describe('audit log', () => {
  it('chains events and detects tampering', async () => {
    const { executor, audit } = setup();
    await executor.execute('notes.post', { text: 'a' }, as(user));
    await executor.execute('notes.post', { text: 'b' }, as(user));
    const events = audit.events(ORG);
    expect(findBrokenLink(events)).toBeNull();

    const tampered = events.map((event, i) => (i === 0 ? { ...event, input: { text: 'changed' } } : event));
    expect(findBrokenLink(tampered)).toBe(1);
  });

  it('enforces channel, actor, and HUMAN_ONLY_SCOPES restrictions in listFor and execute', async () => {
    const { registry, executor, pending } = setup();
    registry.register(
      defineCommand({
        name: 'jobs.store',
        description: 'Job only',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        scope: 'notes:write',
        risk: 'draft',
        inverse: 'notes.reverse',
        channels: ['job'],
        handler: () => ({ ok: true }),
      }),
    );
    registry.register(
      defineCommand({
        name: 'admin.manage_agents',
        description: 'Human only scope',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        scope: 'agents:write',
        risk: 'irreversible',
        handler: () => ({ ok: true }),
      }),
    );
    const scopes = new Set(['notes:read', 'notes:write', 'agents:write']);
    expect(registry.listFor(scopes, { channel: 'ui', actorType: 'user' }).map((c) => c.name)).not.toContain('jobs.store');
    expect(registry.listFor(scopes, { channel: 'job', actorType: 'user' }).map((c) => c.name)).toContain('jobs.store');
    expect(registry.listFor(scopes, { channel: 'mcp', actorType: 'agent' }).map((c) => c.name)).not.toContain('admin.manage_agents');

    const actorWithScopes: Actor = { type: 'user', id: 'u1', scopes };
    const agentWithHumanScope: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes };
    expect(await executor.execute('jobs.store', {}, { actor: actorWithScopes, channel: 'api', organizationId: ORG, now: NOW })).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(await executor.execute('jobs.store', {}, { actor: actorWithScopes, channel: 'job', organizationId: ORG, now: NOW })).toMatchObject({ status: 'executed', output: { ok: true } });
    expect(await executor.execute('admin.manage_agents', {}, { actor: agentWithHumanScope, channel: 'mcp', organizationId: ORG, now: NOW })).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(pending.list(ORG)).toHaveLength(0);
  });

  it('serialises objects independently of key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
  });

  it('serialises Date and custom toJSON values identically to JSON.stringify', () => {
    const timestamp = new Date('2026-12-03T10:15:30.000Z');
    const custom = { toJSON: () => ({ z: 2, a: timestamp }) };
    expect(canonicalJson({ when: timestamp, custom })).toBe(canonicalJson(JSON.parse(JSON.stringify({ when: timestamp, custom }))));

    const { audit } = setup();
    const event = audit.append({
      organizationId: ORG,
      actorType: user.type,
      actorId: user.id,
      channel: 'api',
      command: 'notes.post',
      input: { when: timestamp },
      output: { ok: true },
      occurredAt: timestamp.toISOString(),
    });
    const reloaded = JSON.parse(JSON.stringify(event)) as typeof event;
    expect(findBrokenLink([reloaded])).toBeNull();
  });
});

describe('money', () => {
  it('rejects fractional minor units', () => {
    expect(() => money(10.5, 'EUR')).toThrow(RangeError);
  });

  it('adds only equal currencies', () => {
    expect(add(money(100, 'EUR'), money(20, 'EUR'))).toEqual(money(120, 'EUR'));
    expect(() => add(money(1, 'EUR'), money(1, 'CHF'))).toThrow(RangeError);
  });

  it('recognises a balanced entry', () => {
    expect(isBalanced([money(100_00, 'EUR'), money(20_00, 'EUR'), money(-120_00, 'EUR')])).toBe(true);
    expect(isBalanced([money(100_00, 'EUR'), money(-99_99, 'EUR')])).toBe(false);
    expect(isBalanced([])).toBe(false);
  });
});

describe('applyBasisPoints', () => {
  it('rounds half away from zero', () => {
    expect(applyBasisPoints(1005, 2000)).toBe(201); // 201.0
    expect(applyBasisPoints(1002, 500)).toBe(50); // 50.1
    expect(applyBasisPoints(1010, 500)).toBe(51); // 50.5 rounds up
    expect(applyBasisPoints(-1010, 500)).toBe(-51); // -50.5 rounds away from zero
    expect(applyBasisPoints(1009, 500)).toBe(50); // 50.45 rounds down
    expect(applyBasisPoints(-1009, 500)).toBe(-50);
    expect(applyBasisPoints(10, 490)).toBe(0); // 0.49
    expect(applyBasisPoints(11, 490)).toBe(1); // 0.539
    expect(applyBasisPoints(0, 2000)).toBe(0);
    expect(Object.is(applyBasisPoints(-1, 100), 0)).toBe(true);
  });

  it('does not lose precision on large amounts and rejects non-integers', () => {
    expect(applyBasisPoints(9_000_000_000_000, 2000)).toBe(1_800_000_000_000);
    expect(() => applyBasisPoints(1.5, 2000)).toThrow(RangeError);
    expect(() => applyBasisPoints(100, 20.5)).toThrow(RangeError);
    expect(() => applyBasisPoints(Number.MAX_SAFE_INTEGER, 100_000)).toThrow(RangeError);
  });
});

describe('country registry', () => {
  it('refuses unknown countries', () => {
    const registry = new CountryRegistry();
    expect(() => registry.get('XX')).toThrow();
    expect(registry.codes()).toEqual([]);
  });
});

describe('approval dialogue', () => {
  const held = async (executor: CommandExecutor, actor: Actor, text: string, approvalReason?: string): Promise<string> => {
    const result = await executor.execute('notes.post', { text }, as(actor), approvalReason === undefined ? {} : { approvalReason });
    if (result.status !== 'confirmation_required') throw new Error('unreachable');
    return result.pendingActionId;
  };

  it('keeps the reason beside the input, trimmed, and the note on the declined action', async () => {
    const { executor, pending } = setup();
    const id = await held(executor, agent, 'x', '  the receipt says so  ');
    expect(pending.get(id)).toMatchObject({ reason: 'the receipt says so', input: { text: 'x' } });
    await executor.decline(id, as(user), { note: ' wrong account ' });
    expect(pending.get(id)).toMatchObject({ status: 'rejected', reason: 'the receipt says so', declineNote: 'wrong account' });
  });

  it('counts an empty text as none and refuses one over 500 characters', async () => {
    const { executor, pending } = setup();
    const id = await held(executor, agent, 'x', '   ');
    expect(pending.get(id)).not.toHaveProperty('reason');
    expect(await executor.execute('notes.post', { text: 'y' }, as(agent), { approvalReason: 'a'.repeat(501) })).toMatchObject({ reason: 'invalid_input' });
    expect(await executor.decline(id, as(user), { note: 'a'.repeat(501) })).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
    expect(pending.get(id)?.status).toBe('pending');
    await executor.decline(id, as(user), { note: '' });
    expect(pending.get(id)).not.toHaveProperty('declineNote');
  });

  it('ignores a reason when nothing waits', async () => {
    const { executor, audit, pending } = setup();
    expect(await executor.execute('notes.post', { text: 'x' }, as(user), { approvalReason: 'because' })).toMatchObject({ status: 'executed' });
    expect(JSON.stringify(audit.events(ORG))).not.toContain('because');
    expect(pending.list(ORG)).toEqual([]);
  });

  it('gives an agent its own grant requests only, newest first', async () => {
    const { executor } = setup();
    const first = await held(executor, agent, 'one');
    const second = await held(executor, agent, 'two');
    const foreign = await held(executor, { ...agent, grantId: 'grant-2' }, 'three');
    const ids = async (context: CommandContext, filter: { ids?: string[]; status?: 'pending' | 'rejected'; limit?: number } = {}) =>
      (await executor.ownRequests(context, { limit: 50, ...filter })).map((action) => action.id);
    expect(await ids(as(agent))).toEqual([second, first]);
    expect(await ids(as(agent), { limit: 1 })).toEqual([second]);
    expect(await ids(as(agent), { ids: [first, foreign] })).toEqual([first]);
    await executor.decline(first, as(user));
    expect(await ids(as(agent), { status: 'rejected' })).toEqual([first]);
    expect(await ids({ ...as(agent), organizationId: 'org-2' })).toEqual([]);
    expect(await ids(as(user))).toEqual([]);
    const { grantId: _grantId, ...withoutGrant } = agent;
    expect(await ids(as(withoutGrant))).toEqual([]);
  });
});
