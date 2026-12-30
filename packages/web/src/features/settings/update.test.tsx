import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { commandAfterFailure, stepStates } from './updateModel';

afterEach(() => {
  vi.unstubAllGlobals();
});

const RELEASE = { tag: 'v2026.12.0-alpha.5', name: 'Alpha 5', notes: 'Neu:\n- <b>Fett</b> bleibt Text\n- Zweite Zeile', url: 'https://github.com/makerwolf/marie/releases/tag/v2026.12.0-alpha.5' };
const VIEW = {
  isInstallationOwner: true,
  installedVersion: 'v2026.12.0-alpha.4',
  checkEnabled: true,
  lastCheck: { at: '2026-12-20T08:00:00.000Z', error: null },
  release: RELEASE,
  comparison: 'newer',
  host: { available: true, installed: 'v2026.12.0-alpha.4' },
  folderWritable: true,
  request: null,
  state: null,
  requestExpired: false,
};
const STATE = { id: '3f2b8a52-7c3e-4f0a-9d3a-0a5b0c4d1e11', tag: RELEASE.tag, from: 'v2026.12.0-alpha.4', step: 'building', error: null, startedAt: '2026-12-20T09:00:00.000Z', endedAt: null };

const routes = (view: Record<string, unknown>, extra: Record<string, Handler> = {}) => signedInRoutes({ 'GET /api/installation/update': () => ok(view), ...extra });

