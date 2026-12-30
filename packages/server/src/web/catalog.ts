/**
 * What a signed-in human may do, and the machine-readable description of it. Both come from the command registry:
 * nothing about commands is written down a second time (ADR-0011).
 */
import { canonicalJson, type CommandDefinition, type CommandRegistry } from '@marie/core';
import type { MembershipRole } from '@marie/db';
import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Scopes only owners get, whatever a member may do otherwise: the file access log says who read which document and
 * a member must not be able to read what is written about their own reads. The mail server settings hold the
 * credentials of the organization's mail account, the bank fetch key the secret of its YAXI account, and the extraction setting decides where the organization's documents are sent (ADR-0056).
 */
export const OWNER_ONLY_SCOPES: ReadonlySet<string> = new Set(['file_access:read', 'mail_settings:read', 'mail_settings:write', 'bank_fetch_key:read', 'bank_fetch_key:write', 'members:read', 'members:write', 'extraction_settings:write', 'extraction_provider:write', 'calculation_settings:write']);

/**
 * What a tax advisor who books holds on top of what an advisor who reads holds (ADR-0048 section 3): bookkeeping, nothing that issues, sends or
 * changes the organization itself. A fixed list on purpose: a new scope never reaches an advisor by itself.
 */
export const ADVISOR_BOOKS_EXTRA_SCOPES: readonly string[] = ['ledger:write', 'ledger:post', 'filings:write', 'receipts:write', 'bank:write', 'contacts:write'];

/**
 * What both advisor roles hold on top of the scopes that only read (ADR-0048 section 5): every role takes part in inquiries. `inquiries:write` is
 * not a reading scope (it asks, posts, sends drafts and marks), so it is a fixed addition; it changes no books.
 */
export const ADVISOR_INQUIRY_SCOPES: readonly string[] = ['inquiries:read', 'inquiries:write'];

/**
 * What both advisor roles hold for the handover package (ADR-0048 section 7): the preview and the download. A fixed addition: the scope has a command that
 * only writes the audit event of the download, so it is not derived as a reading scope. Owner and member hold it as every scope; no agent ever does.
 */
export const ADVISOR_HANDOVER_SCOPES: readonly string[] = ['handover:export'];

/**
 * What both advisor roles hold for the booking file (ADR-0080): uploading the office's own chart of accounts and assigning accounts to it. It changes no books, so the
 * reading level holds it too, like inquiries. Never an agent.
 */
export const ADVISOR_BOOKING_FILE_SCOPES: readonly string[] = ['booking_file:write'];

/** Scopes every role holds, because they only concern the user's own agents: disconnecting one must never need write access. */
export const SELF_SERVICE_SCOPES: ReadonlySet<string> = new Set(['agents:write']);

export interface RoleScopes {
  readonly scopes: ReadonlyMap<MembershipRole, ReadonlySet<string>>;
  /** Scopes that cover read and write commands alike: left out of `advisor_reads` (nothing today is expected here). */
  readonly mixed: readonly string[];
}

/**
 * Role -> scopes, derived from the registry:
 *  - `owner`: every scope of the registry;
 *  - `member`: every scope except the owner-only ones;
 *  - `advisor_reads`: the scopes all of whose commands have risk `read`, except the owner-only ones, and the self-service scope `agents:write`. A scope that has at least one
 *    command that changes something is left out as a whole (and listed in `mixed` when it also has a read command).
 *    Both advisor roles also hold `ADVISOR_INQUIRY_SCOPES`, `ADVISOR_HANDOVER_SCOPES` and `ADVISOR_BOOKING_FILE_SCOPES` (as far as the registry has them).
 *  - `advisor_books`: everything `advisor_reads` holds, plus `ADVISOR_BOOKS_EXTRA_SCOPES` (as far as the registry has them).
 */
export function roleScopes(registry: CommandRegistry): RoleScopes {
  const byScope = new Map<string, CommandDefinition[]>();
  for (const command of registry.list()) byScope.set(command.scope, [...(byScope.get(command.scope) ?? []), command]);
  const all = new Set(byScope.keys());
  const readOnly = new Set<string>();
  const mixed: string[] = [];
  for (const [scope, commands] of byScope) {
    if (SELF_SERVICE_SCOPES.has(scope) || ADVISOR_HANDOVER_SCOPES.includes(scope)) continue;
    const reads = commands.filter((command) => command.risk === 'read').length;
    if (reads === commands.length && !OWNER_ONLY_SCOPES.has(scope)) readOnly.add(scope);
    else if (reads > 0 && reads < commands.length) mixed.push(scope);
  }
  const advisorReads = new Set([...readOnly, ...[...SELF_SERVICE_SCOPES, ...ADVISOR_INQUIRY_SCOPES, ...ADVISOR_HANDOVER_SCOPES, ...ADVISOR_BOOKING_FILE_SCOPES].filter((scope) => all.has(scope))]);
  return {
    scopes: new Map<MembershipRole, ReadonlySet<string>>([
      ['owner', all],
      ['member', new Set([...all].filter((scope) => !OWNER_ONLY_SCOPES.has(scope)))],
      ['advisor_reads', advisorReads],
      ['advisor_books', new Set([...advisorReads, ...ADVISOR_BOOKS_EXTRA_SCOPES.filter((scope) => all.has(scope))])],
    ]),
    mixed: mixed.sort(),
  };
}

type JsonSchema = Record<string, unknown>;

function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  // `unrepresentable: 'any'` keeps a command with a Date or a transform listable; the executor's zod parse stays the authority.
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as JsonSchema;
  return rest;
}

export interface CatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly scope: string;
  readonly risk: string;
  readonly inverse: string | null;
  readonly input: JsonSchema;
  readonly output: JsonSchema;
}

export interface Catalog {
  /** SHA-256 (hex, first 16 characters) of the canonical JSON of `commands`: changes exactly when something a client is generated from changes. */
  readonly version: string;
  readonly commands: readonly CatalogEntry[];
}

/** The commands a caller with these scopes may call, with their JSON Schemas; sorted by name, deterministic. */
export function buildCatalog(registry: CommandRegistry, scopes: ReadonlySet<string>): Catalog {
  const commands = registry.listFor(scopes, { channel: 'ui', actorType: 'user' }).map(
    (command): CatalogEntry => ({
      name: command.name,
      description: command.description,
      scope: command.scope,
      risk: command.risk,
      inverse: command.inverse ?? null,
      input: jsonSchemaOf(command.input, 'input'),
      output: jsonSchemaOf(command.output, 'output'),
    }),
  );
  const version = createHash('sha256').update(canonicalJson(commands)).digest('hex').slice(0, 16);
  return { version, commands };
}
