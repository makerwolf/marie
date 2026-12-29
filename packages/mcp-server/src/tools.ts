/**
 * Builds the MCP server instance for one request from the command registry.
 *
 * The SDK calls the factory once per HTTP request (stateless, revision
 * 2026-07-28), so the tool list can depend on the caller's token. Everything
 * that matters for safety (scope check, validation, confirmation gate, audit)
 * happens in `CommandExecutor.execute`. The tool list and the annotations only
 * help the host; they are not a control (docs/adr/0012).
 */
import {
  AGENT_LABEL_MAX,
  APPROVAL_TEXT_MAX,
  agentLabel,
  type CommandDefinition,
  type CommandExecutor,
  type CommandRegistry,
  type ExecutionResult,
  type PendingAction,
  type PendingStatus,
  type RiskClass,
} from '@marie/core';
import { randomBytes } from 'node:crypto';
import { McpServer, fromJsonSchema, type CallToolResult, type ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { McpAuthInfo } from './auth.js';
import { GUIDE_TOOL_NAME, guideSet, guideUri, type Guide, type GuideSet } from './guides.js';

export interface ToolServerOptions {
  readonly registry: CommandRegistry;
  readonly executor: CommandExecutor;
  readonly serverName: string;
  readonly serverVersion: string;
  readonly clock: () => Date;
  /**
   * Receives errors the SDK handled itself (reporting only).
   */
  readonly onError?: (error: Error) => void;
  /**
   * Receives the unexpected errors of command handlers (reporting only), with
   * the command name and a short reference. The agent never sees the error: it
   * gets a fixed `internal_error` text that carries the same reference, so a
   * human can match the agent's report to this log entry. Without this
   * callback `onError` receives the error.
   */
  readonly onCommandError?: (report: CommandErrorReport) => void;
}

export interface CommandErrorReport {
  readonly command: string;
  /** 8 hex characters, also in the agent's `internal_error (ref …)` text. Random, carries no information. */
  readonly ref: string;
  readonly error: Error;
}

export const newErrorRef = (): string => randomBytes(4).toString('hex');

type JsonSchema = Record<string, unknown>;

/** What an agent receives when a human has to approve first. Part of every tool's output schema. */
const CONFIRMATION_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    status: { const: 'confirmation_required' },
    pendingActionId: { type: 'string' },
    message: { type: 'string' },
    // What the command would do, computed by MARIE from the stored input. Any
    // JSON value; absent when the command defines no preview.
    preview: {},
  },
  required: ['status', 'pendingActionId', 'message'],
  additionalProperties: false,
};

/**
 * Annotations are hints for the host's UI. They follow the risk class, but the
 * server enforces the real rules.
 */
export function annotationsFor(risk: RiskClass): ToolAnnotations {
  switch (risk) {
    case 'read':
      return { readOnlyHint: true };
    case 'draft':
    case 'book':
      return { readOnlyHint: false, destructiveHint: false };
    case 'irreversible':
      return { readOnlyHint: false, destructiveHint: true };
  }
}

function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  // `unrepresentable: 'any'` keeps a command with e.g. a Date or a transform
  // listable; the executor's zod parse stays the authority on validity.
  return z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as JsonSchema;
}

/**
 * The output schema advertised for a command: its own result, or the
 * confirmation notice. Without the union the SDK would reject the confirmation
 * result at runtime, because it validates `structuredContent` against the
 * advertised `outputSchema`. The confirmation is a normal result, not an
 * error, so that agents read it as "wait for a human" and not as a failure.
 */
export function outputSchemaFor(command: CommandDefinition): JsonSchema {
  const own = jsonSchemaOf(command.output, 'output');
  const { $schema: _ignored, ...ownBranch } = own;
  const union: JsonSchema = { anyOf: [ownBranch, CONFIRMATION_SCHEMA] };
  // Hosts written for 2025 revisions expect an object at the root.
  if (ownBranch['type'] === 'object') union['type'] = 'object';
  return union;
}

