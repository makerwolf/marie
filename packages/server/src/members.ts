/**
 * Members and invitations (ADR-0048, slice 1): who belongs to the organization, the invitation link, and what the owner may change about a
 * membership. People only (`members:read`, `members:write` are human-only and owner-only scopes). The sign-in side, accepting an invitation by its
 * token, is not a command: it lives in the web API (`/api/invitations/<token>`).
 *
 * The audit log carries ids, roles and switches, never an e-mail address, a name or the token (the link is in no output the log keeps).
 */
import { randomUUID } from 'node:crypto';
import { DomainError, INVITABLE_ROLES, MEMBER_STORE, UNSEEN_COUNT_CAP, defineCommand, revokeGrantsOfUser, rejectPendingOfUser, type CommandRegistry, type HandlerContext, type MemberRecord } from '@marie/core';
import { MAIL_SETTINGS_STORE, type MailSender } from '@marie/invoicing';
import { z } from 'zod';
import { hashToken, newToken } from './web/tokens.js';

/** An invitation works this long. */
export const INVITATION_DAYS = 7;

export interface MemberCommandOptions {
  /** The address the app is reached at (the link of an invitation starts with it); read per call, the port is known late. */
  readonly baseUrl?: () => string;
  /** The mail transport; without it an invitation is never mailed (the owner copies the link). */
  readonly mail?: { readonly sender: MailSender };
}

const id = z.uuid();
const instant = z.iso.datetime({ offset: true });
const email = z.string().trim().toLowerCase().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u, 'Not an e-mail address.');
const invitableRole = z.enum(INVITABLE_ROLES);

const memberOutput = z.object({
  id,
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(['owner', 'member', 'advisor_reads', 'advisor_books']),
  agentsAllowed: z.boolean(),
  expiresAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  createdAt: z.string(),
});

/** A member as the list shows them: with when the person was last active and how many audited commands the caller has not looked at yet. */
const listedMemberOutput = memberOutput.extend({
  lastActiveAt: z.string().nullable(),
  unseenCount: z.int().min(0).max(UNSEEN_COUNT_CAP),
  unseenCapped: z.boolean(),
});

const activityEntryOutput = z.object({
  seq: z.int(),
  occurredAt: z.string(),
  command: z.string(),
  channel: z.string(),
  viaAgent: z.boolean(),
  clientName: z.string().nullable(),
  subject: z.object({ kind: z.enum(['journal_entry', 'receipt', 'invoice', 'contact']), id: z.string() }).nullable(),
  unseen: z.boolean(),
});

const invitationOutput = z.object({
  id,
  email: z.string(),
  name: z.string(),
  role: invitableRole,
  agentsAllowed: z.boolean(),
  expiresAt: z.string(),
  membershipExpiresAt: z.string().nullable(),
  createdAt: z.string(),
});

/** What the audit log keeps of a member: ids, role and switches. */
const auditMember = (member: MemberRecord): unknown => ({
  id: member.id,
  userId: member.userId,
  role: member.role,
  agentsAllowed: member.agentsAllowed,
  expiresAt: member.expiresAt,
  endedAt: member.endedAt,
});

const dateText = (date: Date, german: boolean): string => {
  const [year, month, day] = date.toISOString().slice(0, 10).split('-') as [string, string, string];
  return german ? `${day}.${month}.${year}` : `${year}-${month}-${day}`;
};

/** The mail of an invitation: names the organization and the inviting person, the link and its end date, nothing else. */
export function invitationMail(input: { organizationName: string; inviterName: string; link: string; expiresAt: Date; locale: string }): { subject: string; text: string } {
  const german = input.locale.toLowerCase().startsWith('de');
  const until = dateText(input.expiresAt, german);
  return german
    ? {
        subject: `Einladung zu ${input.organizationName} in MARIE`,
        text: `${input.inviterName} lädt Sie ein, ${input.organizationName} in MARIE beizutreten.\n\nMit diesem Link nehmen Sie die Einladung an:\n${input.link}\n\nDer Link gilt bis ${until} und lässt sich nur einmal verwenden.\n`,
      }
    : {
        subject: `Invitation to ${input.organizationName} in MARIE`,
        text: `${input.inviterName} invites you to join ${input.organizationName} in MARIE.\n\nUse this link to accept the invitation:\n${input.link}\n\nThe link is valid until ${until} and works once.\n`,
      };
}

