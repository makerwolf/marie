import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { sheetAsText } from './backupModel';

afterEach(() => {
  vi.unstubAllGlobals();
});

const NONE = { isInstallationOwner: true, keySet: false, keySetAt: null, keyFingerprint: null, keyCount: 0, lastBackup: null };
const SET = { isInstallationOwner: true, keySet: true, keySetAt: '2026-12-05T08:00:00.000Z', keyFingerprint: 'ab12cd34', keyCount: 1, lastBackup: { finishedAt: '2026-12-05T02:00:00.000Z', encrypted: true } };
const SECRET = 'U0VDUkVULUtFWS1URVNULVZBTFVF';
const KEY_ONE = 'QkFDS1VQLUtFWS1PTkUtVEVTVA==';
const KEY_TWO = 'QkFDS1VQLUtFWS1UV08tVEVTVA==';
const SHEET_ONE = { createdAt: '2026-12-05T09:30:00.000Z', origin: 'https://marie.example.test', secretKey: SECRET, backupKeys: [{ key: KEY_ONE, fingerprint: 'ab12cd34', createdAt: '2026-12-05T09:30:00.000Z', current: true }] };
const SHEET_TWO = {
  ...SHEET_ONE,
  backupKeys: [
    { key: KEY_TWO, fingerprint: 'ef56ab78', createdAt: '2026-12-05T09:30:00.000Z', current: true },
    { key: KEY_ONE, fingerprint: 'ab12cd34', createdAt: '2026-12-01T09:30:00.000Z', current: false },
  ],
};

const routes = (status: Record<string, unknown>, extra: Record<string, Handler> = {}) => signedInRoutes({ 'GET /api/installation/backup': () => ok(status), 'GET /api/installation/storage': () => fail(404, 'not_found', 'no'), ...extra });

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(await screen.findByLabelText('Aktuelles Passwort'), 'ein-sehr-langes-passwort-2026');
  await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
  await user.click(screen.getByTestId('backup-submit'));
}

