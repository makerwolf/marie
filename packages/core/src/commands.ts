/**
 * The command layer: the single way anything happens in MARIE.
 *
 * The web UI, the HTTP API, the MCP server, mail intake and background jobs
 * are adapters that call `CommandExecutor.execute`. Permission checks, input
 * validation, the confirmation gate for agents and the audit log live here and
 * nowhere else (docs/adr/0011-one-command-layer-for-ui-and-mcp.md).
 */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { AGENT_GRANT_STORE } from './agent-grants.js';
import { HUMAN_ONLY_SCOPES } from './agents.js';
import type { ActorType, AuditSink, Channel } from './audit.js';
import { DomainError } from './errors.js';
import {
  InMemoryUnitOfWork,
  type MaybePromise,
  type TransactionHandle,
  type UnitOfWork,
  type UnitScope,
} from './unit-of-work.js';

/**
 * How much damage a command can do, which decides what an agent may do alone.
 *
 * - `read`: no state change.
 * - `draft`: creates or edits drafts, uploads, suggestions.
 * - `book`: posts entries, matches payments. Agents need a human's
 *   confirmation unless the user relaxed it for that grant and command.
 * - `irreversible`: assigns legal numbers, closes periods, submits filings.
 *   Agents always need a human's confirmation.
 */
export type RiskClass = 'read' | 'draft' | 'book' | 'irreversible';

export interface Actor {
  readonly type: ActorType;
  readonly id: string;
  /** For agents: the user who gave the grant and who must confirm. */
  readonly onBehalfOfUserId?: string;
  readonly grantId?: string;
  readonly scopes: ReadonlySet<string>;
  /** For agents: names of `book` commands the user allowed without confirmation. */
  readonly autoApprove?: ReadonlySet<string>;
  /** For agents: the program behind a client id that several programs share ("Claude Code"), as it calls itself. Not checked. */
  readonly program?: string;
  /** For agents: the language model, as the agent itself names it. Not checked. */
  readonly model?: string;
}

/** What a caller (an adapter) supplies to the executor. */
export interface CommandContext {
  readonly actor: Actor;
  readonly channel: Channel;
  readonly organizationId: string;
  readonly now: Date;
  /** The IPv4 address the request of a person came from, where the adapter knows it. For the bank fetch only (ADR-0077, section 5): never stored or logged. */
  readonly personAddress?: string | undefined;
}

/** What a handler or preview receives: the caller's context plus its transaction-scoped stores. */
export interface HandlerContext extends CommandContext {
  readonly tx: TransactionHandle;
}

export interface CommandDefinition<I = unknown, O = unknown> {
  /** `area.verb`, e.g. `receipts.accept`. Also the MCP tool name. */
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodType<I>;
  readonly output: z.ZodType<O>;
  /** The scope an actor needs, e.g. `receipts:write`. */
  readonly scope: string;
  readonly risk: RiskClass;
  /** Name of the command that undoes this one. Required for `draft` and `book`. */
  readonly inverse?: string;
  /** Channels permitted to run this command. Absent: all channels. */
  readonly channels?: readonly Channel[];
  /** Actor types permitted to run this command. Absent: all actors (subject to HUMAN_ONLY_SCOPES). */
  readonly actors?: readonly ActorType[];
  handler(input: I, context: HandlerContext): O | Promise<O>;
  /**
   * What the audit log records as the input, for commands whose input must not
   * be copied into the log: a document's bytes, for example. The audit log
   * is kept for the whole retention period and chained, so it can never shrink;
   * it should say what was offered (a hash, a size), not hold it again. Absent:
   * the validated input is recorded as it is. Must be a pure function of the input.
   */
  auditInput?(input: I): unknown;
  /**
   * What the audit log records as the output, for commands whose output holds
   * what `auditInput` keeps out (the name and IBAN of a bank account, for
   * example). Absent: the output is recorded as it is. Must be a pure function
   * of the output.
   */
  auditOutput?(output: O): unknown;
  /**
   * Computes what the command would do (for example the entries it would
   * post) without changing any state. Called when an agent's command is held
   * for confirmation, so the human sees the effect before approving. It gets
   * only the validated input and the context, nothing an agent could add.
   */
  preview?(input: I, context: HandlerContext): unknown | Promise<unknown>;
  /**
   * The input field in which this command already says why it is run (the reason of a cancellation, the text of a
   * reversal). An adapter that asks an agent for an approval reason does not ask such a command a second time.
   */
  readonly approvalReasonField?: string;
  /**
   * What declining a waiting request for this command also runs, as the person who declines: an agent's preparation
   * must not stay behind. Undefined: nothing.
   */
  onDecline?(input: I, context: HandlerContext): MaybePromise<{ readonly command: string; readonly input: unknown } | undefined>;
  /**
   * Whether a person who has run this command has thereby decided a request that still waits, and how. So a decision
   * made on another page closes the request.
   */
  closesRequest?(input: I, waiting: { readonly command: string; readonly input: unknown }): 'approved' | 'rejected' | undefined;
}

