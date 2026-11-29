/**
 * Connected agents as a human sees them: the grants users gave to MCP clients, and what an agent did. The grant
 * itself is created by the authorization server when a user consents; here live only the port the commands need and
 * the three commands a human uses (list, revoke, recent activity). Scopes: `agents:read` and `agents:write`, which
 * are never offered to agents (a grant cannot manage grants).
 */
import { z } from 'zod';
import { defineCommand, type CommandRegistry } from './commands.js';
import { DomainError } from './errors.js';
import { storeKey } from './unit-of-work.js';

export interface AgentGrantRecord {
  readonly id: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scopes: readonly string[];
  readonly grantedByUserId: string;
  readonly grantedByName: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly autoApprove: readonly string[];
}

export interface AgentActivityEntry {
  readonly seq: number;
  readonly occurredAt: string;
  readonly command: string;
  readonly channel: string;
  readonly confirmedByUserId: string | null;
  readonly pendingActionId: string | null;
  /** The record the command worked on, when it is one a screen can open (a journal entry or a receipt). */
  readonly subject: ActivitySubject | null;
}

/** What a command acted on, as far as the audit entry's output tells: enough to link to the entry or the receipt. */
export interface ActivitySubject {
  readonly kind: 'journal_entry' | 'receipt' | 'invoice' | 'contact';
  readonly id: string;
}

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

/** Transaction-scoped, for the organization of the unit of work. */
export interface AgentGrantStore {
  /** Grants a user gave in this organization, newest first. */
  list(filter: { readonly userId: string; readonly includeRevoked: boolean; readonly now: Date }): Promise<readonly AgentGrantRecord[]>;
  get(id: string): Promise<AgentGrantRecord | undefined>;
  /** Marks the grant revoked and removes its tokens at once. Returns false if it was revoked already or does not exist. */
  revoke(id: string, now: Date): Promise<boolean>;
  /** What the grant's agent did (audited commands), newest first. */
  activity(grantId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly AgentActivityEntry[]>;
}

export const AGENT_GRANT_STORE = storeKey<AgentGrantStore>('agent-grants');

/** Scopes that only a person holds: never part of a grant. */
export const HUMAN_ONLY_SCOPES: ReadonlySet<string> = new Set(['agents:read', 'agents:write', 'file_access:read', 'mail_settings:read', 'mail_settings:write']);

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
