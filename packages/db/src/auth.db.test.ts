import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAuthStore, type ThrottlePolicy } from './auth-store.js';
import { createOrganization } from './bootstrap.js';
import { SetupClosedError, runSetup } from './setup.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

const BULK_SECRET_FUNCTIONS = ['auth_totp_secrets', 'auth_totp_reseal', 'auth_invitation_enrolment_secrets', 'auth_invitation_enrolment_reseal'];
const CREDENTIAL_TABLES = ['user_credential', 'recovery_code', 'user_session', 'pending_sign_in', 'sign_in_throttle', 'setup_token', 'user_theme'];
const T0 = new Date('2026-03-01T10:00:00Z');
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);
const hash = (): Buffer => randomBytes(32);

describe.skipIf(!databaseTestsEnabled)('sign-in tables and the login lookup (migration 0009)', () => {
  let t: TestDatabase;
  let store: PgAuthStore;
  let alice: { organizationId: string; ownerUserId: string };
  let bob: { organizationId: string; ownerUserId: string };

  beforeAll(async () => {
    t = await createTestDatabase();
    store = new PgAuthStore(t.db);
    alice = await createOrganization(t.db, { name: 'Alice GmbH', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'Alice@Example.test', ownerName: 'Alice' });
    bob = await createOrganization(t.db, { name: 'Bob KG', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'bob@example.test', ownerName: 'Bob' });
    await store.replaceCredential(alice.ownerUserId, '$argon2id$stored-alice', randomBytes(20), T0);
    await store.replaceCredential(bob.ownerUserId, '$argon2id$stored-bob', randomBytes(20), T0);
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('what the application role can and cannot reach', () => {
    it('has no privilege on any credential, session, throttle or setup table, and RLS is forced on all of them', async () => {
      for (const table of CREDENTIAL_TABLES) {
        for (const statement of [`SELECT * FROM ${table}`, `SELECT count(*) FROM ${table}`, `DELETE FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`]) {
          await expect(t.app.query(statement), `${table}: ${statement}`).rejects.toThrow(/permission denied/);
        }
        const flags = (await t.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [table])).rows[0];
        expect(flags, table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        // the only policy is the owner's: nothing the application role is named in
        const roles = await t.admin.query<{ polroles: string[] }>(`SELECT polroles::regrole[]::text[] AS polroles FROM pg_policy WHERE polrelid = $1::regclass`, [table]);
        expect(roles.rows.map((row) => row.polroles), table).toEqual([['marie_owner']]);
      }
    });

    it('still hides users from the application role outside an organization, so they cannot be enumerated', async () => {
      const outside = await inOrganization(t.app, null, (client) => client.query('SELECT email FROM app_user'));
      expect(outside.rows).toEqual([]);
      const inside = await inOrganization(t.app, alice.organizationId, (client) => client.query('SELECT email FROM app_user'));
      expect(inside.rows).toEqual([{ email: 'alice@example.test' }]);
    });

    it('defines every auth function as SECURITY DEFINER of the owner with a fixed search_path, executable by the application role only', async () => {
      const functions = await t.admin.query<{ proname: string; owner: string; prosecdef: boolean; proconfig: string[] | null; acl: string[] | null }>(
        `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl::text[] AS acl
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'auth\\_%' ORDER BY 1`,
      );
      expect(functions.rows.length).toBeGreaterThanOrEqual(25);
      for (const fn of functions.rows) {
        expect(fn.owner, fn.proname).toBe('marie_owner');
        expect(fn.prosecdef, fn.proname).toBe(true);
        expect(fn.proconfig, fn.proname).toEqual(['search_path=pg_catalog, pg_temp']);
        // no grant to PUBLIC (an empty grantee), one to the application role
        expect(fn.acl?.some((entry) => entry.startsWith('=')), fn.proname).toBe(false);
        // the two start-up functions work across all users (migration 0047): the owner only
        if (BULK_SECRET_FUNCTIONS.includes(fn.proname)) expect(fn.acl?.some((entry) => entry.startsWith('marie_app=')), fn.proname).toBe(false);
        else expect(fn.acl?.some((entry) => entry.startsWith('marie_app=X')), fn.proname).toBe(true);
      }
    });

    it('refuses the application role on the four functions that work across all organizations, and the owner can run them (migration 0047)', async () => {
      const calls = [
        `SELECT * FROM auth_totp_secrets()`,
        `SELECT auth_totp_reseal('${alice.ownerUserId}'::uuid, NULL, NULL, NULL, NULL)`,
        `SELECT * FROM mail_settings_secrets()`,
        `SELECT mail_settings_reseal('${alice.organizationId}'::uuid, '\\x00'::bytea, '\\x01'::bytea)`,
      ];
      for (const statement of calls) {
        await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied for function/);
        await t.ownerPool().query(statement);
      }
      const acl = await t.admin.query<{ proname: string; acl: string[] | null }>(
        `SELECT proname, proacl::text[] AS acl FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1)`,
        [['auth_totp_secrets', 'auth_totp_reseal', 'mail_settings_secrets', 'mail_settings_reseal']],
      );
      expect(acl.rows).toHaveLength(4);
      for (const row of acl.rows) expect(row.acl?.every((entry) => entry.startsWith('marie_owner=')), row.proname).toBe(true);
    });
  });

  describe('login lookup', () => {
    it('finds a user by e-mail without any organization context, in any case, and returns only what sign-in needs', async () => {
      const found = await store.loginLookup('ALICE@example.TEST');
      expect(found).toEqual({ userId: alice.ownerUserId, displayName: 'Alice', passwordHash: '$argon2id$stored-alice', totpConfirmed: false });
      expect(Object.keys(found as object).sort()).toEqual(['displayName', 'passwordHash', 'totpConfirmed', 'userId']);
      expect(await store.loginLookup('nobody@example.test')).toBeUndefined();
      expect(await store.loginLookup("x' OR '1'='1")).toBeUndefined();
    });

    it('lists the memberships of one user across organizations and no one else', async () => {
      const extra = await seedOrganization(t.admin, 'Second org of Alice');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_reads')`, [extra, alice.ownerUserId]);
      const aliceOrgs = await store.memberships(alice.ownerUserId, T0);
      expect(aliceOrgs.map((m) => [m.organizationName, m.role])).toEqual([
        ['Alice GmbH', 'owner'],
        ['Second org of Alice', 'advisor_reads'],
      ]);
      expect(aliceOrgs[0]).toMatchObject({ country: 'AT', baseCurrency: 'EUR' });
      expect((await store.memberships(bob.ownerUserId, T0)).map((m) => m.organizationName)).toEqual(['Bob KG']);
      expect(await store.memberships('00000000-0000-7000-8000-00000000dead', T0)).toEqual([]);
    });
  });

  describe('second factor and recovery codes', () => {
    it('confirms a pending secret once, and accepts each time step once (replay), never a lower one', async () => {
      const secret = randomBytes(20);
      await store.replaceCredential(bob.ownerUserId, '$argon2id$bob', secret, T0);
      expect((await store.totp(bob.ownerUserId))?.secret).toBeNull();
      expect(await store.acceptTotpStep(bob.ownerUserId, 100)).toBe(false); // nothing confirmed yet
      expect(await store.confirmPendingTotp(bob.ownerUserId, 100, T0)).toBe(true);
      expect(await store.confirmPendingTotp(bob.ownerUserId, 101, T0)).toBe(false); // nothing pending any more
      expect((await store.totp(bob.ownerUserId))?.secret?.equals(secret)).toBe(true);
      expect((await store.loginLookup('bob@example.test'))?.totpConfirmed).toBe(true);

      expect(await store.acceptTotpStep(bob.ownerUserId, 100)).toBe(false); // the step used to confirm
      expect(await store.acceptTotpStep(bob.ownerUserId, 101)).toBe(true);
      expect(await store.acceptTotpStep(bob.ownerUserId, 101)).toBe(false);
      expect(await store.acceptTotpStep(bob.ownerUserId, 99)).toBe(false);
      expect(await store.acceptTotpStep(bob.ownerUserId, 102)).toBe(true);
      // concurrent submissions of the same code: exactly one wins
      const results = await Promise.all(Array.from({ length: 8 }, () => store.acceptTotpStep(bob.ownerUserId, 200)));
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('keeps the old secret active while a re-enrolment is pending', async () => {
      const before = (await store.totp(bob.ownerUserId))?.secret as Buffer;
      const next = randomBytes(20);
      await store.setPendingTotp(bob.ownerUserId, next);
      const record = await store.totp(bob.ownerUserId);
      expect(record?.secret?.equals(before)).toBe(true);
      expect(record?.pendingSecret?.equals(next)).toBe(true);
      expect(await store.confirmPendingTotp(bob.ownerUserId, 300, T0)).toBe(true);
      expect((await store.totp(bob.ownerUserId))?.secret?.equals(next)).toBe(true);
    });

    it('uses a recovery code once and replaces the set', async () => {
      const a = 'a'.repeat(64);
      const b = 'b'.repeat(64);
      await store.replaceRecoveryCodes(bob.ownerUserId, [a, b]);
      expect(await store.remainingRecoveryCodes(bob.ownerUserId)).toBe(2);
      expect(await store.useRecoveryCode(bob.ownerUserId, a, T0)).toBe(true);
      expect(await store.useRecoveryCode(bob.ownerUserId, a, T0)).toBe(false);
      expect(await store.useRecoveryCode(alice.ownerUserId, b, T0)).toBe(false); // somebody else's code
      expect(await store.remainingRecoveryCodes(bob.ownerUserId)).toBe(1);
      await store.replaceRecoveryCodes(bob.ownerUserId, [a]);
      expect(await store.useRecoveryCode(bob.ownerUserId, a, T0)).toBe(true); // a fresh set starts unused
    });
  });

  describe('pending tokens and sessions', () => {
    it('lets a pending token expire and burns it after too many wrong codes', async () => {
      const token = hash();
      await store.createPending(token, alice.ownerUserId, T0, 300);
      expect(await store.pendingUser(token, at(299))).toBe(alice.ownerUserId);
      expect(await store.pendingUser(token, at(300))).toBeUndefined();
      expect(await store.pendingUser(hash(), T0)).toBeUndefined();

      const burnt = hash();
      await store.createPending(burnt, alice.ownerUserId, T0, 300);
      expect(await store.failPending(burnt, 3)).toBe(2);
      expect(await store.failPending(burnt, 3)).toBe(1);
      expect(await store.failPending(burnt, 3)).toBe(0);
      expect(await store.pendingUser(burnt, T0)).toBeUndefined();
    });

    it('a session with its own idle limit ignores the one passed in, and says so', async () => {
      const token = hash();
      const id = await store.createSession({ tokenHash: token, userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, idleSeconds: 1000, clientAddress: null, userAgent: null });
      const resolved = await store.resolveSession(token, at(500), 100, 60);
      expect(resolved).toMatchObject({ sessionId: id, idleSeconds: 1000, remembered: true });
      expect((await store.listSessions(alice.ownerUserId, at(500), 100)).find((s) => s.sessionId === id)?.remembered).toBe(true);
      expect(await store.resolveSession(token, at(1000), 100, 60)).toBeUndefined(); // absolute end

      const plain = hash();
      await store.createSession({ tokenHash: plain, userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      expect(await store.resolveSession(plain, at(10), 100, 60)).toMatchObject({ idleSeconds: 100, remembered: false });
      expect(await store.resolveSession(plain, at(500), 100, 60)).toBeUndefined();
    });

    it('keeps a person\'s days for "stay signed in" and returns them with the session; the column refuses 0 and 91', async () => {
      expect(await store.rememberDays(alice.ownerUserId)).toBeNull();
      await store.setRememberDays(alice.ownerUserId, 14);
      expect(await store.rememberDays(alice.ownerUserId)).toBe(14);
      const token = hash();
      await store.createSession({ tokenHash: token, userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      expect(await store.resolveSession(token, at(10), 100, 60)).toMatchObject({ rememberDays: 14 });
      await expect(store.setRememberDays(alice.ownerUserId, 0)).rejects.toThrow();
      await expect(store.setRememberDays(alice.ownerUserId, 91)).rejects.toThrow();
      expect(await store.rememberDays(alice.ownerUserId)).toBe(14);
    });

    it('keeps themes and the choice of a person apart from every other person (migration 0101)', async () => {
      const file = (name: string): unknown => ({ format: 'marie-theme', version: 1, name, light: { accent: '#1f6b3a' } });
      expect(await store.listThemes(alice.ownerUserId)).toEqual([]);
      expect(await store.themeChoice(alice.ownerUserId)).toBeNull();
      const one = (await store.createTheme(alice.ownerUserId, 'Wald', file('Wald'), 2)) as string;
      const two = (await store.createTheme(alice.ownerUserId, 'Tanne', file('Tanne'), 2)) as string;
      expect(await store.createTheme(alice.ownerUserId, 'Drei', file('Drei'), 2)).toBeNull();
      expect((await store.listThemes(alice.ownerUserId)).map((row) => row.name)).toEqual(['Wald', 'Tanne']);
      expect((await store.listThemes(bob.ownerUserId))).toEqual([]);

      // another person's id is refused, built-in keys pass through, nothing is chosen on a refusal
      expect(await store.setThemeChoice(bob.ownerUserId, one)).toBe(false);
      expect(await store.setThemeChoice(bob.ownerUserId, '00000000-0000-4000-8000-000000000000')).toBe(false);
      expect(await store.themeChoice(bob.ownerUserId)).toBeNull();
      expect(await store.setThemeChoice(alice.ownerUserId, 'builtin:forest')).toBe(true);
      expect(await store.themeChoice(alice.ownerUserId)).toBe('builtin:forest');
      expect(await store.setThemeChoice(alice.ownerUserId, one)).toBe(true);

      // the name column and the name in the file stay one; another person cannot rename or delete
      expect(await store.renameTheme(bob.ownerUserId, one, 'Mine')).toBe(false);
      expect(await store.renameTheme(alice.ownerUserId, one, 'Buche')).toBe(true);
      expect((await store.listThemes(alice.ownerUserId))[0]).toMatchObject({ id: one, name: 'Buche', theme: { name: 'Buche', light: { accent: '#1f6b3a' } } });
      expect(await store.deleteTheme(bob.ownerUserId, one)).toBe(false);

      // deleting the chosen one leaves nothing chosen; deleting another one keeps the choice
      expect(await store.deleteTheme(alice.ownerUserId, two)).toBe(true);
      expect(await store.themeChoice(alice.ownerUserId)).toBe(one);
      expect(await store.deleteTheme(alice.ownerUserId, one)).toBe(true);
      expect(await store.themeChoice(alice.ownerUserId)).toBeNull();
      expect(await store.listThemes(alice.ownerUserId)).toEqual([]);
      await expect(t.app.query('SELECT * FROM user_theme')).rejects.toThrow(/permission denied/);
    });

    it('resolves a session until its idle or absolute lifetime ends, and moves last_seen only now and then', async () => {
      const token = hash();
      const created = { tokenHash: token, userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: '203.0.113.5', userAgent: 'test' };
      const id = await store.createSession(created);
      expect((await store.resolveSession(token, at(10), 100, 60))?.sessionId).toBe(id);
      expect((await store.listSessions(alice.ownerUserId, at(10), 100)).find((s) => s.sessionId === id)?.lastSeenAt).toEqual(T0); // not touched yet: 10 < 60
      expect((await store.resolveSession(token, at(70), 100, 60))?.sessionId).toBe(id);
      expect((await store.listSessions(alice.ownerUserId, at(70), 100)).find((s) => s.sessionId === id)?.lastSeenAt).toEqual(at(70));
      // idle: 100 s after the last sight
      expect(await store.resolveSession(token, at(171), 100, 60)).toBeUndefined();
      // active use keeps it alive until the absolute end
      for (let second = 140; second < 1000; second += 60) expect(await store.resolveSession(token, at(second), 100, 60), String(second)).toBeDefined();
      expect(await store.resolveSession(token, at(1000), 100, 60)).toBeUndefined();
    });

    it('ends sessions of one user only, and a session id of someone else is not touched', async () => {
      const a = await store.createSession({ tokenHash: hash(), userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      const b = await store.createSession({ tokenHash: hash(), userId: bob.ownerUserId, organizationId: bob.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      expect(await store.endSession(alice.ownerUserId, b, T0)).toBe(false);
      expect((await store.listSessions(bob.ownerUserId, T0, 100)).map((s) => s.sessionId)).toContain(b);
      expect(await store.endSession(alice.ownerUserId, a, T0)).toBe(true);
      expect(await store.endSession(alice.ownerUserId, a, T0)).toBe(false);
      expect(await store.endAllSessions(alice.ownerUserId, null, T0)).toBeGreaterThanOrEqual(0);
      expect(await store.listSessions(alice.ownerUserId, T0, 100)).toEqual([]);
      expect((await store.listSessions(bob.ownerUserId, T0, 100)).map((s) => s.sessionId)).toContain(b);
    });

    it('switches a session only to an organization the user belongs to', async () => {
      const token = hash();
      const id = await store.createSession({ tokenHash: token, userId: alice.ownerUserId, organizationId: alice.organizationId, now: T0, absoluteSeconds: 1000, clientAddress: null, userAgent: null });
      expect(await store.setSessionOrganization(alice.ownerUserId, id, bob.organizationId, T0)).toBe(false);
      const second = (await store.memberships(alice.ownerUserId, T0))[1]?.organizationId as string;
      expect(await store.setSessionOrganization(alice.ownerUserId, id, second, T0)).toBe(true);
      expect((await store.resolveSession(token, T0, 100, 60))?.organizationId).toBe(second);
      expect(await store.setSessionOrganization(bob.ownerUserId, id, bob.organizationId, T0)).toBe(false); // not their session
    });

    it('stops resolving a session as soon as the membership in its organization is removed', async () => {
      const temporaryOrg = await seedOrganization(t.admin, 'Temporary GmbH');
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'member')`, [temporaryOrg, alice.ownerUserId]);
      const tokenForTemp = hash();
      const tokenForAlice = hash();
      const tempSessionId = await store.createSession({
        tokenHash: tokenForTemp,
        userId: alice.ownerUserId,
        organizationId: temporaryOrg,
        now: T0,
        absoluteSeconds: 1000,
        clientAddress: null,
        userAgent: null,
      });
      await store.createSession({
        tokenHash: tokenForAlice,
        userId: alice.ownerUserId,
        organizationId: alice.organizationId,
        now: T0,
        absoluteSeconds: 1000,
        clientAddress: null,
        userAgent: null,
      });

      expect((await store.resolveSession(tokenForTemp, at(10), 100, 60))?.organizationId).toBe(temporaryOrg);
      expect((await store.resolveSession(tokenForAlice, at(10), 100, 60))?.organizationId).toBe(alice.organizationId);

      // Remove Alice's membership in Temporary GmbH: the session bound to Temporary GmbH stops resolving immediately,
      // does not bump last_seen_at, while a session bound to Alice GmbH continues resolving.
      await t.admin.query(`DELETE FROM membership WHERE organization_id = $1 AND user_id = $2`, [temporaryOrg, alice.ownerUserId]);
      expect(await store.resolveSession(tokenForTemp, at(70), 100, 60)).toBeUndefined();
      expect((await store.listSessions(alice.ownerUserId, at(70), 100)).find((s) => s.sessionId === tempSessionId)?.lastSeenAt).toEqual(T0);
      expect((await store.resolveSession(tokenForAlice, at(70), 100, 60))?.organizationId).toBe(alice.organizationId);
    });
  });

  describe('throttling', () => {
    const policy: ThrottlePolicy = { free: 2, baseSeconds: 10, capSeconds: 60, decaySeconds: 600 };

    it('allows the free failures, then blocks with doubling waits up to the cap, and forgets a quiet key', async () => {
      const key = 'a:test-backoff';
      await store.recordFailure(key, T0, policy);
      await store.recordFailure(key, T0, policy);
      expect(await store.blockedUntil([key], T0)).toBeUndefined();
      await store.recordFailure(key, T0, policy); // third: 10 s
      expect(await store.blockedUntil([key], at(9))).toEqual(at(10));
      expect(await store.blockedUntil([key], at(10))).toBeUndefined();
      await store.recordFailure(key, at(10), policy); // fourth: 20 s
      expect(await store.blockedUntil([key], at(11))).toEqual(at(30));
      await store.recordFailure(key, at(30), policy); // 40 s
      await store.recordFailure(key, at(70), policy); // 80 -> capped at 60
      expect(await store.blockedUntil([key], at(71))).toEqual(at(130));
      // quiet for longer than the decay: starts from zero again
      await store.recordFailure(key, at(70 + 601), policy);
      expect(await store.blockedUntil([key], at(70 + 602))).toBeUndefined();
    });

    it('reports the strictest of several keys, and a reset clears one', async () => {
      const [a, c] = ['a:strict', 'c:203.0.113.1'];
      for (let i = 0; i < 3; i += 1) await store.recordFailure(a, T0, policy);
      for (let i = 0; i < 5; i += 1) await store.recordFailure(c, T0, policy);
      expect(await store.blockedUntil([a, c], T0)).toEqual(at(40)); // 5th failure: free 2, 3rd step -> 40 s
      await store.resetThrottle(c);
      expect(await store.blockedUntil([a, c], T0)).toEqual(at(10));
      expect(await store.blockedUntil([], T0)).toBeUndefined();
    });
  });

  describe('first-run setup', () => {
    it('stores only the hash of the setup token and replaces it on request', async () => {
      const blank = await createTestDatabase();
      try {
        const blankStore = new PgAuthStore(blank.db);
        expect(await blankStore.setupState()).toBe('none');
        const first = hash();
        expect(await blankStore.setSetupToken(first, T0)).toBe(true);
        expect(await blankStore.checkSetupToken(first)).toBe(true);
        const second = hash();
        await blankStore.setSetupToken(second, at(5));
        expect(await blankStore.checkSetupToken(first)).toBe(false);
        expect(await blankStore.checkSetupToken(second)).toBe(true);
        const stored = await blank.admin.query<{ token_hash: Buffer }>('SELECT token_hash FROM setup_token');
        expect(stored.rows).toHaveLength(1);
        expect(stored.rows[0]?.token_hash.equals(second)).toBe(true);
      } finally {
        await blank.drop();
      }
    });

    it('creates user, organization, owner membership and credential in one transaction; repeats an abandoned setup; closes once confirmed', async () => {
      const blank = await createTestDatabase();
      try {
        const blankStore = new PgAuthStore(blank.db);
        const input = (email: string, name: string) => ({
          email,
          displayName: 'Owner',
          organizationName: name,
          country: 'AT',
          baseCurrency: 'EUR',
          passwordHash: '$argon2id$x',
          pendingSecret: randomBytes(20),
          now: T0,
        });
        const first = await runSetup(blank.db, input('First@Example.test', 'First name'));
        expect(first.repeated).toBe(false);
        expect(await blankStore.setupState()).toBe('pending');
        // an unconfirmed account cannot be used to sign in
        expect((await blankStore.loginLookup('first@example.test'))?.totpConfirmed).toBe(false);

        const second = await runSetup(blank.db, input('second@example.test', 'Second name'));
        expect(second).toMatchObject({ repeated: true, userId: first.userId, organizationId: first.organizationId });
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM app_user')).rows[0]).toEqual({ n: 1 });
        expect((await blank.admin.query('SELECT name FROM organization')).rows).toEqual([{ name: 'Second name' }]);
        expect(await blankStore.loginLookup('first@example.test')).toBeUndefined();
        expect((await blankStore.loginLookup('second@example.test'))?.userId).toBe(first.userId);
        expect((await blank.admin.query(`SELECT role FROM membership`)).rows).toEqual([{ role: 'owner' }]);

        expect(await blankStore.confirmPendingTotp(first.userId, 5, T0)).toBe(true);
        expect(await blankStore.setupState()).toBe('complete');
        await expect(runSetup(blank.db, input('third@example.test', 'Third'))).rejects.toBeInstanceOf(SetupClosedError);
        expect(await blankStore.setSetupToken(hash(), T0)).toBe(false);
        expect(await blankStore.checkSetupToken(hash())).toBe(false);
      } finally {
        await blank.drop();
      }
    });

    it('leaves exactly one account when setups run at the same time', async () => {
      const blank = await createTestDatabase();
      try {
        const results = await Promise.allSettled(
          Array.from({ length: 6 }, (_, index) =>
            runSetup(blank.db, {
              email: `race${index}@example.test`,
              displayName: 'Racer',
              organizationName: `Org ${index}`,
              country: 'AT',
              baseCurrency: 'EUR',
              passwordHash: '$argon2id$x',
              pendingSecret: randomBytes(20),
              now: T0,
            }),
          ),
        );
        expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM app_user')).rows[0]).toEqual({ n: 1 });
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM organization')).rows[0]).toEqual({ n: 1 });
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM user_credential')).rows[0]).toEqual({ n: 1 });
      } finally {
        await blank.drop();
      }
    });

    it('offers no setup on a database whose users have no credentials (such as the development database)', async () => {
      // alice and bob exist in this database and bob confirmed: complete. A lone user without credential is complete too.
      const lone = await createTestDatabase();
      try {
        await createOrganization(lone.db, { name: 'Dev', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'dev@example.test', ownerName: 'Dev' });
        expect(await new PgAuthStore(lone.db).setupState()).toBe('complete');
      } finally {
        await lone.drop();
      }
    });
  });

  describe('file access log', () => {
    it('is a tenant table that can be appended to and read, never changed', async () => {
      const receipt = (await t.admin.query<{ id: string }>(`INSERT INTO receipt (organization_id, created_by_actor_type, created_by_actor_id) VALUES ($1, 'user', 'u') RETURNING id`, [alice.organizationId])).rows[0]?.id as string;
      const file = (
        await t.admin.query<{ id: string }>(
          `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
           VALUES ($1, repeat('a', 64), 10, 'application/pdf', 'a.pdf', 'aa/' || repeat('a', 64), 'upload', '2033-01-01', 'user', 'u') RETURNING id`,
          [alice.organizationId],
        )
      ).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) VALUES ($1, $2, $3, 1)`, [alice.organizationId, receipt, file]);
      const insert = (client: import('pg').PoolClient, org: string) =>
        client.query(
          `INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, file_id, receipt_id) VALUES ($1, 'user', 'u', 'ui', $2, $3)`,
          [org, file, receipt],
        );
      await inOrganization(t.app, alice.organizationId, (client) => insert(client, alice.organizationId));
      expect((await inOrganization(t.app, alice.organizationId, (client) => client.query('SELECT count(*)::int AS n FROM file_access_log'))).rows[0]).toEqual({ n: 1 });
      // another tenant sees nothing and cannot write for this one
      expect((await inOrganization(t.app, bob.organizationId, (client) => client.query('SELECT count(*)::int AS n FROM file_access_log'))).rows[0]).toEqual({ n: 0 });
      await expect(inOrganization(t.app, bob.organizationId, (client) => insert(client, alice.organizationId))).rejects.toThrow(/row-level security/);
      // append-only for the application role, the owner and a superuser alike
      for (const statement of ['UPDATE file_access_log SET channel = $1', 'DELETE FROM file_access_log', 'TRUNCATE file_access_log']) {
        const params = statement.includes('$1') ? ['api'] : [];
        await expect(inOrganization(t.app, alice.organizationId, (client) => client.query(statement, params)), statement).rejects.toThrow();
        await expect(inOrganization(t.ownerPool(), alice.organizationId, (client) => client.query(statement, params)), statement).rejects.toThrow(/file_access_log_append_only/);
      }
      await expect(t.admin.query('DELETE FROM file_access_log')).rejects.toThrow(/file_access_log_append_only/);
    });

    it('takes the read of the import context without a file and refuses a half-filled entry (migration 0061)', async () => {
      await inOrganization(t.app, alice.organizationId, (client) => client.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, grant_id, channel, kind) VALUES ($1, 'agent', 'client-1', 'g1', 'mcp', 'import_context')`, [alice.organizationId]));
      expect((await inOrganization(t.app, alice.organizationId, (client) => client.query(`SELECT count(*)::int AS n FROM file_access_log WHERE kind = 'import_context' AND file_id IS NULL`))).rows[0]).toEqual({ n: 1 });
      // a file or an owner on an import context entry is refused, too
      await expect(inOrganization(t.app, alice.organizationId, (client) => client.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, kind, file_id) VALUES ($1, 'agent', 'a', 'mcp', 'import_context', gen_random_uuid())`, [alice.organizationId]))).rejects.toThrow();
      // every other kind still needs its file and exactly one owner; the import context has neither
      await expect(inOrganization(t.app, alice.organizationId, (client) => client.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, kind) VALUES ($1, 'user', 'u', 'ui', 'view')`, [alice.organizationId]))).rejects.toThrow(/file_access_log_one_owner/);
    });
  });
});