/** What an agent prepared without asking, as far as deciding it needs to know. */
export interface UnrequestedProposal {
  /** The agent; `onBehalfOfUserId` is who may decide. */
  readonly requestedBy: Actor;
  readonly requestedAt: string;
  readonly channel: Channel;
}

/** Longest reason of an agent and longest note of the person who declines, in characters. */
export const APPROVAL_TEXT_MAX = 500;

/** Longest name of a program or a model, in characters. */
export const AGENT_LABEL_MAX = 100;

/** A name an agent gives for its program or its model: one line, without control characters, cut to `AGENT_LABEL_MAX`; undefined when nothing is left. */
export function agentLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = [...value.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()].slice(0, AGENT_LABEL_MAX).join('').trim();
  return text === '' ? undefined : text;
}

/** Trimmed; empty counts as none. `tooLong` above `APPROVAL_TEXT_MAX`. */
function approvalText(value: string | undefined): { readonly text?: string; readonly tooLong?: true } {
  const text = value?.trim();
  if (text === undefined || text === '') return {};
  return text.length > APPROVAL_TEXT_MAX ? { tooLong: true } : { text };
}

export interface ExecuteOptions {
  /** The agent's own words on why this is right. Stored only when the command waits for a person, otherwise dropped. */
  readonly approvalReason?: string;
}

export interface DeclineOptions {
  /** Why the person declines, for the agent to read. */
  readonly note?: string;
}

export interface OwnRequestsFilter {
  readonly status?: PendingStatus;
  readonly ids?: readonly string[];
  readonly limit: number;
}

export function defineCommand<I, O>(definition: CommandDefinition<I, O>): CommandDefinition<I, O> {
  return definition;
}

const COMMAND_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export interface CommandVisibilityFilter {
  readonly channel?: Channel;
  readonly actorType?: ActorType;
}

export class CommandRegistry {
  readonly #commands = new Map<string, CommandDefinition>();

  register<I, O>(definition: CommandDefinition<I, O>): void {
    if (!COMMAND_NAME.test(definition.name)) {
      throw new Error(`Command name "${definition.name}" must look like "area.verb".`);
    }
    if (this.#commands.has(definition.name)) {
      throw new Error(`Command "${definition.name}" is already registered.`);
    }
    if (definition.risk === 'read' && definition.inverse !== undefined) {
      throw new Error(`Read command "${definition.name}" cannot have an inverse.`);
    }
    this.#commands.set(definition.name, definition as unknown as CommandDefinition);
  }

  get(name: string): CommandDefinition | undefined {
    return this.#commands.get(name);
  }

