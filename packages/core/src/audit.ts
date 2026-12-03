import { createHash } from 'node:crypto';

export type ActorType = 'user' | 'agent' | 'system';
export type Channel = 'ui' | 'api' | 'mcp' | 'mail' | 'job';

/** What a command execution writes to the audit log. */
export interface AuditEntry {
  readonly organizationId: string;
  readonly occurredAt: string;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly onBehalfOfUserId?: string;
  readonly grantId?: string;
  readonly channel: Channel;
  readonly command: string;
  readonly input: unknown;
  readonly output: unknown;
  /** Set when a human released an agent's pending action. */
  readonly confirmedByUserId?: string;
  readonly pendingActionId?: string;
}

export interface AuditEvent extends AuditEntry {
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}

/**
 * The port the command layer writes to. A database adapter replaces the
 * in-memory log; it may be asynchronous, and inside a unit of work it appends
 * in the same transaction as the command's effect.
 */
export interface AuditSink {
  append(entry: AuditEntry): AuditEvent | Promise<AuditEvent>;
}

/** The `prevHash` of the first event of every chain. */
export const GENESIS_HASH = '0'.repeat(64);

/** JSON with object keys sorted, so equal content always hashes equally. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if ('toJSON' in value && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return canonicalJson((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The hash of one event. Database adapters call this too, so every store uses the same scheme. */
export function computeEventHash(seq: number, prevHash: string, entry: AuditEntry): string {
  return createHash('sha256').update(`${seq}\n${prevHash}\n${canonicalJson(entry)}`).digest('hex');
}

/**
 * Append-only, hash-chained audit log held in memory. One chain per
 * organization (docs/adr/0010-immutability-and-audit-log.md).
 */
export class InMemoryAuditLog implements AuditSink {
  readonly #chains = new Map<string, AuditEvent[]>();

  append(entry: AuditEntry): AuditEvent {
    const chain = this.#chains.get(entry.organizationId) ?? [];
    const seq = chain.length + 1;
    const prevHash = chain.at(-1)?.hash ?? GENESIS_HASH;
    const event: AuditEvent = Object.freeze({ ...entry, seq, prevHash, hash: computeEventHash(seq, prevHash, entry) });
    chain.push(event);
    this.#chains.set(entry.organizationId, chain);
    return event;
  }

  events(organizationId: string): readonly AuditEvent[] {
    return this.#chains.get(organizationId) ?? [];
  }
}

/** Returns the sequence number of the first event that breaks the chain, or null if it is intact. */
export function findBrokenLink(events: readonly AuditEvent[]): number | null {
  let prevHash = GENESIS_HASH;
  for (const [index, event] of events.entries()) {
    const { seq, prevHash: storedPrev, hash, ...entry } = event;
    if (seq !== index + 1 || storedPrev !== prevHash || hash !== computeEventHash(seq, prevHash, entry)) {
      return seq;
    }
    prevHash = hash;
  }
  return null;
}