export function toToolResult(result: ExecutionResult, commandName: string): CallToolResult {
  switch (result.status) {
    case 'executed':
      return {
        content: [{ type: 'text', text: JSON.stringify(result.output) }],
        structuredContent: result.output as CallToolResult['structuredContent'],
      };
    case 'confirmation_required': {
      const message =
        `"${commandName}" needs approval by a human in MARIE before it runs. ` +
        `Pending action ${result.pendingActionId}. Nothing has been changed yet. ` +
        `After the person has decided, read the outcome and their note with ${APPROVAL_STATUS_TOOL_NAME}.`;
      return {
        content: [{ type: 'text', text: message }],
        structuredContent: {
          status: 'confirmation_required',
          pendingActionId: result.pendingActionId,
          message,
          ...(result.preview !== undefined && { preview: result.preview }),
        } as CallToolResult['structuredContent'],
      };
    }
    case 'rejected': {
      const detail = result.details === undefined ? '' : `: ${result.details}`;
      let text: string;
      if (result.reason === 'forbidden') {
        text = `forbidden${detail}. The token lacks the scope this tool needs.`;
      } else if (result.reason === 'domain_error') {
        // A business rule refused it: "<stable code>: <message>", so an agent can react to the code.
        text = `${result.code ?? 'domain_error'}${detail}`;
      } else if (result.reason === 'preview_failed' && result.code !== undefined) {
        text = `preview_failed (${result.code})${detail}`;
      } else {
        text = `${result.reason}${detail}`;
      }
      return { isError: true, content: [{ type: 'text', text }] };
    }
  }
}

export const APPROVAL_REASON_PROPERTY = 'approvalReason';

const APPROVAL_REASON_SCHEMA: JsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: APPROVAL_TEXT_MAX,
  description:
    'Always fill it: why this is right and what it rests on (the document, the text of the bank, what the person told you), ' +
    "in the person's language. It is shown on the approval card and is not booked.",
};

/** Whether the tool of a command takes `approvalReason`: it can wait for a person and has no field of its own for why. */
export function asksApprovalReason(command: CommandDefinition): boolean {
  return (command.risk === 'book' || command.risk === 'irreversible') && command.approvalReasonField === undefined;
}

export const AGENT_MODEL_PROPERTY = 'agentModel';

const AGENT_MODEL_SCHEMA: JsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: AGENT_LABEL_MAX,
  description:
    'Always fill it if you know it: the language model you run on, name and version as your instructions state them (e.g. "Claude Opus 5.6"). ' +
    'Leave it out if they do not; never guess. It is shown on the approval card.',
};

/** The inverse of the commands that leave a draft entry, which waits for a person like a request (ADR-0074). */
const DRAFT_ENTRY_INVERSE = 'journal.draft.discard';

/** Whether the tool of a command takes `agentModel`: what it does can stand under the approvals. */
export function asksAgentModel(command: CommandDefinition): boolean {
  return command.risk === 'book' || command.risk === 'irreversible' || command.inverse === DRAFT_ENTRY_INVERSE;
}

/**
 * The input schema advertised for a command. A command that can wait for a person takes `approvalReason` and `agentModel` beside its
 * own fields; the tool handler takes them out again, so the command's schema, the stored input and the audit log never see them.
 */
export function inputSchemaFor(command: CommandDefinition): JsonSchema {
  const own = jsonSchemaOf(command.input, 'input');
  const added: JsonSchema = {
    ...(asksApprovalReason(command) && { [APPROVAL_REASON_PROPERTY]: APPROVAL_REASON_SCHEMA }),
    ...(asksAgentModel(command) && { [AGENT_MODEL_PROPERTY]: AGENT_MODEL_SCHEMA }),
  };
  if (Object.keys(added).length === 0) return own;
  const withAdded = (object: JsonSchema): JsonSchema => {
    if (object['type'] !== 'object' || object['allOf'] !== undefined) {
      throw new Error(`The input of "${command.name}" is not an object, so ${Object.keys(added).join(', ')} cannot be added to it`);
    }
    const properties = object['properties'] as JsonSchema | undefined;
    const taken = Object.keys(added).find((name) => properties?.[name] !== undefined);
    if (taken !== undefined) throw new Error(`Command "${command.name}" already has an input field named ${taken}`);
    return { ...object, properties: { ...properties, ...added } };
  };
  // A discriminated union at the root (`opening.set_balance`): every branch takes the properties.
  for (const union of ['oneOf', 'anyOf']) {
    const branches = own[union] as JsonSchema[] | undefined;
    if (branches !== undefined) return { ...own, [union]: branches.map(withAdded) };
  }
  return withAdded(own);
}

type ToolSchema = ReturnType<typeof fromJsonSchema>;

const toolSchemas = new WeakMap<CommandDefinition, { readonly inputSchema: ToolSchema; readonly outputSchema: ToolSchema }>();

