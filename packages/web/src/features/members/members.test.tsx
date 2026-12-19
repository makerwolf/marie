import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { endOfDayInstant, localIsoDate, memberState } from './membersModel';

afterEach(() => vi.unstubAllGlobals());

const OWNER_SCOPES = ['ledger:read', 'ledger:write', 'members:read', 'members:write', 'mail_settings:read', 'agents:read', 'agents:write', 'setup:write'];
const SELF = { id: 'm-0', userId: 'u-1', name: 'Maria Muster', email: 'maria@example.test', role: 'owner', agentsAllowed: true, expiresAt: null, endedAt: null, createdAt: '2026-01-01T08:00:00.000Z', lastActiveAt: null, unseenCount: 0, unseenCapped: false };
const ADVISOR = { id: 'm-1', userId: 'u-2', name: 'Berta Beraterin', email: 'berta@kanzlei.test', role: 'advisor_reads', agentsAllowed: false, expiresAt: '2099-06-30T21:59:59.000Z', endedAt: null, createdAt: '2026-11-01T08:00:00.000Z', lastActiveAt: null, unseenCount: 0, unseenCapped: false };
const GONE = { id: 'm-2', userId: 'u-3', name: 'Carl Früher', email: 'carl@example.test', role: 'member', agentsAllowed: true, expiresAt: null, endedAt: '2026-10-01T08:00:00.000Z', createdAt: '2026-02-01T08:00:00.000Z', lastActiveAt: null, unseenCount: 0, unseenCapped: false };
const INVITATION = { id: 'i-1', email: 'dora@kanzlei.test', name: 'Dora Neu', role: 'advisor_books', agentsAllowed: false, expiresAt: '2099-01-08T08:00:00.000Z', membershipExpiresAt: null, createdAt: '2099-01-01T08:00:00.000Z' };

function routes(state: { members: unknown[]; invitations: unknown[] }, overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: OWNER_SCOPES })),
    'POST /api/commands/member.list': () => ok({ members: state.members, invitations: state.invitations }),
    'POST /api/commands/mail_settings.get': () => ok({ configured: true }),
    ...overrides,
  });
}

