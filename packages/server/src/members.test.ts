/**
 * Members and invitations over in-memory stores (ADR-0048, slice 1): the refusals, the defaults, the mail and what the audit log keeps. The
 * PostgreSQL side (sessions, expiry, single use) is in packages/db/src/members.db.test.ts and packages/server/src/web/api.db.test.ts.
 */
import type { Actor, MemberRecord } from '@marie/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_MEMBER, ORG, agent, refused, run, setup, user, type Env } from './invoicing-setup.js';
import { invitationMail } from './members.js';

const MAIL = { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@example.test', password: 'geheim', fromName: 'Alpha', fromAddress: 'office@example.test', bccSelf: false };

const person = (overrides: Partial<MemberRecord>): MemberRecord => ({
  id: '00000000-0000-7000-8000-0000000000b1',
  userId: 'u2',
  name: 'Berta Beraterin',
  email: 'berta@example.test',
  role: 'advisor_books',
  agentsAllowed: false,
  expiresAt: null,
  endedAt: null,
  createdAt: '2026-02-01T00:00:00.000Z',
  ...overrides,
});

describe('members and invitations (in memory)', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
  });

  it('lists the members and the open invitations', async () => {
    const invited = await run(env, 'member.invite', { email: 'Neu@Example.test', displayName: 'Nina Neu', role: 'advisor_reads' });
    expect(invited['link']).toBe(`https://marie.test/invitation/${(invited['link'] as string).split('/').pop()}`);
    expect(invited).toMatchObject({ mailed: false, mailError: null });
    const listed = await run(env, 'member.list', {});
    expect(listed['members']).toEqual([{ ...OWNER_MEMBER, lastActiveAt: '2026-05-20T10:00:00.000Z', unseenCount: 0, unseenCapped: false }]);
    expect(listed['invitations']).toEqual([
      expect.objectContaining({ id: invited['invitationId'], email: 'neu@example.test', name: 'Nina Neu', role: 'advisor_reads', agentsAllowed: false, membershipExpiresAt: null }),
    ]);
    // seven days from the command's clock
    expect(new Date(invited['expiresAt'] as string).getTime() - new Date('2026-05-20T10:00:00Z').getTime()).toBe(7 * 86_400_000);
  });

  it('makes agents the default for a member and not for an advisor, and lets the owner say otherwise', async () => {
    const byEmail = async (email: string, role: string, agentsAllowed?: boolean) => {
      await run(env, 'member.invite', { email, displayName: 'P', role, ...(agentsAllowed !== undefined && { agentsAllowed }) });
      return ((await run(env, 'member.list', {}))['invitations'] as Array<{ email: string; agentsAllowed: boolean }>).find((i) => i.email === email)?.agentsAllowed;
    };
    expect(await byEmail('a@example.test', 'member')).toBe(true);
    expect(await byEmail('b@example.test', 'advisor_reads')).toBe(false);
    expect(await byEmail('c@example.test', 'advisor_books')).toBe(false);
    expect(await byEmail('d@example.test', 'advisor_books', true)).toBe(true);
    expect(await byEmail('e@example.test', 'member', false)).toBe(false);
  });

  it('refuses owner as a role, an address that belongs to a member already, and an end date in the past', async () => {
    expect(await refused(env, 'member.invite', { email: 'x@example.test', displayName: 'X', role: 'owner' })).toMatchObject({ reason: 'invalid_input' });
    expect(await refused(env, 'member.invite', { email: 'OWNER@example.test', displayName: 'X', role: 'member' })).toMatchObject({ code: 'already_member' });
    expect(await refused(env, 'member.invite', { email: 'x@example.test', displayName: 'X', role: 'member', membershipExpiresAt: '2026-05-20T09:00:00Z' })).toMatchObject({ code: 'expiry_in_past' });
    expect(await refused(env, 'member.invite', { email: 'not-an-address', displayName: 'X', role: 'member' })).toMatchObject({ reason: 'invalid_input' });
    // an ended member can be invited again
    env.members.members.push(person({ endedAt: '2026-04-01T00:00:00.000Z' }));
    await run(env, 'member.invite', { email: 'berta@example.test', displayName: 'Berta', role: 'advisor_books' });
    // one that is only past its end date too
    env.members.members.push(person({ id: '00000000-0000-7000-8000-0000000000b2', userId: 'u3', email: 'gone@example.test', expiresAt: '2026-05-01T00:00:00.000Z' }));
    await run(env, 'member.invite', { email: 'gone@example.test', displayName: 'Gone', role: 'advisor_books' });
  });

  it('replaces the open invitation of an address by a new one, and revokes one by id', async () => {
    const first = await run(env, 'member.invite', { email: 'twice@example.test', displayName: 'T', role: 'member' });
    const second = await run(env, 'member.invite', { email: 'twice@example.test', displayName: 'T', role: 'advisor_reads' });
    expect(first['link']).not.toBe(second['link']);
    const open = (await run(env, 'member.list', {}))['invitations'] as Array<{ id: string; role: string }>;
    expect(open).toEqual([expect.objectContaining({ id: second['invitationId'], role: 'advisor_reads' })]);
    expect(await refused(env, 'member.revoke_invitation', { id: first['invitationId'] })).toMatchObject({ code: 'invitation_not_found' });
    await run(env, 'member.revoke_invitation', { id: second['invitationId'] });
    expect((await run(env, 'member.list', {}))['invitations']).toEqual([]);
  });

  describe('changing a membership', () => {
    const berta = person({});
    beforeEach(() => {
      env.members.members.push(berta);
    });

    it('changes role, agents and end date, and says what changed', async () => {
      const updated = await run(env, 'member.update', { id: berta.id, role: 'advisor_reads', agentsAllowed: true, expiresAt: '2026-12-31T00:00:00Z' });
      expect(updated).toMatchObject({ id: berta.id, role: 'advisor_reads', agentsAllowed: true, expiresAt: '2026-12-31T00:00:00Z' });
      expect(await run(env, 'member.update', { id: berta.id, expiresAt: null })).toMatchObject({ expiresAt: null, role: 'advisor_reads' });
    });

    it('never touches the own membership or an owner, never makes an owner, and does not revive an ended membership', async () => {
      expect(await refused(env, 'member.update', { id: OWNER_MEMBER.id, agentsAllowed: false })).toMatchObject({ code: 'cannot_change_self' });
      expect(await refused(env, 'member.end', { id: OWNER_MEMBER.id })).toMatchObject({ code: 'cannot_change_self' });
      // another owner (a second person with the role owner)
      env.members.members.push(person({ id: '00000000-0000-7000-8000-0000000000b3', userId: 'u9', email: 'co@example.test', role: 'owner', agentsAllowed: true }));
      expect(await refused(env, 'member.update', { id: '00000000-0000-7000-8000-0000000000b3', role: 'member' })).toMatchObject({ code: 'cannot_change_owner' });
      expect(await refused(env, 'member.end', { id: '00000000-0000-7000-8000-0000000000b3' })).toMatchObject({ code: 'cannot_change_owner' });
      expect(await refused(env, 'member.update', { id: berta.id, role: 'owner' })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'member.update', { id: berta.id, expiresAt: '2026-05-20T09:00:00Z' })).toMatchObject({ code: 'expiry_in_past' });
      expect(await refused(env, 'member.update', { id: '00000000-0000-7000-8000-0000000000ff', role: 'member' })).toMatchObject({ code: 'member_not_found' });
      await run(env, 'member.end', { id: berta.id });
      expect(await refused(env, 'member.end', { id: berta.id })).toMatchObject({ code: 'member_ended' });
      expect(await refused(env, 'member.update', { id: berta.id, role: 'member' })).toMatchObject({ code: 'member_ended' });
    });

    it('ends a membership and keeps the row, so the name still shows', async () => {
      const ended = await run(env, 'member.end', { id: berta.id });
      expect(ended).toMatchObject({ id: berta.id, name: 'Berta Beraterin', endedAt: '2026-05-20T10:00:00.000Z' });
      expect(((await run(env, 'member.list', {}))['members'] as MemberRecord[]).find((m) => m.id === berta.id)?.endedAt).not.toBeNull();
    });
  });

  it('is for the owner and for people only: a member, an advisor and an agent are all refused', async () => {
    const scopesWithout = (...left: string[]): Set<string> => new Set([...(user.scopes as Set<string>)].filter((scope) => !left.includes(scope)));
    const someone = (scopes: Set<string>): Actor => ({ type: 'user', id: 'u5', scopes });
    for (const actor of [someone(scopesWithout('members:read', 'members:write')), someone(new Set(['ledger:read', 'receipts:write']))]) {
      for (const [name, input] of [['member.list', {}], ['member.invite', { email: 'a@example.test', displayName: 'A', role: 'member' }], ['member.end', { id: OWNER_MEMBER.id }]] as const) {
        expect(await refused(env, name, input, actor), name).toMatchObject({ reason: 'forbidden' });
      }
    }
    // an agent never has them, even with a grant that lists the scope (it is human-only)
    const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['members:read', 'members:write']) };
    expect(await refused(env, 'member.list', {}, agent)).toMatchObject({ reason: expect.stringMatching(/forbidden|not_allowed/u) });
  });

  describe('the mail', () => {
    it('mails the link in German to a German organization: it names the organization, the inviter, the link and its end, nothing else', async () => {
      await run(env, 'mail_settings.set', MAIL);
      const invited = await run(env, 'member.invite', { email: 'mail@example.test', displayName: 'Mia Mail', role: 'advisor_books', send: true });
      expect(invited).toMatchObject({ mailed: true, mailError: null });
      expect(env.mailbox).toHaveLength(1);
      const mail = env.mailbox[0];
      expect(mail?.to).toEqual(['mail@example.test']);
      expect(mail?.cc).toEqual([]);
      expect(mail?.bcc).toEqual([]);
      expect(mail?.attachments).toEqual([]);
      expect(mail?.subject).toBe('Einladung zu Test organization in MARIE');
      expect(mail?.text).toBe(
        `Olga Owner lädt Sie ein, Test organization in MARIE beizutreten.\n\nMit diesem Link nehmen Sie die Einladung an:\n${invited['link']}\n\nDer Link gilt bis 27.05.2026 und lässt sich nur einmal verwenden.\n`,
      );
      // the mail names neither the role nor the address of the person
      expect(mail?.text).not.toContain('advisor');
      expect(mail?.text).not.toContain('Mia');
    });

    it('says why nothing was mailed, and keeps the invitation, when mail is not set up or the server refuses', async () => {
      const without = await run(env, 'member.invite', { email: 'one@example.test', displayName: 'One', role: 'member', send: true });
      expect(without).toMatchObject({ mailed: false, mailError: 'Mail is not set up.', link: expect.stringContaining('/invitation/') });
      await run(env, 'mail_settings.set', MAIL);
      const failing = setup({ failMail: '550 mailbox unavailable' });
      await run(failing, 'mail_settings.set', MAIL);
      const refusedMail = await run(failing, 'member.invite', { email: 'two@example.test', displayName: 'Two', role: 'member', send: true });
      expect(refusedMail).toMatchObject({ mailed: false, mailError: '550 mailbox unavailable' });
      expect(((await run(failing, 'member.list', {}))['invitations'] as unknown[]).length).toBe(1);
    });

    it('words the mail in English for an organization that is not Austrian or German', () => {
      const mail = invitationMail({ organizationName: 'Acme Ltd', inviterName: 'Ann', link: 'https://marie.test/invitation/abc', expiresAt: new Date('2026-06-01T10:00:00Z'), locale: 'en-GB' });
      expect(mail.subject).toBe('Invitation to Acme Ltd in MARIE');
      expect(mail.text).toBe('Ann invites you to join Acme Ltd in MARIE.\n\nUse this link to accept the invitation:\nhttps://marie.test/invitation/abc\n\nThe link is valid until 2026-06-01 and works once.\n');
    });
  });

  describe('what a member did', () => {
    const berta = person({});
    const bertaUser: Actor = { type: 'user', id: 'u2', scopes: user.scopes };
    const bertaAgent: Actor = { type: 'agent', id: 'a2', onBehalfOfUserId: 'u2', grantId: 'g2', scopes: agent.scopes };
    const contact = (name: string) => ({ name, addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT' });
    beforeEach(() => {
      env.members.members.push(berta);
    });

    it('lists the commands of the person and of their agents, and none of the owner or of reads', async () => {
      await run(env, 'contact.create', contact('Eins'), bertaUser, '2026-05-21T08:00:00Z');
      await run(env, 'contact.create', contact('Zwei'), bertaAgent, '2026-05-21T09:00:00Z');
      await run(env, 'contact.create', contact('Owner'), user, '2026-05-21T10:00:00Z');
      await run(env, 'contact.list', {}, bertaUser);
      const listed = await run(env, 'member.list_activity', { memberId: berta.id });
      expect(listed['entries']).toEqual([
        expect.objectContaining({ command: 'contact.create', viaAgent: true, unseen: true, subject: { kind: 'contact', id: expect.any(String) } }),
        expect.objectContaining({ command: 'contact.create', viaAgent: false, unseen: true, occurredAt: '2026-05-21T08:00:00.000Z' }),
      ]);
      expect(listed['nextBeforeSeq']).toBeNull();
      expect(listed['seenSeq']).toBe(0);
      const page = await run(env, 'member.list_activity', { memberId: berta.id, limit: 1 });
      expect(page['entries']).toHaveLength(1);
      const next = await run(env, 'member.list_activity', { memberId: berta.id, limit: 1, beforeSeq: page['nextBeforeSeq'] });
      expect(next['entries']).toEqual([expect.objectContaining({ viaAgent: false })]);
      expect(await refused(env, 'member.list_activity', { memberId: '00000000-0000-7000-8000-0000000000ff' })).toMatchObject({ code: 'member_not_found' });
    });

    it('counts what is above the mark, never lowers the mark, and leaves its own command out of the list', async () => {
      for (const name of ['Eins', 'Zwei', 'Drei']) await run(env, 'contact.create', contact(name), bertaUser, '2026-05-21T08:00:00Z');
      const listMembers = async () => ((await run(env, 'member.list', {}))['members'] as Array<{ id: string; unseenCount: number; lastActiveAt: string | null }>).find((m) => m.id === berta.id);
      expect(await listMembers()).toMatchObject({ unseenCount: 3, lastActiveAt: '2026-05-21T08:00:00.000Z' });
      const entries = (await run(env, 'member.list_activity', { memberId: berta.id }))['entries'] as Array<{ seq: number }>;
      const [newest, middle] = [entries[0]!.seq, entries[1]!.seq];
      expect(await run(env, 'member.mark_activity_seen', { memberId: berta.id, seq: middle })).toEqual({ memberId: berta.id, seenSeq: middle });
      expect(await listMembers()).toMatchObject({ unseenCount: 1 });
      expect(await run(env, 'member.mark_activity_seen', { memberId: berta.id, seq: 1 })).toMatchObject({ seenSeq: middle });
      expect((await run(env, 'member.list_activity', { memberId: berta.id }))['entries']).toEqual([
        expect.objectContaining({ seq: newest, unseen: true }),
        expect.objectContaining({ seq: middle, unseen: false }),
        expect.objectContaining({ unseen: false }),
      ]);
      expect(await refused(env, 'member.mark_activity_seen', { memberId: '00000000-0000-7000-8000-0000000000ff', seq: 1 })).toMatchObject({ code: 'member_not_found' });
    });

    it('caps the count at 99', async () => {
      for (let i = 0; i < 101; i += 1) await run(env, 'contact.create', contact(`K${i}`), bertaUser);
      expect(((await run(env, 'member.list', {}))['members'] as Array<{ id: string }>).find((m) => m.id === berta.id)).toMatchObject({ unseenCount: 99, unseenCapped: true });
    });

    it('is for people with the member scopes only', async () => {
      expect(await refused(env, 'member.list_activity', { memberId: berta.id }, agent)).toMatchObject({ reason: 'forbidden' });
      expect(await refused(env, 'member.mark_activity_seen', { memberId: berta.id, seq: 1 }, agent)).toMatchObject({ reason: 'forbidden' });
    });
  });

  describe('the audit log', () => {
    it('keeps ids, roles and switches, and no address, name or token', async () => {
      const berta = person({ name: 'Berta Beraterin', email: 'berta@example.test' });
      env.members.members.push(berta);
      const invited = await run(env, 'member.invite', { email: 'secret.person@example.test', displayName: 'Secret Person', role: 'advisor_books', membershipExpiresAt: '2026-12-31T00:00:00Z' });
      await run(env, 'member.update', { id: berta.id, agentsAllowed: true });
      await run(env, 'member.end', { id: berta.id });
      await run(env, 'member.revoke_invitation', { id: invited['invitationId'] });
      const log = JSON.stringify(env.audit.events(ORG).filter((event) => event.command.startsWith('member.')));
      expect(log).toContain('advisor_books');
      expect(log).toContain(berta.id);
      for (const secret of ['secret.person', 'Secret Person', 'berta@example.test', 'Berta', (invited['link'] as string).split('/').pop() as string, 'https://']) expect(log, secret).not.toContain(secret);
    });
  });
});