/**
 * The schemas of a command as the SDK takes them, made once per command. A tool server is built for every HTTP
 * request, and the SDK's validator compiles each schema object it is given and keeps the compiled code for good:
 * new schema objects per request made the server grow with every request until it ran out of memory (2026-12-09).
 */
export function toolSchemasOf(command: CommandDefinition): { readonly inputSchema: ToolSchema; readonly outputSchema: ToolSchema } {
  let schemas = toolSchemas.get(command);
  if (schemas === undefined) {
    schemas = {
      // The SDK checks arguments against the JSON Schema only; the executor
      // parses them with the command's zod schema, once, as the authority.
      // Passing the zod schema here would parse twice and break transforms.
      inputSchema: fromJsonSchema(inputSchemaFor(command) as Parameters<typeof fromJsonSchema>[0]),
      outputSchema: fromJsonSchema(outputSchemaFor(command) as Parameters<typeof fromJsonSchema>[0]),
    };
    toolSchemas.set(command, schemas);
  }
  return schemas;
}

const GUIDE_MIME_TYPE = 'text/markdown';

let guideToolInput: ToolSchema | undefined;
/** The input schema of `guide.read`, made once (see `toolSchemasOf`). */
function guideToolInputSchema(guides: GuideSet): ToolSchema {
  guideToolInput ??= fromJsonSchema({
    type: 'object',
    properties: { name: { type: 'string', enum: [...guides.names], description: 'The guide to read.' } },
    required: ['name'],
    additionalProperties: false,
  } as Parameters<typeof fromJsonSchema>[0]);
  return guideToolInput;
}

const guideText = (guide: Guide): string => guide.text;

/**
 * Guides for agents (ADR-0058): static text shipped with the server, the same for every caller. They are not
 * commands: no scope, no audit event, no organization data. A caller that is authenticated gets them whatever
 * its grant holds.
 */
function registerGuides(server: McpServer, guides: GuideSet, registry: CommandRegistry): void {
  if (registry.list().some((command) => command.name === GUIDE_TOOL_NAME)) {
    throw new Error(`A command is named ${GUIDE_TOOL_NAME}, which the guide tool uses`);
  }
  for (const guide of guides.guides) {
    server.registerResource(
      `guide-${guide.name}`,
      guideUri(guide.name),
      { title: `MARIE guide: ${guide.name}`, description: guide.summary, mimeType: GUIDE_MIME_TYPE },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: GUIDE_MIME_TYPE, text: guideText(guide) }] }),
    );
    server.registerPrompt(
      guide.name,
      { title: `MARIE guide: ${guide.name}`, description: guide.summary },
      async () => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text: guideText(guide) } }] }),
    );
  }
  server.registerTool(
    GUIDE_TOOL_NAME,
    {
      description:
        'Reads a guide on how to work with MARIE (static text of this installation). Guides: ' +
        guides.guides.map((guide) => `${guide.name} (${guide.summary})`).join('; ') +
        '. Read `basics` before your first work.',
      inputSchema: guideToolInputSchema(guides),
      annotations: { readOnlyHint: true },
    },
    async (args): Promise<CallToolResult> => {
      const name = (args as { name?: unknown }).name;
      const guide = typeof name === 'string' ? guides.byName.get(name) : undefined;
      if (guide === undefined) {
        return { isError: true, content: [{ type: 'text', text: `unknown_guide: No guide named ${String(name)}. Known guides: ${guides.names.join(', ')}.` }] };
      }
      return { content: [{ type: 'text', text: guideText(guide) }] };
    },
  );
}

export const APPROVAL_STATUS_TOOL_NAME = 'approval.status';

let approvalStatusInput: ToolSchema | undefined;
/** The input schema of `approval.status`, made once (see `toolSchemasOf`). */
function approvalStatusInputSchema(): ToolSchema {
  approvalStatusInput ??= fromJsonSchema({
    type: 'object',
    properties: {
      pendingActionIds: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        maxItems: 100,
        description: 'Only these actions (the pendingActionId of a confirmation_required answer).',
      },
      status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Newest first; default 50.' },
    },
    additionalProperties: false,
  } as Parameters<typeof fromJsonSchema>[0]);
  return approvalStatusInput;
}

function failedUnexpectedly(options: ToolServerOptions, command: string, error: unknown): CallToolResult {
  // Not a business rule: a bug or an outage. The message may name SQL or
  // internals, so it goes to the operator's log and never to the agent.
  const ref = newErrorRef();
  const failure = error instanceof Error ? error : new Error(String(error));
  if (options.onCommandError !== undefined) options.onCommandError({ command, ref, error: failure });
  else options.onError?.(failure);
  return {
    isError: true,
    content: [{ type: 'text', text: `internal_error (ref ${ref}): The command failed unexpectedly. Nothing was changed. Try again later or tell the user.` }],
  };
}