describe('the backup page', () => {
  it('is linked from the settings', async () => {
    mockApi(routes(NONE));
    renderApp('/settings');
    expect(await screen.findByTestId('backup-link')).toHaveAttribute('href', '/settings/backup');
  });

  it('shows the state of the installation owner without a key and warns before it asks', async () => {
    mockApi(routes(NONE));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-key-state')).toHaveTextContent('Noch keiner gesetzt');
    expect(screen.getByTestId('backup-last')).toHaveTextContent('Noch kein Backup verzeichnet.');
    expect(screen.getByText(/deploy\/marie backup bricht dann ab/u)).toBeInTheDocument();
    expect(screen.getByText(/startet kein Backup/u)).toBeInTheDocument();
    const warning = screen.getByTestId('backup-warning');
    expect(warning).toHaveTextContent('wird einmal angezeigt und kann danach nicht mehr angezeigt werden');
    expect(warning).toHaveTextContent('Ohne das Blatt und ohne die laufende Installation öffnet nichts ein Backup');
    expect(warning).toHaveTextContent('ein neuer Schlüssel');
    expect(screen.getByRole('heading', { name: 'Backup-Schlüssel erstellen' })).toBeInTheDocument();
  });

  it('shows the key, its date, identifier and the last backup, and offers a new key', async () => {
    const user = userEvent.setup();
    mockApi(routes(SET));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-key-state')).toHaveTextContent('Vorhanden');
    expect(screen.getByTestId('backup-key-fingerprint')).toHaveTextContent('ab12cd34');
    expect(screen.getByTestId('backup-last')).toHaveTextContent('verschlüsselt');
    expect(screen.getByTestId('backup-last')).not.toHaveTextContent('nicht verschlüsselt');
    expect(screen.queryByTestId('backup-form')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('backup-replace'));
    expect(screen.getByRole('heading', { name: 'Neuen Backup-Schlüssel setzen' })).toBeInTheDocument();
    expect(screen.getByTestId('backup-warning')).toBeInTheDocument();
  });

  it('says when the last backup was not encrypted', async () => {
    mockApi(routes({ ...SET, lastBackup: { finishedAt: '2026-12-05T02:00:00.000Z', encrypted: false } }));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-last')).toHaveTextContent('nicht verschlüsselt');
  });

  it('shows a person who did not set up the installation the state and one sentence, no form', async () => {
    mockApi(routes({ ...SET, isInstallationOwner: false }));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-not-owner')).toHaveTextContent('nur die Person, die diese Installation eingerichtet hat');
    expect(screen.getByTestId('backup-key-fingerprint')).toBeInTheDocument();
    expect(screen.queryByTestId('backup-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-replace')).not.toBeInTheDocument();
  });

  it('asks for password and code before it sends anything', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok(SHEET_ONE) }));
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-submit'));
    expect(api.callsTo('POST /api/installation/backup-key')).toHaveLength(0);
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.').length).toBeGreaterThan(0);
  });

  it.each([
    ['reauthentication_failed', 403, 'Passwort oder Code stimmen nicht.'],
    ['not_installation_owner', 403, 'Nur die Person, die diese Installation eingerichtet hat'],
    ['too_many_attempts', 429, 'Zu viele'],
    ['invalid_input', 400, 'Die Eingabe passt nicht.'],
  ])('shows the sentence for %s and keeps the form', async (reason, status, text) => {
    const user = userEvent.setup();
    mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => fail(status, reason, 'refused') }));
    renderApp('/settings/backup');
    await fillAndSubmit(user);
    expect(await screen.findByText(new RegExp(text, 'u'))).toBeInTheDocument();
    expect(screen.getByTestId('backup-form')).toBeInTheDocument();
    expect(screen.queryByTestId('backup-sheet')).not.toBeInTheDocument();
  });

  it('shows the sheet with one key, sends password and code, and holds nothing in a cache', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok(SHEET_ONE) }));
    const { queryClient } = renderApp('/settings/backup');
    await fillAndSubmit(user);
    const sheet = await screen.findByTestId('backup-sheet');
    expect(api.callsTo('POST /api/installation/backup-key')[0]?.body).toEqual({ currentPassword: 'ein-sehr-langes-passwort-2026', code: '123456' });
    expect(sheet).toHaveTextContent('Wiederherstellungsblatt');
    expect(screen.getByTestId('backup-sheet-origin')).toHaveTextContent('https://marie.example.test');
    expect(screen.getByTestId('backup-sheet-secret-key')).toHaveTextContent(SECRET);
    expect(screen.getByTestId('backup-sheet-current-key')).toHaveTextContent(KEY_ONE);
    expect(screen.queryByTestId('backup-sheet-earlier')).not.toBeInTheDocument();
    expect(sheet).toHaveTextContent('deploy/setup.sh --recovery');
    expect(sheet).toHaveTextContent('deploy/marie restore <Archiv>');
    expect(sheet).toHaveTextContent('kann nicht noch einmal angezeigt werden');
    // Nothing of the sheet in the query cache or the mutation cache, nor in the browser's storage.
    const cached = JSON.stringify([queryClient.getQueryCache().getAll().map((query) => query.state.data), queryClient.getMutationCache().getAll().map((mutation) => mutation.state)]);
    expect(cached).not.toContain(SECRET);
    expect(cached).not.toContain(KEY_ONE);
    expect(JSON.stringify({ ...localStorage })).not.toContain(KEY_ONE);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(KEY_ONE);
    expect(window.location.href).not.toContain(KEY_ONE);
  });

  it('leaves out the address line when there is none', async () => {
    const user = userEvent.setup();
    mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok({ ...SHEET_ONE, origin: null }) }));
    renderApp('/settings/backup');
    await fillAndSubmit(user);
    await screen.findByTestId('backup-sheet');
    expect(screen.queryByTestId('backup-sheet-origin')).not.toBeInTheDocument();
  });

  it('lists the earlier keys with date and identifier on the sheet of a second key', async () => {
    const user = userEvent.setup();
    mockApi(routes(SET, { 'POST /api/installation/backup-key': () => ok(SHEET_TWO) }));
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-replace'));
    await fillAndSubmit(user);
    expect(await screen.findByTestId('backup-sheet-current-key')).toHaveTextContent(KEY_TWO);
    const earlier = screen.getByTestId('backup-sheet-earlier');
    expect(earlier).toHaveTextContent('01.12.2026');
    expect(earlier).toHaveTextContent('ab12cd34');
    expect(screen.getByTestId('backup-sheet-earlier-key')).toHaveTextContent(KEY_ONE);
  });

  it('copies the whole sheet as plain text', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok(SHEET_TWO) }));
    renderApp('/settings/backup');
    await fillAndSubmit(user);
    await screen.findByTestId('backup-sheet');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByTestId('backup-sheet-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    for (const part of ['MARIE – Wiederherstellungsblatt', 'https://marie.example.test', SECRET, KEY_TWO, KEY_ONE, 'ef56ab78', 'ab12cd34', '1. Installieren Sie', '3. Melden Sie sich an', 'kann nicht noch einmal angezeigt werden']) {
      expect(text).toContain(part);
    }
  });

  it('prints through the browser', async () => {
    const user = userEvent.setup();
    const print = vi.fn();
    vi.stubGlobal('print', print);
    mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok(SHEET_ONE) }));
    renderApp('/settings/backup');
    await fillAndSubmit(user);
    await user.click(await screen.findByTestId('backup-sheet-print'));
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('lets the person finish only after the checkbox, drops the keys and reads the status again', async () => {
    const user = userEvent.setup();
    let state: Record<string, unknown> = NONE;
    mockApi(routes(NONE, { 'GET /api/installation/backup': () => ok(state), 'POST /api/installation/backup-key': () => ok(SHEET_ONE) }));
    renderApp('/settings/backup');
    await fillAndSubmit(user);
    const done = await screen.findByTestId('backup-sheet-done');
    expect(done).toBeDisabled();
    await user.click(screen.getByTestId('backup-sheet-kept'));
    expect(done).toBeEnabled();
    state = SET;
    await user.click(done);
    expect(await screen.findByTestId('backup-key-state')).toHaveTextContent('Vorhanden');
    expect(screen.queryByTestId('backup-sheet')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(KEY_ONE);
  });

  it('asks before the page is left while the sheet is not kept', async () => {
    const user = userEvent.setup();
    mockApi(routes(NONE, { 'POST /api/installation/backup-key': () => ok(SHEET_ONE) }));
    const { history } = renderApp('/settings/backup');
    await fillAndSubmit(user);
    await screen.findByTestId('backup-sheet');
    void history.push('/settings');
    expect(await screen.findByTestId('backup-leave-dialog')).toHaveTextContent('nicht noch einmal angezeigt werden');
    await user.click(screen.getByText('Beim Blatt bleiben'));
    await waitFor(() => expect(screen.queryByTestId('backup-leave-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('backup-sheet')).toBeInTheDocument();
  });

  it('builds the text with the German date and the earlier keys only when there are any', () => {
    const t = ((key: string) => key) as never;
    const text = sheetAsText(SHEET_ONE, { t, date: (iso: string) => iso });
    expect(text).toContain(SECRET);
    expect(text).not.toContain('backup.sheet.earlier:');
  });
});
