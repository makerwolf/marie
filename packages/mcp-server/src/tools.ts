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
  type CommandDefinition,
  type CommandExecutor,
  type CommandRegistry,
  type ExecutionResult,
  type RiskClass,
} from '@marie/core';
import { McpServer, fromJsonSchema, type CallToolResult, type ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { McpAuthInfo } from './auth.js';

export interface ToolServerOptions {
  readonly registry: CommandRegistry;
  readonly executor: CommandExecutor;
  readonly serverName: string;
  readonly serverVersion: string;
  readonly clock: () => Date;
  /**
   * Receives the unexpected errors of command handlers (reporting only). The
   * agent never sees them: it gets a fixed `internal_error` text.
   */
  readonly onError?: (error: Error) => void;
}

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
        `Pending action ${result.pendingActionId}. Nothing has been changed yet.`;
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

export function createToolServer(auth: McpAuthInfo | undefined, options: ToolServerOptions): McpServer {
  const server = new McpServer({ name: options.serverName, version: options.serverVersion });
  // Without a verified caller there are no tools. The HTTP gate does not let
  // such a request through; this keeps the factory safe if it is reused.
  if (auth === undefined) return server;

  for (const command of options.registry.listFor(auth.actor.scopes)) {
    server.registerTool(
      command.name,
      {
        description: command.description,
        // The SDK checks arguments against the JSON Schema only; the executor
        // parses them with the command's zod schema, once, as the authority.
        // Passing the zod schema here would parse twice and break transforms.
        inputSchema: fromJsonSchema(jsonSchemaOf(command.input, 'input') as Parameters<typeof fromJsonSchema>[0]),
        outputSchema: fromJsonSchema(outputSchemaFor(command) as Parameters<typeof fromJsonSchema>[0]),
        annotations: annotationsFor(command.risk),
      },
      async (args): Promise<CallToolResult> => {
        let result: ExecutionResult;
        try {
          result = await options.executor.execute(command.name, args, {
            actor: auth.actor,
            channel: 'mcp',
            organizationId: auth.organizationId,
            now: options.clock(),
          });
        } catch (error) {
          // Not a business rule: a bug or an outage. The message may name SQL or
          // internals, so it goes to the operator's log and never to the agent.
          options.onError?.(error instanceof Error ? error : new Error(String(error)));
          return {
            isError: true,
            content: [{ type: 'text', text: 'internal_error: The command failed unexpectedly. Nothing was changed. Try again later or tell the user.' }],
          };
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
