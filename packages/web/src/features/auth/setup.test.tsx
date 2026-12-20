import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { SetupPage } from './Setup';

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const TOTP = { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/MARIE:maria%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=MARIE' };
const CODES = Array.from({ length: 10 }, (_, index) => `abcd${index}-efgh${index}`);

async function fillAccount(user: ReturnType<typeof userEvent.setup>, overrides: { password?: string } = {}) {
  await user.type(screen.getByLabelText('Einrichtungstoken'), 'the-token');
  await user.type(screen.getByLabelText('Ihr Name'), 'Maria Muster');
  await user.type(screen.getByLabelText('E-Mail-Adresse'), 'maria@example.test');
  await user.type(screen.getByLabelText('Passwort'), overrides.password ?? 'ein-sehr-langes-passwort');
  await user.type(screen.getByLabelText('Name Ihres Unternehmens'), 'Muster Beratung');
}

async function fillAccountWithoutToken(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Ihr Name'), 'Maria Muster');
  await user.type(screen.getByLabelText('E-Mail-Adresse'), 'maria@example.test');
  await user.type(screen.getByLabelText('Passwort'), 'ein-sehr-langes-passwort');
  await user.type(screen.getByLabelText('Name Ihres Unternehmens'), 'Muster Beratung');
}

describe('first-run setup with a setup link', () => {
  it('shows no token field, sends the token of the link and removes the fragment from the address', async () => {
    window.history.replaceState(null, '', '/setup#token=link-token_1');
    const api = mockApi({ 'POST /api/setup': () => ok({ totp: TOTP, baseCurrency: 'EUR' }) });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    expect(screen.queryByLabelText('Einrichtungstoken')).not.toBeInTheDocument();
    expect(screen.getByText('Der Einrichtungstoken kommt aus dem Link, den Sie geöffnet haben.')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    await fillAccountWithoutToken(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(await screen.findByRole('heading', { name: 'Authenticator-App verbinden' })).toBeInTheDocument();
    expect(api.callsTo('POST /api/setup')[0]?.body).toMatchObject({ setupToken: 'link-token_1' });
  });

  it('keeps the token for a reload of the page', () => {
    window.history.replaceState(null, '', '/setup#token=link-token_1');
    mockApi({});
    const first = renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    first.unmount();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    expect(screen.queryByLabelText('Einrichtungstoken')).not.toBeInTheDocument();
  });

  it('shows the field again, empty, when the server refuses the token of the link', async () => {
    window.history.replaceState(null, '', '/setup#token=old');
    mockApi({ 'POST /api/setup': () => fail(403, 'invalid_setup_token', 'Wrong token.') });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await fillAccountWithoutToken(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Einrichtungstoken stimmt nicht');
    expect(await screen.findByLabelText('Einrichtungstoken')).toHaveValue('');
    expect(window.sessionStorage.length).toBe(0);
  });

  it('shows the field with the hint that names the link when there is no link', () => {
    mockApi({});
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    expect(screen.getByLabelText('Einrichtungstoken')).toBeInTheDocument();
    expect(screen.getByText(/deploy\/marie setup-link/u)).toBeInTheDocument();
  });
});

describe('first-run setup', () => {
  it('names every missing field and sends nothing', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.')).toHaveLength(5);
    expect(api.calls).toHaveLength(0);
  });

  it('checks the password rules before asking the server, with the rule in words', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await fillAccount(user, { password: 'kurz' });
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(screen.getAllByText(/zu kurz: Es braucht mindestens 12 Zeichen/u).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Passwort')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls).toHaveLength(0);
  });

  it('the password can be shown and hidden', async () => {
    mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    const field = screen.getByLabelText('Passwort');
    expect(field).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Anzeigen' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Verbergen' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('gives a strength hint without a library or a request', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await user.type(screen.getByLabelText('Passwort'), 'correct horse battery staple');
    expect(screen.getByText(/^(Gut|Sehr gut)\.$/u)).toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
  });

  it('tells a person who comes back to an abandoned setup what to do', () => {
    mockApi({});
    renderIn(<SetupPage stage="enrolment_pending" onSignedIn={() => undefined} />);
    expect(screen.getByText(/Eine frühere Einrichtung wurde nicht abgeschlossen/u)).toBeInTheDocument();
  });

  it('shows a refused token as a sentence', async () => {
    mockApi({ 'POST /api/setup': () => fail(403, 'invalid_setup_token', 'Wrong token.') });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Einrichtungstoken stimmt nicht');
  });

  it('the whole way: key, code, recovery codes, first sign-in', async () => {
    const onSignedIn = vi.fn();
    const api = mockApi({
      'POST /api/setup': () => ok({ totp: TOTP, baseCurrency: 'EUR' }),
      'POST /api/setup/confirm': ({ body }) => (body.code === '111111' ? ok({ recoveryCodes: CODES }) : fail(401, 'invalid_code', 'Wrong code.')),
      'POST /api/auth/sign-in': () => ok({ status: 'second_factor_required', pendingToken: 'pending', expiresInSeconds: 300, methods: ['totp'] }),
      'POST /api/auth/second-factor': () => ok(sessionView()),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={onSignedIn} />);

    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(api.callsTo('POST /api/setup')[0]?.body).toEqual({
      setupToken: 'the-token', email: 'maria@example.test', displayName: 'Maria Muster', password: 'ein-sehr-langes-passwort', organizationName: 'Muster Beratung', country: 'AT',
    });

    // The key is shown as text next to the QR code, and the QR code has a text alternative.
    expect(await screen.findByRole('heading', { name: 'Authenticator-App verbinden' })).toBeInTheDocument();
    expect(screen.getByTestId('totp-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP');
    expect(await screen.findByRole('img', { name: 'QR-Code für die Authenticator-App' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('Code aus der App'), '000000');
    await user.click(screen.getByRole('button', { name: 'Code bestätigen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Code');
    await user.clear(screen.getByLabelText('Code aus der App'));
    await user.type(screen.getByLabelText('Code aus der App'), '111111');
    await user.click(screen.getByRole('button', { name: 'Code bestätigen' }));

    // Recovery codes: shown once, copy, and an explicit "I have saved them" before going on.
    expect(await screen.findByRole('heading', { name: 'Wiederherstellungscodes sichern' })).toBeInTheDocument();
    expect(within(screen.getByTestId('recovery-codes')).getAllByRole('listitem')).toHaveLength(10);
    const next = screen.getByRole('button', { name: 'Weiter zur Anmeldung' });
    expect(next).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Alle kopieren' }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(CODES.join('\n')));
    expect(await screen.findByRole('button', { name: 'Kopiert' })).toBeInTheDocument();
    await user.click(screen.getByLabelText('Ich habe die Codes gespeichert.'));
    expect(next).toBeEnabled();
    await user.click(next);

    // The first sign-in: the code that confirmed the key is used up, and the page says so.
    expect(await screen.findByRole('heading', { name: 'Zum ersten Mal anmelden' })).toBeInTheDocument();
    expect(screen.getByText(/ist verbraucht/u)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Sechsstelliger Code'), '222222');
    await user.click(screen.getByRole('button', { name: 'Anmelden' }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(api.callsTo('POST /api/auth/sign-in')[0]?.body).toEqual({ email: 'maria@example.test', password: 'ein-sehr-langes-passwort' });
  });

  it('the recovery codes can be saved as a text file, in the browser', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    mockApi({
      'POST /api/setup': () => ok({ totp: TOTP, baseCurrency: 'EUR' }),
      'POST /api/setup/confirm': () => ok({ recoveryCodes: CODES }),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    await user.type(await screen.findByLabelText('Code aus der App'), '123456');
    await user.click(screen.getByRole('button', { name: 'Code bestätigen' }));
    await user.click(await screen.findByRole('button', { name: 'Als Textdatei speichern' }));
    expect(create).toHaveBeenCalledTimes(1);
    const blob = create.mock.calls[0]?.[0] as unknown as Blob;
    expect(await blob.text()).toContain(CODES.join('\n'));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('can go back and repeat the first step (an abandoned attempt is replaced by the server)', async () => {
    const api = mockApi({ 'POST /api/setup': () => ok({ totp: TOTP, baseCurrency: 'EUR' }) });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    await user.click(await screen.findByRole('button', { name: 'Zurück zu Schritt 1' }));
    // The form keeps what was typed.
    expect(await screen.findByLabelText('E-Mail-Adresse')).toHaveValue('maria@example.test');
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    await screen.findByRole('heading', { name: 'Authenticator-App verbinden' });
    expect(api.callsTo('POST /api/setup')).toHaveLength(2);
  });

  it('the progress names the step in words', () => {
    mockApi({});
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    const progress = screen.getByRole('list', { name: 'Einrichtung, Schritt 1 von 5' });
    expect(within(progress).getByText('Zugang').closest('li')).toHaveAttribute('aria-current', 'step');
  });
});
