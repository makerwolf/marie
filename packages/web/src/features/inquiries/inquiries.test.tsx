import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'members:read', 'members:write', 'agents:read', 'inquiries:read', 'inquiries:write'];
const ADVISOR_SCOPES = ['ledger:read', 'receipts:read', 'inquiries:read', 'inquiries:write'];
const MEMBER = { id: 'm-0', userId: 'u-1', name: 'Maria Muster', email: 'maria@example.test', role: 'owner', agentsAllowed: true, expiresAt: null, endedAt: null, createdAt: '2026-01-01T08:00:00.000Z', lastActiveAt: null, unseenCount: 0, unseenCapped: false };
const ADVISOR = { ...MEMBER, id: 'm-1', userId: 'u-2', name: 'Berta Beraterin', email: 'berta@kanzlei.test', role: 'advisor_reads' };

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 'q-1',
  state: 'open',
  subject: { kind: 'journal_entry', id: 'e-1', label: 'Büromaterial März' },
  askedBy: { id: 'u-1', name: 'Maria Muster' },
  askingSide: 'organization',
  createdAt: '2026-12-01T09:00:00.000Z',
  doneAt: null,
  firstLines: 'Warum 10 %?',
  postCount: 1,
  lastPostAt: '2026-12-01T09:00:00.000Z',
  lastPostSide: 'organization',
  unread: 0,
  hasDraft: false,
  activityAt: '2026-12-01T09:00:00.000Z',
  ...overrides,
});
const post = (overrides: Record<string, unknown> = {}) => ({ id: 'p-1', number: 1, authorName: 'Maria Muster', side: 'organization', text: 'Warum 10 %?', state: 'sent', createdAt: '2026-12-01T09:00:00.000Z', sentAt: '2026-12-01T09:00:00.000Z', own: true, ...overrides });

function routes(options: { role?: 'owner' | 'advisor_reads'; scopes?: string[]; members?: unknown[] } = {}, overrides: Record<string, Handler> = {}) {
  const role = options.role ?? 'owner';
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ role, scopes: options.scopes ?? (role === 'owner' ? SCOPES : ADVISOR_SCOPES) })),
    'POST /api/commands/member.list': () => ok({ members: options.members ?? [MEMBER, ADVISOR], invitations: [] }),
    'POST /api/commands/inquiry.counts': () => ok({ unreadInquiries: 0, waiting: 0 }),
    'POST /api/commands/inquiry.list': () => ok({ inquiries: [], nextBefore: null, nextBeforeId: null }),
    ...overrides,
  });
}

