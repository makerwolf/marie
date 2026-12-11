/**
 * Members and invitations of an organization (ADR-0048): the port the member commands work through. The commands themselves live in the
 * composition root (they need the public address and the mail transport); the sign-in side (accepting an invitation by token) is not a command
 * and not part of this port.
 */
import { activitySubject } from './agents.js';
import type { ActivitySubject } from './agent-grants.js';
import type { AuditEvent } from './audit.js';
import { storeKey } from './unit-of-work.js';

export const MEMBER_ROLES = ['owner', 'member', 'advisor_reads', 'advisor_books'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
/** The roles an invitation can give: never `owner`. */
export const INVITABLE_ROLES = ['member', 'advisor_reads', 'advisor_books'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

/** The two advisor roles. */
export const isAdvisorRole = (role: string): boolean => role === 'advisor_reads' || role === 'advisor_books';

export interface MemberRecord {
  /** The id of the membership (not of the person). */
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: MemberRole;
  readonly agentsAllowed: boolean;
  readonly expiresAt: string | null;
  readonly endedAt: string | null;
  readonly createdAt: string;
}

export interface InvitationRecord {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: InvitableRole;
  readonly agentsAllowed: boolean;
  /** When the invitation stops working. */
  readonly expiresAt: string;
  /** When the membership it makes ends by itself. */
  readonly membershipExpiresAt: string | null;
  readonly createdAt: string;
}

export interface NewInvitation {
  readonly email: string;
  readonly displayName: string;
  readonly role: InvitableRole;
  readonly agentsAllowed: boolean;
  readonly membershipExpiresAt: string | null;
  /** SHA-256 of the token, hex. */
  readonly tokenHash: string;
  readonly createdBy: string;
  readonly now: Date;
  readonly expiresAt: Date;
}

/** One audited command of a person or of one of their agents. */
export interface MemberActivityEntry {
  readonly seq: number;
  readonly occurredAt: string;
  readonly command: string;
  readonly channel: string;
  /** True when an agent of the person did it. */
  readonly viaAgent: boolean;
  /** The client's name of that agent, when the grant is at hand. */
  readonly clientName: string | null;
  readonly subject: ActivitySubject | null;
}

/** What the list of members shows of a member's activity; `unseen` is counted up to `UNSEEN_COUNT_CAP` plus one. */
export interface MemberActivitySummary {
  readonly membershipId: string;
  readonly lastActiveAt: string | null;
  readonly unseen: number;
}

/** The list of members counts new entries up to this number; more is shown as "99 or more". */
export const UNSEEN_COUNT_CAP = 99;

/** Commands that are bookkeeping of the list itself and never count as a person's activity. */
export const ACTIVITY_EXCLUDED_COMMANDS: readonly string[] = ['member.mark_activity_seen'];

/** Transaction-scoped, for the organization of the unit of work. */
export interface MemberStore {
  /** The audited commands of a person and of their agents, newest first. */
  activity(userId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly MemberActivityEntry[]>;
  /** Per membership: the newest audited command and how many lie above the viewer's mark (counted up to `UNSEEN_COUNT_CAP + 1`). */
  activitySummary(viewerUserId: string): Promise<readonly MemberActivitySummary[]>;
  /** The highest sequence number the viewer has marked as seen for a membership (0 when none). */
  seenSeq(viewerUserId: string, membershipId: string): Promise<number>;
  /** Raises the mark; never lowers it. Returns the mark after the call. */
  markSeen(viewerUserId: string, membershipId: string, seq: number, now: Date): Promise<number>;
  /** Every membership of the organization, ended and expired ones too, by name. */
  list(): Promise<readonly MemberRecord[]>;
  get(id: string): Promise<MemberRecord | undefined>;
  /** True when this e-mail address belongs to a member that is in force at `now`. */
  isActiveMember(email: string, now: Date): Promise<boolean>;
  update(id: string, patch: { readonly role?: MemberRole; readonly agentsAllowed?: boolean; readonly expiresAt?: string | null }): Promise<MemberRecord | undefined>;
  /** Ends the membership and the person's sessions in this organization. Returns the record, or undefined when there is none. */
  end(id: string, now: Date): Promise<MemberRecord | undefined>;
  /** Invitations that are neither used nor revoked nor past their end, oldest first. */
  openInvitations(now: Date): Promise<readonly InvitationRecord[]>;
  /** Revokes an open invitation for the same address first. */
  createInvitation(invitation: NewInvitation): Promise<InvitationRecord>;
  revokeInvitation(id: string, now: Date): Promise<boolean>;
  /** What the invitation mail names: the organization, its language and the inviting person. */
  invitationContext(inviterUserId: string): Promise<{ readonly organizationName: string; readonly locale: string; readonly inviterName: string }>;
}

export const MEMBER_STORE = storeKey<MemberStore>('members');

/** The in-memory twin of the member store (tests and the memory composition). Ending a member only marks the record: there are no sessions here. */
export class InMemoryMemberStore implements MemberStore {
  readonly members: MemberRecord[];
  readonly invitations: Array<InvitationRecord & { readonly tokenHash: string; readonly createdBy: string; revokedAt: string | null; acceptedAt: string | null }> = [];
  readonly #organizationName: string;
  readonly #locale: string;
  readonly #auditEvents: () => readonly AuditEvent[];
  readonly #seen = new Map<string, number>();
  #sequence = 0;

  constructor(options: { readonly members?: readonly MemberRecord[]; readonly organizationName?: string; readonly locale?: string; readonly auditEvents?: () => readonly AuditEvent[] } = {}) {
    this.#auditEvents = options.auditEvents ?? (() => []);
    this.members = [...(options.members ?? [])];
    this.#organizationName = options.organizationName ?? 'Test organization';
    this.#locale = options.locale ?? 'de-AT';
  }

  #eventsOf(userId: string): AuditEvent[] {
    return this.#auditEvents().filter(
      (event) => (event.actorId === userId || event.onBehalfOfUserId === userId) && !ACTIVITY_EXCLUDED_COMMANDS.includes(event.command),
    );
  }

  async activity(userId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly MemberActivityEntry[]> {
    return this.#eventsOf(userId)
      .filter((event) => options.beforeSeq === undefined || event.seq < options.beforeSeq)
      .sort((a, b) => b.seq - a.seq)
      .slice(0, options.limit)
      .map((event) => ({
        seq: event.seq,
        occurredAt: event.occurredAt,
        command: event.command,
        channel: event.channel,
        viaAgent: event.actorType === 'agent',
        clientName: null,
        subject: activitySubject(event.command, event.output),
      }));
  }

  async activitySummary(viewerUserId: string): Promise<readonly MemberActivitySummary[]> {
    return this.members.map((member) => {
      const events = this.#eventsOf(member.userId);
      const mark = this.#seen.get(`${viewerUserId}/${member.id}`) ?? 0;
      return {
        membershipId: member.id,
        lastActiveAt: events.at(-1)?.occurredAt ?? null,
        unseen: Math.min(events.filter((event) => event.seq > mark).length, UNSEEN_COUNT_CAP + 1),
      };
    });
  }

  async seenSeq(viewerUserId: string, membershipId: string): Promise<number> {
    return this.#seen.get(`${viewerUserId}/${membershipId}`) ?? 0;
  }

  async markSeen(viewerUserId: string, membershipId: string, seq: number, _now: Date): Promise<number> {
    const key = `${viewerUserId}/${membershipId}`;
    const next = Math.max(this.#seen.get(key) ?? 0, seq);
    this.#seen.set(key, next);
    return next;
  }

  async list(): Promise<readonly MemberRecord[]> {
    return [...this.members].sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(id: string): Promise<MemberRecord | undefined> {
    return this.members.find((member) => member.id === id);
  }

  async isActiveMember(email: string, now: Date): Promise<boolean> {
    return this.members.some(
      (member) => member.email === email.toLowerCase() && member.endedAt === null && (member.expiresAt === null || new Date(member.expiresAt) > now),
    );
  }

  async update(id: string, patch: { readonly role?: MemberRole; readonly agentsAllowed?: boolean; readonly expiresAt?: string | null }): Promise<MemberRecord | undefined> {
    const index = this.members.findIndex((member) => member.id === id);
    const current = this.members[index];
    if (current === undefined) return undefined;
    const next: MemberRecord = {
      ...current,
      ...(patch.role !== undefined && { role: patch.role }),
      ...(patch.agentsAllowed !== undefined && { agentsAllowed: patch.agentsAllowed }),
      ...(patch.expiresAt !== undefined && { expiresAt: patch.expiresAt }),
    };
    this.members[index] = next;
    return next;
  }

  async end(id: string, now: Date): Promise<MemberRecord | undefined> {
    const index = this.members.findIndex((member) => member.id === id);
    const current = this.members[index];
    if (current === undefined) return undefined;
    const next: MemberRecord = current.endedAt === null ? { ...current, endedAt: now.toISOString() } : current;
    this.members[index] = next;
    return next;
  }

  async openInvitations(now: Date): Promise<readonly InvitationRecord[]> {
    return this.invitations
      .filter((invitation) => invitation.acceptedAt === null && invitation.revokedAt === null && new Date(invitation.expiresAt) > now)
      .map(({ tokenHash: _hash, createdBy: _by, revokedAt: _revoked, acceptedAt: _accepted, ...record }) => record);
  }

  async createInvitation(invitation: NewInvitation): Promise<InvitationRecord> {
    for (const open of this.invitations) {
      if (open.email === invitation.email && open.acceptedAt === null && open.revokedAt === null) open.revokedAt = invitation.now.toISOString();
    }
    this.#sequence += 1;
    const record: InvitationRecord = {
      id: `00000000-0000-7000-8000-${String(this.#sequence).padStart(12, '0')}`,
      email: invitation.email,
      displayName: invitation.displayName,
      role: invitation.role,
      agentsAllowed: invitation.agentsAllowed,
      expiresAt: invitation.expiresAt.toISOString(),
      membershipExpiresAt: invitation.membershipExpiresAt,
      createdAt: invitation.now.toISOString(),
    };
    this.invitations.push({ ...record, tokenHash: invitation.tokenHash, createdBy: invitation.createdBy, revokedAt: null, acceptedAt: null });
    return record;
  }

  async revokeInvitation(id: string, now: Date): Promise<boolean> {
    const invitation = this.invitations.find((candidate) => candidate.id === id);
    if (invitation === undefined || invitation.acceptedAt !== null || invitation.revokedAt !== null || new Date(invitation.expiresAt) <= now) return false;
    invitation.revokedAt = now.toISOString();
    return true;
  }

  async invitationContext(inviterUserId: string): Promise<{ readonly organizationName: string; readonly locale: string; readonly inviterName: string }> {
    return { organizationName: this.#organizationName, locale: this.#locale, inviterName: this.members.find((member) => member.userId === inviterUserId)?.name ?? '' };
  }
}
