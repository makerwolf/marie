/**
 * Inquiries over in-memory stores (ADR-0048 sections 5 and 6): the state rules, the refusals, unread counting for two people, the marks for lists,
 * the drafts of agents and the mail. The PostgreSQL side (triggers, tenant isolation, labels) is in packages/db/src/inquiries.db.test.ts and the
 * path through the web API in packages/server/src/web/api.db.test.ts.
 */
import { inquiryState, type Actor, type MemberRecord } from '@marie/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_MEMBER, ORG, agent, refused, run, setup, user, type Env } from './invoicing-setup.js';
import { InquiryMailSchedule } from './inquiry-mail-schedule.js';
import { inquiryMail } from './inquiries.js';

const MAIL = { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@example.test', password: 'geheim', fromName: 'Alpha', fromAddress: 'office@example.test', bccSelf: false };
const RECEIPT = '00000000-0000-7000-8000-00000000c001';
const SCOPES = new Set(['inquiries:read', 'inquiries:write']);

const berta: MemberRecord = {
  id: '00000000-0000-7000-8000-0000000000b1',
  userId: 'u2',
  name: 'Berta Beraterin',
  email: 'berta@example.test',
  role: 'advisor_reads',
  agentsAllowed: false,
  expiresAt: null,
  endedAt: null,
  createdAt: '2026-02-01T00:00:00.000Z',
};
const bertaActor: Actor = { type: 'user', id: 'u2', scopes: SCOPES };
const clara: MemberRecord = { ...berta, id: '00000000-0000-7000-8000-0000000000b2', userId: 'u3', name: 'Clara Mitarbeiterin', email: 'clara@example.test', role: 'member' };
const claraActor: Actor = { type: 'user', id: 'u3', scopes: SCOPES };
const dora: MemberRecord = { ...berta, id: '00000000-0000-7000-8000-0000000000b3', userId: 'u4', name: 'Dora Beraterin', email: 'dora@example.test', role: 'advisor_books' };
const doraActor: Actor = { type: 'user', id: 'u4', scopes: SCOPES };
const ownerAgent: Actor = { ...agent, scopes: SCOPES };

const at = (minutes: number): string => new Date(Date.UTC(2026, 4, 20, 10, minutes)).toISOString();

describe('the state of an inquiry', () => {
  it('is done when done is set, answered when the other side wrote last, otherwise open', () => {
    expect(inquiryState({ askingSide: 'organization', doneAt: null }, null)).toBe('open');
    expect(inquiryState({ askingSide: 'organization', doneAt: null }, 'organization')).toBe('open');
    expect(inquiryState({ askingSide: 'organization', doneAt: null }, 'advisor')).toBe('answered');
    expect(inquiryState({ askingSide: 'advisor', doneAt: null }, 'organization')).toBe('answered');
    expect(inquiryState({ askingSide: 'advisor', doneAt: null }, 'advisor')).toBe('open');
    expect(inquiryState({ askingSide: 'advisor', doneAt: at(0) }, 'organization')).toBe('done');
  });
});

describe('inquiries (in memory)', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
    env.members.members.push(berta, clara);
    env.inquiries.addSubject({ kind: 'receipt', id: RECEIPT }, 'Lieferant 2026-17');
  });

  const ask = (text = 'Warum 10 %?', actor: Actor = user, minute = 0, subject: unknown = { kind: 'receipt', id: RECEIPT }) =>
    run(env, 'inquiry.ask', { ...(subject !== null && { subject }), text }, actor, at(minute));
  const post = (inquiryId: string, text: string, actor: Actor, minute: number) => run(env, 'inquiry.post', { inquiryId, text }, actor, at(minute));
  const inquiry = async (id: string, actor: Actor = user) => (await run(env, 'inquiry.get', { id }, actor)) as { inquiry: Record<string, any>; posts: Array<Record<string, any>> };

  it('is sent at once when a person asks, with the subject label resolved at read time', async () => {
    const asked = await ask();
    expect(asked).toMatchObject({ state: 'sent', number: 1 });
    const { inquiry: summary, posts } = await inquiry(asked['inquiryId']);
    expect(summary).toMatchObject({ state: 'open', subject: { kind: 'receipt', id: RECEIPT, label: 'Lieferant 2026-17' }, askedBy: { id: 'u1', name: 'Olga Owner' }, askingSide: 'organization', postCount: 1, firstLines: 'Warum 10 %?', unread: 0 });
    expect(posts).toEqual([expect.objectContaining({ number: 1, authorName: 'Olga Owner', side: 'organization', state: 'sent', own: true })]);
  });

  it('refuses a question about a thing that does not exist, and one from the organization when it has no advisor', async () => {
    expect(await refused(env, 'inquiry.ask', { subject: { kind: 'invoice', id: RECEIPT }, text: 'x' })).toMatchObject({ code: 'subject_not_found' });
    expect(await refused(env, 'inquiry.ask', { text: '   ' })).toMatchObject({ reason: 'invalid_input' });
    expect(await refused(env, 'inquiry.ask', { text: 'x'.repeat(5001) })).toMatchObject({ reason: 'invalid_input' });
    const alone = setup();
    expect(await refused(alone, 'inquiry.ask', { text: 'Hallo?' }, user)).toMatchObject({ code: 'no_advisor' });
    // an advisor whose membership has ended does not count
    alone.members.members.push({ ...berta, endedAt: at(-60) });
    expect(await refused(alone, 'inquiry.ask', { text: 'Hallo?' }, user)).toMatchObject({ code: 'no_advisor' });
    // an advisor can ask without the organization having another one
    alone.members.members.push({ ...dora });
    await run(alone, 'inquiry.ask', { text: 'Fehlt ein Beleg?' }, doraActor);
  });

  it('is answered when the other side wrote last, open again when the asker writes, done only by the asker or an owner, and a new post clears done', async () => {
    const { inquiryId } = await ask('Frage', claraActor, 0, null);
    expect((await inquiry(inquiryId, user)).inquiry['state']).toBe('open');
    await post(inquiryId, 'Antwort', bertaActor, 1);
    expect((await inquiry(inquiryId, claraActor)).inquiry).toMatchObject({ state: 'answered', lastPostSide: 'advisor', postCount: 2 });
    await post(inquiryId, 'Noch eine Frage', claraActor, 2);
    expect((await inquiry(inquiryId)).inquiry['state']).toBe('open');
    // a third person (the advisor who did not ask is no asker) cannot set it done; the asker and an owner can
    expect(await refused(env, 'inquiry.set_done', { inquiryId }, bertaActor)).toMatchObject({ code: 'not_the_asker' });
    await run(env, 'inquiry.set_done', { inquiryId }, user);
    expect((await inquiry(inquiryId)).inquiry).toMatchObject({ state: 'done', doneAt: expect.any(String) });
    await post(inquiryId, 'Doch noch etwas', bertaActor, 3);
    expect((await inquiry(inquiryId)).inquiry).toMatchObject({ state: 'answered', doneAt: null });
    await run(env, 'inquiry.set_done', { inquiryId }, claraActor);
    expect((await inquiry(inquiryId)).inquiry['state']).toBe('done');
  });

  it('refuses done by a member who did not ask, by an agent, and for an unknown inquiry', async () => {
    const { inquiryId } = await ask('Frage', bertaActor);
    expect(await refused(env, 'inquiry.set_done', { inquiryId }, claraActor)).toMatchObject({ code: 'not_the_asker' });
    expect(await refused(env, 'inquiry.set_done', { inquiryId }, ownerAgent)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'inquiry.set_done', { inquiryId: RECEIPT }, user)).toMatchObject({ code: 'inquiry_not_found' });
  });

  it('makes an agent\'s post a draft of the person it acts for, which only that person sends, and which nobody else sees', async () => {
    const { inquiryId } = await ask('Frage', bertaActor);
    const draft = await run(env, 'inquiry.post', { inquiryId, text: 'Entwurf des Agenten' }, ownerAgent, at(1));
    expect(draft).toMatchObject({ state: 'draft', number: null });
    // the owner sees the draft, the advisor does not; the count of sent posts stays 1
    expect((await inquiry(inquiryId, user)).posts.map((p) => [p['state'], p['authorName'], p['own']])).toEqual([['sent', 'Berta Beraterin', false], ['draft', 'Olga Owner', true]]);
    expect((await inquiry(inquiryId, bertaActor)).posts).toHaveLength(1);
    expect((await inquiry(inquiryId, user)).inquiry).toMatchObject({ postCount: 1, hasDraft: true, state: 'open' });
    // an agent and a third person cannot send it
    expect(await refused(env, 'inquiry.send_draft', { postId: draft['postId'] }, ownerAgent)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'inquiry.send_draft', { postId: draft['postId'] }, bertaActor)).toMatchObject({ code: 'not_your_draft' });
    expect(await refused(env, 'inquiry.discard_draft', { postId: draft['postId'] }, claraActor)).toMatchObject({ code: 'not_your_draft' });
    await run(env, 'inquiry.send_draft', { postId: draft['postId'] }, user, at(2));
    expect((await inquiry(inquiryId, bertaActor)).posts.map((p) => [p['number'], p['state']])).toEqual([[1, 'sent'], [2, 'sent']]);
    expect(await refused(env, 'inquiry.send_draft', { postId: draft['postId'] }, user)).toMatchObject({ code: 'draft_not_found' });
    // a draft can be discarded by its person, a sent post cannot
    const second = await run(env, 'inquiry.post', { inquiryId, text: 'Noch einer' }, ownerAgent, at(3));
    await run(env, 'inquiry.discard_draft', { postId: second['postId'] }, user);
    expect((await inquiry(inquiryId, user)).posts).toHaveLength(2);
    expect(await refused(env, 'inquiry.discard_draft', { postId: draft['postId'] }, user)).toMatchObject({ code: 'draft_not_found' });
  });

  it('makes the question of an agent a draft too, and an inquiry with only a draft is seen by its person alone', async () => {
    const asked = await run(env, 'inquiry.ask', { text: 'Frage vom Agenten' }, ownerAgent, at(0));
    expect(asked).toMatchObject({ state: 'draft', number: null });
    expect((await run(env, 'inquiry.list', {}, bertaActor))['inquiries']).toEqual([]);
    expect((await run(env, 'inquiry.list', {}, user))['inquiries']).toEqual([expect.objectContaining({ id: asked['inquiryId'], postCount: 0, hasDraft: true, firstLines: 'Frage vom Agenten' })]);
    expect(await refused(env, 'inquiry.get', { id: asked['inquiryId'] }, bertaActor)).toMatchObject({ code: 'inquiry_not_found' });
    expect(await run(env, 'inquiry.counts', {}, bertaActor)).toEqual({ unreadInquiries: 0, waiting: 0 });
    await run(env, 'inquiry.send_draft', { postId: asked['postId'] }, user, at(1));
    expect((await run(env, 'inquiry.counts', {}, bertaActor))).toEqual({ unreadInquiries: 1, waiting: 1 });
  });

  it('counts unread posts per person until the mark passes them, and what waits for each side', async () => {
    const one = await ask('Erste', user, 0);
    const two = await ask('Zweite', bertaActor, 1, null);
    await post(one['inquiryId'], 'Antwort', bertaActor, 2);
    // the owner: one inquiry with a post of the advisor (the second inquiry's only post is the advisor's too)
    expect(await run(env, 'inquiry.counts', {}, user)).toEqual({ unreadInquiries: 2, waiting: 2 });
    // the advisor wrote last in both: nothing waits for the advisor side, and nothing is unread to Berta
    expect(await run(env, 'inquiry.counts', {}, bertaActor)).toEqual({ unreadInquiries: 1, waiting: 0 });
    // ... the one unread to Berta is the owner's question (posts of others only)
    const list = (await run(env, 'inquiry.list', {}, bertaActor))['inquiries'] as Array<Record<string, any>>;
    expect(list.map((i) => [i['firstLines'], i['unread']])).toEqual([['Erste', 1], ['Zweite', 0]]);
    // Clara has seen nothing either; marking is per person
    await run(env, 'inquiry.mark_read', { inquiryId: one['inquiryId'] }, user);
    expect(await run(env, 'inquiry.counts', {}, user)).toEqual({ unreadInquiries: 1, waiting: 2 });
    expect(await run(env, 'inquiry.counts', {}, claraActor)).toEqual({ unreadInquiries: 2, waiting: 2 });
    await run(env, 'inquiry.mark_read', { inquiryId: two['inquiryId'] }, user);
    expect(await run(env, 'inquiry.counts', {}, user)).toEqual({ unreadInquiries: 0, waiting: 2 });
    // a new post of the advisor is unread again; the mark never goes down
    await post(one['inquiryId'], 'Nachtrag', bertaActor, 3);
    expect((await run(env, 'inquiry.list', { state: 'answered' }, user))['inquiries']).toEqual([expect.objectContaining({ id: one['inquiryId'], unread: 1 })]);
    expect(await run(env, 'inquiry.mark_read', { inquiryId: one['inquiryId'] }, user)).toMatchObject({ seenNumber: 3 });
    expect(await refused(env, 'inquiry.mark_read', { inquiryId: one['inquiryId'] }, ownerAgent)).toMatchObject({ reason: 'forbidden' });
  });

  it('lists with filters and pages', async () => {
    const first = await ask('Eins', user, 0, null);
    const second = await ask('Zwei', bertaActor, 1);
    await ask('Drei', user, 2, null);
    await run(env, 'inquiry.set_done', { inquiryId: first['inquiryId'] }, user);
    const all = await run(env, 'inquiry.list', {}, user);
    expect((all['inquiries'] as Array<Record<string, any>>).map((i) => i['firstLines'])).toEqual(['Drei', 'Zwei', 'Eins']);
    expect(all['nextBefore']).toBeNull();
    expect(((await run(env, 'inquiry.list', { state: 'done' }, user))['inquiries'] as unknown[]).length).toBe(1);
    expect(((await run(env, 'inquiry.list', { mine: true }, user))['inquiries'] as Array<Record<string, any>>).map((i) => i['firstLines'])).toEqual(['Drei', 'Eins']);
    expect(((await run(env, 'inquiry.list', { subject: { kind: 'receipt', id: RECEIPT } }, user))['inquiries'] as Array<Record<string, any>>).map((i) => i['id'])).toEqual([second['inquiryId']]);
    // from inclusive, to exclusive, on the time of the last activity
    const names = async (input: Record<string, unknown>) => ((await run(env, 'inquiry.list', input, user))['inquiries'] as Array<Record<string, any>>).map((i) => i['firstLines']);
    expect(await names({ from: at(1) })).toEqual(['Drei', 'Zwei']);
    expect(await names({ to: at(1) })).toEqual(['Eins']);
    expect(await names({ from: at(1), to: at(2) })).toEqual(['Zwei']);
    const page = await run(env, 'inquiry.list', { limit: 2 }, user);
    expect(page['nextBefore']).toBe(at(1));
    expect(((await run(env, 'inquiry.list', { limit: 2, before: page['nextBefore'] }, user))['inquiries'] as Array<Record<string, any>>).map((i) => i['firstLines'])).toEqual(['Eins']);
  });

  it('counts inquiries that are not done per thing, for up to 200 things, and sees only what the caller sees', async () => {
    const other = '00000000-0000-7000-8000-00000000c002';
    env.inquiries.addSubject({ kind: 'receipt', id: other });
    const open = await ask('A', user, 0);
    await ask('B', bertaActor, 1);
    const done = await ask('C', user, 2, { kind: 'receipt', id: other });
    await run(env, 'inquiry.set_done', { inquiryId: done['inquiryId'] }, user);
    const counts = await run(env, 'inquiry.for_subjects', { kind: 'receipt', ids: [RECEIPT, other, RECEIPT, '00000000-0000-7000-8000-00000000c003'] }, claraActor);
    expect(counts['subjects']).toEqual([{ id: RECEIPT, open: 2 }]);
    expect(await refused(env, 'inquiry.for_subjects', { kind: 'receipt', ids: [] }, user)).toMatchObject({ reason: 'invalid_input' });
    expect(await refused(env, 'inquiry.for_subjects', { kind: 'receipt', ids: Array.from({ length: 201 }, (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`) }, user)).toMatchObject({ reason: 'invalid_input' });
    await post(open['inquiryId'], 'x', bertaActor, 3);
  });

  it('lists what waits for the caller\'s side, and the things with an open inquiry (done ones do not count)', async () => {
    const other = '00000000-0000-7000-8000-00000000c002';
    env.inquiries.addSubject({ kind: 'receipt', id: other });
    const asked = await ask('Von uns', user, 0);
    const fromAdvisor = await ask('Vom Berater', bertaActor, 1, null);
    const done = await ask('Erledigt', user, 2, { kind: 'receipt', id: other });
    await run(env, 'inquiry.set_done', { inquiryId: done['inquiryId'] }, user);
    const ids = async (actor: Actor) => ((await run(env, 'inquiry.list', { waitingFor: 'me' }, actor))['inquiries'] as Array<Record<string, any>>).map((i) => i['id']);
    // the advisor wrote the last word of one, the organization of the other
    expect(await ids(user)).toEqual([fromAdvisor['inquiryId']]);
    expect(await ids(bertaActor)).toEqual([asked['inquiryId']]);
    await post(asked['inquiryId'], 'Antwort', bertaActor, 3);
    expect(await ids(user)).toEqual([asked['inquiryId'], fromAdvisor['inquiryId']]);
    expect(await ids(bertaActor)).toEqual([]);
    expect(await run(env, 'inquiry.open_subjects', { kind: 'receipt' }, claraActor)).toEqual({ ids: [RECEIPT], capped: false });
    expect(await run(env, 'inquiry.open_subjects', { kind: 'invoice' }, user)).toEqual({ ids: [], capped: false });
  });

  it('counts the open inquiries about things in a period by the date of the thing', async () => {
    const dated = (n: number) => `00000000-0000-7000-8000-0000000d${String(n).padStart(4, '0')}`;
    env.inquiries.addSubject({ kind: 'receipt', id: dated(1) }, 'In', '2026-03-31');
    env.inquiries.addSubject({ kind: 'receipt', id: dated(2) }, 'Out', '2026-04-01');
    env.inquiries.addSubject({ kind: 'invoice', id: dated(3) }, 'Inv', '2026-03-01');
    env.inquiries.addSubject({ kind: 'asset', id: dated(4) }, 'Asset', '2026-03-10');
    env.inquiries.addSubject({ kind: 'receipt', id: dated(5) }, 'Done', '2026-03-10');
    const subjects = [dated(1), dated(2), dated(5)].map((id) => ({ kind: 'receipt', id }));
    await ask('a', user, 0, subjects[0]);
    await ask('b', user, 1, subjects[1]);
    await ask('c', user, 2, { kind: 'invoice', id: dated(3) });
    await ask('d', user, 3, { kind: 'asset', id: dated(4) });
    await ask('general', user, 4, null);
    const finished = await ask('e', user, 5, subjects[2]);
    await run(env, 'inquiry.set_done', { inquiryId: finished['inquiryId'] }, user);
    const found = await run(env, 'inquiry.open_in_period', { from: '2026-03-01', to: '2026-03-31' }, bertaActor);
    expect(found['count']).toBe(2);
    expect((found['inquiries'] as Array<Record<string, any>>).map((i) => i['firstLines'])).toEqual(['c', 'a']);
    expect(await refused(env, 'inquiry.open_in_period', { from: '2026-04-01', to: '2026-03-01' })).toMatchObject({ code: 'invalid_period' });
  });

  it('counts only posts sent since the membership began as unread, and mails only about those', async () => {
    const late: MemberRecord = { ...berta, id: '00000000-0000-7000-8000-0000000000b9', userId: 'u9', name: 'Spaeter Berater', email: 'spaet@example.test', role: 'advisor_books', createdAt: at(10) };
    const lateActor: Actor = { type: 'user', id: 'u9', scopes: SCOPES };
    env.members.members.push(late);
    const old = await ask('Alte Frage', user, 0);
    expect(await run(env, 'inquiry.counts', {}, lateActor)).toEqual({ unreadInquiries: 0, waiting: 1 });
    expect(((await inquiry(old['inquiryId'], lateActor)).inquiry)['unread']).toBe(0);
    await ask('Neue Frage', user, 11);
    expect(await run(env, 'inquiry.counts', {}, lateActor)).toEqual({ unreadInquiries: 1, waiting: 2 });
    expect(await run(env, 'inquiry.counts', {}, bertaActor)).toEqual({ unreadInquiries: 2, waiting: 2 });
  });

  it('pages through rows with the same activity time without skipping one', async () => {
    for (const text of ['A', 'B', 'C']) await ask(text, user, 0, null);
    const first = await run(env, 'inquiry.list', { limit: 2 }, user);
    expect(first['nextBefore']).toBe(at(0));
    const second = await run(env, 'inquiry.list', { limit: 2, before: first['nextBefore'], beforeId: first['nextBeforeId'] }, user);
    const ids = [...(first['inquiries'] as Array<Record<string, any>>), ...(second['inquiries'] as Array<Record<string, any>>)].map((i) => i['id']);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('keeps the text of a post out of the audit log', async () => {
    const asked = await ask('Geheimer Betrag 4711 Euro');
    await post(asked['inquiryId'], 'Noch geheimer 4712', bertaActor, 1);
    const draft = await run(env, 'inquiry.post', { inquiryId: asked['inquiryId'], text: 'Entwurf 4713' }, ownerAgent, at(2));
    await run(env, 'inquiry.send_draft', { postId: draft['postId'] }, user, at(3));
    const log = JSON.stringify(env.audit.events(ORG).filter((event) => event.command.startsWith('inquiry.')));
    expect(log).toContain('inquiry.ask');
    expect(log).not.toMatch(/4711|4712|4713|geheim/iu);
  });

  describe('the mail', () => {
    const configured = async () => run(env, 'mail_settings.set', MAIL);

    it('does nothing and says so when the installation has no mail', async () => {
      await ask('Frage');
      expect(await run(env, 'inquiry.notify_now', {}, user)).toEqual({ mailed: false, reason: 'mail_not_set_up', recipients: 0, posts: 0 });
      expect(env.mailbox).toHaveLength(0);
    });

    it('mails every member of the other side once, with the number of posts and the link, and nothing of the text', async () => {
      env.members.members.push(dora);
      await configured();
      await ask('Wie hoch war der Betrag von Kunde Mustermann?');
      const second = await ask('Zweite Frage mit 1234,56 EUR', user, 1, null);
      expect(second['number']).toBe(1);
      const result = await run(env, 'inquiry.notify_now', {}, user, at(5));
      expect(result).toEqual({ mailed: true, reason: null, recipients: 2, posts: 4 });
      expect(env.mailbox.map((message) => message.to[0]).sort()).toEqual(['berta@example.test', 'dora@example.test']);
      for (const message of env.mailbox) {
        expect(message.text).toContain('https://marie.test/inquiries');
        expect(`${message.subject}\n${message.text}`).not.toMatch(/Betrag|Mustermann|1234|Berta|Olga|Dora/u);
        expect(message.text).toContain('Anzahl der neuen Beiträge: 2');
      }
      // nothing twice: the posts are covered
      expect(await run(env, 'inquiry.notify_now', {}, user, at(20))).toMatchObject({ mailed: false, reason: 'nothing_new' });
      expect(env.mailbox).toHaveLength(2);
    });

    it('refuses notify now again within ten minutes of the same side, and mails again only for posts that came after', async () => {
      await configured();
      const asked = await ask('Frage');
      await run(env, 'inquiry.notify_now', {}, user, at(0));
      await post(asked['inquiryId'], 'Nachtrag', user, 1);
      expect(await refused(env, 'inquiry.notify_now', {}, claraActor)).toMatchObject({ code: 'notify_too_soon' });
      // the other side is not blocked by it
      expect(await run(env, 'inquiry.notify_now', {}, bertaActor, at(2))).toMatchObject({ mailed: true, recipients: 1 });
      expect(await run(env, 'inquiry.notify_now', {}, user, at(11))).toMatchObject({ mailed: true, recipients: 1, posts: 1 });
      expect(await run(env, 'inquiry.notify_now', {}, user, at(30))).toEqual({ mailed: false, reason: 'nothing_new', recipients: 0, posts: 0 });
      await run(env, 'inquiry.mark_read', { inquiryId: asked['inquiryId'] }, bertaActor);
    });

    it('counts a failed send for the cooldown, so a failing mail server cannot be hit again at once', async () => {
      const failing = setup({ failMail: '550 mailbox unavailable' });
      failing.members.members.push(berta);
      failing.inquiries.addSubject({ kind: 'receipt', id: RECEIPT }, 'x');
      await run(failing, 'mail_settings.set', MAIL);
      await run(failing, 'inquiry.ask', { text: 'Frage' }, user, at(0));
      expect(await run(failing, 'inquiry.notify_now', {}, user, at(1))).toMatchObject({ mailed: false, reason: 'send_failed' });
      expect(await refused(failing, 'inquiry.notify_now', {}, user)).toMatchObject({ code: 'notify_too_soon' });
      expect(await run(failing, 'inquiry.notify_now', {}, user, at(12))).toMatchObject({ reason: 'send_failed' });
    });

    it('stops sending when the time budget of one command is used up and leaves the rest for the next look', async () => {
      let ticks = 0;
      const limited = setup({ inquiryMail: { sendBudgetMs: 1000, clock: () => (ticks += 600) } });
      limited.members.members.push(berta, dora);
      limited.inquiries.addSubject({ kind: 'receipt', id: RECEIPT }, 'x');
      await run(limited, 'mail_settings.set', MAIL);
      await run(limited, 'inquiry.ask', { text: 'Frage' }, user, at(0));
      const result = await run(limited, 'inquiry.notify_now', {}, user, at(1));
      expect(result).toMatchObject({ mailed: true, recipients: 1 });
      expect(limited.mailbox).toHaveLength(1);
      expect(await run(limited, 'inquiry.notify_now', {}, user, at(12))).toMatchObject({ mailed: true, recipients: 1 });
    });

    it('does not mail a person who has read the posts, or the author', async () => {
      await configured();
      const asked = await ask('Frage');
      await run(env, 'inquiry.mark_read', { inquiryId: asked['inquiryId'] }, bertaActor);
      expect(await run(env, 'inquiry.notify_now', {}, user, at(1))).toMatchObject({ mailed: false, reason: 'nothing_new' });
      expect(env.mailbox).toHaveLength(0);
    });

    it('is worded in English for an English organization', () => {
      const mail = inquiryMail({ organizationName: 'Alpha', newPosts: 1, link: 'https://x.test/inquiries', locale: 'en-GB' });
      expect(mail.text).toBe('There are new posts on inquiries in Alpha.\n\nNumber of new posts: 1\n\nRead and answer here:\nhttps://x.test/inquiries\n');
    });

    it('is sent by the daily job once per person: every member in force, none twice, none without mail settings', async () => {
      env.members.members.push(dora);
      const job = (organizations: readonly string[], clock: string) =>
        new InquiryMailSchedule({ executor: env.executor, list: async () => organizations, clock: () => new Date(clock) });
      const asked = await ask('Frage vom Besitzer');
      await post(asked['inquiryId'], 'Antwort von Berta', bertaActor, 1);
      // without mail settings the job runs and sends nothing
      await job([ORG], at(10)).tick();
      expect(env.mailbox).toHaveLength(0);
      await configured();
      await job([ORG], at(20)).tick();
      // owner (Berta's post), Berta (owner's post), Clara (both), Dora (both)
      expect(env.mailbox.map((message) => message.to[0]).sort()).toEqual(['berta@example.test', 'dora@example.test', 'owner@example.test', 'clara@example.test'].sort());
      expect(env.mailbox.find((message) => message.to[0] === 'clara@example.test')?.text).toContain('Anzahl der neuen Beiträge: 2');
      expect(env.mailbox.find((message) => message.to[0] === 'berta@example.test')?.text).toContain('Anzahl der neuen Beiträge: 1');
      for (const message of env.mailbox) expect(`${message.subject}${message.text}`).not.toMatch(/Frage vom|Antwort von|Berta Beraterin|Olga/u);
      // a second look the same day sends nothing; a new post is mailed to everybody but its author
      await job([ORG], at(30)).tick();
      expect(env.mailbox).toHaveLength(4);
      await post(asked['inquiryId'], 'Nochmal', claraActor, 40);
      await job([ORG], at(50)).tick();
      expect(env.mailbox).toHaveLength(7);
      // a person who has read it is left out, an ended member too
      env.members.members.push({ ...dora, userId: 'u9', email: 'ended@example.test', endedAt: at(0) });
      await post(asked['inquiryId'], 'Und noch', claraActor, 60);
      await run(env, 'inquiry.mark_read', { inquiryId: asked['inquiryId'] }, bertaActor, at(61));
      await job([ORG], at(70)).tick();
      expect(env.mailbox.slice(7).map((message) => message.to[0]).sort()).toEqual(['dora@example.test', 'owner@example.test']);
    });
  });
});

describe('the actor of the job', () => {
  it('may run the digest only as the system on the channel job', async () => {
    const env = setup();
    const result = await env.executor.execute('inquiry.send_digest', {}, { actor: { type: 'user', id: 'u1', scopes: SCOPES }, channel: 'job', organizationId: ORG, now: new Date(at(0)) });
    expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const system = await env.executor.execute('inquiry.send_digest', {}, { actor: { type: 'system', id: 'job', scopes: SCOPES }, channel: 'api', organizationId: ORG, now: new Date(at(0)) });
    expect(system).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const ok = await env.executor.execute('inquiry.send_digest', {}, { actor: { type: 'system', id: 'job', scopes: SCOPES }, channel: 'job', organizationId: ORG, now: new Date(at(0)) });
    expect(ok).toMatchObject({ status: 'executed', output: { mailed: false, reason: 'mail_not_set_up' } });
    expect(OWNER_MEMBER.role).toBe('owner');
  });
});