export function registerMemberCommands(registry: CommandRegistry, options: MemberCommandOptions = {}): void {
  registry.register(
    defineCommand({
      name: 'member.list',
      description:
        'The members of the organization (also those whose membership ended or has an end date) and the open invitations. A member has a role (owner, member, advisor_reads, advisor_books), ' +
        'whether the person may connect agents, and when the membership ends by itself. Each member also has lastActiveAt (the newest audited command of the person or their agents) and ' +
        'unseenCount (audited commands since your last look, see member.list_activity; at most 99, unseenCapped says there are more). People only, owner only.',
      input: z.object({}),
      output: z.object({ members: z.array(listedMemberOutput), invitations: z.array(invitationOutput) }),
      scope: 'members:read',
      actors: ['user'],
      risk: 'read',
      handler: async (_input, context) => {
        const store = context.tx.get(MEMBER_STORE);
        const invitations = await store.openInvitations(context.now);
        const summaries = new Map((await store.activitySummary(context.actor.id)).map((summary) => [summary.membershipId, summary]));
        return {
          members: (await store.list()).map((member) => {
            const summary = summaries.get(member.id);
            // What the caller did themselves is never new to them.
            const unseen = member.userId === context.actor.id ? 0 : (summary?.unseen ?? 0);
            return { ...member, lastActiveAt: summary?.lastActiveAt ?? null, unseenCount: Math.min(unseen, UNSEEN_COUNT_CAP), unseenCapped: unseen > UNSEEN_COUNT_CAP };
          }),
          invitations: invitations.map(({ displayName, ...rest }) => ({ ...rest, name: displayName })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'member.list_activity',
      description:
        'What a member did: the audited commands of the person and of the agents they connected, newest first (a read is not audited and is not listed). Each entry names the command, ' +
        'the channel, whether an agent did it (viaAgent, with its clientName), the record it worked on when there is one (subject), and whether it is new since your last mark (unseen). ' +
        'Page with beforeSeq (nextBeforeSeq is null at the end). seenSeq is your mark for this member (member.mark_activity_seen raises it). People only, owner only.',
      input: z.object({ memberId: id, limit: z.int().min(1).max(200).default(50), beforeSeq: z.int().min(1).optional() }),
      output: z.object({ entries: z.array(activityEntryOutput), nextBeforeSeq: z.int().nullable(), seenSeq: z.int().min(0) }),
      scope: 'members:read',
      actors: ['user'],
      risk: 'read',
      handler: async (input, context) => {
        const store = context.tx.get(MEMBER_STORE);
        const member = await store.get(input.memberId);
        if (member === undefined) throw new DomainError('member_not_found', 'There is no member with this id.');
        const seenSeq = await store.seenSeq(context.actor.id, member.id);
        const entries = await store.activity(member.userId, { limit: input.limit, beforeSeq: input.beforeSeq });
        return {
          entries: entries.map((entry) => ({ ...entry, unseen: entry.seq > seenSeq })),
          nextBeforeSeq: entries.length === input.limit ? (entries.at(-1)?.seq ?? null) : null,
          seenSeq,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'member.mark_activity_seen',
      description:
        'Mark what a member did as seen up to a sequence number (seq of the newest entry of member.list_activity you looked at). Your own mark; it never goes down. ' +
        'Only steers the counts of member.list. People only, owner only.',
      input: z.object({ memberId: id, seq: z.int().min(1) }),
      output: z.object({ memberId: id, seenSeq: z.int().min(0) }),
      scope: 'members:write',
      actors: ['user'],
      risk: 'draft',
      // Only a mark: it is undone by nothing and needs no undoing; the command names itself like `setup.set_list_dismissed`.
      inverse: 'member.mark_activity_seen',
      handler: async (input, context) => {
        const store = context.tx.get(MEMBER_STORE);
        if ((await store.get(input.memberId)) === undefined) throw new DomainError('member_not_found', 'There is no member with this id.');
        return { memberId: input.memberId, seenSeq: await store.markSeen(context.actor.id, input.memberId, input.seq, context.now) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'member.invite',
      description:
        'Invite a person as a member: a link that works once and for 7 days. role is member, advisor_reads (a tax advisor who reads) or advisor_books (a tax advisor who books); never owner. ' +
        'agentsAllowed says whether the person may connect an agent (default: yes for member, no for an advisor). membershipExpiresAt ends the membership by itself. With send the link is also mailed ' +
        'when mail is set up (mailed says whether it went out); the link is returned once and cannot be read again. A new invitation to the same address revokes the open one. People only, owner only.',
      input: z.object({
        email,
        displayName: z.string().trim().min(1).max(200),
        role: invitableRole,
        agentsAllowed: z.boolean().optional(),
        membershipExpiresAt: instant.optional(),
        send: z.boolean().default(false),
      }),
      output: z.object({ invitationId: id, link: z.string(), expiresAt: z.string(), mailed: z.boolean(), mailError: z.string().nullable() }),
      scope: 'members:write',
      actors: ['user'],
      risk: 'draft',
      inverse: 'member.revoke_invitation',
      auditInput: (input) => ({ role: input.role, agentsAllowed: input.agentsAllowed ?? null, membershipExpiresAt: input.membershipExpiresAt ?? null, send: input.send }),
      // The link holds the token: it never reaches the log.
      auditOutput: (output) => ({ invitationId: output.invitationId, expiresAt: output.expiresAt, mailed: output.mailed }),
      handler: async (input, context) => {
        const store = context.tx.get(MEMBER_STORE);
        if (await store.isActiveMember(input.email, context.now)) throw new DomainError('already_member', 'This address belongs to a member of the organization already.');
        if (input.membershipExpiresAt !== undefined && new Date(input.membershipExpiresAt) <= context.now) {
          throw new DomainError('expiry_in_past', 'The end of the membership must lie in the future.');
        }
        const token = newToken();
        const expiresAt = new Date(context.now.getTime() + INVITATION_DAYS * 86_400_000);
        const invitation = await store.createInvitation({
          email: input.email,
          displayName: input.displayName,
          role: input.role,
          agentsAllowed: input.agentsAllowed ?? input.role === 'member',
          membershipExpiresAt: input.membershipExpiresAt ?? null,
          tokenHash: hashToken(token).toString('hex'),
          createdBy: context.actor.id,
          now: context.now,
          expiresAt,
        });
        const link = `${options.baseUrl?.() ?? ''}/invitation/${token}`;
        let mailed = false;
        let mailError: string | null = null;
        if (input.send) {
          const settings = await context.tx.get(MAIL_SETTINGS_STORE).current();
          if (options.mail === undefined || settings === undefined) {
            mailError = 'Mail is not set up.';
          } else {
            const about = await store.invitationContext(context.actor.id);
            const text = invitationMail({ ...about, link, expiresAt, locale: about.locale });
            try {
              await options.mail.sender.send({
                organizationId: context.organizationId,
                connection: settings,
                messageId: `<${randomUUID()}@${settings.fromAddress.split('@')[1] ?? 'marie.invalid'}>`,
                from: { name: settings.fromName, address: settings.fromAddress },
                replyTo: settings.replyTo,
                to: [input.email],
                cc: [],
                bcc: [],
                subject: text.subject,
                text: text.text,
                attachments: [],
              });
              mailed = true;
            } catch (error) {
              mailError = error instanceof Error ? error.message : String(error);
            }
          }
        }
        return { invitationId: invitation.id, link, expiresAt: invitation.expiresAt, mailed, mailError };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'member.revoke_invitation',
      description: 'Revoke an open invitation: its link stops working at once. People only, owner only.',
      input: z.object({ id }),
      output: z.object({ id, revoked: z.literal(true) }),
      scope: 'members:write',
      actors: ['user'],
      risk: 'draft',
      inverse: 'member.invite',
      handler: async (input, context) => {
        if (!(await context.tx.get(MEMBER_STORE).revokeInvitation(input.id, context.now))) {
          throw new DomainError('invitation_not_found', 'There is no open invitation with this id.');
        }
        return { id: input.id, revoked: true as const };
      },
    }),
  );

  /** The membership a change may touch: found, not the caller's own, not an owner, not ended. */
  const changeable = async (memberId: string, context: HandlerContext): Promise<MemberRecord> => {
    const member = await context.tx.get(MEMBER_STORE).get(memberId);
    if (member === undefined) throw new DomainError('member_not_found', 'There is no member with this id.');
    if (member.userId === context.actor.id) throw new DomainError('cannot_change_self', 'You cannot change your own membership.');
    if (member.role === 'owner') throw new DomainError('cannot_change_owner', 'The membership of an owner cannot be changed.');
    if (member.endedAt !== null) throw new DomainError('member_ended', 'This membership has ended. Invite the person again.');
    return member;
  };

  registry.register(
    defineCommand({
      name: 'member.update',
      description:
        'Change a membership: its role (member, advisor_reads, advisor_books), whether the person may connect agents, and when it ends by itself (null removes the end date). ' +
        'Never your own membership, never an owner, never to owner. Switching agents off disconnects the person\'s agents. People only, owner only.',
      input: z.object({
        id,
        role: invitableRole.optional(),
        agentsAllowed: z.boolean().optional(),
        expiresAt: instant.nullable().optional(),
      }),
      output: memberOutput,
      scope: 'members:write',
      actors: ['user'],
      risk: 'draft',
      inverse: 'member.update',
      auditOutput: auditMember,
      handler: async (input, context) => {
        const member = await changeable(input.id, context);
        if (input.expiresAt !== undefined && input.expiresAt !== null && new Date(input.expiresAt) <= context.now) {
          throw new DomainError('expiry_in_past', 'The end of the membership must lie in the future. To end it now, end the membership.');
        }
        const updated = await context.tx.get(MEMBER_STORE).update(input.id, {
          ...(input.role !== undefined && { role: input.role }),
          ...(input.agentsAllowed !== undefined && { agentsAllowed: input.agentsAllowed }),
          ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
        });
        if (updated === undefined) throw new DomainError('member_not_found', 'There is no member with this id.');
        if (input.agentsAllowed === false && member.agentsAllowed) await revokeGrantsOfUser(context, member.userId);
        // A changed role changes what the agents may do (their sign-in narrows new requests); what they queued under the old
        // role is declined, so approving it later cannot run it. The grants stay: an advisor may keep agents with fewer scopes.
        else if (input.role !== undefined && input.role !== member.role) await rejectPendingOfUser(context, member.userId);
        return updated;
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'member.end',
      description:
        'End a membership at once: the person is signed out of this organization, their agents are disconnected, what they booked stays. The person can be invited again. ' +
        'Never your own membership, never an owner. People only, owner only.',
      input: z.object({ id }),
      output: memberOutput,
      scope: 'members:write',
      actors: ['user'],
      risk: 'irreversible',
      auditOutput: auditMember,
      handler: async (input, context) => {
        const member = await changeable(input.id, context);
        const ended = await context.tx.get(MEMBER_STORE).end(input.id, context.now);
        if (ended === undefined) throw new DomainError('member_not_found', 'There is no member with this id.');
        await revokeGrantsOfUser(context, member.userId);
        return ended;
      },
    }),
  );
}