describe('the page Personen', () => {
  it('lists people with their level in words, the end date, the agent switch, and puts ended access apart', async () => {
    mockApi(routes({ members: [SELF, ADVISOR, GONE], invitations: [INVITATION] }));
    renderApp('/settings/members');
    const active = await screen.findByTestId('members-active');
    expect(within(active).getByText('Berta Beraterin')).toBeInTheDocument();
    expect(within(active).getByText('Steuerberatung, liest')).toBeInTheDocument();
    expect(within(active).getByText('nicht erlaubt')).toBeInTheDocument();
    expect(within(active).getByText(/2099/)).toBeInTheDocument();
    // Never a button for the owner or oneself.
    const own = within(active).getByText('Maria Muster').closest('tr') as HTMLElement;
    expect(within(own).queryAllByRole('button')).toHaveLength(0);
    expect(within(own).getByText('(Sie)')).toBeInTheDocument();
    expect(within(screen.getByTestId('members-ended')).getByText(/Carl Früher/)).toBeInTheDocument();
    expect(within(screen.getByTestId('members-invitations')).getByText('Dora Neu')).toBeInTheDocument();
  });

  it('shows per other person when they were last active, and a link that counts the new entries since the last visit', async () => {
    const quiet = { ...ADVISOR, id: 'm-5', userId: 'u-5', name: 'Quentin Ruhig', email: 'q@kanzlei.test', lastActiveAt: null };
    const busy = { ...ADVISOR, id: 'm-6', userId: 'u-6', name: 'Bruno Bucher', email: 'b@kanzlei.test', role: 'advisor_books', lastActiveAt: '2026-12-10T09:30:00.000Z', unseenCount: 3 };
    const seen = { ...ADVISOR, lastActiveAt: '2026-12-01T09:30:00.000Z' };
    const many = { ...ADVISOR, id: 'm-7', userId: 'u-7', name: 'Mara Viel', email: 'm@kanzlei.test', lastActiveAt: '2026-12-10T09:30:00.000Z', unseenCount: 99, unseenCapped: true };
    mockApi(routes({ members: [SELF, quiet, busy, seen, many], invitations: [] }));
    renderApp('/settings/members');
    const active = await screen.findByTestId('members-active');
    const row = (name: string) => within(active).getByText(name).closest('tr') as HTMLElement;
    // oneself: no line
    expect(within(row('Maria Muster')).queryByTestId('member-last-active')).not.toBeInTheDocument();
    expect(within(row('Quentin Ruhig')).getByTestId('member-last-active')).toHaveTextContent('Noch nichts getan.');
    expect(within(row('Bruno Bucher')).getByTestId('member-last-active')).toHaveTextContent(/Zuletzt aktiv am .*10\.12\.2026/u);
    const news = within(row('Bruno Bucher')).getByRole('link', { name: '3 neue Einträge seit Ihrem letzten Besuch' });
    expect(news).toHaveAttribute('href', '/settings/members/m-6/activity');
    expect(within(row('Mara Viel')).getByRole('link', { name: 'Mehr als 99 neue Einträge seit Ihrem letzten Besuch' })).toBeInTheDocument();
    expect(within(row('Berta Beraterin')).getByRole('link', { name: 'Was hat Berta Beraterin gemacht?' })).toHaveAttribute('href', '/settings/members/m-1/activity');
  });

  it('withdraws an open invitation', async () => {
    const state = { members: [SELF], invitations: [INVITATION] as unknown[] };
    const api = mockApi(
      routes(state, {
        'POST /api/commands/member.revoke_invitation': () => {
          state.invitations = [];
          return ok({ id: 'i-1', revoked: true });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Einladung an Dora Neu zurückziehen' }));
    expect(await screen.findByText(/Die Einladung an Dora Neu ist zurückgezogen/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.revoke_invitation')[0]?.body).toEqual({ id: 'i-1' });
    expect(await screen.findByText('Keine offene Einladung.')).toBeInTheDocument();
  });

  it('invites: says what each level does, shows the link once with the end date, and offers the mail only when mail is set up', async () => {
    const state = { members: [SELF], invitations: [] as unknown[] };
    const api = mockApi(
      routes(state, {
        'POST /api/commands/member.invite': () => ok({ invitationId: 'i-9', link: 'https://marie.example/invitation/abc', expiresAt: '2099-01-08T08:00:00.000Z', mailed: false, mailError: null }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Person einladen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Stellt keine Rechnungen aus und ändert nicht Ihre Firmendaten/u)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByLabelText('Einladung per E-Mail senden')).toBeInTheDocument());
    // The advisor levels start with the agent switch off, and say why.
    expect(within(dialog).getByLabelText('Darf einen eigenen Agenten verbinden')).not.toBeChecked();
    expect(within(dialog).getByText(/KI-Anbieter der Kanzlei/u)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Einladung erstellen' }));
    expect(within(dialog).getAllByText('Bitte füllen Sie dieses Feld aus.')).toHaveLength(2);
    expect(api.callsTo('POST /api/commands/member.invite')).toHaveLength(0);

    await user.type(within(dialog).getByLabelText('Name'), 'Dora Neu');
    await user.type(within(dialog).getByLabelText('E-Mail-Adresse'), 'dora@kanzlei.test');
    await user.selectOptions(within(dialog).getByLabelText('Zugang'), 'Steuerberatung, liest');
    await user.type(within(dialog).getByLabelText(/Zugang endet am/u), '31.12.2099');
    await user.click(within(dialog).getByRole('button', { name: 'Einladung erstellen' }));

    const result = await within(dialog).findByTestId('invitation-result');
    expect(within(result).getByLabelText('Link zur Einladung')).toHaveValue('https://marie.example/invitation/abc');
    expect(result).toHaveTextContent(/nur jetzt.*einmal und bis zum .*2099/u);
    const body = api.callsTo('POST /api/commands/member.invite')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ displayName: 'Dora Neu', email: 'dora@kanzlei.test', role: 'advisor_reads', agentsAllowed: false });
    expect(String(body['membershipExpiresAt'])).toMatch(/^2099-12-3[01]T/u);
    expect(body).not.toHaveProperty('send');

    // Closed, the link is gone for good.
    await user.click(within(result).getByRole('button', { name: 'Fertig' }));
    await waitFor(() => expect(screen.queryByTestId('invitation-result')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Person einladen' }));
    expect(screen.queryByDisplayValue('https://marie.example/invitation/abc')).not.toBeInTheDocument();
  });

  it('sends by mail when asked, and says in words when the mail did not go out', async () => {
    const api = mockApi(
      routes(
        { members: [SELF], invitations: [] },
        { 'POST /api/commands/member.invite': () => ok({ invitationId: 'i-9', link: 'https://marie.example/invitation/abc', expiresAt: '2099-01-08T08:00:00.000Z', mailed: false, mailError: 'Der Server hat die Adresse abgelehnt.' }) },
      ),
    );
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Person einladen' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Dora Neu');
    await user.type(within(dialog).getByLabelText('E-Mail-Adresse'), 'dora@kanzlei.test');
    await user.click(await within(dialog).findByLabelText('Einladung per E-Mail senden'));
    await user.click(within(dialog).getByRole('button', { name: 'Einladung erstellen' }));
    const result = await within(dialog).findByTestId('invitation-result');
    expect(api.callsTo('POST /api/commands/member.invite')[0]?.body).toMatchObject({ send: true });
    expect(result).toHaveTextContent('Die E-Mail wurde nicht verschickt: Der Server hat die Adresse abgelehnt.');
  });

  it('does not offer the mail without mail settings, and refuses an end date in the past', async () => {
    mockApi(routes({ members: [SELF], invitations: [] }, { 'POST /api/commands/mail_settings.get': () => ok({ configured: false }) }));
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Person einladen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText('Einladung per E-Mail senden')).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Name'), 'Dora');
    await user.type(within(dialog).getByLabelText('E-Mail-Adresse'), 'dora@kanzlei.test');
    await user.type(within(dialog).getByLabelText(/Zugang endet am/u), '01.01.2020');
    await user.click(within(dialog).getByRole('button', { name: 'Einladung erstellen' }));
    expect(await within(dialog).findByText('Das Datum muss in der Zukunft liegen.')).toBeInTheDocument();
  });

  it('changes the level and the agent switch and sends only what changed', async () => {
    const api = mockApi(
      routes({ members: [SELF, ADVISOR], invitations: [] }, { 'POST /api/commands/member.update': () => ok({ ...ADVISOR, role: 'advisor_books', agentsAllowed: true }) }),
    );
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Zugang von Berta Beraterin ändern' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Zugang'), 'Steuerberatung, bucht');
    await user.click(within(dialog).getByLabelText('Darf einen eigenen Agenten verbinden'));
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Der Zugang von Berta Beraterin ist geändert.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.update')[0]?.body).toEqual({ id: 'm-1', role: 'advisor_books', agentsAllowed: true });
  });

  it('clears the end date with null', async () => {
    const api = mockApi(routes({ members: [SELF, ADVISOR], invitations: [] }, { 'POST /api/commands/member.update': () => ok({ ...ADVISOR, expiresAt: null }) }));
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Zugang von Berta Beraterin ändern' }));
    const dialog = await screen.findByRole('dialog');
    await user.clear(within(dialog).getByLabelText(/Zugang endet am/u));
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await screen.findByText('Der Zugang von Berta Beraterin ist geändert.');
    expect(api.callsTo('POST /api/commands/member.update')[0]?.body).toEqual({ id: 'm-1', expiresAt: null });
  });

  it('ends an access only after a confirmation that says what stays and what stops', async () => {
    const state: { members: unknown[]; invitations: unknown[] } = { members: [SELF, ADVISOR], invitations: [] };
    const api = mockApi(
      routes(state, {
        'POST /api/commands/member.end': () => {
          state.members = [SELF, { ...ADVISOR, endedAt: '2026-12-11T08:00:00.000Z' }];
          return ok({ ...ADVISOR, endedAt: '2026-12-11T08:00:00.000Z' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Zugang von Berta Beraterin beenden' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Was die Person gebucht und erfasst hat, bleibt');
    expect(dialog).toHaveTextContent('Sofort zu Ende: die Anmeldung in dieser Organisation, alle Sitzungen und alle verbundenen Agenten');
    expect(api.callsTo('POST /api/commands/member.end')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Zugang beenden' }));
    expect(await screen.findByText('Der Zugang von Berta Beraterin ist beendet.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.end')[0]?.body).toEqual({ id: 'm-1' });
    await waitFor(() => expect(within(screen.getByTestId('members-ended')).getByText(/Berta Beraterin/)).toBeInTheDocument());
  });

  it('shows a refusal of the server as a sentence', async () => {
    mockApi(routes({ members: [SELF], invitations: [] }, { 'POST /api/commands/member.invite': () => fail(400, 'domain_error', 'x', { code: 'already_member' }) }));
    const user = userEvent.setup();
    renderApp('/settings/members');
    await user.click(await screen.findByRole('button', { name: 'Person einladen' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Dora');
    await user.type(within(dialog).getByLabelText('E-Mail-Adresse'), 'dora@kanzlei.test');
    await user.click(within(dialog).getByRole('button', { name: 'Einladung erstellen' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Diese Adresse gehört schon einer Person mit Zugang.');
  });

  it('says it plainly when the person may not read the members, instead of loading for ever', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/settings/members');
    expect(await screen.findByText('Sie dürfen die Personen dieser Organisation nicht ansehen.')).toBeInTheDocument();
    expect(screen.queryByText('Wird geladen …')).not.toBeInTheDocument();
  });

  it('is linked from the settings only for people who may read it', async () => {
    mockApi(routes({ members: [SELF], invitations: [] }));
    renderApp('/settings');
    expect(await screen.findByTestId('members-link')).toBeInTheDocument();
  });

  it('is not linked for a tax advisor who books', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_books', scopes: ['ledger:read', 'ledger:write', 'receipts:write'] })) }));
    renderApp('/settings');
    await screen.findByTestId('account-link');
    expect(screen.queryByTestId('members-link')).not.toBeInTheDocument();
    expect(screen.queryByTestId('access-log-link')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('account-link'));
    expect(await screen.findByText('Sie haben Zugang als Steuerberatung, die bucht')).toBeInTheDocument();
  });
});

describe('dates of an access', () => {
  it('the end of a day is the end of that day in the viewer\'s zone, and reads back as the same day', () => {
    const instant = endOfDayInstant('2099-06-30');
    expect(localIsoDate(instant)).toBe('2099-06-30');
    expect(new Date(instant).getHours()).toBe(23);
  });

  it('tells ended, run out and active apart', () => {
    const now = new Date('2026-12-11T10:00:00Z');
    expect(memberState({ endedAt: '2026-12-01T00:00:00Z', expiresAt: null }, now)).toBe('ended');
    expect(memberState({ endedAt: null, expiresAt: '2026-12-10T00:00:00Z' }, now)).toBe('expired');
    expect(memberState({ endedAt: null, expiresAt: '2026-12-12T00:00:00Z' }, now)).toBe('active');
    expect(memberState({ endedAt: null, expiresAt: null }, now)).toBe('active');
  });
});

describe('what a member did', () => {
  const entry = (seq: number, command: string, extra: Record<string, unknown> = {}) => ({
    seq,
    occurredAt: `2026-12-10T0${seq}:00:00.000Z`,
    command,
    channel: 'ui',
    viaAgent: false,
    clientName: null,
    subject: null,
    unseen: false,
    ...extra,
  });
  const BUSY = { ...ADVISOR, role: 'advisor_books', lastActiveAt: '2026-12-10T09:30:00.000Z', unseenCount: 2 };

  it('lists newest first in words with links, marks the new ones, marks the newest as seen once, and keeps the marks while the page is open', async () => {
    const api = mockApi(
      routes(
        { members: [SELF, BUSY], invitations: [] },
        {
          'POST /api/commands/member.list_activity': () =>
            ok({
              entries: [
                entry(5, 'receipt.book', { subject: { kind: 'journal_entry', id: 'e-1' }, viaAgent: true, clientName: 'Claude Code', unseen: true }),
                entry(4, 'receipt.capture', { subject: { kind: 'receipt', id: 'r-1' }, unseen: true }),
                entry(3, 'something.unknown'),
              ],
              nextBeforeSeq: null,
              seenSeq: 3,
            }),
          'POST /api/commands/member.mark_activity_seen': () => ok({ memberId: 'm-1', seenSeq: 5 }),
        },
      ),
    );
    renderApp('/settings/members/m-1/activity');
    const table = await screen.findByTestId('member-activity');
    expect(await screen.findByRole('heading', { name: 'Was Berta Beraterin gemacht hat' })).toBeInTheDocument();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('Beleg gebucht')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Über deren Agenten „Claude Code“')).toBeInTheDocument();
    expect(within(rows[0]!).getByRole('link', { name: 'Buchung ansehen' })).toHaveAttribute('href', '/journal/e-1');
    expect(within(rows[1]!).getByText('Beleg hochgeladen')).toBeInTheDocument();
    expect(within(rows[1]!).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(rows[2]!).getByText('something.unknown')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('neu')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('neu')).toBeInTheDocument();
    expect(within(rows[2]!).queryByText('neu')).not.toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('POST /api/commands/member.mark_activity_seen')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/member.mark_activity_seen')[0]?.body).toEqual({ memberId: 'm-1', seq: 5 });
    // the list of members is asked again, the marks stay
    expect(within(table).getAllByText('neu')).toHaveLength(2);
  });

  it('loads more with the cursor and marks nothing when nothing is new', async () => {
    const api = mockApi(
      routes(
        { members: [SELF, ADVISOR], invitations: [] },
        {
          'POST /api/commands/member.list_activity': (call) =>
            (call.body as { beforeSeq?: number }).beforeSeq === undefined
              ? ok({ entries: [entry(9, 'journal.post')], nextBeforeSeq: 9, seenSeq: 9 })
              : ok({ entries: [entry(2, 'receipt.update')], nextBeforeSeq: null, seenSeq: 9 }),
        },
      ),
    );
    const user = userEvent.setup();
    renderApp('/settings/members/m-1/activity');
    await screen.findByText('Buchung festgeschrieben');
    await user.click(screen.getByRole('button', { name: 'Mehr laden' }));
    expect(await screen.findByText('Beleg bearbeitet')).toBeInTheDocument();
    expect(screen.queryByText('neu')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.mark_activity_seen')).toHaveLength(0);
    expect(api.callsTo('POST /api/commands/member.list_activity')[1]?.body).toMatchObject({ memberId: 'm-1', beforeSeq: 9 });
  });

  it('says so when there is nothing yet', async () => {
    mockApi(routes({ members: [SELF, ADVISOR], invitations: [] }, { 'POST /api/commands/member.list_activity': () => ok({ entries: [], nextBeforeSeq: null, seenSeq: 0 }) }));
    renderApp('/settings/members/m-1/activity');
    expect(await screen.findByText(/Diese Person hat bisher nichts verändert/u)).toBeInTheDocument();
  });
});
