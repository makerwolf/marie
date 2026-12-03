import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CommandExecutor,
  CommandRegistry,
  InMemoryAuditLog,
  DomainError,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  defineCommand,
  storeKey,
  type Actor,
  type AuditEntry,
  type CommandContext,
  type PendingAction,
  type UnitOfWork,
} from './index.js';

const ORG = 'org-1';
const NOW = new Date('2026-11-26T10:00:00Z');
const COUNTER = storeKey<{ value: number }>('counter');
const scopes = new Set(['t:write', 't:post']);
const user: Actor = { type: 'user', id: 'u1', scopes };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes };
const as = (actor: Actor): CommandContext => ({ actor, channel: 'mcp', organizationId: ORG, now: NOW });

/** Records how the executor uses a pending store. */
class SpyPendingStore extends InMemoryPendingActionStore {
  lockedGets = 0;
  override get(id: string, options?: { readonly forUpdate?: boolean }): PendingAction | undefined {
    if (options?.forUpdate === true) this.lockedGets++;
    return super.get(id);
  }
}

/** A unit of work that is atomic for the counter store: it restores the counter when the work throws. */
function transactional() {
  const audit = new InMemoryAuditLog();
  const pending = new SpyPendingStore();
  const counter = { value: 0 };
  const calls = { actAs: [] as string[], runs: 0 };
  const failNextAudit = { value: false };
  const unitOfWork: UnitOfWork = {
    async run(_context, work) {
      calls.runs++;
      const before = counter.value;
      try {
        return await work({
          audit: {
            append: (entry: AuditEntry) => {
              if (failNextAudit.value) throw new Error('audit failed');
              return audit.append(entry);
            },
          },
          pending,
          tx: new StoreRegistryHandle([[COUNTER, counter]]),
          newId: () => `id-${calls.runs}`,
          actAs: (actor) => void calls.actAs.push(actor.id),
        });
      } catch (error) {
        counter.value = before;
        throw error;
      }
    },
  };
  const registry = new CommandRegistry();
  registry.register(
    defineCommand({
      name: 't.bump',
      description: 'Increments the counter, then optionally fails.',
      input: z.object({ fail: z.boolean().default(false), refuse: z.boolean().default(false) }),
      output: z.object({ value: z.number() }),
      scope: 't:write',
      risk: 'draft',
      inverse: 't.bump',
      handler: ({ fail, refuse }, context) => {
        const store = context.tx.get(COUNTER);
        store.value += 1;
        if (refuse) throw new DomainError('rule_broken', 'The rule says no.');
        if (fail) throw new Error('handler failed');
        return { value: store.value };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 't.book',
      description: 'A book command.',
      input: z.object({ refuse: z.boolean().default(false) }),
      output: z.object({ value: z.number() }),
      scope: 't:post',
      risk: 'book',
      inverse: 't.bump',
      handler: ({ refuse }, context) => {
        const value = ++context.tx.get(COUNTER).value;
        if (refuse) throw new DomainError('rule_broken', 'The rule says no.');
        return { value };
      },
    }),
  );
  return { executor: new CommandExecutor({ registry, unitOfWork }), audit, pending, counter, calls, failNextAudit };
}

describe('unit of work', () => {
  it('runs every execution in one unit and gives handlers their transaction-scoped stores', async () => {
    const t = transactional();
    expect(await t.executor.execute('t.bump', {}, as(user))).toMatchObject({ status: 'executed', output: { value: 1 }, auditSeq: 1 });
    expect(t.calls.runs).toBe(1);
  });

  it('rolls the handler effect back when the handler throws, and writes no audit event', async () => {
    const t = transactional();
    await expect(t.executor.execute('t.bump', { fail: true }, as(user))).rejects.toThrow('handler failed');
    expect(t.counter.value).toBe(0);
    expect(t.audit.events(ORG)).toHaveLength(0);
  });

  it('turns a domain error into a rejected result, rolled back and not audited', async () => {
    const t = transactional();
    expect(await t.executor.execute('t.bump', { refuse: true }, as(user))).toEqual({
      status: 'rejected',
      reason: 'domain_error',
      code: 'rule_broken',
      details: 'The rule says no.',
    });
    expect(t.counter.value).toBe(0);
    expect(t.audit.events(ORG)).toHaveLength(0);
    // The executor stays usable afterwards.
    expect(await t.executor.execute('t.bump', {}, as(user))).toMatchObject({ status: 'executed', output: { value: 1 } });
  });

  it('keeps the pending action pending when the approved command breaks a rule, and lets a human decline it', async () => {
    const t = transactional();
    const held = await t.executor.execute('t.book', { refuse: true }, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    const approved = await t.executor.approve(held.pendingActionId, as(user));
    expect(approved).toMatchObject({ status: 'rejected', reason: 'domain_error', code: 'rule_broken' });
    // Rolled back as a whole: no effect, no audit event, and no decision recorded.
    expect(t.counter.value).toBe(0);
    expect(t.audit.events(ORG)).toHaveLength(0);
    expect(t.pending.get(held.pendingActionId)).toMatchObject({ status: 'pending' });
    expect(t.pending.get(held.pendingActionId)).not.toHaveProperty('decidedByUserId');
    expect(await t.executor.decline(held.pendingActionId, as(user))).toMatchObject({ status: 'declined' });
    expect(t.pending.get(held.pendingActionId)).toMatchObject({ status: 'rejected', decidedByUserId: 'u1' });
  });

  it('lets an unexpected error on approval propagate and leaves the action pending', async () => {
    const t = transactional();
    const held = await t.executor.execute('t.book', {}, as(agent));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    t.failNextAudit.value = true;
    await expect(t.executor.approve(held.pendingActionId, as(user))).rejects.toThrow('audit failed');
    expect(t.counter.value).toBe(0);
    expect(t.pending.get(held.pendingActionId)).toMatchObject({ status: 'pending' });
  });

  it('rolls the handler effect back when the audit append fails', async () => {
    const t = transactional();
    t.failNextAudit.value = true;
    await expect(t.executor.execute('t.bump', {}, as(user))).rejects.toThrow('audit failed');
    expect(t.counter.value).toBe(0);
  });

  it('locks the pending action while deciding and runs the released command as the agent', async () => {
    const t = transactional();
    const held = await t.executor.execute('t.book', {}, as(agent));
    expect(held.status).toBe('confirmation_required');
    if (held.status !== 'confirmation_required') return;
    const saved: PendingAction | undefined = t.pending.get(held.pendingActionId);
    expect(saved).toMatchObject({ id: held.pendingActionId, status: 'pending' });
    expect(await t.executor.approve(held.pendingActionId, as(user))).toMatchObject({ status: 'executed' });
    expect(t.pending.lockedGets).toBe(1);
    expect(t.calls.actAs).toEqual(['a1', 'u1']);
    expect(t.counter.value).toBe(1);
  });

  it('refuses a store that the unit of work does not provide', () => {
    expect(() => new StoreRegistryHandle().get(COUNTER)).toThrow(/not available/);
  });
});