describe('the update page', () => {
  it('is linked from the settings', async () => {
    mockApi(routes(VIEW));
    renderApp('/settings');
    expect(await screen.findByTestId('update-link')).toHaveAttribute('href', '/settings/update');
  });

  it('shows an available update with its notes as text and the button', async () => {
    mockApi(routes(VIEW));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-newest')).toHaveTextContent('Alpha 5 (v2026.12.0-alpha.5)');
    expect(screen.getByTestId('update-installed')).toHaveTextContent('v2026.12.0-alpha.4');
    expect(screen.getByTestId('update-comparison')).toHaveTextContent('neuere Version');
    // the notes are text: the tag stays visible and no element is made of it
    const notes = screen.getByTestId('update-notes');
    expect(notes).toHaveTextContent('<b>Fett</b> bleibt Text');
    expect(notes.querySelector('b')).toBeNull();
    expect(screen.getByTestId('update-release-link')).toHaveAttribute('href', RELEASE.url);
    expect(screen.getByTestId('update-release-link')).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByTestId('update-start')).toHaveTextContent('Auf v2026.12.0-alpha.5 aktualisieren');
    expect(screen.queryByTestId('update-no-host')).not.toBeInTheDocument();
    expect(screen.getByTestId('update-check-hint')).toHaveTextContent('GitHub sieht die Adresse Ihres Servers');
  });

  it('asks for password and code and sends the tag, then shows the waiting request', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(VIEW, { 'POST /api/installation/update': () => ({ status: 202, body: { request: { id: STATE.id, tag: RELEASE.tag, requestedAt: '2026-12-20T09:00:00.000Z' } } }) }));
    renderApp('/settings/update');
    await user.click(await screen.findByTestId('update-start'));
    const dialog = await screen.findByTestId('update-start-dialog');
    expect(dialog).toHaveTextContent('Backup gemacht');
    await user.click(screen.getByTestId('update-start-submit'));
    expect(api.callsTo('POST /api/installation/update')).toHaveLength(0);
    await user.type(screen.getByLabelText('Aktuelles Passwort'), 'ein-sehr-langes-passwort-2026');
    await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
    api.on('GET /api/installation/update', () => ok({ ...VIEW, request: { id: STATE.id, tag: RELEASE.tag, requestedAt: '2026-12-20T09:00:00.000Z' } }));
    await user.click(screen.getByTestId('update-start-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/update')).toHaveLength(1));
    expect(api.callsTo('POST /api/installation/update')[0]!.body).toEqual({ tag: RELEASE.tag, password: 'ein-sehr-langes-passwort-2026', code: '123456', allowUncomparable: false });
    expect(await screen.findByTestId('update-running')).toHaveTextContent('holt ihn gleich ab');
  });

  it('shows the reason when a start is refused', async () => {
    const user = userEvent.setup();
    mockApi(routes(VIEW, { 'POST /api/installation/update': () => fail(409, 'host_unavailable', 'no host') }));
    renderApp('/settings/update');
    await user.click(await screen.findByTestId('update-start'));
    await user.type(await screen.findByLabelText('Aktuelles Passwort'), 'ein-sehr-langes-passwort-2026');
    await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
    await user.click(screen.getByTestId('update-start-submit'));
    expect(await screen.findByText(/Aktualisierungsdienst auf dem Server meldet sich gerade nicht/u)).toBeInTheDocument();
  });

  it('needs a confirmation where the installed version cannot be compared', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ ...VIEW, installedVersion: 'local-20261220', comparison: 'uncomparable' }, { 'POST /api/installation/update': () => ({ status: 202, body: {} }) }));
    renderApp('/settings/update');
    await user.click(await screen.findByTestId('update-start'));
    await user.type(await screen.findByLabelText('Aktuelles Passwort'), 'ein-sehr-langes-passwort-2026');
    await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
    expect(screen.getByTestId('update-start-submit')).toBeDisabled();
    await user.click(screen.getByTestId('update-uncomparable-confirm'));
    await user.click(screen.getByTestId('update-start-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/update')).toHaveLength(1));
    expect(api.callsTo('POST /api/installation/update')[0]!.body.allowUncomparable).toBe(true);
  });

  it('shows the command for the host instead of the button where no update service answers', async () => {
    mockApi(routes({ ...VIEW, host: { available: false, installed: null } }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-no-host')).toHaveTextContent('kein Aktualisierungsdienst');
    expect(screen.getByTestId('update-host-command')).toHaveTextContent('sudo /opt/marie/current/deploy/proxmox/update.sh');
    expect(screen.queryByTestId('update-start')).not.toBeInTheDocument();
  });

  it('shows the command and the reason where MARIE may not write into the folder of the update service', async () => {
    mockApi(routes({ ...VIEW, folderWritable: false }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-no-host')).toHaveTextContent('darf in seinem Ordner nicht schreiben');
    expect(screen.getByTestId('update-host-command')).toHaveTextContent('sudo /opt/marie/current/deploy/proxmox/update.sh');
    expect(screen.queryByTestId('update-start')).not.toBeInTheDocument();
  });

  it('shows no action when MARIE is up to date, and says that a request expired', async () => {
    mockApi(routes({ ...VIEW, comparison: 'same' }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-comparison')).toHaveTextContent('auf dem neuesten Stand');
    expect(screen.queryByTestId('update-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('update-notes')).not.toBeInTheDocument();
  });

  it('shows the running step and that MARIE restarts while the asks fail', async () => {
    const api = mockApi(routes({ ...VIEW, state: STATE }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-running')).toHaveTextContent('Aktualisierung auf v2026.12.0-alpha.5 läuft');
    expect(screen.getByTestId('update-step-backup')).toHaveAttribute('data-state', 'done');
    expect(screen.getByTestId('update-step-building')).toHaveAttribute('data-state', 'running');
    expect(screen.getByTestId('update-step-starting')).toHaveAttribute('data-state', 'open');
    expect(screen.queryByTestId('update-start')).not.toBeInTheDocument();
    api.on('GET /api/installation/update', () => {
      throw new Error('connection refused');
    });
    await waitFor(() => expect(screen.getByTestId('update-restarting')).toHaveTextContent('MARIE startet neu'), { timeout: 8000 });
  }, 12_000);

  it('offers a reload when the update finished while the page watched', async () => {
    const api = mockApi(routes({ ...VIEW, state: STATE }));
    renderApp('/settings/update');
    await screen.findByTestId('update-running');
    api.on('GET /api/installation/update', () => ok({ ...VIEW, installedVersion: RELEASE.tag, comparison: 'same', state: { ...STATE, step: 'done', endedAt: '2026-12-20T09:05:00.000Z' } }));
    expect(await screen.findByTestId('update-done', {}, { timeout: 8000 })).toHaveTextContent('MARIE läuft jetzt auf v2026.12.0-alpha.5');
    expect(screen.getByTestId('update-reload')).toBeInTheDocument();
  }, 12_000);

  it('shows the failed step with the command for the host', async () => {
    mockApi(routes({ ...VIEW, state: { ...STATE, step: 'failed', error: 'update_failed', endedAt: '2026-12-20T09:05:00.000Z' } }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-failed-reason')).toHaveTextContent('Backup, Bauen oder Neustart sind fehlgeschlagen');
    expect(screen.getByTestId('update-failed-command')).toHaveTextContent('sudo /opt/marie/current/deploy/proxmox/update.sh');
  });

  it('names the finish command when the failed update left the new release in place', async () => {
    mockApi(routes({ ...VIEW, installedVersion: STATE.tag!, state: { ...STATE, step: 'failed', error: 'update_failed', endedAt: '2026-12-20T09:05:00.000Z' } }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-failed-command')).toHaveTextContent('sudo /opt/marie/current/deploy/marie update');
  });

  it('shows a person who is not the owner one sentence and nothing else', async () => {
    mockApi(routes({ isInstallationOwner: false }));
    renderApp('/settings/update');
    expect(await screen.findByTestId('update-not-owner')).toHaveTextContent('nur die Person, die diese Installation eingerichtet hat');
    expect(screen.queryByTestId('update-check-card')).not.toBeInTheDocument();
  });

  it('looks now on a click and says when it was looked just before', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(VIEW, { 'POST /api/installation/update/check': () => ok({ outcome: 'too_soon', view: VIEW }) }));
    renderApp('/settings/update');
    await user.click(await screen.findByTestId('update-check-now'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/update/check')).toHaveLength(1));
    expect(await screen.findByTestId('update-too-soon')).toBeInTheDocument();
  });

  it('switches the look off, and then the button to look is disabled', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(VIEW, { 'PUT /api/installation/update-settings': () => ok({ checkEnabled: false }) }));
    renderApp('/settings/update');
    await user.click(await screen.findByTestId('update-check-switch'));
    await waitFor(() => expect(api.callsTo('PUT /api/installation/update-settings')).toHaveLength(1));
    expect(api.callsTo('PUT /api/installation/update-settings')[0]!.body).toEqual({ checkEnabled: false });
  });
});

describe('the model of the page', () => {
  it('names the command after a failure', () => {
    expect(commandAfterFailure('update_failed', 'v2', 'v2')).toBe('sudo /opt/marie/current/deploy/marie update');
    expect(commandAfterFailure('update_failed', 'v2', 'v1')).toBe('sudo /opt/marie/current/deploy/proxmox/update.sh');
    expect(commandAfterFailure('download_failed', 'v2', 'v1')).toBe('sudo /opt/marie/current/deploy/proxmox/update.sh');
    expect(commandAfterFailure(null, null, null)).toBe('sudo /opt/marie/current/deploy/proxmox/update.sh');
  });
  it('marks the steps by the one the host reports', () => {
    const at = (step: string) => stepStates({ id: 'x', tag: 't', from: null, step, error: null, startedAt: '', endedAt: null } as never).map((s) => s.state);
    expect(at('downloading')).toEqual(['running', 'open', 'open', 'open']);
    expect(at('building')).toEqual(['done', 'done', 'running', 'open']);
    expect(at('done')).toEqual(['done', 'done', 'done', 'done']);
    expect(at('failed')).toEqual(['open', 'open', 'open', 'open']);
    expect(stepStates(null).map((s) => s.state)).toEqual(['open', 'open', 'open', 'open']);
  });
});
