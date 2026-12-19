import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { summarizeAgent } from './sessionsModel';

afterEach(() => vi.unstubAllGlobals());

const SESSIONS = [
  { id: 'current', current: true, createdAt: '2026-11-26T08:00:00.000Z', lastSeenAt: '2026-11-26T09:00:00.000Z', expiresAt: '2026-12-03T08:00:00.000Z', clientAddress: '127.0.0.1', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/150.0 Safari/537.36' },
  { id: 'phone', current: false, createdAt: '2026-11-25T08:00:00.000Z', lastSeenAt: '2026-11-25T09:00:00.000Z', expiresAt: '2026-12-02T08:00:00.000Z', clientAddress: '203.0.113.7', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Mobile Safari/604.1' },
];

describe('settings', () => {
  it('summarises a user agent well enough to recognise a device', () => {
    expect(summarizeAgent(SESSIONS[0]?.userAgent ?? '')).toBe('Chrome · macOS');
    expect(summarizeAgent(SESSIONS[1]?.userAgent ?? '')).toBe('Safari · iOS');
    expect(summarizeAgent('curl/8.0')).toBe('curl/8.0');
  });

  it('lists the sessions, marks this one and ends another', async () => {
    let list = [...SESSIONS];
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/sessions': () => ok({ sessions: list }),
        'DELETE /api/auth/sessions/phone': () => {
          list = list.filter((item) => item.id !== 'phone');
          return ok({ ended: 1 });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/sessions');
    const sessions = await screen.findByRole('list', { name: 'Angemeldete Geräte' });
    expect(within(sessions).getAllByRole('listitem')).toHaveLength(2);
    expect(within(sessions).getByText('Diese Sitzung')).toBeInTheDocument();
    // This session has no end button; the other one has, named after the device.
    expect(within(sessions).getAllByRole('button')).toHaveLength(1);
    await user.click(within(sessions).getByRole('button', { name: 'Sitzung auf Safari · iOS beenden' }));
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Angemeldete Geräte' })).getAllByRole('listitem')).toHaveLength(1));
    expect(api.callsTo('DELETE /api/auth/sessions/phone')[0]?.headers.get('X-Marie-Request')).toBe('1');
  });

  it('ends all other sessions, and the button is off when there are none', async () => {
    let list = [...SESSIONS];
    mockApi(
      signedInRoutes({
        'GET /api/auth/sessions': () => ok({ sessions: list }),
        'DELETE /api/auth/sessions': () => {
          list = list.filter((item) => item.current);
          return ok({ ended: 1 });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/sessions');
    const button = await screen.findByRole('button', { name: 'Alle anderen beenden' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByText('Eine andere Sitzung wurde beendet.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Alle anderen beenden' })).toBeDisabled());
  });

  it('saves the days of "stay signed in" within the maximum', async () => {
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/sessions': () => ok({ sessions: SESSIONS }),
        'PUT /api/auth/remember-days': () => ok({ rememberDays: 14, rememberMaxDays: 90 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/sessions');
    const field = await screen.findByLabelText('Angemeldet bleiben für (Tage)');
    expect(field).toHaveValue(30);
    expect(screen.getByText(/Höchstens 90 Tage/u)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, '120');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Geben Sie eine ganze Zahl von 1 bis 90 ein.')).toBeInTheDocument();
    expect(api.callsTo('PUT /api/auth/remember-days')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '14');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText(/Gespeichert: 14 Tage\./u)).toBeInTheDocument();
    expect(api.callsTo('PUT /api/auth/remember-days')[0]?.body).toEqual({ days: 14 });
  });

  it('changing the password asks for the old one and a code, and checks the rules first', async () => {
    const api = mockApi(signedInRoutes({ 'POST /api/auth/password': () => ok({ endedSessions: 2 }) }));
    const user = userEvent.setup();
    renderApp('/settings/security');
    const section = within(await screen.findByRole('region', { name: 'Passwort ändern' }));
    expect(section.queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    expect(section.getAllByText('Bitte füllen Sie dieses Feld aus.').length).toBeGreaterThanOrEqual(2);
    await user.type(section.getByLabelText('Aktuelles Passwort'), 'altes-passwort-123');
    await user.type(section.getByLabelText('Code aus der App oder Wiederherstellungscode'), '123 456');
    await user.type(section.getByLabelText('Neues Passwort'), 'zu kurz');
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    expect(section.getAllByText(/zu kurz: Es braucht mindestens 12 Zeichen/u).length).toBeGreaterThan(0);
    expect(api.callsTo('POST /api/auth/password')).toHaveLength(0);

    await user.clear(section.getByLabelText('Neues Passwort'));
    await user.type(section.getByLabelText('Neues Passwort'), 'ein-neues-langes-passwort');
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    expect(await section.findByText('Das Passwort ist geändert. 2 andere Sitzungen wurden beendet.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/auth/password')[0]?.body).toEqual({ currentPassword: 'altes-passwort-123', newPassword: 'ein-neues-langes-passwort', code: '123456' });
  });

  it('a wrong current password is a sentence', async () => {
    mockApi(signedInRoutes({ 'POST /api/auth/password': () => fail(403, 'reauthentication_failed', 'Nope.') }));
    const user = userEvent.setup();
    renderApp('/settings/security');
    const section = within(await screen.findByRole('region', { name: 'Passwort ändern' }));
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    await user.type(section.getByLabelText('Aktuelles Passwort'), 'x');
    await user.type(section.getByLabelText('Code aus der App oder Wiederherstellungscode'), '000000');
    await user.type(section.getByLabelText('Neues Passwort'), 'ein-neues-langes-passwort');
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    expect(await section.findByRole('alert')).toHaveTextContent('Passwort oder Code stimmen nicht.');
  });

  it('re-enrolling the authenticator: new key, confirm, new recovery codes', async () => {
    const api = mockApi(
      signedInRoutes({
        'POST /api/auth/totp/begin': () => ok({ secret: 'KRSXG5CTMVRXEZLU', otpauthUri: 'otpauth://totp/MARIE:maria?secret=KRSXG5CTMVRXEZLU' }),
        'POST /api/auth/totp/confirm': () => ok({ recoveryCodes: ['aaaaa-bbbbb', 'ccccc-ddddd'] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/security');
    const section = within(await screen.findByRole('region', { name: 'Authenticator neu verbinden' }));
    await user.click(section.getByRole('button', { name: 'Authenticator neu verbinden' }));
    await user.type(section.getByLabelText('Aktuelles Passwort'), 'mein-passwort-123');
    await user.type(section.getByLabelText('Code aus der App oder Wiederherstellungscode'), '654321');
    await user.click(section.getByRole('button', { name: 'Neuen Schlüssel erzeugen' }));
    expect(await section.findByTestId('totp-secret')).toHaveTextContent('KRSX G5CT MVRX EZLU');
    expect(section.getByText(/gilt noch die alte App/u)).toBeInTheDocument();
    await user.type(section.getByLabelText('Code aus der App'), '111222');
    await user.click(section.getByRole('button', { name: 'Neue App bestätigen' }));
    expect(await section.findByTestId('recovery-codes')).toHaveTextContent('aaaaa-bbbbb');
    expect(api.callsTo('POST /api/auth/totp/begin')[0]?.body).toEqual({ currentPassword: 'mein-passwort-123', code: '654321' });
    expect(api.callsTo('POST /api/auth/totp/confirm')[0]?.body).toEqual({ code: '111222' });
  });

  it('new recovery codes are shown once and have to be acknowledged', async () => {
    mockApi(signedInRoutes({ 'POST /api/auth/recovery-codes': () => ok({ recoveryCodes: ['aaaaa-bbbbb'] }) }));
    const user = userEvent.setup();
    renderApp('/settings/security');
    const section = within(await screen.findByRole('region', { name: 'Neue Wiederherstellungscodes' }));
    await user.click(section.getByRole('button', { name: 'Neue Codes erzeugen' }));
    await user.type(section.getByLabelText('Aktuelles Passwort'), 'mein-passwort-123');
    await user.type(section.getByLabelText('Code aus der App oder Wiederherstellungscode'), '654321');
    await user.click(section.getByRole('button', { name: 'Neue Codes erzeugen' }));
    expect(await section.findByTestId('recovery-codes')).toBeInTheDocument();
    expect(section.getByRole('button', { name: 'Fertig' })).toBeDisabled();
    await user.click(section.getByLabelText('Ich habe die Codes gespeichert.'));
    await user.click(section.getByRole('button', { name: 'Fertig' }));
    expect(section.queryByTestId('recovery-codes')).not.toBeInTheDocument();
  });

  it('a form of the security page opens only on its button and closes again with "Abbrechen"', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    renderApp('/settings/security');
    await screen.findByRole('heading', { name: 'Anmeldung und Sicherheit', level: 1 });
    // Nothing asks for a password before a button is pressed.
    expect(screen.queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument();
    for (const [region, opener] of [
      ['Passwort ändern', 'Passwort ändern'],
      ['Authenticator neu verbinden', 'Authenticator neu verbinden'],
      ['Neue Wiederherstellungscodes', 'Neue Codes erzeugen'],
    ] as const) {
      const section = within(screen.getByRole('region', { name: region }));
      await user.click(section.getByRole('button', { name: opener }));
      expect(section.getByLabelText('Aktuelles Passwort')).toBeInTheDocument();
      await user.click(section.getByRole('button', { name: 'Abbrechen' }));
      expect(section.queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument();
      expect(section.getByRole('button', { name: opener })).toBeInTheDocument();
    }
  });

  it('the password dialog closes after success and says what happened', async () => {
    mockApi(signedInRoutes({ 'POST /api/auth/password': () => ok({ endedSessions: 1 }) }));
    const user = userEvent.setup();
    renderApp('/settings/security');
    const section = within(await screen.findByRole('region', { name: 'Passwort ändern' }));
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    await user.type(section.getByLabelText('Aktuelles Passwort'), 'altes-passwort-123');
    await user.type(section.getByLabelText('Code aus der App oder Wiederherstellungscode'), '123456');
    await user.type(section.getByLabelText('Neues Passwort'), 'ein-neues-langes-passwort');
    await user.click(section.getByRole('button', { name: 'Passwort ändern' }));
    expect(await section.findByText('Das Passwort ist geändert. Eine andere Sitzung wurde beendet.')).toBeInTheDocument();
    expect(section.queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument();
  });

  it('every page below the settings has a way back', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/sessions': () => ok({ sessions: [] }) }));
    const user = userEvent.setup();
    const { history } = renderApp('/settings/sessions');
    const crumb = await screen.findByRole('navigation', { name: 'Pfad' });
    expect(within(crumb).getByText('Sitzungen')).toHaveAttribute('aria-current', 'page');
    await user.click(within(crumb).getByRole('link', { name: 'Einstellungen' }));
    await waitFor(() => expect(history.location.pathname).toBe('/settings'));
  });
});
