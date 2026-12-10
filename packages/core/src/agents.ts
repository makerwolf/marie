/**
 * Connected agents as a human sees them: the grants users gave to MCP clients, and what an agent did. The grant
 * itself is created by the authorization server when a user consents; here live only the port the commands need and
 * the three commands a human uses (list, revoke, recent activity). Scopes: `agents:read` and `agents:write`, which
 * are never offered to agents (a grant cannot manage grants).
 */
import { z } from 'zod';
import { AGENT_GRANT_STORE, type ActivitySubject } from './agent-grants.js';
import { PENDING_ACTION_STORE } from './unit-of-work.js';
import { defineCommand, type CommandRegistry } from './commands.js';
import { DomainError } from './errors.js';

export { AGENT_GRANT_STORE, type ActivitySubject, type AgentActivityEntry, type AgentGrantRecord, type AgentGrantStore } from './agent-grants.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const idOf = (value: unknown): string | undefined => (isRecord(value) && typeof value['id'] === 'string' ? value['id'] : undefined);

/**
 * The journal entry or receipt behind an audited command, read from the command's recorded output (the shapes are those
 * of the commands' output schemas). Unknown commands and outputs give nothing.
 */
export function activitySubject(command: string, output: unknown): ActivitySubject | null {
  if (!isRecord(output)) return null;
  const entry = (id: string | undefined): ActivitySubject | null => (id === undefined ? null : { kind: 'journal_entry', id });
  const invoice = (id: string | undefined): ActivitySubject | null => (id === undefined ? null : { kind: 'invoice', id });
  const contact = (id: string | undefined): ActivitySubject | null => (id === undefined ? null : { kind: 'contact', id });
  const receipt = (id: string | undefined): ActivitySubject | null => (id === undefined ? null : { kind: 'receipt', id });
  switch (command) {
    case 'journal.post':
    case 'journal.reverse':
    case 'journal.draft.create':
      return entry(idOf(output));
    case 'booking.record_expense':
    case 'booking.record_income':
      return entry(idOf(output['entry']));
    case 'receipt.book':
      return entry(idOf(output['entry'])) ?? receipt(idOf(output['receipt']));
    case 'invoice.draft.create':
    case 'invoice.draft.update':
    case 'invoice.issue':
    case 'invoice.cancel':
      return invoice(command === 'invoice.cancel' ? idOf(output['original']) : idOf(output));
    case 'invoice.record_payment':
    case 'invoice.record_refund':
    case 'invoice.reopen':
    case 'invoice.reopen.cancel':
      return invoice(idOf(output['document']));
    case 'contact.create':
    case 'contact.update':
      return contact(idOf(output['contact']));
    case 'receipt.capture':
      return receipt(idOf(output['receipt']));
    case 'receipt.update':
    case 'receipt.mark_ready':
    case 'receipt.reject':
    case 'receipt.reopen':
      return receipt(idOf(output));
    default:
      return null;
  }
}

/** Scopes that only a person holds: never part of a grant. */
export const HUMAN_ONLY_SCOPES: ReadonlySet<string> = new Set(['agents:read', 'agents:write', 'file_access:read', 'mail_settings:read', 'mail_settings:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);

const id = z.uuid();

const grantOutput = z.object({
  id,
  clientId: z.string(),
  clientName: z.string(),
  scopes: z.array(z.string()),
  grantedByUserId: z.string(),
  grantedByName: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  autoApprove: z.array(z.string()),
});

function requireUser(actorType: string): void {
  if (actorType !== 'user') throw new DomainError('not_a_user', 'Only a person can manage agent grants.');
}

export function registerAgentCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'agent.list_grants',
      description: 'The agents (MCP clients) the signed-in user has connected to this organization: client, scopes, when it was created and last used.',
      input: z.object({ includeRevoked: z.boolean().default(false) }),
      output: z.object({ grants: z.array(grantOutput) }),
      scope: 'agents:read',
      risk: 'read',
      handler: async (input, context) => {
        requireUser(context.actor.type);
        const grants = await context.tx.get(AGENT_GRANT_STORE).list({ userId: context.actor.id, includeRevoked: input.includeRevoked, now: context.now });
        return { grants: grants.map((grant) => grantOutput.parse(grant)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'agent.revoke_grant',
      description: 'Disconnect an agent: its tokens stop working at once and it has to ask for access again. Only your own grants.',
      input: z.object({ id }),
      output: z.object({ id, revokedAt: z.string() }),
      scope: 'agents:write',
      // The agent cannot get its grant back; it needs a new consent.
      risk: 'irreversible',
      handler: async (input, context) => {
        requireUser(context.actor.type);
        const store = context.tx.get(AGENT_GRANT_STORE);
        const grant = await store.get(input.id);
        if (grant === undefined || grant.grantedByUserId !== context.actor.id) {
          throw new DomainError('grant_not_found', 'No such grant of yours in this organization.');
        }
        if (!(await store.revoke(input.id, context.now))) throw new DomainError('grant_already_revoked', 'The grant was revoked already.');
        // What the agent left waiting for a person is declined in the same transaction: nobody approves it any more.
        // The state is `rejected`, decided by the revoking person (there is no reason field; the audit event names the grant).
        const pendingStore = context.tx.tryGet?.(PENDING_ACTION_STORE);
        if (pendingStore !== undefined) {
          for (const action of await pendingStore.list(context.organizationId, { status: 'pending', grantId: input.id })) {
            await pendingStore.save({ ...action, status: 'rejected', decidedByUserId: context.actor.id, decidedAt: context.now.toISOString() });
          }
        }
        return { id: input.id, revokedAt: context.now.toISOString() };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'agent.list_activity',
      description: 'What a connected agent did: the audited commands of one of your grants, newest first. Page with beforeSeq.',
      input: z.object({ grantId: id, limit: z.int().min(1).max(200).default(50), beforeSeq: z.int().min(1).optional() }),
      output: z.object({
        entries: z.array(
          z.object({
            seq: z.int(),
            occurredAt: z.string(),
            command: z.string(),
            channel: z.string(),
            confirmedByUserId: z.string().nullable(),
            pendingActionId: z.string().nullable(),
            subject: z.object({ kind: z.enum(['journal_entry', 'receipt', 'invoice', 'contact']), id: z.string() }).nullable(),
          }),
        ),
        nextBeforeSeq: z.int().nullable(),
      }),
      scope: 'agents:read',
      risk: 'read',
      handler: async (input, context) => {
        requireUser(context.actor.type);
        const store = context.tx.get(AGENT_GRANT_STORE);
        const grant = await store.get(input.grantId);
        if (grant === undefined || grant.grantedByUserId !== context.actor.id) {
          throw new DomainError('grant_not_found', 'No such grant of yours in this organization.');
        }
        const entries = await store.activity(input.grantId, { limit: input.limit, beforeSeq: input.beforeSeq });
        return { entries: [...entries], nextBeforeSeq: entries.length === input.limit ? (entries.at(-1)?.seq ?? null) : null };
      },
    }),
  );
}
