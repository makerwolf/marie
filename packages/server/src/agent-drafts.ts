/**
 * The drafts an agent left without asking to post them, as approvals (ADR-0074). They are read from the ledger each
 * time; a decision is recorded like that of a request. This is where the ledger and the command layer meet: the core
 * knows nothing of journal entries.
 */
import { AGENT_GRANT_STORE, PENDING_ACTION_STORE, type CommandContext, type CommandExecutor, type DecisionResult, type PendingAction, type UnitScope } from '@marie/core';
import { LEDGER_STORE, asksToPost, isAgentDraft, postPreview, type EntryMaker } from '@marie/ledger';

const labelsOf = ({ program, model }: EntryMaker): { readonly program?: string; readonly model?: string } => ({
  ...(program !== null && { program }),
  ...(model !== null && { model }),
});

/** An item of the list of approvals: a pending action, or a draft that looks like one. */
export interface ApprovalItem extends PendingAction {
  /** Declining also discards a draft of the booking. */
  readonly discardsDraft: boolean;
}

/**
 * What waits for this person: the requests of their agents and the open drafts of the grants they gave (revoked ones
 * too) for which no posting is asked for, oldest first. `requests` are all waiting requests of the organization.
 */
export async function withAgentDrafts(scope: UnitScope, context: CommandContext, requests: readonly PendingAction[]): Promise<readonly ApprovalItem[]> {
  const ledger = scope.tx.get(LEDGER_STORE);
  const userId = context.actor.id;
  const items: ApprovalItem[] = [];
  for (const request of requests) {
    if (request.requestedBy.onBehalfOfUserId !== userId) continue;
    const entryId = request.command === 'journal.post' ? (request.input as { id?: unknown } | null)?.id : undefined;
    items.push({ ...request, discardsDraft: typeof entryId === 'string' && (await isAgentDraft(ledger, entryId)) });
  }
  const grants = await scope.tx.get(AGENT_GRANT_STORE).list({ userId, includeRevoked: true, now: context.now });
  for (const { entry, maker } of await ledger.listAgentDrafts(grants.map((grant) => grant.id))) {
    // One card per entry: a waiting request is the card, whoever it was sent for.
    if (requests.some((request) => asksToPost(request, entry.id))) continue;
    items.push({
      id: entry.id,
      organizationId: context.organizationId,
      command: 'journal.post',
      input: { id: entry.id },
      preview: postPreview(entry),
      requestedBy: { type: 'agent', id: maker.actorId ?? '', onBehalfOfUserId: userId, ...(maker.grantId !== null && { grantId: maker.grantId }), scopes: new Set(), ...labelsOf(maker) },
      requestedAt: maker.createdAt,
      channel: 'mcp',
      status: 'pending',
      origin: 'draft',
      discardsDraft: true,
    });
  }
  return items.sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : 0));
}

/** The person approves (posts) or declines (discards) a draft of one of their agents. */
export function decideAgentDraft(
  executor: CommandExecutor,
  entryId: string,
  verb: 'approve' | 'decline',
  context: CommandContext,
  note?: string,
): Promise<DecisionResult> {
  return executor.decideUnrequested(
    'journal.post',
    { id: entryId },
    verb,
    context,
    async (tx) => {
      const ledger = tx.get(LEDGER_STORE);
      // The lock comes first, so a second decision waits and then finds no draft.
      const maker = await ledger.getEntryMaker(entryId, { forUpdate: true });
      if (maker?.grantId === undefined || maker.grantId === null || !(await isAgentDraft(ledger, entryId))) return undefined;
      const waiting = await tx.get(PENDING_ACTION_STORE).list(context.organizationId, { status: 'pending' });
      if (waiting.some((request) => asksToPost(request, entryId))) return undefined;
      const grant = await tx.get(AGENT_GRANT_STORE).get(maker.grantId);
      if (grant === undefined) return undefined;
      return {
        requestedBy: { type: 'agent', id: maker.actorId ?? grant.clientId, onBehalfOfUserId: grant.grantedByUserId, grantId: grant.id, scopes: new Set(), ...labelsOf(maker) },
        requestedAt: maker.createdAt,
        channel: 'mcp',
      };
    },
    note === undefined ? {} : { note },
  );
}
