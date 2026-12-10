import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const VIEW = { organizationName: 'Muster Beratung', email: 'berta@kanzlei.test', displayName: 'Berta Beraterin', role: 'advisor_books', expiresAt: '2099-01-08T08:00:00.000Z', hasLogin: false };
const TOTP = { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/MARIE:berta%40kanzlei.test?secret=JBSWY3DPEHPK3PXP&issuer=MARIE' };
const CODES = Array.from({ length: 10 }, (_, index) => `abcd${index}-efgh${index}`);
const SIGNED_OUT = () => fail(401, 'unauthenticated', 'Not signed in.');

describe('the page of an invitation', () => {
  it('says who invites to what, and a new person gets the whole way: password, authenticator, codes, sign-in', async () => {
    const api = mockApi({
      'GET /api/invitations/tok-1': () => ok(VIEW),
      'POST /api/invitations/tok-1/accept': () => ({ status: 201, body: { totp: TOTP, email: VIEW.email, next: 'x' } }),
      'POST /api/invitations/tok-1/confirm': () => ok({ recoveryCodes: CODES, organizationName: 'Muster Beratung', next: 'POST /api/auth/sign-in' }),
      'GET /api/auth/session': SIGNED_OUT,
      'GET /api/setup': () => ok({ needed: false, stage: 'complete' }),
    });
    const user = userEvent.setup();
    renderApp('/invitation/tok-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Einladung zu Muster Beratung' })).toBeInTheDocument();
    expect(screen.getByText(/Steuerberatung, bucht/u)).toBeInTheDocument();
    expect(screen.getByText(/berta@kanzlei\.test/u)).toBeInTheDocument();
    expect(screen.getByText(/Der Link gilt noch bis .*2099/u)).toBeInTheDocument();

    // A weak password is refused before the server is asked.
    await user.type(screen.getByLabelText('Passwort'), 'kurz');
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(screen.getAllByText(/zu kurz/u).length).toBeGreaterThan(0);
    expect(api.callsTo('POST /api/invitations/tok-1/accept')).toHaveLength(0);

    await user.clear(screen.getByLabelText('Passwort'));
    await user.type(screen.getByLabelText('Passwort'), 'ein-sehr-langes-passwort');
    await user.click(screen.getByRole('button', { name: 'Weiter zum Authenticator' }));
    expect(await screen.findByTestId('totp-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP');
    expect(api.callsTo('POST /api/invitations/tok-1/accept')[0]?.body).toEqual({ password: 'ein-sehr-langes-passwort' });

    await user.type(screen.getByLabelText('Code aus der App'), '123456');
    await user.click(screen.getByRole('button', { name: 'Code bestätigen' }));
    const codes = await screen.findByTestId('recovery-codes');
    expect(within(codes).getAllByRole('listitem')).toHaveLength(10);
    expect(api.callsTo('POST /api/invitations/tok-1/confirm')[0]?.body).toEqual({ code: '123456' });

    const next = screen.getByRole('button', { name: 'Weiter zur Anmeldung' });
    expect(next).toBeDisabled();
    await user.click(screen.getByLabelText(/Codes gespeichert/u));
    await user.click(next);
    expect(await screen.findByRole('heading', { level: 1, name: 'Anmelden' })).toBeInTheDocument();
  });

  it('a person who has a sign-in is sent to sign in and comes back to the invitation', async () => {
    mockApi({
      'GET /api/invitations/tok-2': () => ok({ ...VIEW, hasLogin: true }),
      'GET /api/auth/session': SIGNED_OUT,
    });
    renderApp('/invitation/tok-2');
    const link = await screen.findByRole('link', { name: 'Anmelden' });
    expect(link.getAttribute('href')).toContain('redirect=%2Finvitation%2Ftok-2');
    expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
  });

  it('a signed-in person with the right address accepts and then goes to the organization', async () => {
    const session = { ...sessionView(), user: { id: 'u-9', email: 'berta@kanzlei.test', displayName: 'Berta Beraterin' } };
    const api = mockApi({
      'GET /api/invitations/tok-3': () => ok({ ...VIEW, hasLogin: true }),
      'GET /api/auth/session': () => ok(session),
      'POST /api/invitations/tok-3/accept': () => ok({ organizationId: 'org-1', organizationName: 'Muster Beratung', role: 'advisor_books' }),
      'POST /api/auth/organization': () => ok(session),
      'POST /api/commands/tax_profile.list': () => ok({ periods: [{ id: 'p-1', validFrom: '2026-01-01' }] }),
      'POST /api/commands/setup.get': () => ok({ origin: 'new', listDismissed: true, taxProfile: true, items: {} }),
      'POST /api/commands/overview.get': () => fail(403, 'forbidden', 'no'),
    });
    const user = userEvent.setup();
    renderApp('/invitation/tok-3');
    await user.click(await screen.findByRole('button', { name: 'Einladung annehmen' }));
    expect(await screen.findByText('Sie gehören jetzt zu Muster Beratung.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/invitations/tok-3/accept')[0]?.body).toEqual({});
    await user.click(screen.getByRole('button', { name: 'Zu Muster Beratung' }));
    await waitFor(() => expect(api.callsTo('POST /api/auth/organization')[0]?.body).toEqual({ organizationId: 'org-1' }));
  });

  it('a signed-in person with another address is told so and can sign out', async () => {
    const api = mockApi({
      'GET /api/invitations/tok-4': () => ok({ ...VIEW, hasLogin: true }),
      'GET /api/auth/session': () => ok(sessionView()),
      'POST /api/auth/sign-out': () => ({ status: 204 }),
    });
    const user = userEvent.setup();
    renderApp('/invitation/tok-4');
    expect(await screen.findByText(/Sie sind als maria@example\.test angemeldet, die Einladung gilt aber für berta@kanzlei\.test/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Einladung annehmen' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abmelden' }));
    await waitFor(() => expect(api.callsTo('POST /api/auth/sign-out')).toHaveLength(1));
  });

  it('a link that is dead gets one calm sentence and what to do, with no form', async () => {
    mockApi({ 'GET /api/invitations/tok-5': () => fail(404, 'not_found', 'No such invitation.'), 'GET /api/auth/session': SIGNED_OUT });
    renderApp('/invitation/tok-5');
    const dead = await screen.findByTestId('invitation-dead');
    expect(dead).toHaveTextContent('Diese Einladung gilt nicht mehr.');
    expect(dead).toHaveTextContent('Bitten Sie die Person, die Sie eingeladen hat, um eine neue Einladung.');
    expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
  });
});
