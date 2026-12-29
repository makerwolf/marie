import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SCOPES = ['bank:read', 'bank_fetch_key:read', 'bank_fetch_key:write'];
const NONE = { configured: false, provider: null, keyId: null, setAt: null, environment: 'production' };
const SET = { configured: true, provider: 'yaxi', keyId: 'key-123', setAt: '2026-12-05T08:00:00.000Z', environment: 'production' };

const routes = (state: Record<string, unknown>, extra: Record<string, Handler> = {}, scopes = SCOPES) =>
  signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes })), 'POST /api/commands/bank_fetch_key.get': () => ok(state), 'GET /api/bank-fetch/yaxi-archives': () => ok({ available: false, archives: [] }), 'POST /api/commands/bank_erste_connect.get': () => ok({ available: false, configured: false, environment: null, clientId: null, certificateUntil: null, setAt: null }), ...extra });

describe('the bank fetch key page', () => {
  it('is linked from the settings only with bank_fetch_key:read', async () => {
    mockApi(routes(NONE));
    const { unmount } = renderApp('/settings');
    expect(await screen.findByTestId('bank-fetch-link')).toHaveAttribute('href', '/settings/bank-fetch');
    unmount();
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['invoices:read'] })) }));
    renderApp('/settings');
    await screen.findByTestId('company-link');
    expect(screen.queryByTestId('bank-fetch-link')).not.toBeInTheDocument();
  });

  it('explains what the person agrees to and takes the key; the secret is a password field', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(NONE, { 'POST /api/commands/bank_fetch_key.set': () => ok(SET) }));
    renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('bank-key-none')).toBeInTheDocument();
    expect(screen.getByText(/Datenschutzerklärung von YAXI/u)).toBeInTheDocument();
    expect(screen.getByText(/Accounts, Balances und Transactions/u)).toBeInTheDocument();
    expect(screen.getByText(/1 000 Aufrufe/u)).toBeInTheDocument();
    expect(screen.getByText(/ruft MARIE einmal YAXI auf/u)).toBeInTheDocument();
    expect(screen.queryByTestId('bank-key-integration')).not.toBeInTheDocument();
    const secret = screen.getByLabelText('Geheimnis (Secret)');
    expect(secret).toHaveAttribute('type', 'password');
    expect(secret).toHaveValue('');

    await user.click(screen.getByTestId('bank-key-save'));
    expect(api.callsTo('POST /api/commands/bank_fetch_key.set')).toHaveLength(0);
    await user.type(screen.getByLabelText('Schlüssel-ID'), 'key-123');
    await user.type(secret, 'c2VjcmV0LXRlc3Q=');
    await user.click(screen.getByTestId('bank-key-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_fetch_key.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_fetch_key.set')[0]?.body).toEqual({ keyId: 'key-123', secret: 'c2VjcmV0LXRlc3Q=' });
  });

  it('shows the sentence of the app when the key is refused', async () => {
    const user = userEvent.setup();
    mockApi(routes(NONE, { 'POST /api/commands/bank_fetch_key.set': () => fail(422, 'domain_error', 'The provider did not accept the key.', { code: 'bank_fetch_key_refused' }) }));
    renderApp('/settings/bank-fetch');
    await user.type(await screen.findByLabelText('Schlüssel-ID'), 'key-123');
    await user.type(screen.getByLabelText('Geheimnis (Secret)'), 'c2VjcmV0LXRlc3Q=');
    await user.click(screen.getByTestId('bank-key-save'));
    expect(await screen.findByText(/YAXI hat den Schlüssel nicht angenommen/u)).toBeInTheDocument();
    expect(screen.getByTestId('bank-key-form')).toBeInTheDocument();
  });

  it('shows a stored key without its secret, replaces it and removes it after a confirmation', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(SET, { 'POST /api/commands/bank_fetch_key.set': () => ok(SET), 'POST /api/commands/bank_fetch_key.remove': () => ok(NONE) }));
    renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('bank-key-id')).toHaveTextContent('key-123');
    expect(screen.getByTestId('bank-key-facts')).toHaveTextContent('Geheimnis gespeichert');
    expect(screen.queryByLabelText('Geheimnis (Secret)')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('bank-key-replace'));
    expect(screen.getByLabelText('Geheimnis (Secret)')).toHaveValue('');
    expect(screen.getByLabelText('Schlüssel-ID')).toHaveValue('');
    await user.type(screen.getByLabelText('Schlüssel-ID'), 'key-456');
    await user.type(screen.getByLabelText('Geheimnis (Secret)'), 'bmV1ZXMtZ2VoZWltbmlz');
    await user.click(screen.getByTestId('bank-key-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_fetch_key.set')).toHaveLength(1));
    expect(await screen.findByTestId('bank-key-saved')).toBeInTheDocument();

    await user.click(screen.getByTestId('bank-key-remove'));
    const dialog = await screen.findByTestId('bank-key-remove-dialog');
    expect(dialog).toHaveTextContent('Verbindungen zu Ihren Banken bleiben');
    expect(dialog).toHaveTextContent('pausiert');
    expect(api.callsTo('POST /api/commands/bank_fetch_key.remove')).toHaveLength(0);
    await user.click(within(dialog).getByTestId('bank-key-remove-confirm'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_fetch_key.remove')).toHaveLength(1));
  });

  it('names the environment only when it is the integration environment', async () => {
    mockApi(routes({ ...NONE, environment: 'integration' }));
    renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('bank-key-integration')).toHaveTextContent('Integrationsumgebung');
  });

  it('offers no form to a person who may only read', async () => {
    mockApi(routes(SET, {}, ['bank_fetch_key:read']));
    renderApp('/settings/bank-fetch');
    await screen.findByTestId('bank-key-id');
    expect(screen.queryByTestId('bank-key-replace')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bank-key-remove')).not.toBeInTheDocument();
  });

  const ARCHIVE = { name: 'yaxi-20261227T202212Z-org-t.txt', keptAt: '2026-12-27T20:22:12.000Z', sizeBytes: 2048 };
  const archives = (list: unknown[], available = true): Record<string, Handler> => ({ 'GET /api/bank-fetch/yaxi-archives': () => ok({ available, archives: list }) });

  it('offers the diagnostic archives for download and says who gets them', async () => {
    mockApi(routes(SET, archives([ARCHIVE])));
    renderApp('/settings/bank-fetch');
    const card = await screen.findByTestId('yaxi-archives');
    const link = within(card).getByRole('link', { name: /^Herunterladen: Archiv vom 27\.12\.2026/u });
    expect(link).toHaveAttribute('href', `/api/bank-fetch/yaxi-archives/${ARCHIVE.name}`);
    expect(link).toHaveAttribute('download', ARCHIVE.name);
    expect(card).toHaveTextContent('2 KB');
    expect(card).toHaveTextContent('support@yaxi.tech');
    expect(card).toHaveTextContent('verschickt es deshalb nicht selbst');
  });

  it('says that there are none with a key, and shows no card without key and archive or where the server keeps none', async () => {
    mockApi(routes(SET, archives([])));
    const first = renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('yaxi-archives-none')).toBeInTheDocument();
    first.unmount();
    for (const [state, answer] of [[NONE, archives([])], [SET, archives([], false)]] as const) {
      const api = mockApi(routes(state, answer));
      const { unmount } = renderApp('/settings/bank-fetch');
      await screen.findByTestId('bank-key-card');
      await waitFor(() => expect(api.callsTo('GET /api/bank-fetch/yaxi-archives')).toHaveLength(1));
      expect(screen.queryByTestId('yaxi-archives')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('keeps the archives in reach after the key was removed, and asks for none without the right to write', async () => {
    mockApi(routes(NONE, archives([ARCHIVE])));
    const { unmount } = renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('yaxi-archive')).toBeInTheDocument();
    unmount();
    const api = mockApi(routes(SET, archives([ARCHIVE]), ['bank_fetch_key:read']));
    renderApp('/settings/bank-fetch');
    await screen.findByTestId('bank-key-id');
    expect(api.callsTo('GET /api/bank-fetch/yaxi-archives')).toHaveLength(0);
  });
});
