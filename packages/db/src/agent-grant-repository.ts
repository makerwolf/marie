import { activitySubject, type AgentActivityEntry, type AgentGrantRecord, type AgentGrantStore } from '@marie/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import { bindTransaction } from './unit-of-work.js';
import type { Database } from './schema.js';

interface GrantRow {
  id: string;
  client_id: string;
  client_name: string;
  scopes: string[];
  granted_by_user_id: string;
  granted_by_name: string | null;
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  auto_approve: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

/** The grants of one organization, in the transaction of the unit of work (row-level security binds the tenant). */
export class PgAgentGrantStore implements AgentGrantStore {
  readonly #db: Transaction<Database> | Kysely<Database>;

  constructor(db: Transaction<Database> | Kysely<Database>) {
    this.#db = db;
  }

  #record(row: GrantRow): AgentGrantRecord {
    return {
      id: row.id,
      clientId: row.client_id,
      clientName: row.client_name,
      scopes: row.scopes,
      grantedByUserId: row.granted_by_user_id,
      grantedByName: row.granted_by_name,
      createdAt: row.created_at.toISOString(),
      lastUsedAt: iso(row.last_used_at),
      expiresAt: iso(row.expires_at),
      revokedAt: iso(row.revoked_at),
      autoApprove: row.auto_approve,
    };
  }

  async list(filter: { readonly userId: string; readonly includeRevoked: boolean; readonly now: Date }): Promise<readonly AgentGrantRecord[]> {
    const revoked = filter.includeRevoked ? sql`` : sql`AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ${filter.now})`;
    const rows = (
      await sql<GrantRow>`
        SELECT g.id, g.client_id, g.client_name, g.scopes, g.granted_by_user_id, u.display_name AS granted_by_name, g.created_at,
               g.last_used_at, g.expires_at, g.revoked_at, g.auto_approve
        FROM agent_grant g LEFT JOIN app_user u ON u.id = g.granted_by_user_id
        WHERE g.granted_by_user_id = ${filter.userId} AND g.oidc_grant_id IS NOT NULL ${revoked}
        ORDER BY g.created_at DESC, g.id DESC`.execute(this.#db)
    ).rows;
    return rows.map((row) => this.#record(row));
  }

  async get(id: string): Promise<AgentGrantRecord | undefined> {
    if (!UUID.test(id)) return undefined;
    const row = (
      await sql<GrantRow>`
        SELECT g.id, g.client_id, g.client_name, g.scopes, g.granted_by_user_id, u.display_name AS granted_by_name, g.created_at,
               g.last_used_at, g.expires_at, g.revoked_at, g.auto_approve
        FROM agent_grant g LEFT JOIN app_user u ON u.id = g.granted_by_user_id WHERE g.id = ${id}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : this.#record(row);
  }

  async revoke(id: string, now: Date): Promise<boolean> {
    const row = (
      await sql<{ oidc_grant_id: string | null }>`
        UPDATE agent_grant SET revoked_at = ${now} WHERE id = ${id} AND revoked_at IS NULL RETURNING oidc_grant_id`.execute(this.#db)
    ).rows[0];
    if (row === undefined) return false;
    // The tokens go in the same transaction: from the next request on, the grant resolves to nothing.
    if (row.oidc_grant_id !== null) await sql`SELECT oauth_revoke_grant(${row.oidc_grant_id}, ${now})`.execute(this.#db);
    return true;
  }

  async activity(grantId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly AgentActivityEntry[]> {
    const before = options.beforeSeq === undefined ? sql`` : sql`AND seq < ${options.beforeSeq}`;
    const rows = (
      await sql<{ seq: number; entry: Record<string, unknown> }>`
        SELECT seq, entry FROM audit_event WHERE entry ->> 'grantId' = ${grantId} ${before} ORDER BY seq DESC LIMIT ${options.limit}`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      seq: row.seq,
      occurredAt: String(row.entry['occurredAt']),
      command: String(row.entry['command']),
      channel: String(row.entry['channel']),
      confirmedByUserId: typeof row.entry['confirmedByUserId'] === 'string' ? row.entry['confirmedByUserId'] : null,
      pendingActionId: typeof row.entry['pendingActionId'] === 'string' ? row.entry['pendingActionId'] : null,
      subject: activitySubject(String(row.entry['command']), row.entry['output']),
    }));
  }
}

export interface NewAgentGrant {
  readonly oidcGrantId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date | null;
}

/**
 * Records what a user consented to, bound to one organization. If the authorization server's grant exists already
 * (a client that connects again) the scopes are replaced: the consent page shows what the grant held, so what is
 * unticked there is taken away. Runs as the application role, in the
 * organization's context.
 */
export async function recordAgentGrant(db: Kysely<Database>, grant: NewAgentGrant): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await bindTransaction(trx, grant.organizationId, { type: 'user', id: grant.userId, scopes: new Set() });
    const row = (
      await sql<{ id: string }>`
        INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes, expires_at, oidc_grant_id)
        VALUES (${grant.organizationId}, ${grant.clientId}, ${grant.clientName}, ${grant.userId}, ${sql.val([...grant.scopes])}::text[], ${grant.expiresAt}, ${grant.oidcGrantId})
        ON CONFLICT (oidc_grant_id) WHERE oidc_grant_id IS NOT NULL
        DO UPDATE SET scopes = (SELECT array_agg(DISTINCT s ORDER BY s) FROM unnest(EXCLUDED.scopes) AS s)
        WHERE agent_grant.organization_id = EXCLUDED.organization_id
        RETURNING id`.execute(trx)
    ).rows[0];
    if (row === undefined) throw new Error('The grant belongs to another organization.');
    return row.id;
  });
}

/** How many programs of one grant are kept: they come from the programs themselves. */
export const GRANT_PROGRAMS_MAX = 5;

/**
 * Notes a program that uses the grant, as it calls itself. The grant is then named after its programs instead of the client id they share:
 * two programs connected from one browser session have one grant.
 */
export async function recordAgentProgram(db: Kysely<Database>, grant: { readonly id: string; readonly organizationId: string; readonly userId: string }, program: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await bindTransaction(trx, grant.organizationId, { type: 'user', id: grant.userId, scopes: new Set() });
    await sql`
      UPDATE agent_grant SET programs = array_append(programs, ${program}::text), client_name = array_to_string(array_append(programs, ${program}::text), ', ')
      WHERE id = ${grant.id} AND NOT (${program}::text = ANY (programs)) AND cardinality(programs) < ${GRANT_PROGRAMS_MAX}`.execute(trx);
  });
}

export interface ResolvedGrant {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly autoApprove: readonly string[];
}

/** Token to grant. Undefined when the grant is unknown, revoked or expired. */
export async function resolveAgentGrant(db: Kysely<Database>, oidcGrantId: string, now: Date, touchSeconds = 60): Promise<ResolvedGrant | undefined> {
  const row = (
    await sql<{ id: string; organization_id: string; user_id: string; client_id: string; scopes: string[]; auto_approve: string[] }>`
      SELECT * FROM agent_grant_resolve(${oidcGrantId}, ${now}, ${touchSeconds})`.execute(db)
  ).rows[0];
  return row === undefined
    ? undefined
    : { id: row.id, organizationId: row.organization_id, userId: row.user_id, clientId: row.client_id, scopes: row.scopes, autoApprove: row.auto_approve };
}
