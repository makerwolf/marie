import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNTS, ENTRY, fail, listItem, mockApi, ok, sessionView, signedInRoutes, type Org } from '../test/mockApi';
import { renderApp } from '../test/render';
import { safeRedirect } from './router';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

const SIGNED_OUT = {
  'GET /api/auth/session': () => fail(401, 'unauthenticated', 'Sign in first.'),
  'GET /api/setup': () => ok({ needed: false, stage: 'complete' }),
};

describe('where the intended page goes', () => {
  it('safeRedirect accepts paths of this app only', () => {
    expect(safeRedirect('/journal/e-1?x=1')).toBe('/journal/e-1?x=1');
    expect(safeRedirect(undefined)).toBe('/');
    expect(safeRedirect('https://evil.example/')).toBe('/');
    expect(safeRedirect('//evil.example/')).toBe('/');
    expect(safeRedirect('/\\evil.example')).toBe('/');
    expect(safeRedirect('/sign-in?redirect=/journal')).toBe('/');
  });
});

describe('sign-in', () => {
  it('a visit behind the sign-in goes to the sign-in page and remembers the page', async () => {
    mockApi(SIGNED_OUT);
    const { history } = renderApp('/journal');
    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument();
    expect(decodeURIComponent(history.location.search)).toContain('redirect=/journal');
  });

  it('password, then code, then back to the page that was asked for', async () => {
    let signedIn = false;
    const api = mockApi({
      ...signedInRoutes(),
      'GET /api/auth/session': () => (signedIn ? ok(sessionView()) : fail(401, 'unauthenticated', 'Sign in first.')),
      'GET /api/setup': () => ok({ needed: false, stage: 'complete' }),
      'POST /api/auth/sign-in': () => ok({ status: 'second_factor_required', pendingToken: 'pending', expiresInSeconds: 300, methods: ['totp', 'recovery_code'] }),
      'POST /api/auth/second-factor': () => {
        signedIn = true;
        return ok(sessionView());
      },
    });
    const user = userEvent.setup();
    const { history } = renderApp('/journal/e-1');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'maria@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'ein-sehr-langes-passwort');
    expect(screen.getByRole('checkbox', { name: 'Angemeldet bleiben' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Weiter' }));

    expect(await screen.findByRole('heading', { name: 'Code eingeben' })).toBeInTheDocument();
    expect(screen.getByText(/maria@example.test/u)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Sechsstelliger Code'), '123 456');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));

    expect(await screen.findByRole('heading', { name: /Buchung 1/u })).toBeInTheDocument();
    expect(history.location.pathname).toBe('/journal/e-1');
    expect(api.callsTo('POST /api/auth/sign-in')[0]?.body).toEqual({ email: 'maria@example.test', password: 'ein-sehr-langes-passwort' });
    // The code is sent without the space.
    expect(api.callsTo('POST /api/auth/second-factor')[0]?.body).toEqual({ pendingToken: 'pending', code: '123456', remember: false });
    expect(api.callsTo('POST /api/auth/sign-in')[0]?.headers.get('X-Marie-Request')).toBe('1');
  });

  it('"Angemeldet bleiben" is sent with the code', async () => {
    const api = mockApi({
      ...SIGNED_OUT,
      'POST /api/auth/sign-in': () => ok({ status: 'second_factor_required', pendingToken: 'pending', expiresInSeconds: 300, methods: ['totp', 'recovery_code'] }),
      'POST /api/auth/second-factor': () => ok(sessionView()),
    });
    const user = userEvent.setup();
    renderApp('/');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'maria@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'ein-sehr-langes-passwort');
    await user.click(screen.getByRole('checkbox', { name: 'Angemeldet bleiben' }));
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Sechsstelliger Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await waitFor(() => expect(api.callsTo('POST /api/auth/second-factor')).toHaveLength(1));
    expect(api.callsTo('POST /api/auth/second-factor')[0]?.body).toEqual({ pendingToken: 'pending', code: '123456', remember: true });
  });

  it('wrong credentials: one sentence, no hint which part was wrong, focus stays usable', async () => {
    mockApi({ ...SIGNED_OUT, 'POST /api/auth/sign-in': () => fail(401, 'invalid_credentials', 'Wrong.') });
    const user = userEvent.setup();
    renderApp('/sign-in');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'someone@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'wrong-password-123');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('E-Mail-Adresse oder Passwort stimmen nicht.');
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeEnabled();
  });

  it('empty fields are named, nothing is sent', async () => {
    const api = mockApi(SIGNED_OUT);
    const user = userEvent.setup();
    renderApp('/sign-in');
    await user.click(await screen.findByRole('button', { name: 'Weiter' }));
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.')).toHaveLength(2);
    expect(api.callsTo('POST /api/auth/sign-in')).toHaveLength(0);
    expect(screen.getByLabelText('E-Mail-Adresse')).toHaveAttribute('aria-invalid', 'true');
  });

  it('too many attempts: the wait is shown and the button waits with it', async () => {
    mockApi({ ...SIGNED_OUT, 'POST /api/auth/sign-in': () => fail(429, 'too_many_attempts', 'Slow down.', { retryAfterSeconds: 30 }, { 'Retry-After': '30' }) });
    const user = userEvent.setup();
    renderApp('/sign-in');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'a@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'x');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Bitte warten Sie 30 Sekunden');
    expect(await screen.findByRole('button', { name: /Bitte warten Sie noch \d+ s/u })).toBeDisabled();
  });

  it('a wrong code keeps the person on the code step; a recovery code can be used instead', async () => {
    const api = mockApi({
      ...SIGNED_OUT,
      'POST /api/auth/sign-in': () => ok({ status: 'second_factor_required', pendingToken: 'pending', expiresInSeconds: 300, methods: ['totp', 'recovery_code'] }),
      'POST /api/auth/second-factor': ({ body }) => (body.code === 'abcde-fghij' ? fail(401, 'invalid_code', 'x', { attemptsLeft: 3 }) : fail(401, 'invalid_code', 'x', { attemptsLeft: 4 })),
    });
    const user = userEvent.setup();
    renderApp('/sign-in');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'a@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'a-long-password-1');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Sechsstelliger Code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Noch 4 Versuche');
    expect(screen.getByLabelText('Sechsstelliger Code')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Wiederherstellungscode verwenden' }));
    await user.type(screen.getByLabelText('Wiederherstellungscode'), 'abcde-fghij');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await waitFor(() => expect(api.callsTo('POST /api/auth/second-factor')).toHaveLength(2));
    expect(api.callsTo('POST /api/auth/second-factor')[1]?.body.code).toBe('abcde-fghij');
  });

  it('an expired pending token sends the person back to the password step with a notice', async () => {
    mockApi({
      ...SIGNED_OUT,
      'POST /api/auth/sign-in': () => ok({ status: 'second_factor_required', pendingToken: 'pending', expiresInSeconds: 300, methods: ['totp'] }),
      'POST /api/auth/second-factor': () => fail(401, 'invalid_pending_token', 'Expired.'),
    });
    const user = userEvent.setup();
    renderApp('/sign-in');
    await user.type(await screen.findByLabelText('E-Mail-Adresse'), 'a@example.test');
    await user.type(screen.getByLabelText('Passwort'), 'a-long-password-1');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(await screen.findByLabelText('Sechsstelliger Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    expect(await screen.findByText(/Die Anmeldung ist abgelaufen/u)).toBeInTheDocument();
    expect(screen.getByLabelText('E-Mail-Adresse')).toBeInTheDocument();
  });

  it('a server that wants a first-run setup sends the visitor there', async () => {
    mockApi({ 'GET /api/auth/session': () => fail(401, 'unauthenticated', 'x'), 'GET /api/setup': () => ok({ needed: true, stage: 'none' }) });
    renderApp('/journal');
    expect(await screen.findByRole('heading', { name: 'MARIE einrichten' })).toBeInTheDocument();
  });
});

describe('a session that ends while the app is open', () => {
  it('the next 401 goes to the sign-in and keeps the place', async () => {
    let alive = true;
    mockApi({
      ...signedInRoutes(),
      'GET /api/setup': () => ok({ needed: false, stage: 'complete' }),
      'GET /api/auth/session': () => (alive ? ok(sessionView()) : fail(401, 'unauthenticated', 'x')),
      'POST /api/commands/journal.get': () => (alive ? ok(ENTRY) : fail(401, 'unauthenticated', 'Sign in first.')),
    });
    const user = userEvent.setup();
    const { history } = renderApp('/journal');
    await user.click(await screen.findByRole('link', { name: 'Büromaterial März' }));
    expect(await screen.findByRole('heading', { name: /Buchung 1/u })).toBeInTheDocument();
    alive = false;
    // A request the person makes now: the detail of another entry.
    history.push('/journal/e-2');
    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument();
    expect(decodeURIComponent(history.location.search)).toContain('redirect=/journal/e-2');
  });
});

describe('the shell', () => {
  it('lists the areas of the first slice and marks the current one', async () => {
    mockApi(signedInRoutes());
    renderApp('/journal');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Übersicht', 'Angebote', 'Rechnungen', 'Belege', 'Freigaben', 'Journal', 'Anlagen', 'Jahresabschluss', 'Privat', 'Umsatzsteuer', 'Kontakte', 'Agenten', 'Einstellungen']);
    expect(within(nav).getByRole('link', { name: 'Journal' })).toHaveAttribute('aria-current', 'page');
  });

  it('an unbuilt area says so honestly instead of being hidden', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    renderApp('/journal');
    await user.click(await screen.findByRole('link', { name: 'Freigaben' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Freigaben' })).toBeInTheDocument();
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
  });

  it('a read-only accountant sees no approvals and is told why in the settings', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_reads' })), 'GET /api/auth/sessions': () => ok({ sessions: [] }) }));
    const user = userEvent.setup();
    renderApp('/journal');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    expect(within(nav).queryByRole('link', { name: 'Freigaben' })).not.toBeInTheDocument();
    expect(screen.getByText('Nur Lesen')).toBeInTheDocument();
    await user.click(within(nav).getByRole('link', { name: 'Einstellungen' }));
    await user.click(await screen.findByTestId('account-link'));
    expect(await screen.findByText('Sie haben Lesezugriff')).toBeInTheDocument();
    expect(screen.getByText('ledger:read, receipts:read')).toBeInTheDocument();
  });

  it('an accountant without write scope is not sent to the first set-up', async () => {
    mockApi({ ...signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_reads' })) }), 'POST /api/commands/tax_profile.list': () => ok({ periods: [] }) });
    renderApp('/journal');
    expect(await screen.findByRole('heading', { name: 'Journal', level: 1 })).toBeInTheDocument();
  });

  it('a user in several organizations can switch; the data is fetched again', async () => {
    const second: Org = { id: 'org-2', name: 'Zweite GmbH', country: 'AT', baseCurrency: 'EUR', role: 'member', agentsAllowed: true };
    const first: Org = { id: 'org-1', name: 'Muster Beratung', country: 'AT', baseCurrency: 'EUR', role: 'owner', agentsAllowed: true };
    let current = first;
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ organizations: [first, second] }) && { ...sessionView({ organizations: [first, second] }), organization: current }),
        'POST /api/auth/organization': ({ body }) => {
          current = body.organizationId === 'org-2' ? second : first;
          return ok({ ...sessionView({ organizations: [first, second] }), organization: current });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/journal');
    await user.click(await screen.findByRole('button', { name: /Organisation wechseln, aktuell Muster Beratung/u }));
    await user.click(screen.getByRole('button', { name: 'Zweite GmbH' }));
    expect(await screen.findByRole('button', { name: /aktuell Zweite GmbH/u })).toBeInTheDocument();
    expect(api.callsTo('POST /api/auth/organization')[0]?.body).toEqual({ organizationId: 'org-2' });
  });

  it('signs out through the user menu and goes to the sign-in', async () => {
    let out = false;
    const api = mockApi({
      ...signedInRoutes(),
      'GET /api/setup': () => ok({ needed: false, stage: 'complete' }),
      'GET /api/auth/session': () => (out ? fail(401, 'unauthenticated', 'x') : ok(sessionView())),
      'POST /api/auth/sign-out': () => {
        out = true;
        return { status: 204 };
      },
    });
    const user = userEvent.setup();
    renderApp('/journal');
    await user.click(await screen.findByRole('button', { name: /Benutzermenü für Maria Muster/u }));
    await user.click(screen.getByRole('button', { name: 'Abmelden' }));
    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument();
    expect(api.callsTo('POST /api/auth/sign-out')).toHaveLength(1);
  });

  it('the language can be switched and is remembered', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    renderApp('/settings/appearance');
    await user.selectOptions(await screen.findByLabelText('Sprache'), 'en');
    expect(await screen.findByRole('heading', { name: 'Appearance', level: 1 })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem('marie.locale')).toBe('en');
  });

  it('the theme switch sets and clears data-theme', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    renderApp('/settings/appearance');
    await user.selectOptions(await screen.findByLabelText('Hell / Dunkel'), 'dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    await user.selectOptions(screen.getByLabelText('Hell / Dunkel'), 'system');
    expect(document.documentElement.dataset['theme']).toBeUndefined();
  });
});

describe('command palette and shortcuts', () => {
  it('Ctrl+K opens the palette, typing filters, Enter goes there', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    const { history } = renderApp('/journal');
    await screen.findByRole('heading', { name: 'Journal', level: 1 });
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' });
    await user.type(input, 'umsatz');
    expect(within(screen.getByRole('listbox', { name: 'Treffer' })).getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(history.location.pathname).toBe('/vat'));
  });

  it('the palette finds an action by a word of the other language', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    renderApp('/journal');
    await screen.findByRole('heading', { name: 'Journal', level: 1 });
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' }), 'dark');
    expect(screen.getByRole('option', { name: /Hell oder dunkel/u })).toBeInTheDocument();
  });

  it('the palette lists the opening balances and goes to their page', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })) }));
    const user = userEvent.setup();
    const { history } = renderApp('/journal');
    await screen.findByRole('heading', { name: 'Journal', level: 1 });
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' }), 'eroeffnung');
    expect(screen.getByRole('option', { name: /Eröffnungssalden verwalten/u })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(history.location.pathname).toBe('/settings/opening-balances'));
  });

  it('g then a letter goes to an area; ? opens the help; typing in a field is left alone', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/sessions': () => ok({ sessions: [] }) }));
    const user = userEvent.setup();
    const { history } = renderApp('/journal');
    await screen.findByRole('heading', { name: 'Journal', level: 1 });
    await user.keyboard('gs');
    await waitFor(() => expect(history.location.pathname).toBe('/settings'));
    await user.keyboard('?');
    expect(await screen.findByRole('dialog', { name: 'Tastenkürzel' })).toBeInTheDocument();
    // (Escape closing the native dialog is the browser's job; the end-to-end test presses it.)
    await user.click(within(screen.getByRole('dialog', { name: 'Tastenkürzel' })).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tastenkürzel' })).not.toBeInTheDocument());
    // In a text field a `g` is a letter.
    await user.click(await screen.findByRole('searchbox', { name: 'Einstellungen durchsuchen' }));
    await user.keyboard('gj');
    expect(history.location.pathname).toBe('/settings');
  });
});

