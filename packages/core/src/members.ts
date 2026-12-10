/**
 * Members and invitations of an organization (ADR-0048): the port the member commands work through. The commands themselves live in the
 * composition root (they need the public address and the mail transport); the sign-in side (accepting an invitation by token) is not a command
 * and not part of this port.
 */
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

/** Transaction-scoped, for the organization of the unit of work. */
export interface MemberStore {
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
  #sequence = 0;

  constructor(options: { readonly members?: readonly MemberRecord[]; readonly organizationName?: string; readonly locale?: string } = {}) {
    this.members = [...(options.members ?? [])];
    this.#organizationName = options.organizationName ?? 'Test organization';
    this.#locale = options.locale ?? 'de-AT';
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
