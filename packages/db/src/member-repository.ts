import { ACTIVITY_EXCLUDED_COMMANDS, UNSEEN_COUNT_CAP, activitySubject, type InvitableRole, type InvitationRecord, type MemberActivityEntry, type MemberActivitySummary, type MemberRecord, type MemberRole, type MemberStore, type NewInvitation } from '@marie/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

interface MemberRow {
  id: string;
  user_id: string;
  name: string;
  email: string;
  role: MemberRole;
  agents_allowed: boolean;
  expires_at: Date | null;
  ended_at: Date | null;
  created_at: Date;
}

interface InvitationRow {
  id: string;
  email: string;
  display_name: string;
  role: InvitableRole;
  agents_allowed: boolean;
  expires_at: Date;
  membership_expires_at: Date | null;
  created_at: Date;
}

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const memberOf = (row: MemberRow): MemberRecord => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
  email: row.email,
  role: row.role,
  agentsAllowed: row.agents_allowed,
  expiresAt: iso(row.expires_at),
  endedAt: iso(row.ended_at),
  createdAt: row.created_at.toISOString(),
});

const invitationOf = (row: InvitationRow): InvitationRecord => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  role: row.role,
  agentsAllowed: row.agents_allowed,
  expiresAt: row.expires_at.toISOString(),
  membershipExpiresAt: iso(row.membership_expires_at),
  createdAt: row.created_at.toISOString(),
});

/** Members and invitations of one organization, in the transaction of the unit of work (row-level security binds the tenant). */
export class PgMemberRepository implements MemberStore {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async #select(where: ReturnType<typeof sql>): Promise<MemberRow[]> {
    return (
      await sql<MemberRow>`
        SELECT m.id, m.user_id, u.display_name AS name, u.email, m.role, m.agents_allowed, m.expires_at, m.ended_at, m.created_at
        FROM membership m JOIN app_user u ON u.id = m.user_id
        WHERE m.organization_id = ${this.#organizationId} ${where}
        ORDER BY u.display_name, m.id`.execute(this.#db)
    ).rows;
  }