describe('journal', () => {
  it('lists entries with date, number, description, status and amount', async () => {
    mockApi(signedInRoutes());
    renderApp('/journal');
    const row = await screen.findByRole('row', { name: /Büromaterial März/u });
    expect(within(row).getByText('15.03.2026')).toBeInTheDocument();
    expect(within(row).getByText('Gebucht')).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByText(/^120,00\s€$/u)).toBeInTheDocument());
    expect(within(row).getByRole('link', { name: 'Büromaterial März' })).toHaveAttribute('href', '/journal/e-1');
  });

  it('shows a draft and a reversal as what they are, in words', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/journal.list': () =>
          ok({
            entries: [
              listItem({ id: 'e-d', status: 'draft', sequenceNo: null, postedAt: null, description: 'Entwurf' }),
              listItem({ id: 'e-r', reversesEntryId: 'e-1', description: 'Storno' }),
            ],
            nextAfterId: null,
          }),
      }),
    );
    renderApp('/journal');
    expect(await screen.findByText('Entwurf', { selector: '.status' })).toBeInTheDocument();
    expect(screen.getByText('Storno', { selector: '.status' })).toBeInTheDocument();
  });

  it('the empty state explains how entries come into being', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/journal.list': () => ok({ entries: [], nextAfterId: null }) }));
    renderApp('/journal');
    const empty = await screen.findByTestId('journal-empty');
    expect(empty).toHaveTextContent('Noch keine Buchungen');
    expect(empty).toHaveTextContent('Buchungen entstehen auf drei Wegen');
  });

  it('loads more pages when the command says there are more', async () => {
    const api = mockApi(
      signedInRoutes({
        'POST /api/commands/journal.list': ({ body }) =>
          body.afterId === undefined
            ? ok({ entries: [listItem({ id: 'e-1' })], nextAfterId: 'e-1' })
            : ok({ entries: [listItem({ id: 'e-2', description: 'Zweite Seite', sequenceNo: 2 })], nextAfterId: null }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/journal');
    await user.click(await screen.findByRole('button', { name: 'Weitere laden' }));
    expect(await screen.findByRole('link', { name: 'Zweite Seite' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Weitere laden' })).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/journal.list').map((call) => call.body)).toEqual([{ limit: 25, order: 'date' }, { limit: 25, order: 'date', afterId: 'e-1' }]);
  });

  it('the detail shows the lines with account names, tax fields and the link to the receipt', async () => {
    mockApi(signedInRoutes());
    renderApp('/journal/e-1');
    expect(await screen.findByRole('heading', { name: 'Buchung 1' })).toBeInTheDocument();
    const lines = await screen.findByRole('table', { name: 'Buchungszeilen' });
    expect(await within(lines).findByRole('rowheader', { name: /Werbung und Marketing/u })).toBeInTheDocument();
    expect(within(lines).getByRole('rowheader', { name: /Bank/u })).toBeInTheDocument();
    // Names, not keys: the tax code by the country module's label, the account by its name; keys only in a tooltip and in the details.
    expect(await within(lines).findByText(/20\s%\sNormalsteuersatz/u)).toBeInTheDocument();
    expect(within(lines).queryByText('AT:vat.standard')).not.toBeInTheDocument();
    expect(within(lines).queryByText('at:ea.advertising')).not.toBeInTheDocument();
    expect(within(lines).getByTitle('at:ea.advertising')).toHaveTextContent('Werbung und Marketing');
    // The receipt is linked once, in the header of the entry, not on every line.
    expect(screen.getAllByRole('link', { name: 'Beleg öffnen' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'Beleg öffnen' })[0]).toHaveAttribute('href', '/receipts/r-1');
    expect(within(lines).queryByRole('columnheader', { name: 'Beleg' })).not.toBeInTheDocument();
    // Debit and credit add up to the same.
    const footer = within(lines).getByRole('row', { name: /Summe/u });
    expect(within(footer).getAllByText(/120,00\s€/u)).toHaveLength(2);
  });

  it('English: dates and amounts follow the language', async () => {
    mockApi(signedInRoutes());
    renderApp('/journal/e-1', { locale: 'en' });
    expect(await screen.findByText('15 March 2026')).toBeInTheDocument();
    const lines = await screen.findByRole('table', { name: 'Booking lines' });
    expect(within(lines).getAllByText('€120.00').length).toBeGreaterThan(0);
  });

  it('an error is shown with its reference', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/journal.get': () => fail(500, 'internal_error', 'Unexpected error.', { ref: 'deadbeef' }) }));
    renderApp('/journal/e-1');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('deadbeef');
    expect(alert).toHaveTextContent('Referenz');
  });

  it('a missing entry is a sentence, not a crash', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/journal.get': () => fail(422, 'domain_error', 'No journal entry e-9.', { code: 'not_found' }) }));
    renderApp('/journal/e-9');
    expect(await screen.findByRole('alert')).toHaveTextContent('Das wurde nicht gefunden.');
    expect(ACCOUNTS.length).toBeGreaterThan(0);
  });
});
