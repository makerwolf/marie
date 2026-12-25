import {
  CommandExecutor,
  CommandRegistry,
  defineCommand,
  registerAgentCommands,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { LEDGER_STORE, registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOrganization } from './bootstrap.js';
import { PgPendingActionStore } from './pending-store.js';
import { bindTransaction, PgUnitOfWork } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'audit:read', 'agents:read', 'agents:write', 'test:write'];
const user = (id: string): Actor => ({ type: 'user', id, scopes: new Set(SCOPES) });
let grantIdA = '';
const agent = (userId: string, grantId = grantIdA): Actor => ({
  type: 'agent',
  id: 'agent-1',
  onBehalfOfUserId: userId,
  grantId,
  scopes: new Set(SCOPES),
});

describe.skipIf(!databaseTestsEnabled)('command layer on PostgreSQL', () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let ownerA: string;
  let ownerB: string;
  let registry: CommandRegistry;
  let executor: CommandExecutor;
  let failAudit = false;

  const ctx = (organizationId: string, actor: Actor, now = new Date('2026-11-26T09:00:00Z')): CommandContext => ({
    actor,
    channel: 'api',
    organizationId,
    now,
  });
  const run = async (organizationId: string, actor: Actor, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(organizationId, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result;
  };
  const count = async (sql: string, params: unknown[] = []) => (await t.admin.query<{ n: number }>(sql, params)).rows[0]?.n as number;

  beforeAll(async () => {
    t = await createTestDatabase();
    const a = await createOrganization(t.db, { name: 'A', country: 'XX', baseCurrency: 'EUR', ownerEmail: 'a@example.test', ownerName: 'A' });
    const b = await createOrganization(t.db, { name: 'B', country: 'XX', baseCurrency: 'EUR', ownerEmail: 'b@example.test', ownerName: 'B' });
    [orgA, ownerA, orgB, ownerB] = [a.organizationId, a.ownerUserId, b.organizationId, b.ownerUserId];
    grantIdA = (
      await t.admin.query<{ id: string }>(
        `INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes) VALUES ($1, 'agent-1', 'Agent 1', $2, $3) RETURNING id`,
        [orgA, ownerA, SCOPES],
      )
    ).rows[0]?.id as string;

    registry = new CommandRegistry();
    registerAgentCommands(registry);
    registerLedgerCommands(registry);
    // Test-only commands that write through the repository and then fail.
    registry.register(
      defineCommand({
        name: 'test.write_then_throw',
        description: 'Creates an account, then fails.',
        input: z.object({ key: z.string() }),
        output: z.object({}),
        scope: 'test:write',
        risk: 'draft',
        inverse: 'test.write_then_throw',
        handler: async ({ key }, context) => {
          await context.tx.get(LEDGER_STORE).createAccount({ key, name: key, kind: 'asset' });
          throw new Error('handler failed after writing');
        },
      }),
    );
    registry.register(
      defineCommand({
        name: 'test.write',
        description: 'Creates an account.',
        input: z.object({ key: z.string() }),
        output: z.object({ id: z.string() }),
        scope: 'test:write',
        risk: 'draft',
        inverse: 'test.write',
        handler: async ({ key }, context) => ({ id: (await context.tx.get(LEDGER_STORE).createAccount({ key, name: key, kind: 'asset' })).id }),
      }),
    );
    expect(registry.problems()).toEqual([]);

    const real = new PgUnitOfWork(t.db);
    // The same unit of work, but the audit append can be made to fail.
    const flaky: UnitOfWork = {
      run: (context, work) =>
        real.run(context, (scope) =>
          work({
            ...scope,
            audit: {
              append: (entry) => {
                if (failAudit) throw new Error('audit append failed');
                return scope.audit.append(entry);
              },
            },
          }),
        ),
    };
    executor = new CommandExecutor({ registry, unitOfWork: flaky });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('runs the ledger commands end to end with one audit event per write and none per read', async () => {
    const owner = user(ownerA);
    const bank = (await run(orgA, owner, 'account.create', { key: 'bank', name: 'Bank', kind: 'asset' })).output as { id: string };
    const sales = (await run(orgA, owner, 'account.create', { key: 'sales', name: 'Sales', kind: 'income' })).output as { id: string };
    const listed = await run(orgA, owner, 'account.list', {});
    expect(listed.auditSeq).toBeNull();
    expect((listed.output as { accounts: Array<{ key: string }> }).accounts.map((a) => a.key)).toEqual(['bank', 'sales']);

    const draftInput = {
      entryDate: '2026-11-20',
      description: 'Invoice 1',
      lines: [
        { accountId: bank.id, amount: 12000, currency: 'EUR' },
        { accountId: sales.id, amount: -12000, currency: 'EUR', tax: { code: 'X:std', rateBp: 2000, baseAmount: -10000, amount: -2000, pointDate: '2026-11-20' } },
      ],
    };
    expect(await executor.execute('journal.draft.create', { ...draftInput, lines: [{ ...draftInput.lines[0] }, { ...draftInput.lines[1], amount: -11999 }] }, ctx(orgA, owner))).toMatchObject({
      status: 'rejected',
      reason: 'invalid_input',
    });
    const draft = (await run(orgA, owner, 'journal.draft.create', draftInput)).output as { id: string; status: string };
    expect(draft.status).toBe('draft');
    const posted = (await run(orgA, owner, 'journal.post', { id: draft.id })).output as { sequenceNo: number; status: string };
    expect(posted).toMatchObject({ status: 'posted', sequenceNo: 1 });
    const reversed = (await run(orgA, owner, 'journal.reverse', { id: draft.id })).output as { reversesEntryId: string; sequenceNo: number; lines: Array<{ amount: number }> };
    expect(reversed).toMatchObject({ reversesEntryId: draft.id, sequenceNo: 2 });
    expect(reversed.lines.map((l) => l.amount)).toEqual([-12000, 12000]);

    const list = (await run(orgA, owner, 'journal.list', { status: 'posted' })).output as { entries: unknown[] };
    expect(list.entries).toHaveLength(2);
    const got = (await run(orgA, owner, 'journal.get', { id: draft.id })).output as { lines: unknown[] };
    expect(got.lines).toHaveLength(2);

    // 2 accounts + draft + post + reverse = 5 writes; reads wrote nothing.
    expect(await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA])).toBe(5);
    expect((await run(orgA, owner, 'audit.verify', {})).output).toEqual({ intact: true, eventCount: 5, firstBrokenSeq: null });
    // A second reversal is refused and, being a thrown error, leaves nothing behind.
    expect(await executor.execute('journal.reverse', { id: draft.id }, ctx(orgA, owner))).toMatchObject({ reason: 'domain_error', code: 'already_reversed' });
    expect(await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA])).toBe(5);
  });

  it('commits nothing when a handler throws after writing', async () => {
    const before = await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA]);
    await expect(executor.execute('test.write_then_throw', { key: 'ghost' }, ctx(orgA, user(ownerA)))).rejects.toThrow('handler failed after writing');
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE key = 'ghost'`)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA])).toBe(before);
  });

  it('rolls back the handler writes when the audit append fails', async () => {
    const before = await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA]);
    failAudit = true;
    try {
      await expect(executor.execute('test.write', { key: 'unaudited' }, ctx(orgA, user(ownerA)))).rejects.toThrow('audit append failed');
    } finally {
      failAudit = false;
    }
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE key = 'unaudited'`)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1`, [orgA])).toBe(before);
    // and a normal write afterwards still works and continues the chain without a gap
    await run(orgA, user(ownerA), 'test.write', { key: 'audited' });
    expect((await run(orgA, user(ownerA), 'audit.verify', {})).output).toMatchObject({ intact: true });
  });

  async function prepareDraft(org: string, owner: string, key: string): Promise<string> {
    const a = (await run(org, user(owner), 'account.create', { key: `${key}-a`, name: 'a', kind: 'asset' })).output as { id: string };
    const b = (await run(org, user(owner), 'account.create', { key: `${key}-b`, name: 'b', kind: 'income' })).output as { id: string };
    const draft = await run(org, user(owner), 'journal.draft.create', {
      entryDate: '2026-11-21',
      description: key,
      lines: [{ accountId: a.id, amount: 100, currency: 'EUR' }, { accountId: b.id, amount: -100, currency: 'EUR' }],
    });
    return (draft.output as { id: string }).id;
  }

  it('holds an agent posting for confirmation and executes it exactly once on approval', async () => {
    const draftId = await prepareDraft(orgA, ownerA, 'agent-post');
    const held = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA)));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldPost: { id: draftId, status: 'draft' } } });
    if (held.status !== 'confirmation_required') return;
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE id = $1 AND status = 'posted'`, [draftId])).toBe(0);
    const stored = await t.admin.query(`SELECT status, requested_by_grant_id, id FROM pending_action WHERE id = $1`, [held.pendingActionId]);
    expect(stored.rows[0]).toMatchObject({ status: 'pending', requested_by_grant_id: grantIdA });
    // v7 id, generated by the database
    expect(held.pendingActionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);

    // The agent itself may not approve; another user may not either.
    expect(await executor.approve(held.pendingActionId, ctx(orgA, agent(ownerA)))).toMatchObject({ reason: 'not_allowed_to_decide' });
    expect(await executor.approve(held.pendingActionId, ctx(orgA, user('someone-else')))).toMatchObject({ reason: 'not_allowed_to_decide' });

    const outcomes = await Promise.all([
      executor.approve(held.pendingActionId, ctx(orgA, user(ownerA))),
      executor.approve(held.pendingActionId, ctx(orgA, user(ownerA))),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['executed', 'rejected']);
    expect(outcomes.find((o) => o.status === 'rejected')).toMatchObject({ reason: 'not_pending', details: 'approved' });

    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE id = $1 AND status = 'posted'`, [draftId])).toBe(1);
    const events = await t.admin.query(`SELECT entry FROM audit_event WHERE organization_id = $1 AND entry->>'command' = 'journal.post' AND entry->>'pendingActionId' = $2`, [orgA, held.pendingActionId]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].entry).toMatchObject({ actorType: 'agent', actorId: 'agent-1', confirmedByUserId: ownerA, grantId: grantIdA });
    const posting = (await t.admin.query(`SELECT posted_by_actor_type, posted_by_actor_id FROM journal_entry WHERE id = $1`, [draftId])).rows[0];
    expect(posting).toEqual({ posted_by_actor_type: 'agent', posted_by_actor_id: 'agent-1' });
    expect(await count(`SELECT count(*)::int AS n FROM pending_action WHERE id = $1 AND status = 'approved' AND decided_by_user_id = $2`, [held.pendingActionId, ownerA])).toBe(1);
  });

  it('keeps the action pending when the approved command fails, and lets a human decline', async () => {
    const draftId = await prepareDraft(orgA, ownerA, 'agent-fail');
    const held = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA)));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    // The draft disappears before the human approves, so the handler fails.
    // An agent discards it: a person doing so would close the request (ADR-0074).
    await run(orgA, agent(ownerA), 'journal.draft.discard', { id: draftId });
    expect(await executor.approve(held.pendingActionId, ctx(orgA, user(ownerA)))).toMatchObject({ reason: 'domain_error', code: 'not_found' });
    expect((await t.admin.query(`SELECT status FROM pending_action WHERE id = $1`, [held.pendingActionId])).rows[0]).toEqual({ status: 'pending' });
    expect(await executor.decline(held.pendingActionId, ctx(orgA, user(ownerA)))).toMatchObject({ status: 'declined' });
    expect(await executor.approve(held.pendingActionId, ctx(orgA, user(ownerA)))).toMatchObject({ reason: 'not_pending', details: 'rejected' });
    // An impossible action is not queued at all: the preview throws.
    const refused = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA)));
    expect(refused).toMatchObject({ status: 'rejected', reason: 'preview_failed' });
  });

  it('stores the reason and the note, and freezes the reason like the input', async () => {
    const draftId = await prepareDraft(orgA, ownerA, 'agent-reason');
    const held = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA)), { approvalReason: 'no receipt exists' });
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    const row = async () => (await t.admin.query(`SELECT reason, decline_note, input, status FROM pending_action WHERE id = $1`, [held.pendingActionId])).rows[0];
    expect(await row()).toEqual({ reason: 'no receipt exists', decline_note: null, input: { id: draftId }, status: 'pending' });
    await expect(t.admin.query(`UPDATE pending_action SET reason = 'other' WHERE id = $1`, [held.pendingActionId])).rejects.toThrow(/pending_action_frozen/);
    await expect(t.admin.query(`UPDATE pending_action SET decline_note = 'x' WHERE id = $1`, [held.pendingActionId])).rejects.toThrow(/pending_action_decline_note_rejected/);
    await executor.decline(held.pendingActionId, ctx(orgA, user(ownerA)), { note: 'there is one' });
    expect(await row()).toMatchObject({ reason: 'no receipt exists', decline_note: 'there is one', status: 'rejected' });
    const [own] = await executor.ownRequests(ctx(orgA, agent(ownerA)), { limit: 1, ids: [held.pendingActionId] });
    expect(own).toMatchObject({ reason: 'no receipt exists', declineNote: 'there is one' });
    expect(await executor.ownRequests(ctx(orgB, agent(ownerA)), { limit: 100 })).toEqual([]);
  });

  it('keeps organizations apart at the command level', async () => {
    const draftId = await prepareDraft(orgA, ownerA, 'cross');
    // Organization B cannot read A's entry or its pending action, and cannot decide it.
    expect(await executor.execute('journal.get', { id: draftId }, ctx(orgB, user(ownerB)))).toMatchObject({ reason: 'domain_error', code: 'not_found' });
    const held = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA)));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');
    expect(await executor.approve(held.pendingActionId, ctx(orgB, user(ownerA)))).toMatchObject({ reason: 'unknown_pending_action' });
    // A forged organization in the context fails closed instead of reaching A's data.
    const listedB = (await run(orgB, user(ownerB), 'account.list', {})).output as { accounts: unknown[] };
    expect(listedB.accounts).toEqual([]);
    const pending = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, orgB, user(ownerB));
      return new PgPendingActionStore(trx).list(orgA);
    });
    expect(pending).toEqual([]);
    // and the chains of both organizations verify independently
    expect((await run(orgB, user(ownerB), 'audit.verify', {})).output).toMatchObject({ intact: true });
  });

  it('lists pending actions of an organization oldest first and filters them', async () => {
    const list = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, orgA, user(ownerA));
      return new PgPendingActionStore(trx).list(orgA, { grantId: grantIdA });
    });
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(list.map((a) => a.requestedAt)).toEqual([...list.map((a) => a.requestedAt)].sort());
    expect(list[0]?.requestedBy.scopes.has('ledger:post')).toBe(true);
    const pendingOnly = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, orgA, user(ownerA));
      return new PgPendingActionStore(trx).list(orgA, { status: 'pending' });
    });
    expect(pendingOnly.every((a) => a.status === 'pending')).toBe(true);
  });

  it('declines an already-queued action when its agent grant is revoked, and refuses its approval', async () => {
    const tempGrantId = (
      await t.admin.query<{ id: string }>(
        `INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes) VALUES ($1, 'agent-temp', 'Temp Agent', $2, $3) RETURNING id`,
        [orgA, ownerA, SCOPES],
      )
    ).rows[0]?.id as string;
    const draftId = await prepareDraft(orgA, ownerA, 'revoked-grant');
    const held = await executor.execute('journal.post', { id: draftId }, ctx(orgA, agent(ownerA, tempGrantId)));
    if (held.status !== 'confirmation_required') throw new Error('expected a held action');

    await run(orgA, user(ownerA), 'agent.revoke_grant', { id: tempGrantId });
    // Revoking ends what the agent left waiting, in the same transaction.
    expect((await t.admin.query(`SELECT status, decided_by_user_id FROM pending_action WHERE id = $1`, [held.pendingActionId])).rows[0]).toEqual({ status: 'rejected', decided_by_user_id: ownerA });
    expect(await executor.approve(held.pendingActionId, ctx(orgA, user(ownerA)))).toMatchObject({ status: 'rejected', reason: 'not_pending' });
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE id = $1 AND status = 'posted'`, [draftId])).toBe(0);
  });
});