describe('the panel "Rückfragen" on a thing', () => {
  it('lists the inquiries about the thing and asks the tax advisor with the words of the organization side', async () => {
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.list': () => ok({ inquiries: [summary({ state: 'answered', lastPostSide: 'advisor', unread: 1 })], nextBefore: null, nextBeforeId: null }),
          'POST /api/commands/inquiry.ask': () => ok({ inquiryId: 'q-2', postId: 'p-2', state: 'sent', number: 1 }),
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/journal/e-1');
    const panel = await screen.findByTestId('inquiry-panel');
    const row = await within(panel).findByTestId('inquiry-row');
    expect(within(row).getByText('beantwortet')).toBeInTheDocument();
    expect(within(row).getByText('Gefragt von Maria Muster am 01.12.2026')).toHaveAttribute('href', '/inquiries/q-1');
    expect(within(row).getByText('Warum 10 %?')).toBeInTheDocument();
    expect(within(row).getByText('1 neuer Beitrag')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.list')[0]?.body).toMatchObject({ subject: { kind: 'journal_entry', id: 'e-1' } });

    await user.click(within(panel).getByRole('button', { name: 'Steuerberatung fragen' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Senden' }));
    expect(within(dialog).getByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.ask')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Ihre Frage'), 'Was ist mit dem Vorsteuerabzug?');
    await user.click(within(dialog).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.ask')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/inquiry.ask')[0]?.body).toEqual({ text: 'Was ist mit dem Vorsteuerabzug?', subject: { kind: 'journal_entry', id: 'e-1' } });
    expect(await screen.findByText('Ihre Rückfrage ist gesendet.')).toBeInTheDocument();
    // the list is read again
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.list').length).toBeGreaterThan(1));
  });

  it('says "Rückfrage stellen" on the tax advisor side and never asks for the members list', async () => {
    const api = mockApi(routes({ role: 'advisor_reads' }));
    renderApp('/journal/e-1');
    const panel = await screen.findByTestId('inquiry-panel');
    expect(within(panel).getByRole('button', { name: 'Rückfrage stellen' })).toBeInTheDocument();
    expect(await within(panel).findByText('Zu dieser Sache gibt es noch keine Rückfrage.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.list')).toHaveLength(0);
  });

  it('says it in English', async () => {
    mockApi(routes());
    renderApp('/journal/e-1', { locale: 'en' });
    const panel = await screen.findByTestId('inquiry-panel');
    expect(within(panel).getByRole('button', { name: 'Ask the tax advisor' })).toBeInTheDocument();
    expect(await within(panel).findByText('There is no inquiry about this yet.')).toBeInTheDocument();
  });

  it('without a tax advisor shows one sentence and the way to "Personen" instead of the button', async () => {
    mockApi(routes({ members: [MEMBER] }));
    renderApp('/journal/e-1');
    const note = await screen.findByTestId('inquiry-no-advisor');
    expect(note).toHaveTextContent('Ihr Unternehmen hat noch keine Steuerberatung.');
    expect(within(note).getByRole('link', { name: 'Zu „Personen“' })).toHaveAttribute('href', '/settings/members');
    expect(screen.queryByRole('button', { name: 'Steuerberatung fragen' })).not.toBeInTheDocument();
  });

  it('counts an advisor whose access has ended or run out as none', async () => {
    mockApi(routes({ members: [MEMBER, { ...ADVISOR, endedAt: '2026-10-01T08:00:00.000Z' }, { ...ADVISOR, id: 'm-9', expiresAt: '2020-01-01T00:00:00.000Z' }] }));
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('inquiry-no-advisor')).toBeInTheDocument();
  });

  it('for a member who may not read the people list, the refusal no_advisor is answered by the sentence, without the link', async () => {
    mockApi(
      routes(
        { scopes: ['ledger:read', 'inquiries:read', 'inquiries:write'] },
        { 'POST /api/commands/inquiry.ask': () => fail(422, 'domain_error', 'The organization has no tax advisor yet.', { code: 'no_advisor' }) },
      ),
    );
    const user = userEvent.setup();
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Steuerberatung fragen' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Ihre Frage'), 'Hallo');
    await user.click(within(dialog).getByRole('button', { name: 'Senden' }));
    const note = await within(dialog).findByTestId('inquiry-no-advisor');
    expect(note).toHaveTextContent('Ihr Unternehmen hat noch keine Steuerberatung.');
    expect(within(note).queryByRole('link')).not.toBeInTheDocument();
  });

  it('is not there for a person without the scope', async () => {
    mockApi(routes({ scopes: ['ledger:read', 'ledger:write'] }));
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByTestId('inquiry-panel')).not.toBeInTheDocument();
  });
});

