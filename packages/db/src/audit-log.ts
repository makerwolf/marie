import {
  GENESIS_HASH,
  computeEventHash,
  findBrokenLink,
  type AuditEntry,
  type AuditEvent,
  type AuditSink,
} from '@marie/core';
import type { AuditVerification, AuditVerifier } from '@marie/ledger';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/**
 * The audit log inside one transaction. `append` locks the organization's head
 * row (so appends serialise per organization and nothing else), computes the
 * hash with the core's scheme and inserts the event; the database trigger
 * verifies seq and prev_hash again and advances the head.
 */
export class PgAuditLog implements AuditSink, AuditVerifier {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async append(entry: AuditEntry): Promise<AuditEvent> {
    // Hash exactly what is stored: the JSON round trip of the entry.
    const stored = JSON.parse(JSON.stringify(entry)) as AuditEntry;
    const head = (await sql<{ last_seq: number; last_hash: string }>`SELECT * FROM audit_head_lock()`.execute(this.#db))
      .rows[0];
    if (head === undefined) throw new Error('No audit head for the current organization.');
    const seq = Number(head.last_seq) + 1;
    const prevHash = head.last_hash.trim();
    const hash = computeEventHash(seq, prevHash, stored);
    await this.#db
      .insertInto('audit_event')
      .values({
        organization_id: stored.organizationId,
        seq,
        prev_hash: prevHash,
        hash,
        entry: JSON.stringify(stored),
      })
      .execute();
    return Object.freeze({ ...stored, seq, prevHash, hash });
  }

  /** All events of one organization in order. */
  async events(organizationId: string): Promise<AuditEvent[]> {
    const rows = await this.#db
      .selectFrom('audit_event')
      .select(['seq', 'prev_hash', 'hash', 'entry'])
      .where('organization_id', '=', organizationId)
      .orderBy('seq')
      .execute();
    return rows.map((row) => ({
      ...(row.entry as AuditEntry),
      seq: row.seq,
      prevHash: row.prev_hash.trim(),
      hash: row.hash.trim(),
    }));
  }

  /**
   * Walks the chain of the current organization with the core's `findBrokenLink`
   * and compares its end with the head row (so a deleted tail is found too).
   * Loads the whole chain into memory.
   */
  async verifyChain(): Promise<AuditVerification> {
    const org = (await sql<{ id: string | null }>`SELECT app_current_org() AS id`.execute(this.#db)).rows[0]?.id;
    if (org === undefined || org === null) throw new Error('No organization is set for this transaction.');
    const events = await this.events(org);
    const broken = findBrokenLink(events);
    const head = await this.#db
      .selectFrom('audit_head')
      .select(['last_seq', 'last_hash'])
      .where('organization_id', '=', org)
      .executeTakeFirst();
    const tail = events.at(-1);
    const headMatches =
      head !== undefined && head.last_seq === (tail?.seq ?? 0) && head.last_hash.trim() === (tail?.hash ?? GENESIS_HASH);
    return {
      eventCount: events.length,
      firstBrokenSeq: broken ?? (headMatches ? null : events.length + 1),
    };
  }
}
