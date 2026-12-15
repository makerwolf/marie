import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgInquiryRepository, listInquiryMailOrganizations } from './inquiry-repository.js';
import { bindTransaction } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';

const T0 = new Date('2026-03-01T10:00:00Z');
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!databaseTestsEnabled)('inquiries (migration 0077)', () => {
  let t: TestDatabase;
  let a: { organizationId: string; ownerUserId: string };
  let b: { organizationId: string; ownerUserId: string };
  let advisorId: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    a = await createOrganization(t.db, { name: 'Alpha GmbH', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-a@example.test', ownerName: 'Olga Owner' });
    b = await createOrganization(t.db, { name: 'Beta KG', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-b@example.test', ownerName: 'Ben Owner' });
    advisorId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ('advisor@example.test', 'Berta Beraterin') RETURNING id`)).rows[0]?.id as string;
    await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_reads')`, [a.organizationId, advisorId]);
    // the tests post in March 2026; unread and mail count posts sent since the membership began
    await t.admin.query(`UPDATE membership SET created_at = '2026-01-01T00:00:00Z'`);
  });
  afterAll(async () => {
    await t.drop();
  });

  /** Runs `work` as the application role in an organization, like the unit of work does. */
  const inOrg = <T>(organizationId: string, work: (repository: PgInquiryRepository) => Promise<T>): Promise<T> =>
    t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, organizationId, { type: 'user', id: a.ownerUserId, scopes: new Set() });
      return work(new PgInquiryRepository(trx, organizationId));
    });

  const ask = async (text: string, options: { by?: string; side?: 'organization' | 'advisor'; subject?: { kind: 'receipt' | 'journal_entry'; id: string } | null; minute?: number } = {}) =>
    inOrg(a.organizationId, async (store) => {
      const side = options.side ?? 'organization';
      const inquiry = await store.create({ askedBy: options.by ?? a.ownerUserId, askingSide: side, subject: options.subject ?? null, now: at(options.minute ?? 0) });
      const post = await store.addPost({ inquiryId: inquiry.id, authorId: options.by ?? a.ownerUserId, side, text, state: 'sent', grantId: null, now: at(options.minute ?? 0) });
      return { inquiry, post };
    });

  it('numbers sent posts within the inquiry when they are sent and keeps a draft out of every view but its author\'s', async () => {
    const { inquiry } = await ask('Frage');
    const draft = await inOrg(a.organizationId, (store) => store.addPost({ inquiryId: inquiry.id, authorId: a.ownerUserId, side: 'organization', text: 'Entwurf', state: 'draft', grantId: null, now: at(1) }));
    expect(draft).toMatchObject({ number: null, state: 'draft', sentAt: null });
    const answer = await inOrg(a.organizationId, (store) => store.addPost({ inquiryId: inquiry.id, authorId: advisorId, side: 'advisor', text: 'Antwort', state: 'sent', grantId: null, now: at(2) }));
    expect(answer.number).toBe(2);
    const sent = await inOrg(a.organizationId, (store) => store.sendDraft(draft.id, at(3)));
    expect(sent).toMatchObject({ number: 3, state: 'sent', authorName: 'Olga Owner' });
    const asAdvisor = await inOrg(a.organizationId, (store) => store.get(inquiry.id, advisorId));
    expect(asAdvisor?.posts.map((post) => [post.number, post.text])).toEqual([[1, 'Frage'], [2, 'Antwort'], [3, 'Entwurf']]);
    expect(asAdvisor?.inquiry).toMatchObject({ postCount: 3, state: 'open', unread: 2 });
  });

  it('shows an inquiry without a sent post to the author of a draft only', async () => {
    const created = await inOrg(a.organizationId, async (store) => {
      const inquiry = await store.create({ askedBy: a.ownerUserId, askingSide: 'organization', subject: null, now: at(5) });
      await store.addPost({ inquiryId: inquiry.id, authorId: a.ownerUserId, side: 'organization', text: 'Nur Entwurf', state: 'draft', grantId: null, now: at(5) });
      return inquiry;
    });
    expect(await inOrg(a.organizationId, (store) => store.get(created.id, advisorId))).toBeUndefined();
    expect((await inOrg(a.organizationId, (store) => store.get(created.id, a.ownerUserId)))?.inquiry).toMatchObject({ postCount: 0, hasDraft: true, firstText: 'Nur Entwurf' });
    expect((await inOrg(a.organizationId, (store) => store.list(advisorId, { limit: 50 }))).map((row) => row.id)).not.toContain(created.id);
  });

  it('clears done when a post is sent, and derives answered', async () => {
    const { inquiry } = await ask('Frage zum Erledigen', { side: 'advisor', by: advisorId, minute: 10 });
    await inOrg(a.organizationId, (store) => store.setDone(inquiry.id, advisorId, at(11)));
    expect((await inOrg(a.organizationId, (store) => store.get(inquiry.id, advisorId)))?.inquiry).toMatchObject({ state: 'done', doneAt: at(11).toISOString() });
    await inOrg(a.organizationId, (store) => store.addPost({ inquiryId: inquiry.id, authorId: a.ownerUserId, side: 'organization', text: 'Doch', state: 'sent', grantId: null, now: at(12) }));
    expect((await inOrg(a.organizationId, (store) => store.get(inquiry.id, advisorId)))?.inquiry).toMatchObject({ state: 'answered', doneAt: null, doneBy: null });
  });

  describe('the guards', () => {
    it('never changes or deletes a sent post, and lets a draft be sent as it is or be deleted', async () => {
      const { post } = await ask('Unveränderlich', { minute: 20 });
      await expect(t.admin.query(`UPDATE inquiry_post SET body = 'anders' WHERE id = $1`, [post.id])).rejects.toThrow(/post_kept/u);
      await expect(t.admin.query(`UPDATE inquiry_post SET number = 99 WHERE id = $1`, [post.id])).rejects.toThrow(/post_kept/u);
      await expect(t.admin.query(`DELETE FROM inquiry_post WHERE id = $1`, [post.id])).rejects.toThrow(/post_kept/u);
      await expect(t.admin.query(`TRUNCATE inquiry_post CASCADE`)).rejects.toThrow(/inquiry_kept/u);
      const draft = await inOrg(a.organizationId, (store) => store.addPost({ inquiryId: post.inquiryId, authorId: a.ownerUserId, side: 'organization', text: 'Entwurf', state: 'draft', grantId: null, now: at(21) }));
      // a draft cannot be rewritten, only sent as it is
      await expect(t.admin.query(`UPDATE inquiry_post SET body = 'anders' WHERE id = $1`, [draft.id])).rejects.toThrow(/post_frozen/u);
      await expect(t.admin.query(`UPDATE inquiry_post SET author_id = $2 WHERE id = $1`, [draft.id, advisorId])).rejects.toThrow(/post_frozen/u);
      await inOrg(a.organizationId, (store) => store.discardDraft(draft.id));
      expect(await inOrg(a.organizationId, (store) => store.getPost(draft.id))).toBeUndefined();
    });

    it('never deletes an inquiry and changes only its done columns', async () => {
      const { inquiry } = await ask('Frage', { minute: 30 });
      await expect(t.admin.query(`DELETE FROM inquiry WHERE id = $1`, [inquiry.id])).rejects.toThrow(/inquiry_kept/u);
      await expect(t.admin.query(`UPDATE inquiry SET asking_side = 'advisor' WHERE id = $1`, [inquiry.id])).rejects.toThrow(/inquiry_frozen/u);
      await expect(t.admin.query(`UPDATE inquiry SET subject_kind = 'asset', subject_id = $2 WHERE id = $1`, [inquiry.id, advisorId])).rejects.toThrow(/inquiry_frozen/u);
      await expect(t.admin.query(`TRUNCATE inquiry CASCADE`)).rejects.toThrow(/inquiry_kept/u);
      // the application role may touch the done columns only
      await expect(inOrganization(t.app, a.organizationId, (client) => client.query(`UPDATE inquiry SET asked_by = $1 WHERE id = $2`, [advisorId, inquiry.id]))).rejects.toThrow(/permission denied/u);
      await inOrganization(t.app, a.organizationId, (client) => client.query(`UPDATE inquiry SET done_at = now(), done_by = $1 WHERE id = $2`, [advisorId, inquiry.id]));
      await expect(inOrganization(t.app, a.organizationId, (client) => client.query(`DELETE FROM inquiry WHERE id = $1`, [inquiry.id]))).rejects.toThrow(/permission denied/u);
    });

    it('refuses a post of 0 or more than 5000 characters and a subject kind or id on its own', async () => {
      const { inquiry } = await ask('Gültig', { minute: 31 });
      await expect(t.admin.query(`INSERT INTO inquiry_post (organization_id, inquiry_id, author_id, side, body, state, created_at) VALUES ($1, $2, $3, 'advisor', '', 'draft', now())`, [a.organizationId, inquiry.id, advisorId])).rejects.toThrow();
      await expect(t.admin.query(`INSERT INTO inquiry_post (organization_id, inquiry_id, author_id, side, body, state, created_at) VALUES ($1, $2, $3, 'advisor', $4, 'draft', now())`, [a.organizationId, inquiry.id, advisorId, 'x'.repeat(5001)])).rejects.toThrow();
      await expect(t.admin.query(`INSERT INTO inquiry (organization_id, asked_by, asking_side, subject_kind, created_at) VALUES ($1, $2, 'advisor', 'receipt', now())`, [a.organizationId, advisorId])).rejects.toThrow();
    });
  });

  describe('tenants', () => {
    it('shows an organization nothing of the inquiries of another and refuses a post across organizations', async () => {
      const { inquiry } = await ask('Nur für Alpha', { minute: 40 });
      expect(await inOrg(b.organizationId, (store) => store.get(inquiry.id, b.ownerUserId))).toBeUndefined();
      expect(await inOrg(b.organizationId, (store) => store.list(b.ownerUserId, { limit: 100 }))).toEqual([]);
      expect(await inOrg(b.organizationId, (store) => store.counts(b.ownerUserId, 'organization'))).toEqual({ unreadInquiries: 0, waiting: 0 });
      await expect(
        inOrg(b.organizationId, (store) => store.addPost({ inquiryId: inquiry.id, authorId: b.ownerUserId, side: 'organization', text: 'fremd', state: 'draft', grantId: null, now: at(41) })),
      ).rejects.toThrow();
      expect(await inOrg(a.organizationId, (store) => store.markRead(a.ownerUserId, inquiry.id, at(42)))).toBe(1);
      // marks and the notify gate are per organization too
      await inOrg(a.organizationId, (store) => store.setNotified('advisor', at(43)));
      expect(await inOrg(b.organizationId, (store) => store.lastNotified('advisor'))).toBeUndefined();
      expect((await inOrg(a.organizationId, (store) => store.lastNotified('advisor')))?.toISOString()).toBe(at(43).toISOString());
      // the application role cannot read posts without an organization bound
      await expect(t.app.query(`SELECT count(*) FROM inquiry_post`)).resolves.toMatchObject({ rows: [{ count: 0 }] });
    });
  });

  describe('subject labels', () => {
    it('resolves the label of a receipt and of an entry at read time, and does not find a thing of another organization', async () => {
      const receipt = (
        await t.admin.query<{ id: string }>(`INSERT INTO receipt (organization_id, created_by_actor_type, created_by_actor_id, supplier_name, document_number) VALUES ($1, 'user', 'u', 'Lieferant GmbH', 'R-17') RETURNING id`, [a.organizationId])
      ).rows[0]?.id as string;
      const entry = (await t.admin.query<{ id: string }>(`INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-03-01', 'Büromaterial März') RETURNING id`, [a.organizationId])).rows[0]?.id as string;
      const found = await inOrg(a.organizationId, (store) =>
        store.resolveSubjects([
          { kind: 'receipt', id: receipt },
          { kind: 'journal_entry', id: entry },
          { kind: 'invoice', id: receipt },
          { kind: 'asset', id: 'not-a-uuid' },
        ]),
      );
      expect([...found.entries()].sort()).toEqual([[`journal_entry:${entry}`, 'Büromaterial März'], [`receipt:${receipt}`, 'Lieferant GmbH R-17']]);
      expect((await inOrg(b.organizationId, (store) => store.resolveSubjects([{ kind: 'receipt', id: receipt }]))).size).toBe(0);
      const { inquiry } = await ask('Zum Beleg', { subject: { kind: 'receipt', id: receipt }, minute: 50 });
      expect(inquiry.subject).toMatchObject({ kind: 'receipt', id: receipt, label: 'Lieferant GmbH R-17' });
      // the label follows the thing
      await t.admin.query(`UPDATE receipt SET supplier_name = 'Neuer Name' WHERE id = $1`, [receipt]);
      expect((await inOrg(a.organizationId, (store) => store.list(a.ownerUserId, { limit: 100, subject: { kind: 'receipt', id: receipt } }))).map((row) => row.subject?.label)).toEqual(['Neuer Name R-17']);
      expect([...(await inOrg(a.organizationId, (store) => store.forSubjects(a.ownerUserId, 'receipt', [receipt, entry]))).entries()]).toEqual([[receipt, 1]]);
    });
  });

  describe('marks, filter and period', () => {
    const insert = async (table: string, columns: string, values: string, organizationId = a.organizationId): Promise<string> =>
      (await t.admin.query<{ id: string }>(`INSERT INTO ${table} (organization_id, ${columns}) VALUES ($1, ${values}) RETURNING id`, [organizationId])).rows[0]?.id as string;

    it('lists the things with an inquiry that is not done, capped, and nothing of another organization', async () => {
      const mine = await insert('receipt', `created_by_actor_type, created_by_actor_id, issue_date`, `'user', 'u', '2026-05-10'`);
      const finished = await insert('receipt', `created_by_actor_type, created_by_actor_id, issue_date`, `'user', 'u', '2026-05-11'`);
      await ask('offen', { subject: { kind: 'receipt', id: mine }, minute: 60 });
      const closed = await ask('erledigt', { subject: { kind: 'receipt', id: finished }, minute: 61 });
      await inOrg(a.organizationId, (store) => store.setDone(closed.inquiry.id, a.ownerUserId, at(62)));
      const found = await inOrg(a.organizationId, (store) => store.openSubjects(a.ownerUserId, 'receipt', 500));
      expect(found.ids).toContain(mine);
      expect(found.ids).not.toContain(finished);
      expect(found.capped).toBe(false);
      const capped = await inOrg(a.organizationId, (store) => store.openSubjects(a.ownerUserId, 'receipt', 1));
      expect(capped.ids).toHaveLength(1);
      expect(capped.capped).toBe(found.ids.length > 1);
      expect(await inOrg(b.organizationId, (store) => store.openSubjects(b.ownerUserId, 'receipt', 500))).toEqual({ ids: [], capped: false });
    });

    it('counts the open inquiries in a period by the date of the thing and keeps to the organization', async () => {
      const receipt = await insert('receipt', `created_by_actor_type, created_by_actor_id, issue_date`, `'user', 'u', '2026-07-15'`);
      const undated = await insert('receipt', `created_by_actor_type, created_by_actor_id`, `'user', 'u'`);
      const entry = await insert('journal_entry', `entry_date, description`, `'2026-07-31', 'Juli'`);
      const outside = await insert('journal_entry', `entry_date, description`, `'2026-08-01', 'August'`);
      await ask('Beleg', { subject: { kind: 'receipt', id: receipt }, minute: 70 });
      await ask('Ohne Datum', { subject: { kind: 'receipt', id: undated }, minute: 71 });
      await ask('Buchung', { subject: { kind: 'journal_entry', id: entry }, minute: 72 });
      await ask('Außerhalb', { subject: { kind: 'journal_entry', id: outside }, minute: 73 });
      await ask('Allgemein', { minute: 74 });
      const done = await ask('Erledigt', { subject: { kind: 'receipt', id: receipt }, minute: 75 });
      await inOrg(a.organizationId, (store) => store.setDone(done.inquiry.id, a.ownerUserId, at(76)));
      const found = await inOrg(a.organizationId, (store) => store.openInPeriod(a.ownerUserId, '2026-07-01', '2026-07-31', 20));
      expect(found.count).toBe(2);
      expect(found.inquiries.map((row) => row.firstText)).toEqual(['Buchung', 'Beleg']);
      expect((await inOrg(a.organizationId, (store) => store.openInPeriod(a.ownerUserId, '2026-07-01', '2026-07-31', 1))).inquiries).toHaveLength(1);
      expect((await inOrg(a.organizationId, (store) => store.openInPeriod(a.ownerUserId, '2026-07-01', '2026-07-31', 1))).count).toBe(2);
      expect(await inOrg(b.organizationId, (store) => store.openInPeriod(b.ownerUserId, '2026-07-01', '2026-07-31', 20))).toEqual({ count: 0, inquiries: [] });
    });

    it('filters the list by the time of the last activity, from inclusive and to exclusive', async () => {
      const early = await ask('Früh', { minute: 90 });
      const late = await ask('Spät', { minute: 95 });
      const ids = async (filter: Record<string, string>) => (await inOrg(a.organizationId, (store) => store.list(a.ownerUserId, { limit: 200, ...filter }))).map((row) => row.id);
      const iso = (minute: number) => at(minute).toISOString();
      const both = await ids({ from: iso(90), to: iso(96) });
      expect(both).toContain(early.inquiry.id);
      expect(both).toContain(late.inquiry.id);
      const onlyEarly = await ids({ from: iso(90), to: iso(95) });
      expect(onlyEarly).toContain(early.inquiry.id);
      expect(onlyEarly).not.toContain(late.inquiry.id);
      const onlyLate = await ids({ from: iso(91) });
      expect(onlyLate).toContain(late.inquiry.id);
      expect(onlyLate).not.toContain(early.inquiry.id);
    });

    it('filters the list by the side an inquiry waits for', async () => {
      const own = await ask('Wir fragen', { minute: 80 });
      const theirs = await ask('Sie fragen', { by: advisorId, side: 'advisor', minute: 81 });
      const ids = async (side: 'organization' | 'advisor') => (await inOrg(a.organizationId, (store) => store.list(a.ownerUserId, { limit: 200, waitingFor: side }))).map((row) => row.id);
      expect(await ids('organization')).toContain(theirs.inquiry.id);
      expect(await ids('organization')).not.toContain(own.inquiry.id);
      expect(await ids('advisor')).toContain(own.inquiry.id);
      expect(await ids('advisor')).not.toContain(theirs.inquiry.id);
    });
  });

  describe('mail marks', () => {
    it('finds the organizations with sent posts and mail settings, and counts what no mail covered', async () => {
      expect(await listInquiryMailOrganizations(t.db)).toEqual([]);
      await inOrganization(t.admin, a.organizationId, (client) =>
        client.query(`INSERT INTO mail_settings (organization_id, host, port, security, from_name, from_address) VALUES ($1, 'smtp.example.test', 587, 'starttls', 'Alpha', 'office@example.test')`, [a.organizationId]),
      );
      expect(await listInquiryMailOrganizations(t.db)).toEqual([a.organizationId]);
      const before = await inOrg(a.organizationId, (store) => store.pendingMail(at(1000), 'advisor'));
      expect(before.map((row) => row.email)).toEqual(['advisor@example.test']);
      expect(before[0]?.newPosts).toBeGreaterThan(3);
      await inOrg(a.organizationId, (store) => store.markMailed(advisorId, new Date(before[0]?.through ?? ''), at(1000)));
      expect(await inOrg(a.organizationId, (store) => store.pendingMail(at(1000), 'advisor'))).toEqual([]);
      // the owner side is its own list
      expect((await inOrg(a.organizationId, (store) => store.pendingMail(at(1000), 'organization'))).map((row) => row.email)).toEqual(['owner-a@example.test']);
      // a post after the mark is counted again; a member whose membership has ended or run out is not on the list
      const { inquiry } = await ask('Nach der Mail', { minute: 1001 });
      expect((await inOrg(a.organizationId, (store) => store.pendingMail(at(1002), 'advisor'))).map((row) => row.newPosts)).toEqual([1]);
      await inOrg(a.organizationId, (store) => store.markRead(advisorId, inquiry.id, at(1003)));
      expect(await inOrg(a.organizationId, (store) => store.pendingMail(at(1004), 'advisor'))).toEqual([]);
      await ask('Noch eine', { minute: 1005 });
      await t.admin.query(`UPDATE membership SET expires_at = $2 WHERE user_id = $1 AND organization_id = $3`, [advisorId, at(1006), a.organizationId]);
      expect(await inOrg(a.organizationId, (store) => store.pendingMail(at(1007), 'advisor'))).toEqual([]);
    });
  });

  describe('since the membership began and paging', () => {
    it('counts and mails only posts sent since the membership of the viewer began', async () => {
      const lateId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ('late@example.test', 'Spaeter Berater') RETURNING id`)).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, created_at) VALUES ($1, $2, 'advisor_books', $3)`, [a.organizationId, lateId, at(3000)]);
      const old = await ask('Vor der Einladung', { minute: 2999 });
      const fresh = await ask('Nach der Einladung', { minute: 3001 });
      const summaries = await inOrg(a.organizationId, (store) => store.list(lateId, { limit: 200 }));
      expect(summaries.find((row) => row.id === old.inquiry.id)?.unread).toBe(0);
      expect(summaries.find((row) => row.id === fresh.inquiry.id)?.unread).toBe(1);
      expect((await inOrg(a.organizationId, (store) => store.counts(lateId, 'advisor'))).unreadInquiries).toBe(1);
      expect((await inOrg(a.organizationId, (store) => store.pendingMail(at(3002), 'advisor'))).find((row) => row.userId === lateId)?.newPosts).toBe(1);
    });

    it('counts exactly what the list shows as unread and waiting, for either side and for a viewer with drafts and marks', async () => {
      const done = await ask('Erledigt', { minute: 4000 });
      await inOrg(a.organizationId, (store) => store.setDone(done.inquiry.id, a.ownerUserId, at(4001)));
      const read = await ask('Gelesen', { by: advisorId, side: 'advisor', minute: 4002 });
      await inOrg(a.organizationId, (store) => store.markRead(a.ownerUserId, read.inquiry.id, at(4003)));
      const onlyDraft = await ask('Nur Entwurf-Frage', { minute: 4004 });
      await inOrg(a.organizationId, (store) => store.addPost({ inquiryId: onlyDraft.inquiry.id, authorId: advisorId, side: 'advisor', text: 'Entwurf', state: 'draft', grantId: null, now: at(4005) }));
      for (const [viewer, side] of [[a.ownerUserId, 'organization'], [advisorId, 'advisor']] as const) {
        const rows = await inOrg(a.organizationId, (store) => store.list(viewer, { limit: 500 }));
        const counted = await inOrg(a.organizationId, (store) => store.counts(viewer, side));
        expect(counted).toEqual({
          unreadInquiries: rows.filter((row) => row.unread > 0).length,
          waiting: rows.filter((row) => row.state !== 'done' && row.lastPostSide !== null && row.lastPostSide !== side).length,
        });
      }
    });

    it('pages rows with the same activity time by id, skipping none', async () => {
      const made = [await ask('P1', { minute: 4000 }), await ask('P2', { minute: 4000 }), await ask('P3', { minute: 4000 })].map((row) => row.inquiry.id);
      const first = await inOrg(a.organizationId, (store) => store.list(a.ownerUserId, { limit: 2, before: at(4001).toISOString() }));
      const last = first.at(-1);
      const second = await inOrg(a.organizationId, (store) => store.list(a.ownerUserId, { limit: 2, before: last?.activityAt, beforeId: last?.id }));
      const got = [...first, ...second].map((row) => row.id).filter((id) => made.includes(id));
      expect([...got].sort()).toEqual([...made].sort());
    });
  });
});