/**
 * What became of the actions this agent sent for approval. Not a command, like `guide.read`: every caller may ask, and
 * the executor gives an agent only what its own grant sent. Neither the input nor the preview nor who decided is given out.
 */
function registerApprovalStatus(server: McpServer, auth: McpAuthInfo, options: ToolServerOptions): void {
  if (options.registry.list().some((command) => command.name === APPROVAL_STATUS_TOOL_NAME)) {
    throw new Error(`A command is named ${APPROVAL_STATUS_TOOL_NAME}, which the approval status tool uses`);
  }
  server.registerTool(
    APPROVAL_STATUS_TOOL_NAME,
    {
      description:
        'What became of the actions you sent for approval: status, your reason and, when the person declined, their note. ' +
        'A decision on a draft entry you left without sending journal.post stands here too (origin draft, targetId is the entry). ' +
        'Read it after asking the person to decide. A declined action with a note is to be corrected and proposed anew, not sent again unchanged.',
      inputSchema: approvalStatusInputSchema(),
      annotations: { readOnlyHint: true },
    },
    async (args): Promise<CallToolResult> => {
      const filter = args as { pendingActionIds?: string[]; status?: PendingStatus; limit?: number };
      let actions: readonly PendingAction[];
      try {
        actions = await options.executor.ownRequests(
          { actor: auth.actor, channel: 'mcp', organizationId: auth.organizationId, now: options.clock() },
          {
            limit: filter.limit ?? 50,
            ...(filter.status !== undefined && { status: filter.status }),
            ...(filter.pendingActionIds !== undefined && { ids: filter.pendingActionIds }),
          },
        );
      } catch (error) {
        return failedUnexpectedly(options, APPROVAL_STATUS_TOOL_NAME, error);
      }
      const output = {
        actions: actions.map((action) => {
          const target = (action.input as { id?: unknown } | null)?.id;
          return {
            pendingActionId: action.id,
            command: action.command,
            targetId: typeof target === 'string' ? target : null,
            origin: action.origin ?? 'request',
            status: action.status,
            requestedAt: action.requestedAt,
            decidedAt: action.decidedAt ?? null,
            reason: action.reason ?? null,
            declineNote: action.declineNote ?? null,
          };
        }),
      };
      return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
    },
  );
}

export function createToolServer(auth: McpAuthInfo | undefined, options: ToolServerOptions): McpServer {
  // Without a verified caller there are no tools. The HTTP gate does not let
  // such a request through; this keeps the factory safe if it is reused.
  if (auth === undefined) return new McpServer({ name: options.serverName, version: options.serverVersion });
  const guides = guideSet();
  const server = new McpServer({ name: options.serverName, version: options.serverVersion }, { instructions: guides.instructions });
  registerGuides(server, guides, options.registry);
  registerApprovalStatus(server, auth, options);

  for (const command of options.registry.listFor(auth.actor.scopes, { channel: 'mcp', actorType: auth.actor.type })) {
    server.registerTool(
      command.name,
      {
        description: command.description,
        ...toolSchemasOf(command),
        annotations: annotationsFor(command.risk),
      },
      async (args): Promise<CallToolResult> => {
        let input = args as Record<string, unknown>;
        let approvalReason: unknown;
        if (asksApprovalReason(command)) {
          ({ [APPROVAL_REASON_PROPERTY]: approvalReason, ...input } = input);
        }
        let model: string | undefined;
        if (asksAgentModel(command)) {
          const { [AGENT_MODEL_PROPERTY]: named, ...rest } = input;
          model = agentLabel(named);
          input = rest;
        }
        let result: ExecutionResult;
        try {
          result = await options.executor.execute(
            command.name,
            input,
            { actor: model === undefined ? auth.actor : { ...auth.actor, model }, channel: 'mcp', organizationId: auth.organizationId, now: options.clock() },
            typeof approvalReason === 'string' ? { approvalReason } : {},
          );
        } catch (error) {
          return failedUnexpectedly(options, command.name, error);
        }
        return toToolResult(result, command.name);
      },
    );
  }
  return server;
}

/** Every scope some command needs, for `scopes_supported`. */
export function scopesSupported(registry: CommandRegistry): string[] {
  return [...new Set(registry.list().map((command) => command.scope))].sort();
}