describe('the view of one inquiry', () => {
  const detail = (overrides: Record<string, unknown> = {}, posts: unknown[] = [post()]) => ({ inquiry: summary(overrides), posts });

  it('shows the thing as a link, the posts in order with line breaks kept, marks it read and counts what was new', async () => {
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.get': () =>
            ok(
              detail({ state: 'answered', lastPostSide: 'advisor', unread: 2, postCount: 3 }, [
                post(),
                post({ id: 'p-2', number: 2, authorName: 'Berta Beraterin', side: 'advisor', own: false, text: 'Erste Zeile\nZweite Zeile', sentAt: '2026-12-02T10:30:00.000Z' }),
                post({ id: 'p-3', number: 3, authorName: 'Berta Beraterin', side: 'advisor', own: false, text: 'Noch etwas', sentAt: '2026-12-02T10:31:00.000Z' }),
              ]),
            ),
          'POST /api/commands/inquiry.mark_read': () => ok({ inquiryId: 'q-1', seenNumber: 3 }),
        },
      ),
    );
    renderApp('/inquiries/q-1');
    const subject = await screen.findByTestId('inquiry-subject');
    expect(within(subject).getByRole('link', { name: 'Buchung Büromaterial März' })).toHaveAttribute('href', '/journal/e-1');
    const posts = within(screen.getByTestId('inquiry-posts')).getAllByTestId('inquiry-post');
    expect(posts).toHaveLength(3);
    expect(posts[1]).toHaveTextContent('Berta Beraterin, Steuerberatung');
    expect(posts[1]).toHaveTextContent('02.12.2026');
    expect(within(posts[1] as HTMLElement).getByText((_, element) => element?.tagName === 'P' && element.textContent === 'Erste Zeile\nZweite Zeile')).toBeInTheDocument();
    expect(posts[0]).toHaveTextContent('(Sie)');
    expect(screen.getByText('beantwortet')).toBeInTheDocument();
    expect(await screen.findByTestId('inquiry-new')).toHaveTextContent('2 neue Beiträge seit Ihrem letzten Besuch');
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.mark_read')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/inquiry.mark_read')[0]?.body).toEqual({ inquiryId: 'q-1' });
  });

  it('counts a post only once when the mark failed and the view is read again', async () => {
    let unread = 2;
    mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.get': () => ok(detail({ state: 'answered', lastPostSide: 'advisor', unread })),
          'POST /api/commands/inquiry.mark_read': () => fail(500, 'internal', 'boom'),
          'POST /api/commands/inquiry.post': () => {
            unread = 3;
            return ok({ inquiryId: 'q-1', postId: 'p-2', state: 'sent', number: 2 });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries/q-1');
    expect(await screen.findByTestId('inquiry-new')).toHaveTextContent('2 neue Beiträge');
    const form = await screen.findByTestId('inquiry-reply');
    await user.type(within(form).getByLabelText('Neuer Beitrag'), 'Nachtrag');
    await user.click(within(form).getByRole('button', { name: 'Beitrag senden' }));
    await screen.findByText('Ihr Beitrag ist gesendet.');
    await waitFor(() => expect(screen.getByTestId('inquiry-new')).toHaveTextContent('3 neue Beiträge'));
  });

  it('does not mark an inquiry read that has nothing new, and shows a general inquiry as such', async () => {
    const api = mockApi(routes({}, { 'POST /api/commands/inquiry.get': () => ok(detail({ subject: null })) }));
    renderApp('/inquiries/q-1');
    expect(await screen.findByTestId('inquiry-subject')).toHaveTextContent('Allgemeine Rückfrage');
    expect(screen.queryByTestId('inquiry-new')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.mark_read')).toHaveLength(0);
  });

  it('adds a post and reads the inquiry again', async () => {
    let posts = [post()];
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.get': () => ok(detail({}, posts)),
          'POST /api/commands/inquiry.post': () => {
            posts = [...posts, post({ id: 'p-2', number: 2, text: 'Nachtrag' })];
            return ok({ inquiryId: 'q-1', postId: 'p-2', state: 'sent', number: 2 });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries/q-1');
    const form = await screen.findByTestId('inquiry-reply');
    await user.click(within(form).getByRole('button', { name: 'Beitrag senden' }));
    expect(within(form).getByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Neuer Beitrag'), 'Nachtrag');
    await user.click(within(form).getByRole('button', { name: 'Beitrag senden' }));
    expect(await screen.findByText('Ihr Beitrag ist gesendet.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.post')[0]?.body).toEqual({ inquiryId: 'q-1', text: 'Nachtrag' });
    await waitFor(() => expect(screen.getAllByTestId('inquiry-post')).toHaveLength(2));
  });

  it('lets the asker set it done, says that a new post opens a done inquiry again, and offers no button to anybody else', async () => {
    let doneAt: string | null = null;
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.get': () => ok(detail({ state: doneAt === null ? 'answered' : 'done', doneAt, lastPostSide: 'advisor' })),
          'POST /api/commands/inquiry.set_done': () => {
            doneAt = '2026-12-05T08:00:00.000Z';
            return ok({ inquiryId: 'q-1', state: 'done' });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries/q-1');
    await user.click(await screen.findByTestId('inquiry-done'));
    expect(await screen.findByTestId('inquiry-done-note')).toHaveTextContent('Diese Rückfrage ist seit 05.12.2026');
    expect(screen.getByTestId('inquiry-done-note')).toHaveTextContent('Ein neuer Beitrag öffnet sie wieder.');
    expect(api.callsTo('POST /api/commands/inquiry.set_done')[0]?.body).toEqual({ inquiryId: 'q-1' });
    expect(screen.queryByTestId('inquiry-done')).not.toBeInTheDocument();
  });

  it('offers "Erledigt" to an owner who did not ask, and to nobody else', async () => {
    const other = { askedBy: { id: 'u-9', name: 'Carl' } };
    mockApi(routes({}, { 'POST /api/commands/inquiry.get': () => ok(detail(other)) }));
    const first = renderApp('/inquiries/q-1');
    expect(await screen.findByTestId('inquiry-done')).toBeInTheDocument();
    first.unmount();
    mockApi(routes({ role: 'advisor_reads' }, { 'POST /api/commands/inquiry.get': () => ok(detail(other)) }));
    renderApp('/inquiries/q-1');
    await screen.findByTestId('inquiry-reply');
    expect(screen.queryByTestId('inquiry-done')).not.toBeInTheDocument();
  });

  it('shows the drafts of the own agent apart, with the sentence that nothing went out yet, and sends or discards them', async () => {
    let drafts = [
      post({ id: 'd-1', number: null, state: 'draft', text: 'Entwurf eins', sentAt: null }),
      post({ id: 'd-2', number: null, state: 'draft', text: 'Entwurf zwei', sentAt: null }),
    ];
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.get': () => ok({ inquiry: summary({ hasDraft: drafts.length > 0 }), posts: [post(), ...drafts] }),
          'POST /api/commands/inquiry.send_draft': (call) => {
            drafts = drafts.filter((draft) => draft.id !== call.body.postId);
            return ok({ inquiryId: 'q-1', postId: call.body.postId, number: 2 });
          },
          'POST /api/commands/inquiry.discard_draft': (call) => {
            drafts = drafts.filter((draft) => draft.id !== call.body.postId);
            return ok({ postId: call.body.postId, discarded: true });
          },
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries/q-1');
    const section = await screen.findByTestId('inquiry-drafts');
    expect(within(section).getByText(/Das hat Ihr Agent geschrieben. Es ist noch nichts hinausgegangen/u)).toBeInTheDocument();
    const [first, second] = within(section).getAllByTestId('inquiry-draft') as [HTMLElement, HTMLElement];
    expect(within(first).getByText('Entwurf eins')).toBeInTheDocument();
    // the sent posts list does not hold the drafts
    expect(within(screen.getByTestId('inquiry-posts')).getAllByTestId('inquiry-post')).toHaveLength(1);
    await user.click(within(first).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.send_draft')[0]?.body).toEqual({ postId: 'd-1' }));
    await user.click(within(second).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.discard_draft')[0]?.body).toEqual({ postId: 'd-2' }));
    await waitFor(() => expect(screen.queryByTestId('inquiry-drafts')).not.toBeInTheDocument());
  });

  it('says a refusal in words', async () => {
    mockApi(routes({}, { 'POST /api/commands/inquiry.get': () => fail(422, 'domain_error', 'There is no inquiry with this id.', { code: 'inquiry_not_found' }) }));
    renderApp('/inquiries/q-x');
    expect(await screen.findByText('Diese Rückfrage gibt es nicht.')).toBeInTheDocument();
  });
});

describe('the page "Rückfragen"', () => {
  const asked = summary({ id: 'q-1', state: 'open', lastPostSide: 'advisor', askingSide: 'advisor', askedBy: { id: 'u-2', name: 'Berta Beraterin' }, firstLines: 'Bitte Beleg nachreichen', unread: 1 });
  const answered = summary({ id: 'q-2', state: 'answered', lastPostSide: 'organization', askingSide: 'advisor', askedBy: { id: 'u-2', name: 'Berta Beraterin' }, subject: null, firstLines: 'Allgemeine Frage' });
  const finished = summary({ id: 'q-3', state: 'done', doneAt: '2026-12-03T08:00:00.000Z', firstLines: 'Erledigte Sache' });

  it('marks the unread ones, shows the thing, and filters by what waits for the person, what is open, what is done and all', async () => {
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.counts': () => ok({ unreadInquiries: 1, waiting: 1 }),
          'POST /api/commands/inquiry.list': (call) => ok({ inquiries: call.body.state === 'done' ? [finished] : call.body.waitingFor === 'me' ? [asked] : [asked, answered, finished], nextBefore: null, nextBeforeId: null }),
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries');
    await screen.findByText('Bitte Beleg nachreichen');
    // waits for the organization: the last post is the advisor's, and the inquiry is not done
    expect(screen.queryByText('Allgemeine Frage')).not.toBeInTheDocument();
    expect(screen.queryByText('Erledigte Sache')).not.toBeInTheDocument();
    const [row] = screen.getAllByTestId('inquiry-row') as [HTMLElement];
    expect(within(row).getByText('1 neuer Beitrag')).toBeInTheDocument();
    expect(row).toHaveAttribute('data-unread', 'true');
    expect(within(row).getByRole('link', { name: 'Buchung Büromaterial März' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Wartet auf Sie (1)' })).toHaveAttribute('aria-selected', 'true');
    // the nav item carries the counter
    expect(within(screen.getByTestId('inquiries-badge')).getByText('1 Rückfrage mit neuen Beiträgen')).toBeInTheDocument();

    // the server does the filtering of the first tab
    expect(api.callsTo('POST /api/commands/inquiry.list')[0]?.body).toMatchObject({ waitingFor: 'me' });
    await user.click(screen.getByRole('tab', { name: 'Offen' }));
    expect(await screen.findByText('Allgemeine Frage')).toBeInTheDocument();
    expect(screen.getByText('Allgemeine Rückfrage', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText('Erledigte Sache')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Erledigt' }));
    expect(await screen.findByText('Erledigte Sache')).toBeInTheDocument();
    expect(screen.queryByText('Allgemeine Frage')).not.toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.list').some((call) => call.body.state === 'done')).toBe(true));

    await user.click(screen.getByRole('tab', { name: 'Alle' }));
    expect(await screen.findByText('Allgemeine Frage')).toBeInTheDocument();
    expect(screen.getByText('Erledigte Sache')).toBeInTheDocument();
  });

  it('says what an empty filter means, and loads more with the id as tie-breaker', async () => {
    const api = mockApi(
      routes(
        {},
        {
          'POST /api/commands/inquiry.list': (call) =>
            call.body.before === undefined
              ? ok({ inquiries: [answered], nextBefore: '2026-12-01T09:00:00.000Z', nextBeforeId: 'q-2' })
              : ok({ inquiries: [asked], nextBefore: null, nextBeforeId: null }),
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/inquiries?filter=open');
    await screen.findByText('Allgemeine Frage');
    await user.click(screen.getByTestId('inquiries-more'));
    await screen.findByText('Bitte Beleg nachreichen');
    expect(api.callsTo('POST /api/commands/inquiry.list')[1]?.body).toMatchObject({ before: '2026-12-01T09:00:00.000Z', beforeId: 'q-2' });
    expect(screen.queryByTestId('inquiries-more')).not.toBeInTheDocument();
  });

  it('shows the empty sentence of a tab', async () => {
    mockApi(routes());
    renderApp('/inquiries');
    expect(await screen.findByText('Nichts wartet auf Sie.')).toBeInTheDocument();
  });

  it('opens a general inquiry without a thing', async () => {
    const api = mockApi(routes({}, { 'POST /api/commands/inquiry.ask': () => ok({ inquiryId: 'q-9', postId: 'p-9', state: 'sent', number: 1 }) }));
    const user = userEvent.setup();
    renderApp('/inquiries');
    await user.click(await screen.findByRole('button', { name: 'Allgemeine Rückfrage' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Ihre Frage'), 'Allgemein gefragt');
    await user.click(within(dialog).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/inquiry.ask')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/inquiry.ask')[0]?.body).toEqual({ text: 'Allgemein gefragt' });
  });

  it.each([
    [{ mailed: true, reason: null, recipients: 2, posts: 5 }, 'E-Mail an 2 Personen gesendet.'],
    [{ mailed: true, reason: null, recipients: 1, posts: 1 }, 'E-Mail an eine Person gesendet.'],
    [{ mailed: false, reason: 'nothing_new', recipients: 0, posts: 0 }, 'Es gibt nichts Neues, das nicht schon gemeldet wäre.'],
    [{ mailed: false, reason: 'mail_not_set_up', recipients: 0, posts: 0 }, 'Der E-Mail-Versand ist nicht eingerichtet.'],
    [{ mailed: false, reason: 'send_failed', recipients: 0, posts: 0 }, 'Die E-Mail konnte nicht gesendet werden.'],
  ])('puts the outcome of "Jetzt benachrichtigen" into words (%j)', async (result, sentence) => {
    mockApi(routes({}, { 'POST /api/commands/inquiry.notify_now': () => ok(result) }));
    const user = userEvent.setup();
    renderApp('/inquiries');
    expect(await screen.findByText(/ohne den Text/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Jetzt benachrichtigen' }));
    expect(await screen.findByText(new RegExp(sentence.replace(/[.]/gu, '\\.'), 'u'))).toBeInTheDocument();
  });

  it('says "too soon" in words', async () => {
    mockApi(routes({}, { 'POST /api/commands/inquiry.notify_now': () => fail(422, 'domain_error', 'Notify now works once every 10 minutes', { code: 'notify_too_soon' }) }));
    const user = userEvent.setup();
    renderApp('/inquiries');
    await user.click(await screen.findByRole('button', { name: 'Jetzt benachrichtigen' }));
    expect(await screen.findByText('Sie haben gerade erst benachrichtigt. Bitte warten Sie einige Minuten.')).toBeInTheDocument();
  });

  it('has no navigation item and no counter for a person without the scope', async () => {
    const api = mockApi(routes({ scopes: ['ledger:read', 'ledger:write'] }));
    renderApp('/journal');
    await screen.findByRole('navigation');
    expect(screen.queryByRole('link', { name: /Rückfragen/u })).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.counts')).toHaveLength(0);
  });

  it('shows the item with its counter in the navigation', async () => {
    mockApi(routes({}, { 'POST /api/commands/inquiry.counts': () => ok({ unreadInquiries: 3, waiting: 3 }) }));
    renderApp('/journal');
    const link = await screen.findByRole('link', { name: /Rückfragen/u });
    expect(link).toHaveAttribute('href', '/inquiries');
    expect(await within(link).findByText('3 Rückfragen mit neuen Beiträgen')).toBeInTheDocument();
  });
});
