import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvitationConflictError, InvitationSignInRequiredError, PgAuthStore } from './auth-store.js';
import { createDatabase } from './connection.js';
import { createOrganization } from './bootstrap.js';
import { PgAuditLog } from './audit-log.js';
import { PgMemberRepository } from './member-repository.js';
import { bindTransaction } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

const T0 = new Date('2026-03-01T10:00:00Z');
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);
const DAY = 86_400;
/** The layout of a sealed value (0x01, key id, nonce, ciphertext, tag), which the database checks. */
const sealedLike = (tag: string): Buffer => Buffer.concat([Buffer.from([1]), Buffer.alloc(40, tag)]);
const sha = (token: string): Buffer => createHash('sha256').update(token).digest();

describe.skipIf(!databaseTestsEnabled)('members and invitations (migration 0075)', () => {
  let t: TestDatabase;
  let store: PgAuthStore;
  let org: { organizationId: string; ownerUserId: string };
  let counter = 0;

  beforeAll(async () => {
    t = await createTestDatabase();
    store = new PgAuthStore(t.db);
    org = await createOrganization(t.db, { name: 'Owner GmbH', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner@example.test', ownerName: 'Olga Owner' });
  });
  afterAll(async () => {
    await t.drop();
  });

  /** Runs `work` as the application role in an organization, like the unit of work does. */
  const inOrg = <T>(organizationId: string, work: (repository: PgMemberRepository) => Promise<T>): Promise<T> =>
    t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, organizationId, { type: 'user', id: org.ownerUserId, scopes: new Set() });
      return work(new PgMemberRepository(trx, organizationId));
    });

  const invite = async (email: string, role: 'member' | 'advisor_reads' | 'advisor_books' = 'advisor_books', options: { membershipExpiresAt?: string | null; organizationId?: string; days?: number } = {}) => {
    const token = randomBytes(32).toString('base64url');
    const record = await inOrg(options.organizationId ?? org.organizationId, (repository) =>
      repository.createInvitation({
        email,
        displayName: `Person ${email}`,
        role,
        agentsAllowed: role === 'member',
        membershipExpiresAt: options.membershipExpiresAt ?? null,
        tokenHash: sha(token).toString('hex'),
        createdBy: org.ownerUserId,
        now: T0,
        expiresAt: at((options.days ?? 7) * DAY),
      }),
    );
    return { token, record };
  };

  /** A person with a sign-in and a confirmed second factor, as an existing user of another organization. */
  const signInUser = async (email: string): Promise<{ userId: string; organizationId: string }> => {
    counter += 1;
    const own = await createOrganization(t.db, { name: `Own ${counter} KG`, country: 'AT', baseCurrency: 'EUR', ownerEmail: email, ownerName: `Name ${counter}` });
    await store.replaceCredential(own.ownerUserId, '$argon2id$stored', randomBytes(20), T0);
    await store.confirmPendingTotp(own.ownerUserId, 1, T0);
    return { userId: own.ownerUserId, organizationId: own.organizationId };
  };

  describe('a membership that is ended or expired does not exist for sign-in', () => {
    it('is left out of the memberships, does not resolve a session and cannot be switched to', async () => {
      const person = await signInUser('expiring@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, expires_at) VALUES ($1, $2, 'advisor_reads', $3)`, [org.organizationId, person.userId, at(1000)]);
      expect((await store.memberships(person.userId, at(10))).map((m) => m.organizationId).sort()).toEqual([org.organizationId, person.organizationId].sort());
      const token = randomBytes(32);
      const sessionId = await store.createSession({ tokenHash: token, userId: person.userId, organizationId: org.organizationId, now: at(10), absoluteSeconds: 100_000, clientAddress: null, userAgent: null });
      expect((await store.resolveSession(token, at(20), 100_000, 60))?.sessionId).toBe(sessionId);

      // at the end date: gone from the list, the session of that organization does not resolve, switching is refused
      expect((await store.memberships(person.userId, at(1000))).map((m) => m.organizationId)).toEqual([person.organizationId]);
      expect(await store.resolveSession(token, at(1000), 100_000, 60)).toBeUndefined();
      const other = randomBytes(32);
      const otherId = await store.createSession({ tokenHash: other, userId: person.userId, organizationId: person.organizationId, now: at(1000), absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      expect(await store.setSessionOrganization(person.userId, otherId, org.organizationId, at(1001))).toBe(false);
    });

    it('does the same for an ended membership, and an owner can never be ended (the database refuses)', async () => {
      const person = await signInUser('ended@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_books')`, [org.organizationId, person.userId]);
      const token = randomBytes(32);
      await store.createSession({ tokenHash: token, userId: person.userId, organizationId: org.organizationId, now: T0, absoluteSeconds: 100_000, clientAddress: null, userAgent: null });
      expect(await store.resolveSession(token, at(5), 100_000, 60)).toBeDefined();
      await t.admin.query(`UPDATE membership SET ended_at = $3 WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId, at(10)]);
      expect(await store.resolveSession(token, at(20), 100_000, 60)).toBeUndefined();
      expect((await store.memberships(person.userId, at(20))).map((m) => m.organizationId)).toEqual([person.organizationId]);
      await expect(t.admin.query(`UPDATE membership SET ended_at = now() WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, org.ownerUserId])).rejects.toThrow(/membership_owner_stays/u);
    });

    it('ends the sessions of that person in that organization only, when the repository ends the membership', async () => {
      const person = await signInUser('sessions@example.test');
      const { token } = await invite('sessions@example.test', 'advisor_reads');
      expect(await store.acceptAsMember({ tokenHash: sha(token), now: at(1), userId: person.userId, email: 'sessions@example.test' })).toMatchObject({ role: 'advisor_reads' });
      const here = randomBytes(32);
      const there = randomBytes(32);
      await store.createSession({ tokenHash: here, userId: person.userId, organizationId: org.organizationId, now: at(2), absoluteSeconds: 100_000, clientAddress: null, userAgent: null });
      await store.createSession({ tokenHash: there, userId: person.userId, organizationId: person.organizationId, now: at(2), absoluteSeconds: 100_000, clientAddress: null, userAgent: null });
      const member = (await inOrg(org.organizationId, (repository) => repository.list())).find((m) => m.userId === person.userId);
      const ended = await inOrg(org.organizationId, (repository) => repository.end(member?.id as string, at(10)));
      expect(ended?.endedAt).toBe(at(10).toISOString());
      expect(await store.resolveSession(here, at(11), 100_000, 60)).toBeUndefined();
      expect((await store.resolveSession(there, at(11), 100_000, 60))?.organizationId).toBe(person.organizationId);
      // the row stays: the name still resolves in the history
      expect((await inOrg(org.organizationId, (repository) => repository.list())).find((m) => m.userId === person.userId)?.name).toBeDefined();
    });
  });

  describe('invitations', () => {
    it('shows an open invitation by its token, and one and the same nothing for every other token', async () => {
      const { token, record } = await invite('shown@example.test');
      const found = await store.findInvitation(sha(token), at(60));
      expect(found).toMatchObject({ email: 'shown@example.test', organizationName: 'Owner GmbH', role: 'advisor_books', agentsAllowed: false, hasLogin: false, userId: null });
      expect(found?.expiresAt.toISOString()).toBe(record.expiresAt);
      expect(await store.findInvitation(sha('not-a-token'), at(60))).toBeUndefined();
      // seven days: still open a second before, gone at the end
      expect(await store.findInvitation(sha(token), at(7 * DAY - 1))).toBeDefined();
      expect(await store.findInvitation(sha(token), at(7 * DAY))).toBeUndefined();
    });

    it('stores the hash of the token, never the token', async () => {
      const { token } = await invite('hashed@example.test');
      const rows = (await t.admin.query<{ token_hash: Buffer }>(`SELECT token_hash FROM invitation WHERE email = 'hashed@example.test'`)).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.token_hash.equals(sha(token))).toBe(true);
      expect((await t.admin.query(`SELECT 1 FROM invitation i WHERE strpos(to_jsonb(i)::text, $1) > 0`, [token])).rowCount).toBe(0);
    });

    it('lets a new invitation to the same address replace the open one, and a revoked one stops working', async () => {
      const first = await invite('twice@example.test');
      const second = await invite('twice@example.test');
      expect(await store.findInvitation(sha(first.token), at(1))).toBeUndefined();
      expect(await store.findInvitation(sha(second.token), at(1))).toBeDefined();
      expect((await inOrg(org.organizationId, (repository) => repository.openInvitations(at(1)))).filter((i) => i.email === 'twice@example.test')).toHaveLength(1);
      expect(await inOrg(org.organizationId, (repository) => repository.revokeInvitation(second.record.id, at(2)))).toBe(true);
      expect(await inOrg(org.organizationId, (repository) => repository.revokeInvitation(second.record.id, at(3)))).toBe(false);
      expect(await store.findInvitation(sha(second.token), at(3))).toBeUndefined();
    });

    it('keeps the invitations of one organization out of sight of another', async () => {
      const other = await seedOrganization(t.admin, 'Other org');
      const { record } = await invite('hidden@example.test');
      expect(await inOrg(other, (repository) => repository.openInvitations(at(1)))).toEqual([]);
      expect(await inOrg(other, (repository) => repository.revokeInvitation(record.id, at(1)))).toBe(false);
    });

    it('is used once by a person who can sign in, only with the invited address, and makes the membership with the invited role', async () => {
      const person = await signInUser('once@example.test');
      const { token } = await invite('once@example.test', 'advisor_books', { membershipExpiresAt: at(30 * DAY).toISOString() });
      expect((await store.findInvitation(sha(token), at(1)))?.hasLogin).toBe(true);
      // somebody else's session does not take it, and nothing is used up
      const stranger = await signInUser('stranger@example.test');
      expect(await store.acceptAsMember({ tokenHash: sha(token), now: at(1), userId: stranger.userId, email: 'stranger@example.test' })).toBeUndefined();
      expect(await store.findInvitation(sha(token), at(1))).toBeDefined();
      expect(await store.acceptAsMember({ tokenHash: sha(token), now: at(2), userId: person.userId, email: 'once@example.test' })).toEqual({ organizationId: org.organizationId, role: 'advisor_books' });
      expect(await store.acceptAsMember({ tokenHash: sha(token), now: at(3), userId: person.userId, email: 'once@example.test' })).toBeUndefined();
      expect(await store.findInvitation(sha(token), at(3))).toBeUndefined();
      const mine = (await store.memberships(person.userId, at(4))).find((m) => m.organizationId === org.organizationId);
      expect(mine).toMatchObject({ role: 'advisor_books', agentsAllowed: false });
      const row = (await t.admin.query<{ expires_at: Date }>(`SELECT expires_at FROM membership WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId])).rows[0];
      expect(row?.expires_at.toISOString()).toBe(at(30 * DAY).toISOString());
    });

    it('makes an ended membership current again with the invited role', async () => {
      const person = await signInUser('back@example.test');
      const first = await invite('back@example.test', 'member');
      await store.acceptAsMember({ tokenHash: sha(first.token), now: at(1), userId: person.userId, email: 'back@example.test' });
      const member = (await inOrg(org.organizationId, (repository) => repository.list())).find((m) => m.userId === person.userId);
      await inOrg(org.organizationId, (repository) => repository.end(member?.id as string, at(5)));
      expect((await store.memberships(person.userId, at(6))).some((m) => m.organizationId === org.organizationId)).toBe(false);
      const again = await invite('back@example.test', 'advisor_reads');
      expect(await store.acceptAsMember({ tokenHash: sha(again.token), now: at(7), userId: person.userId, email: 'back@example.test' })).toMatchObject({ role: 'advisor_reads' });
      expect((await store.memberships(person.userId, at(8))).find((m) => m.organizationId === org.organizationId)).toMatchObject({ role: 'advisor_reads', agentsAllowed: false });
      const now = await inOrg(org.organizationId, (repository) => repository.get(member?.id as string));
      expect(now).toMatchObject({ id: member?.id, endedAt: null, role: 'advisor_reads' });
    });

    it('never changes an owner: the acceptance fails and the invitation stays open', async () => {
      const { token } = await invite('owner@example.test', 'advisor_reads');
      await expect(store.acceptAsMember({ tokenHash: sha(token), now: at(1), userId: org.ownerUserId, email: 'owner@example.test' })).rejects.toBeInstanceOf(InvitationConflictError);
      expect(await store.findInvitation(sha(token), at(1))).toBeDefined();
      expect((await store.memberships(org.ownerUserId, at(2)))[0]?.role).toBe('owner');
    });

    it('lets a new person choose a password, prove the second factor and become a member in one step', async () => {
      const { token } = await invite('newcomer@example.test', 'advisor_reads');
      const hash = sha(token);
      const view = await store.findInvitation(hash, at(1));
      expect(view).toMatchObject({ hasLogin: false, userId: null });
      const userId = '0197a0a0-0000-7000-8000-000000000001';
      expect(await store.inviteeEnrolment(hash, at(2))).toBeUndefined();
      expect(await store.enrolInvitee(hash, at(2), userId, '$argon2id$first', sealedLike('1'))).toBe(true);
      // choosing again replaces the earlier attempt
      expect(await store.enrolInvitee(hash, at(3), userId, '$argon2id$second', sealedLike('2'))).toBe(true);
      expect(await store.inviteeEnrolment(hash, at(4))).toEqual({ userId, passwordHash: '$argon2id$second', pendingSecret: sealedLike('2') });
      // nothing exists yet
      expect(await store.loginLookup('newcomer@example.test')).toBeUndefined();
      expect(await store.memberships(userId, at(4))).toEqual([]);

      const accepted = await store.acceptAsNewPerson({
        tokenHash: hash,
        now: at(5),
        userId,
        userExists: false,
        passwordHash: '$argon2id$second',
        pendingSecret: sealedLike('2'),
        step: 12345,
        recoveryHashes: ['a'.repeat(64), 'b'.repeat(64)],
      });
      expect(accepted).toEqual({ organizationId: org.organizationId, role: 'advisor_reads' });
      expect(await store.loginLookup('newcomer@example.test')).toMatchObject({ userId, displayName: 'Person newcomer@example.test', passwordHash: '$argon2id$second', totpConfirmed: true });
      expect((await store.memberships(userId, at(6))).map((m) => m.role)).toEqual(['advisor_reads']);
      expect(await store.remainingRecoveryCodes(userId)).toBe(2);
      // used up: no second go, no enrolment left
      expect(await store.findInvitation(hash, at(6))).toBeUndefined();
      expect(await store.enrolInvitee(hash, at(7), userId, '$argon2id$x', sealedLike('x'))).toBe(false);
      expect(await store.acceptAsNewPerson({ tokenHash: hash, now: at(8), userId, userExists: true, passwordHash: 'x', pendingSecret: sealedLike('x'), step: 1, recoveryHashes: [] })).toBeUndefined();
    });

    it('refuses to write credentials for an address with a confirmed sign-in or another user row, and then changes nothing', async () => {
      const person = await signInUser('guarded@example.test');
      const before = (await t.admin.query(`SELECT password_hash, totp_secret FROM user_credential WHERE user_id = $1`, [person.userId])).rows[0];
      const { token } = await invite('guarded@example.test', 'advisor_reads');
      const accept = (userId: string, userExists: boolean) =>
        store.acceptAsNewPerson({ tokenHash: sha(token), now: at(5), userId, userExists, passwordHash: '$argon2id$evil', pendingSecret: sealedLike('e'), step: 7, recoveryHashes: ['c'.repeat(64)] });
      // a random id for a confirmed address, with and without a user row of that id
      await expect(accept('0197a0a0-0000-7000-8000-0000000000b1', false)).rejects.toBeInstanceOf(InvitationSignInRequiredError);
      await expect(accept('0197a0a0-0000-7000-8000-0000000000b1', true)).rejects.toBeInstanceOf(InvitationSignInRequiredError);
      // the right id, but the sign-in is confirmed already
      await expect(accept(person.userId, true)).rejects.toBeInstanceOf(InvitationSignInRequiredError);
      expect((await t.admin.query(`SELECT password_hash, totp_secret FROM user_credential WHERE user_id = $1`, [person.userId])).rows[0]).toEqual(before);
      expect((await t.admin.query(`SELECT 1 FROM recovery_code WHERE user_id = $1 AND code_hash = $2`, [person.userId, 'c'.repeat(64)])).rowCount).toBe(0);
      expect((await t.admin.query(`SELECT 1 FROM app_user WHERE email = 'guarded@example.test'`)).rowCount).toBe(1);
      expect((await t.admin.query(`SELECT 1 FROM membership WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId])).rowCount).toBe(0);
      expect(await store.findInvitation(sha(token), at(6))).toBeDefined();
    });

    it('lets an unconfirmed user row of the address take the credentials, and refuses another id for it', async () => {
      const { token } = await invite('halfway@example.test', 'advisor_reads');
      const existing = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ('halfway@example.test', 'Half') RETURNING id`)).rows[0]?.id as string;
      const accept = (userId: string, userExists: boolean) =>
        store.acceptAsNewPerson({ tokenHash: sha(token), now: at(5), userId, userExists, passwordHash: '$argon2id$half', pendingSecret: sealedLike('h'), step: 9, recoveryHashes: ['d'.repeat(64)] });
      await expect(accept('0197a0a0-0000-7000-8000-0000000000b2', false)).rejects.toBeInstanceOf(InvitationSignInRequiredError);
      expect(await store.findInvitation(sha(token), at(6))).toBeDefined();
      expect(await accept(existing, true)).toEqual({ organizationId: org.organizationId, role: 'advisor_reads' });
      expect(await store.loginLookup('halfway@example.test')).toMatchObject({ userId: existing, totpConfirmed: true });
    });

    it('keeps the pending secret of an enrolment as a sealed value and lists and re-seals it for the key rotation (owner role only)', async () => {
      const { token } = await invite('rotating@example.test', 'advisor_reads');
      const hash = sha(token);
      const userId = '0197a0a0-0000-7000-8000-0000000000b3';
      await expect(store.enrolInvitee(hash, at(2), userId, '$argon2id$x', Buffer.from('plain'))).rejects.toThrow(/invitation_enrolment_pending_secret_sealed/u);
      expect(await store.enrolInvitee(hash, at(2), userId, '$argon2id$x', sealedLike('o'))).toBe(true);
      const owner = new PgAuthStore(createDatabase(t.ownerPool()));
      const listed = (await owner.inviteeEnrolmentSecrets()).filter((row) => row.userId === userId);
      expect(listed).toEqual([{ invitationId: expect.any(String), userId, pendingSecret: sealedLike('o') }]);
      const invitationId = listed[0]?.invitationId as string;
      expect(await owner.resealInviteeEnrolment(invitationId, sealedLike('stale'), sealedLike('n'))).toBe(false);
      expect(await owner.resealInviteeEnrolment(invitationId, sealedLike('o'), sealedLike('n'))).toBe(true);
      expect((await store.inviteeEnrolment(hash, at(3)))?.pendingSecret).toEqual(sealedLike('n'));
      // the application role has no access to the bulk functions
      await expect(store.inviteeEnrolmentSecrets()).rejects.toThrow(/permission denied/u);
      await expect(store.resealInviteeEnrolment(invitationId, sealedLike('n'), sealedLike('o'))).rejects.toThrow(/permission denied/u);
    });

    it('refuses the enrolment of an address that can sign in already', async () => {
      await signInUser('known@example.test');
      const { token } = await invite('known@example.test', 'advisor_reads');
      expect((await store.findInvitation(sha(token), at(1)))?.hasLogin).toBe(true);
      expect(await store.enrolInvitee(sha(token), at(2), '0197a0a0-0000-7000-8000-000000000002', '$argon2id$x', sealedLike('x'))).toBe(false);
    });
  });

  describe('what a member did (migration 0076)', () => {
    /** Appends one audited command to an organization's log, as the command layer does. */
    const audit = (organizationId: string, actor: { type: 'user' | 'agent'; id: string; onBehalfOfUserId?: string; grantId?: string }, command: string, seconds: number, output: unknown = {}) =>
      t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, organizationId, { type: 'user', id: org.ownerUserId, scopes: new Set() });
        await new PgAuditLog(trx).append({
          organizationId,
          occurredAt: at(seconds).toISOString(),
          actorType: actor.type,
          actorId: actor.id,
          ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
          ...(actor.grantId !== undefined && { grantId: actor.grantId }),
          channel: actor.type === 'agent' ? 'mcp' : 'ui',
          command,
          input: {},
          output,
        });
      });

    it('lists the commands of the person and of their agents only, flags the agent ones, and keeps a mark per viewer that never goes down', async () => {
      const person = await signInUser('activity@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_books')`, [org.organizationId, person.userId]);
      const members = await inOrg(org.organizationId, (repository) => repository.list());
      const advisor = members.find((m) => m.userId === person.userId)!;
      const grantId = (
        await t.admin.query<{ id: string }>(
          `INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes) VALUES ($1, 'c1', 'Claude Code', $2, '{}') RETURNING id`,
          [org.organizationId, person.userId],
        )
      ).rows[0]!.id;
      const entryId = '0197a0a0-0000-7000-8000-0000000000e1';
      await audit(org.organizationId, { type: 'user', id: org.ownerUserId }, 'contact.create', 1);
      await audit(org.organizationId, { type: 'user', id: person.userId }, 'journal.post', 2, { id: entryId });
      await audit(org.organizationId, { type: 'agent', id: 'agent-1', onBehalfOfUserId: person.userId, grantId }, 'receipt.update', 3, { id: entryId });
      const head = (await t.admin.query<{ last_seq: string }>(`SELECT last_seq FROM audit_head WHERE organization_id = $1`, [org.organizationId])).rows[0]!.last_seq;
      const newest = Number(head);

      const entries = await inOrg(org.organizationId, (repository) => repository.activity(person.userId, { limit: 50 }));
      expect(entries.map((e) => [e.command, e.viaAgent, e.clientName])).toEqual([
        ['receipt.update', true, 'Claude Code'],
        ['journal.post', false, null],
      ]);
      expect(entries[1]?.subject).toEqual({ kind: 'journal_entry', id: entryId });
      expect(await inOrg(org.organizationId, (repository) => repository.activity(person.userId, { limit: 1, beforeSeq: newest }))).toHaveLength(1);

      // counts and the newest command
      const summary = async (viewer: string) => (await inOrg(org.organizationId, (repository) => repository.activitySummary(viewer))).find((s) => s.membershipId === advisor.id);
      expect(await summary(org.ownerUserId)).toEqual({ membershipId: advisor.id, lastActiveAt: at(3).toISOString(), unseen: 2 });
      const middle = newest - 1;
      expect(await inOrg(org.organizationId, (repository) => repository.markSeen(org.ownerUserId, advisor.id, middle, at(10)))).toBe(middle);
      expect(await inOrg(org.organizationId, (repository) => repository.markSeen(org.ownerUserId, advisor.id, 1, at(11)))).toBe(middle);
      expect(await inOrg(org.organizationId, (repository) => repository.seenSeq(org.ownerUserId, advisor.id))).toBe(middle);
      expect((await summary(org.ownerUserId))?.unseen).toBe(1);
      // another viewer has a mark of their own
      expect(await inOrg(org.organizationId, (repository) => repository.seenSeq(person.userId, advisor.id))).toBe(0);
      expect((await summary(person.userId))?.unseen).toBe(2);
      // the marking command itself is no activity
      await audit(org.organizationId, { type: 'user', id: person.userId }, 'member.mark_activity_seen', 4);
      expect((await summary(org.ownerUserId))?.unseen).toBe(1);
    });

    it('shows another organization nothing of it, and caps the count', async () => {
      const person = await signInUser('elsewhere@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_books')`, [org.organizationId, person.userId]);
      // the person's own organization holds commands of the same person; they are not in this one's list
      await audit(person.organizationId, { type: 'user', id: person.userId }, 'journal.post', 1);
      expect(await inOrg(org.organizationId, (repository) => repository.activity(person.userId, { limit: 50 }))).toEqual([]);
      expect(await inOrg(person.organizationId, (repository) => repository.activity(person.userId, { limit: 50 }))).toHaveLength(1);
      for (let i = 0; i < 101; i += 1) await audit(org.organizationId, { type: 'user', id: person.userId }, 'journal.post', 20 + i);
      const advisor = (await inOrg(org.organizationId, (repository) => repository.list())).find((m) => m.userId === person.userId)!;
      expect((await inOrg(org.organizationId, (repository) => repository.activitySummary(org.ownerUserId))).find((s) => s.membershipId === advisor.id)?.unseen).toBe(100);
    });
  });
  describe('hardening of the review (migration 0088)', () => {
    const asApp = <T>(work: (client: import('pg').PoolClient) => Promise<T>, organizationId = org.organizationId): Promise<T> =>
      inOrganization(t.app, organizationId, work, { type: 'user', id: org.ownerUserId });

    it('keeps the owner: no delete, no demotion, no move, nobody else becomes owner; the application role cannot delete a membership', async () => {
      const person = await signInUser('hardening@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'member')`, [org.organizationId, person.userId]);
      await expect(t.admin.query(`DELETE FROM membership WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, org.ownerUserId])).rejects.toThrow(/membership_owner/u);
      await expect(t.admin.query(`UPDATE membership SET role = 'member' WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, org.ownerUserId])).rejects.toThrow(/membership_owner/u);
      await expect(t.admin.query(`UPDATE membership SET user_id = $3 WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, org.ownerUserId, person.userId])).rejects.toThrow(/membership_owner|duplicate key/u);
      await expect(t.admin.query(`UPDATE membership SET role = 'owner' WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId])).rejects.toThrow(/membership_owner/u);
      await expect(asApp((client) => client.query(`UPDATE membership SET role = 'owner' WHERE user_id = $1`, [person.userId]))).rejects.toThrow(/membership_owner/u);
      await expect(asApp((client) => client.query(`DELETE FROM membership WHERE user_id = $1`, [person.userId]))).rejects.toThrow(/permission denied/u);
      // what the product does still works
      await asApp((client) => client.query(`UPDATE membership SET role = 'advisor_books', agents_allowed = false WHERE user_id = $1`, [person.userId]));
      await asApp((client) => client.query(`UPDATE membership SET created_at = created_at WHERE role = 'owner'`));
    });

    it('lets an invitation be accepted or revoked once, and change nothing else', async () => {
      const { record } = await invite('frozen@example.test', 'advisor_reads');
      await expect(asApp((client) => client.query(`UPDATE invitation SET role = 'member' WHERE id = $1`, [record.id]))).rejects.toThrow(/invitation_frozen/u);
      await expect(asApp((client) => client.query(`UPDATE invitation SET expires_at = expires_at + interval '1 day' WHERE id = $1`, [record.id]))).rejects.toThrow(/invitation_frozen/u);
      await asApp((client) => client.query(`UPDATE invitation SET revoked_at = $2 WHERE id = $1`, [record.id, at(5)]));
      await expect(asApp((client) => client.query(`UPDATE invitation SET revoked_at = NULL WHERE id = $1`, [record.id]))).rejects.toThrow(/invitation_frozen/u);
      await expect(asApp((client) => client.query(`UPDATE invitation SET revoked_at = $2 WHERE id = $1`, [record.id, at(6)]))).rejects.toThrow(/invitation_frozen/u);
    });

    it('does not let an accepted invitation be revoked or a revoked one be accepted', async () => {
      const person = await signInUser('exclusive@example.test');
      const accepted = (await invite('accepted-first@example.test', 'advisor_reads')).record;
      await t.admin.query(`UPDATE invitation SET accepted_at = $2, accepted_user_id = $3 WHERE id = $1`, [accepted.id, at(5), person.userId]);
      await expect(t.admin.query(`UPDATE invitation SET revoked_at = $2 WHERE id = $1`, [accepted.id, at(6)])).rejects.toThrow(/invitation_frozen/u);
      const revoked = (await invite('revoked-first@example.test', 'advisor_reads')).record;
      await t.admin.query(`UPDATE invitation SET revoked_at = $2 WHERE id = $1`, [revoked.id, at(5)]);
      await expect(t.admin.query(`UPDATE invitation SET accepted_at = $2, accepted_user_id = $3 WHERE id = $1`, [revoked.id, at(6), person.userId])).rejects.toThrow(/invitation_frozen/u);
    });

    it('refuses the activity mark of a membership of another organization', async () => {
      const stranger = await signInUser('mark-stranger@example.test');
      const own = (await t.admin.query(`SELECT id FROM membership WHERE organization_id = $1 AND user_id = $2`, [stranger.organizationId, stranger.userId])).rows[0].id as string;
      await expect(
        t.admin.query(`INSERT INTO member_activity_seen (organization_id, viewer_user_id, membership_id, seen_seq, updated_at) VALUES ($1, $2, $3, 0, now())`, [org.organizationId, org.ownerUserId, own]),
      ).rejects.toThrow(/member_activity_seen_membership_fk/u);
    });

    it('names pg_temp last in every SECURITY DEFINER function of the schema that sets a search_path', async () => {
      const bad = await t.admin.query(
        `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p, unnest(p.proconfig) c
         WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND c LIKE 'search_path=%' AND c NOT LIKE '%pg_temp'`,
      );
      expect(bad.rows).toEqual([]);
      const unset = await t.admin.query(`SELECT p.oid::regprocedure::text AS fn FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proconfig IS NULL`);
      expect(unset.rows).toEqual([]);
    });

    it('resolves an agent grant only while its person is a member who may have agents', async () => {
      const person = await signInUser('grant@example.test');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'member')`, [org.organizationId, person.userId]);
      const grant = (
        await t.admin.query(
          `INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes, oidc_grant_id) VALUES ($1, 'c', 'Client', $2, '{ledger:read}', 'oidc-hardening') RETURNING id`,
          [org.organizationId, person.userId],
        )
      ).rows[0].id as string;
      const resolve = async (now: Date) => (await t.app.query(`SELECT id FROM agent_grant_resolve('oidc-hardening', $1, 60)`, [now])).rows;
      const used = async () => (await t.admin.query(`SELECT last_used_at FROM agent_grant WHERE id = $1`, [grant])).rows[0].last_used_at as Date | null;
      expect(await resolve(at(1))).toEqual([{ id: grant }]);
      await t.admin.query(`UPDATE membership SET agents_allowed = false WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId]);
      await t.admin.query(`UPDATE agent_grant SET last_used_at = NULL WHERE id = $1`, [grant]);
      expect(await resolve(at(2))).toEqual([]);
      expect(await used()).toBeNull();
      await t.admin.query(`UPDATE membership SET agents_allowed = true, expires_at = $3 WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId, at(10)]);
      expect(await resolve(at(5))).toEqual([{ id: grant }]);
      expect(await resolve(at(11))).toEqual([]);
      await t.admin.query(`UPDATE membership SET expires_at = NULL, ended_at = $3 WHERE organization_id = $1 AND user_id = $2`, [org.organizationId, person.userId, at(12)]);
      expect(await resolve(at(13))).toEqual([]);
    });
  });
});