  /** Every registered command, sorted by name. */
  list(): readonly CommandDefinition[] {
    return [...this.#commands.values()].sort((x, y) => (x.name < y.name ? -1 : 1));
  }

  /** All commands an actor with these scopes may call. Used to build the MCP tool list and web catalog. */
  listFor(scopes: ReadonlySet<string>, filter?: CommandVisibilityFilter): readonly CommandDefinition[] {
    return [...this.#commands.values()]
      .filter((command) => {
        if (!scopes.has(command.scope)) return false;
        if (filter?.channel !== undefined && command.channels !== undefined && !command.channels.includes(filter.channel)) return false;
        if (filter?.actorType !== undefined && command.actors !== undefined && !command.actors.includes(filter.actorType)) return false;
        if (filter?.actorType === 'agent' && HUMAN_ONLY_SCOPES.has(command.scope)) return false;
        return true;
      })
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /**
   * Checks rules that need the whole registry: every `draft` and `book`
   * command names an inverse that exists. Call once after registration.
   */
  problems(): readonly string[] {
    const problems: string[] = [];
    for (const command of this.#commands.values()) {
      const needsInverse = command.risk === 'draft' || command.risk === 'book';
      if (needsInverse && command.inverse === undefined) {
        problems.push(`Command "${command.name}" (${command.risk}) declares no inverse.`);
      }
      if (command.inverse !== undefined && !this.#commands.has(command.inverse)) {
        problems.push(`Command "${command.name}" names the unknown inverse "${command.inverse}".`);
      }
    }
    return problems;
  }
}

export type PendingStatus = 'pending' | 'approved' | 'rejected';

/** An agent's command waiting for a human. The input is stored; the agent cannot change it afterwards. */
export interface PendingAction {
  readonly id: string;
  readonly organizationId: string;
  readonly command: string;
  readonly input: unknown;
  readonly requestedBy: Actor;
  readonly requestedAt: string;
  readonly channel: Channel;
  readonly status: PendingStatus;
  readonly decidedByUserId?: string;
  /** When the decision was made (ISO timestamp); set together with `decidedByUserId`. */
  readonly decidedAt?: string;
  /**
   * What the command would do, computed by MARIE from the stored input when
   * the action was queued. Never taken from the agent.
   */
  readonly preview?: unknown;
  /** The agent's words on why, set when the action was queued and never changed. Not part of the command's input. */
  readonly reason?: string;
  /** The words of the person who declined; only on a rejected action. */
  readonly declineNote?: string;
  /** `draft`: nobody asked, a person decided what an agent had prepared (ADR-0074). Absent: `request`. */
  readonly origin?: 'request' | 'draft';
}

export interface PendingActionFilter {
  readonly status?: PendingStatus;
  readonly grantId?: string;
}

/** Port for pending actions. A database adapter replaces the in-memory store. */
export interface PendingActionStore {
  save(action: PendingAction): MaybePromise<void>;
  /** `forUpdate` locks the action until the unit of work ends, so two decisions cannot race. */
  get(id: string, options?: { readonly forUpdate?: boolean }): MaybePromise<PendingAction | undefined>;
  /** Actions of one organization, oldest first (by request time, then insertion order). */
  list(organizationId: string, filter?: PendingActionFilter): MaybePromise<readonly PendingAction[]>;
}

export class InMemoryPendingActionStore implements PendingActionStore {
  readonly #actions = new Map<string, PendingAction>();

  save(action: PendingAction): void {
    this.#actions.set(action.id, action);
  }

  get(id: string): PendingAction | undefined {
    return this.#actions.get(id);
  }

  list(organizationId: string, filter: PendingActionFilter = {}): readonly PendingAction[] {
    // A Map keeps insertion order, and Array.prototype.sort is stable, so
    // actions with the same timestamp stay in the order they were queued.
    return [...this.#actions.values()]
      .filter(
        (action) =>
          action.organizationId === organizationId &&
          (filter.status === undefined || action.status === filter.status) &&
          (filter.grantId === undefined || action.requestedBy.grantId === filter.grantId),
      )
      .sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : 0));
  }
}

export type RejectionReason =
  | 'unknown_command'
  | 'forbidden'
  | 'invalid_input'
  | 'unknown_pending_action'
  | 'not_pending'
  | 'not_allowed_to_decide'
  /** The command has a preview and it threw a `DomainError`: a command that cannot say what it would do is not queued. */
  | 'preview_failed'
  /**
   * A business rule refused the command (a `DomainError`): `code` and `details`
   * carry its stable code and its message. The unit of work was rolled back, so
   * nothing is stored and nothing is audited.
   */
  | 'domain_error';

export type ExecutionResult =
  | { readonly status: 'executed'; readonly output: unknown; readonly auditSeq: number | null }
  | { readonly status: 'confirmation_required'; readonly pendingActionId: string; readonly preview?: unknown }
  | {
      readonly status: 'rejected';
      readonly reason: RejectionReason;
      readonly details?: string;
      /** The `DomainError` code, for `domain_error` and `preview_failed` caused by one. */
      readonly code?: string;
    };

export type DecisionResult =
  | ExecutionResult
  | { readonly status: 'declined'; readonly pendingActionId: string };

/**
 * Either a ready unit of work (database), or in-memory audit and pending
 * stores that the executor wraps in a non-transactional one.
 */
export type CommandExecutorPorts = { readonly registry: CommandRegistry } & (
  | { readonly unitOfWork: UnitOfWork }
  | { readonly audit: AuditSink; readonly pending: PendingActionStore }
);

function rejectedBy(reason: RejectionReason, error: DomainError): ExecutionResult {
  return { status: 'rejected', reason, code: error.code, details: error.message };
}

function domainErrorToResult(error: unknown): ExecutionResult {
  if (error instanceof DomainError) return rejectedBy('domain_error', error);
  throw error;
}

function needsConfirmation(command: CommandDefinition, actor: Actor): boolean {
  if (actor.type !== 'agent') return false;
  if (command.risk === 'irreversible') return true;
  if (command.risk === 'book') return !(actor.autoApprove?.has(command.name) ?? false);
  return false;
}

export class CommandExecutor {
  readonly #registry: CommandRegistry;
  readonly #unit: UnitOfWork;

  constructor(ports: CommandExecutorPorts) {
    this.#registry = ports.registry;
    this.#unit =
      'unitOfWork' in ports ? ports.unitOfWork : new InMemoryUnitOfWork(ports.audit, ports.pending, randomUUID);
  }

  /** Authorize, validate, gate, execute, audit. Effect and audit event commit together. */
  async execute(name: string, rawInput: unknown, context: CommandContext, options: ExecuteOptions = {}): Promise<ExecutionResult> {
    const command = this.#registry.get(name);
    if (command === undefined) {
      return { status: 'rejected', reason: 'unknown_command', details: name };
    }
    if (!context.actor.scopes.has(command.scope)) {
      return { status: 'rejected', reason: 'forbidden', details: `missing scope ${command.scope}` };
    }
    if (command.channels !== undefined && !command.channels.includes(context.channel)) {
      return { status: 'rejected', reason: 'forbidden', details: `command ${name} is not available on channel ${context.channel}` };
    }
    if (
      (command.actors !== undefined && !command.actors.includes(context.actor.type)) ||
      (context.actor.type === 'agent' && HUMAN_ONLY_SCOPES.has(command.scope))
    ) {
      return { status: 'rejected', reason: 'forbidden', details: `command ${name} is not available to ${context.actor.type} actors` };
    }
    const parsed = command.input.safeParse(rawInput);
    if (!parsed.success) {
      return { status: 'rejected', reason: 'invalid_input', details: parsed.error.message };
    }
    const input = parsed.data;
    const reason = approvalText(options.approvalReason);
    if (reason.tooLong) {
      return { status: 'rejected', reason: 'invalid_input', details: `approvalReason has more than ${APPROVAL_TEXT_MAX} characters` };
    }

    if (needsConfirmation(command, context.actor)) {
      if (context.actor.onBehalfOfUserId === undefined) {
        return { status: 'rejected', reason: 'forbidden', details: 'agent actor has no granting user' };
      }
      return this.#unit.run(context, async (scope): Promise<ExecutionResult> => {
        let preview: unknown;
        if (command.preview !== undefined) {
          try {
            preview = await command.preview(input, { ...context, tx: scope.tx });
          } catch (error) {
            // An expected refusal is reported. Anything else is not the
            // caller's business: it propagates and the unit of work rolls back.
            if (error instanceof DomainError) return rejectedBy('preview_failed', error);
            throw error;
          }
        }
        const action: PendingAction = {
          id: await scope.newId(),
          organizationId: context.organizationId,
          command: command.name,
          input,
          requestedBy: context.actor,
          requestedAt: context.now.toISOString(),
          channel: context.channel,
          status: 'pending',
          ...(preview !== undefined && { preview }),
          ...(reason.text !== undefined && { reason: reason.text }),
        };
        await scope.pending.save(action);
        return {
          status: 'confirmation_required',
          pendingActionId: action.id,
          ...(preview !== undefined && { preview }),
        };
      });
    }

    // A `DomainError` makes the unit of work roll back (it is thrown through
    // `run`); only then is it turned into a result, so nothing is stored.
    return this.#unit
      .run(context, (scope) => this.#run(scope, command, input, context, {}))
      .catch(domainErrorToResult);
  }

  /**
   * A human releases an agent's pending action. Only the user on whose behalf
   * the agent acts may decide, and only once: the action is locked for the
   * whole unit of work, so a second concurrent approval waits and then finds
   * it no longer pending.
   *
   * When the command fails on a business rule (a `DomainError`), everything
   * rolls back, including the status change: the action stays `pending`, the
   * result is a `domain_error` rejection, and the human can try again later or
   * decline it. Unexpected errors propagate and also leave it pending.
   */
  async approve(pendingActionId: string, context: CommandContext): Promise<ExecutionResult> {
    return this.#approve(pendingActionId, context).catch(domainErrorToResult);
  }

  async #approve(pendingActionId: string, context: CommandContext): Promise<ExecutionResult> {
    return this.#unit.run(context, async (scope) => {
      const checked = await this.#checkDecision(scope, pendingActionId, context);
      if ('status' in checked) return checked;
      const { action, command } = checked;

      if (!context.actor.scopes.has(command.scope)) {
        return { status: 'rejected', reason: 'forbidden', details: `missing scope ${command.scope}` };
      }
      if (action.requestedBy.type === 'agent') {
        if (action.requestedBy.grantId === undefined || action.requestedBy.grantId.trim() === '') {
          return { status: 'rejected', reason: 'forbidden', details: 'agent pending action has no grantId' };
        }
        const grants = scope.tx.tryGet?.(AGENT_GRANT_STORE);
        if (grants !== undefined) {
          const grant = await grants.get(action.requestedBy.grantId);
          const expired = grant?.expiresAt !== null && grant?.expiresAt !== undefined && new Date(grant.expiresAt).getTime() <= context.now.getTime();
          if (
            grant === undefined ||
            grant.grantedByUserId !== context.actor.id ||
            grant.revokedAt !== null ||
            expired ||
            !grant.scopes.includes(command.scope)
          ) {
            return { status: 'rejected', reason: 'forbidden', details: 'agent grant is no longer active' };
          }
        }
      }
      const parsed = command.input.safeParse(action.input);
      if (!parsed.success) {
        return { status: 'rejected', reason: 'invalid_input', details: parsed.error.message };
      }

      // The action is marked approved only together with the command's effect,
      // so a failing handler rolls everything back and the action stays pending.
      // The scopes stored with the action are those of the time of the request. The approving person is the grantor, so what
      // they hold now is the ceiling: an agent never runs with more than its person may do today (a lowered role).
      const requester: Actor =
        action.requestedBy.type === 'agent'
          ? { ...action.requestedBy, scopes: new Set([...action.requestedBy.scopes].filter((s) => context.actor.scopes.has(s))) }
          : action.requestedBy;
      await scope.actAs(requester);
      const result = await this.#run(
        scope,
        command,
        parsed.data,
        { actor: requester, channel: action.channel, organizationId: action.organizationId, now: context.now },
        { confirmedByUserId: context.actor.id, pendingActionId: action.id },
      );
      await scope.actAs(context.actor);
      await scope.pending.save({ ...action, status: 'approved', decidedByUserId: context.actor.id, decidedAt: context.now.toISOString() });
      return result;
    });
  }

  async decline(pendingActionId: string, context: CommandContext, options: DeclineOptions = {}): Promise<DecisionResult> {
    return this.#decline(pendingActionId, context, options).catch(domainErrorToResult);
  }

  /**
   * A person decides about a command an agent has prepared and not asked for: approving runs it as the person,
   * declining runs its `onDecline`. Both are recorded like a decided request. `read` looks up what is to be decided
   * and locks it; undefined when there is nothing (any more).
   */
  async decideUnrequested(
    name: string,
    rawInput: unknown,
    verb: 'approve' | 'decline',
    context: CommandContext,
    read: (tx: TransactionHandle) => Promise<UnrequestedProposal | undefined>,
    options: DeclineOptions = {},
  ): Promise<DecisionResult> {
    const note = approvalText(verb === 'decline' ? options.note : undefined);
    if (note.tooLong) {
      return { status: 'rejected', reason: 'invalid_input', details: `note has more than ${APPROVAL_TEXT_MAX} characters` };
    }
    const command = this.#registry.get(name);
    if (command === undefined) return { status: 'rejected', reason: 'unknown_command', details: name };
    const parsed = command.input.safeParse(rawInput);
    if (!parsed.success) return { status: 'rejected', reason: 'invalid_input', details: parsed.error.message };
    const input = parsed.data;
    return this.#unit
      .run(context, async (scope): Promise<DecisionResult> => {
        const proposal = await read(scope.tx);
        if (proposal === undefined) return { status: 'rejected', reason: 'not_pending' };
        if (context.actor.type !== 'user' || context.actor.id !== proposal.requestedBy.onBehalfOfUserId) {
          return { status: 'rejected', reason: 'not_allowed_to_decide' };
        }
        if (!context.actor.scopes.has(command.scope)) {
          return { status: 'rejected', reason: 'forbidden', details: `missing scope ${command.scope}` };
        }
        const preview = await command.preview?.(input, { ...context, tx: scope.tx });
        const followUp = verb === 'decline' ? await command.onDecline?.(input, { ...context, tx: scope.tx }) : undefined;
        const action: PendingAction = {
          id: await scope.newId(),
          organizationId: context.organizationId,
          command: command.name,
          input,
          requestedBy: proposal.requestedBy,
          requestedAt: proposal.requestedAt,
          channel: proposal.channel,
          status: 'pending',
          origin: 'draft',
          ...(preview !== undefined && { preview }),
        };
        const decided = { ...action, decidedByUserId: context.actor.id, decidedAt: context.now.toISOString() };
        if (verb === 'approve') {
          // Run before the action is stored: `closesRequest` must not find it waiting.
          const result = await this.#run(scope, command, input, context, { pendingActionId: action.id });
          await scope.pending.save(action);
          await scope.pending.save({ ...decided, status: 'approved' });
          return result;
        }
        await scope.pending.save(action);
        await scope.pending.save({ ...decided, status: 'rejected', ...(note.text !== undefined && { declineNote: note.text }) });
        if (followUp !== undefined) {
          const refused = await this.#runFollowUp(scope, followUp, context, action.id);
          if (refused !== undefined) throw new DomainError(refused.code, refused.message);
        }
        return { status: 'declined', pendingActionId: action.id };
      })
      .catch(domainErrorToResult);
  }

  /** The command a decline brings with it, run as the person and audited like any other. */
  async #runFollowUp(
    scope: UnitScope,
    followUp: { readonly command: string; readonly input: unknown },
    context: CommandContext,
    pendingActionId: string,
  ): Promise<{ readonly code: string; readonly message: string } | undefined> {
    const command = this.#registry.get(followUp.command);
    if (command === undefined) throw new Error(`Unknown follow-up command "${followUp.command}".`);
    if (!context.actor.scopes.has(command.scope)) return { code: 'forbidden', message: `missing scope ${command.scope}` };
    await this.#run(scope, command, command.input.parse(followUp.input), context, { pendingActionId });
    return undefined;
  }

  async #decline(pendingActionId: string, context: CommandContext, options: DeclineOptions): Promise<DecisionResult> {
    const note = approvalText(options.note);
    if (note.tooLong) {
      return { status: 'rejected', reason: 'invalid_input', details: `note has more than ${APPROVAL_TEXT_MAX} characters` };
    }
    return this.#unit.run(context, async (scope): Promise<DecisionResult> => {
      const checked = await this.#checkDecision(scope, pendingActionId, context);
      if ('status' in checked) return checked;
      const followUp = await checked.command.onDecline?.(checked.action.input, { ...context, tx: scope.tx });
      // The decision is stored before the follow-up runs, so that the follow-up does not find the request waiting.
      await scope.pending.save({
        ...checked.action,
        status: 'rejected',
        decidedByUserId: context.actor.id,
        decidedAt: context.now.toISOString(),
        ...(note.text !== undefined && { declineNote: note.text }),
      });
      if (followUp !== undefined) {
        const refused = await this.#runFollowUp(scope, followUp, context, pendingActionId);
        if (refused !== undefined) throw new DomainError(refused.code, refused.message);
      }
      return { status: 'declined', pendingActionId };
    });
  }

  /**
   * What the calling agent's own grant has sent for approval, newest first. No command and no scope: it returns only
   * what that grant sent itself. Anyone else (a person, an agent without a grant) gets nothing.
   */
  async ownRequests(context: CommandContext, filter: OwnRequestsFilter): Promise<readonly PendingAction[]> {
    const { grantId, type } = context.actor;
    if (type !== 'agent' || grantId === undefined || grantId === '') return [];
    const all = await this.#unit.run(context, async (scope) =>
      scope.pending.list(context.organizationId, { grantId, ...(filter.status !== undefined && { status: filter.status }) }),
    );
    const ids = filter.ids === undefined ? undefined : new Set(filter.ids);
    return [...all]
      .reverse()
      .filter((action) => ids === undefined || ids.has(action.id))
      .slice(0, filter.limit);
  }

  async #closeRequests(scope: UnitScope, command: CommandDefinition, input: unknown, context: CommandContext): Promise<void> {
    for (const waiting of await scope.pending.list(context.organizationId, { status: 'pending' })) {
      const status = command.closesRequest?.(input, waiting);
      if (status === undefined) continue;
      const locked = await scope.pending.get(waiting.id, { forUpdate: true });
      if (locked?.status !== 'pending') continue;
      await scope.pending.save({ ...locked, status, decidedByUserId: context.actor.id, decidedAt: context.now.toISOString() });
    }
  }

  async #checkDecision(
    scope: UnitScope,
    pendingActionId: string,
    context: CommandContext,
  ): Promise<ExecutionResult | { action: PendingAction; command: CommandDefinition }> {
    const action = await scope.pending.get(pendingActionId, { forUpdate: true });
    if (action === undefined || action.organizationId !== context.organizationId) {
      return { status: 'rejected', reason: 'unknown_pending_action' };
    }
    if (action.status !== 'pending') {
      return { status: 'rejected', reason: 'not_pending', details: action.status };
    }
    if (context.actor.type !== 'user' || context.actor.id !== action.requestedBy.onBehalfOfUserId) {
      return { status: 'rejected', reason: 'not_allowed_to_decide' };
    }
    const command = this.#registry.get(action.command);
    if (command === undefined) {
      return { status: 'rejected', reason: 'unknown_command', details: action.command };
    }
    return { action, command };
  }

  async #run(
    scope: UnitScope,
    command: CommandDefinition,
    input: unknown,
    context: CommandContext,
    confirmation: { confirmedByUserId?: string; pendingActionId?: string },
  ): Promise<ExecutionResult> {
    const output = command.output.parse(await command.handler(input, { ...context, tx: scope.tx }));

    // Reads are not part of the bookkeeping audit chain; they go to a separate
    // access log once that exists (docs/AI.md 2.5).
    if (command.risk === 'read') {
      return { status: 'executed', output, auditSeq: null };
    }

    const { actor } = context;
    if (command.closesRequest !== undefined && actor.type === 'user') await this.#closeRequests(scope, command, input, context);
    const event = await scope.audit.append({
      organizationId: context.organizationId,
      occurredAt: context.now.toISOString(),
      actorType: actor.type,
      actorId: actor.id,
      ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
      ...(actor.grantId !== undefined && { grantId: actor.grantId }),
      channel: context.channel,
      command: command.name,
      input: command.auditInput === undefined ? input : command.auditInput(input),
      output: command.auditOutput === undefined ? output : command.auditOutput(output),
      ...confirmation,
    });
    return { status: 'executed', output, auditSeq: event.seq };
  }
}