  async activity(userId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly MemberActivityEntry[]> {
    if (!UUID.test(userId)) return [];
    const before = options.beforeSeq === undefined ? sql`` : sql`AND e.seq < ${options.beforeSeq}`;
    const rows = (
      await sql<{ seq: string; entry: Record<string, unknown>; client_name: string | null }>`
        SELECT e.seq, e.entry, g.client_name
        FROM audit_event e LEFT JOIN agent_grant g ON g.id = CASE WHEN e.entry ->> 'grantId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (e.entry ->> 'grantId')::uuid END
        WHERE e.organization_id = ${this.#organizationId}
          AND (e.actor_id = ${userId} OR e.entry ->> 'onBehalfOfUserId' = ${userId})
          AND e.command <> ALL (${[...ACTIVITY_EXCLUDED_COMMANDS]}::text[]) ${before}
        ORDER BY e.seq DESC LIMIT ${options.limit}`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      seq: Number(row.seq),
      occurredAt: String(row.entry['occurredAt']),
      command: String(row.entry['command']),
      channel: String(row.entry['channel']),
      viaAgent: row.entry['actorType'] === 'agent',
      clientName: row.entry['actorType'] === 'agent' ? row.client_name : null,
      subject: activitySubject(String(row.entry['command']), row.entry['output']),
    }));
  }

  async activitySummary(viewerUserId: string): Promise<readonly MemberActivitySummary[]> {
    const excluded = [...ACTIVITY_EXCLUDED_COMMANDS];
    const rows = (
      await sql<{ id: string; last_active_at: string | null; unseen: string }>`
        SELECT m.id,
               (SELECT max(e.entry ->> 'occurredAt') FROM audit_event e
                 WHERE e.organization_id = m.organization_id AND (e.actor_id = m.user_id::text OR e.entry ->> 'onBehalfOfUserId' = m.user_id::text)
                   AND e.command <> ALL (${excluded}::text[])) AS last_active_at,
               (SELECT count(*) FROM (
                  SELECT 1 FROM audit_event e
                   WHERE e.organization_id = m.organization_id AND (e.actor_id = m.user_id::text OR e.entry ->> 'onBehalfOfUserId' = m.user_id::text)
                     AND e.command <> ALL (${excluded}::text[])
                     AND e.seq > coalesce((SELECT s.seen_seq FROM member_activity_seen s
                                            WHERE s.organization_id = m.organization_id AND s.viewer_user_id = ${viewerUserId} AND s.membership_id = m.id), 0)
                   LIMIT ${UNSEEN_COUNT_CAP + 1}) capped) AS unseen
        FROM membership m WHERE m.organization_id = ${this.#organizationId}`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ membershipId: row.id, lastActiveAt: row.last_active_at === null ? null : new Date(row.last_active_at).toISOString(), unseen: Number(row.unseen) }));
  }

  async seenSeq(viewerUserId: string, membershipId: string): Promise<number> {
    if (!UUID.test(viewerUserId) || !UUID.test(membershipId)) return 0;
    const row = (
      await sql<{ seen_seq: string }>`
        SELECT seen_seq FROM member_activity_seen
        WHERE organization_id = ${this.#organizationId} AND viewer_user_id = ${viewerUserId} AND membership_id = ${membershipId}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? 0 : Number(row.seen_seq);
  }

  async markSeen(viewerUserId: string, membershipId: string, seq: number, now: Date): Promise<number> {
    const row = (
      await sql<{ seen_seq: string }>`
        INSERT INTO member_activity_seen (organization_id, viewer_user_id, membership_id, seen_seq, updated_at)
        VALUES (${this.#organizationId}, ${viewerUserId}, ${membershipId}, ${seq}, ${now})
        ON CONFLICT (organization_id, viewer_user_id, membership_id)
        DO UPDATE SET seen_seq = GREATEST(member_activity_seen.seen_seq, EXCLUDED.seen_seq), updated_at = EXCLUDED.updated_at
        RETURNING seen_seq`.execute(this.#db)
    ).rows[0];
    return Number(row?.seen_seq ?? seq);
  }

  async list(): Promise<readonly MemberRecord[]> {
    return (await this.#select(sql``)).map(memberOf);
  }

  async get(id: string): Promise<MemberRecord | undefined> {
    if (!UUID.test(id)) return undefined;
    const row = (await this.#select(sql`AND m.id = ${id}`))[0];
    return row === undefined ? undefined : memberOf(row);
  }

  async isActiveMember(email: string, now: Date): Promise<boolean> {
    return (await this.#select(sql`AND u.email = ${email.toLowerCase()} AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ${now})`)).length > 0;
  }

  async update(id: string, patch: { readonly role?: MemberRole; readonly agentsAllowed?: boolean; readonly expiresAt?: string | null }): Promise<MemberRecord | undefined> {
    if (!UUID.test(id)) return undefined;
    await sql`
      UPDATE membership SET
        role = coalesce(${patch.role ?? null}::text, role),
        agents_allowed = coalesce(${patch.agentsAllowed ?? null}::boolean, agents_allowed),
        expires_at = CASE WHEN ${patch.expiresAt !== undefined} THEN ${patch.expiresAt ?? null}::timestamptz ELSE expires_at END
      WHERE id = ${id} AND organization_id = ${this.#organizationId}`.execute(this.#db);
    return this.get(id);
  }

  async end(id: string, now: Date): Promise<MemberRecord | undefined> {
    const current = await this.get(id);
    if (current === undefined) return undefined;
    if (current.endedAt === null) {
      await sql`UPDATE membership SET ended_at = ${now} WHERE id = ${id} AND organization_id = ${this.#organizationId}`.execute(this.#db);
    }
    await sql`SELECT auth_sessions_end_in_organization(${current.userId}, ${this.#organizationId}, ${now})`.execute(this.#db);
    return this.get(id);
  }

  async openInvitations(now: Date): Promise<readonly InvitationRecord[]> {
    const rows = (
      await sql<InvitationRow>`
        SELECT id, email, display_name, role, agents_allowed, expires_at, membership_expires_at, created_at
        FROM invitation
        WHERE organization_id = ${this.#organizationId} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${now}
        ORDER BY created_at, id`.execute(this.#db)
    ).rows;
    return rows.map(invitationOf);
  }

  async createInvitation(invitation: NewInvitation): Promise<InvitationRecord> {
    await sql`
      UPDATE invitation SET revoked_at = ${invitation.now}
      WHERE organization_id = ${this.#organizationId} AND email = ${invitation.email} AND accepted_at IS NULL AND revoked_at IS NULL`.execute(this.#db);
    const row = (
      await sql<InvitationRow>`
        INSERT INTO invitation (organization_id, email, display_name, role, agents_allowed, membership_expires_at, token_hash, created_by, created_at, expires_at)
        VALUES (${this.#organizationId}, ${invitation.email}, ${invitation.displayName}, ${invitation.role}, ${invitation.agentsAllowed},
                ${invitation.membershipExpiresAt}::timestamptz, decode(${invitation.tokenHash}, 'hex'), ${invitation.createdBy}, ${invitation.now}, ${invitation.expiresAt})
        RETURNING id, email, display_name, role, agents_allowed, expires_at, membership_expires_at, created_at`.execute(this.#db)
    ).rows[0];
    if (row === undefined) throw new Error('The invitation was not stored.');
    return invitationOf(row);
  }

  async revokeInvitation(id: string, now: Date): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const result = await sql`
      UPDATE invitation SET revoked_at = ${now}
      WHERE id = ${id} AND organization_id = ${this.#organizationId} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${now}`.execute(this.#db);
    return Number(result.numAffectedRows ?? 0) === 1;
  }

  async invitationContext(inviterUserId: string): Promise<{ readonly organizationName: string; readonly locale: string; readonly inviterName: string }> {
    const row = (
      await sql<{ name: string; locale: string; inviter: string | null }>`
        SELECT o.name, o.locale, (SELECT u.display_name FROM app_user u WHERE u.id = ${inviterUserId}) AS inviter
        FROM organization o WHERE o.id = ${this.#organizationId}`.execute(this.#db)
    ).rows[0];
    return { organizationName: row?.name ?? '', locale: row?.locale ?? 'de-AT', inviterName: row?.inviter ?? '' };
  }
}
