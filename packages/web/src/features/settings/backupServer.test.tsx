import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

const BASE = { isInstallationOwner: true, keySet: true, keySetAt: '2026-12-05T08:00:00.000Z', keyFingerprint: 'ab12cd34', keyCount: 1, lastBackup: { finishedAt: '2026-12-05T02:00:00.000Z', encrypted: true } };
const ARCHIVES = [
  { name: 'marie-2026-12-18.tar.enc', sizeBytes: 5_242_880, createdAt: '2026-12-18T02:00:00.000Z', kind: 'backup' },
  { name: 'marie-before-restore-2026-12-10.tar.enc', sizeBytes: 1_048_576, createdAt: '2026-12-10T09:00:00.000Z', kind: 'before_restore' },
  { name: 'from-elsewhere.tar.enc', sizeBytes: 2_097_152, createdAt: '2026-12-01T09:00:00.000Z', kind: 'upload' },
];
const job = (overrides: Record<string, unknown> = {}) => ({ id: 'job-1', kind: 'backup', status: 'running', step: 'dump', archiveName: null, startedAt: '2026-12-19T10:00:00.000Z', finishedAt: null, error: null, ...overrides });
const withServer = (server: { archives?: unknown[]; job?: unknown; importFolder?: boolean } | null, overrides: Record<string, unknown> = {}) => ({ ...BASE, ...overrides, server: server === null ? null : { archives: ARCHIVES, job: null, ...server } });
const routes = (status: unknown | (() => unknown), extra: Record<string, Handler> = {}) => signedInRoutes({ 'GET /api/installation/backup': () => ok(typeof status === 'function' ? (status as () => unknown)() : status), 'GET /api/installation/storage': () => fail(404, 'not_found', 'no'), ...extra });

describe('backups on the server', () => {
  it('shows the old card and none of the new controls when there is no backup service', async () => {
    mockApi(routes(withServer(null)));
    renderApp('/settings/backup');
    expect(await screen.findByText(/startet kein Backup/u)).toBeInTheDocument();
    expect(screen.queryByTestId('backup-server-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-start')).not.toBeInTheDocument();
  });

  it('shows no controls to a person who did not set up the installation', async () => {
    mockApi(routes(withServer(null, { isInstallationOwner: false })));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-not-owner')).toBeInTheDocument();
    expect(screen.queryByTestId('backup-server-card')).not.toBeInTheDocument();
  });

  it('lists the archives with kind, size, download and delete', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(withServer({}), { 'DELETE /api/installation/backups/from-elsewhere.tar.enc': () => ({ status: 204 }) }));
    renderApp('/settings/backup');
    const rows = await screen.findAllByTestId('backup-archive');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Hier gemacht');
    expect(rows[0]).toHaveTextContent('5 MB');
    expect(rows[1]).toHaveTextContent('Vor einer Wiederherstellung gemacht');
    expect(rows[2]).toHaveTextContent('Hochgeladen');
    expect(within(rows[0]!).getByTestId('backup-download')).toHaveAttribute('href', '/api/installation/backups/marie-2026-12-18.tar.enc');
    expect(within(rows[0]!).getByTestId('backup-download')).toHaveAttribute('download', 'marie-2026-12-18.tar.enc');
    expect(screen.getByText(/auf demselben Rechner wie MARIE/u)).toBeInTheDocument();

    await user.click(within(rows[2]!).getByTestId('backup-delete-open'));
    expect(await screen.findByTestId('backup-delete-dialog')).toHaveTextContent('from-elsewhere.tar.enc');
    expect(api.callsTo('DELETE /api/installation/backups/from-elsewhere.tar.enc')).toHaveLength(0);
    await user.click(screen.getByTestId('backup-delete-confirm'));
    await waitFor(() => expect(api.callsTo('DELETE /api/installation/backups/from-elsewhere.tar.enc')).toHaveLength(1));
  });

  it('uploads an archive', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(withServer({}), { 'POST /api/installation/backups/upload': () => ({ status: 201, body: { archive: ARCHIVES[2] } }) }));
    renderApp('/settings/backup');
    const input = await screen.findByTestId('backup-upload');
    await user.upload(input, new File(['x'], 'other.tar.enc', { type: 'application/octet-stream' }));
    await waitFor(() => expect(api.callsTo('POST /api/installation/backups/upload')).toHaveLength(1));
    expect(api.callsTo('POST /api/installation/backups/upload')[0]!.headers.get('X-Marie-File-Name')).toBe('other.tar.enc');
    expect(await screen.findByText(/liegt jetzt in der Liste/u)).toBeInTheDocument();
  });

  it('says why an upload is refused', async () => {
    const user = userEvent.setup();
    mockApi(routes(withServer({}), { 'POST /api/installation/backups/upload': () => fail(400, 'not_a_backup', 'no') }));
    renderApp('/settings/backup');
    await user.upload(await screen.findByTestId('backup-upload'), new File(['x'], 'x.tar.enc'));
    expect(await screen.findByText('Diese Datei ist kein MARIE-Backup.')).toBeInTheDocument();
  });

  it('disables the start without a key and says why', async () => {
    mockApi(routes(withServer({}, { keySet: false, keySetAt: null, keyFingerprint: null, keyCount: 0 })));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-start')).toBeDisabled();
    expect(screen.getByTestId('backup-start-reason')).toHaveTextContent('Backup-Schlüssel');
  });

  it('starts a backup, shows the running step and then the result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let state: 'idle' | 'dump' | 'verify' | 'done' = 'idle';
    const api = mockApi(
      routes(
        () => withServer({ job: state === 'idle' ? null : state === 'done' ? job({ status: 'done', step: null, finishedAt: '2026-12-19T10:03:00.000Z' }) : job({ step: state }) }),
        {
          'POST /api/installation/backups': () => {
            state = 'dump';
            return { status: 202, body: { job: job() } };
          },
        },
      ),
    );
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-start'));
    expect(await screen.findByTestId('backup-progress')).toHaveTextContent('Datenbank wird gesichert');
    expect(screen.getByTestId('backup-start')).toBeDisabled();
    state = 'verify';
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByText('Backup wird geprüft')).toBeInTheDocument();
    state = 'done';
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByTestId('backup-job-result')).toHaveTextContent('fertig');
    expect(screen.getByTestId('backup-start')).toBeEnabled();
    expect(api.callsTo('POST /api/installation/backups')).toHaveLength(1);
  });

  it('has no choice for the exports of the old system when the server has no import folder, and sends no body as before', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(withServer({}), { 'POST /api/installation/backups': () => ({ status: 202, body: { job: job() } }) }));
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-start'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/backups')).toHaveLength(1));
    expect(screen.queryByTestId('backup-include-import')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/installation/backups')[0]!.body).toBeUndefined();
  });

  it('offers the exports of the old system, on by default, sends the choice and remembers it', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(withServer({ importFolder: true }), { 'POST /api/installation/backups': () => ({ status: 202, body: { job: job() } }) }));
    const first = renderApp('/settings/backup');
    const box = await screen.findByTestId('backup-include-import');
    expect(box).toBeChecked();
    expect(screen.getByText(/die Sie für den Import abgerufen oder hochgeladen haben/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('backup-start'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/backups')).toHaveLength(1));
    expect(api.callsTo('POST /api/installation/backups')[0]!.body).toEqual({ includeImport: true });

    await user.click(box);
    expect(box).not.toBeChecked();
    expect(window.localStorage.getItem('marie.backupIncludeImport')).toBe('false');
    await user.click(screen.getByTestId('backup-start'));
    await waitFor(() => expect(api.callsTo('POST /api/installation/backups')).toHaveLength(2));
    expect(api.callsTo('POST /api/installation/backups')[1]!.body).toEqual({ includeImport: false });

    // another visit in this browser starts with the remembered choice
    first.unmount();
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-include-import')).not.toBeChecked();
  });

  it('offers the nightly backup of the exports, off by default, saves at once and shows a failure', async () => {
    const user = userEvent.setup();
    let saved = false;
    let refuse = false;
    const api = mockApi(
      routes(() => withServer({ importFolder: true }, { nightlyIncludeImport: saved }), {
        'PUT /api/installation/backup-settings': (request) => {
          if (refuse) return fail(403, 'not_installation_owner', 'no');
          saved = (request.body as { nightlyIncludeImport: boolean }).nightlyIncludeImport;
          return ok({ nightlyIncludeImport: saved });
        },
      }),
    );
    renderApp('/settings/backup');
    const box = await screen.findByTestId('backup-nightly-import-switch');
    expect(box).not.toBeChecked();
    expect(screen.getByTestId('backup-nightly-import')).toHaveTextContent('Proxmox-Dateien');
    await user.click(box);
    await waitFor(() => expect(api.callsTo('PUT /api/installation/backup-settings')).toHaveLength(1));
    expect(api.callsTo('PUT /api/installation/backup-settings')[0]!.body).toEqual({ nightlyIncludeImport: true });
    await waitFor(() => expect(screen.getByTestId('backup-nightly-import-switch')).toBeChecked());
    refuse = true;
    await user.click(screen.getByTestId('backup-nightly-import-switch'));
    expect(await screen.findByText(/Das kann nur die Person, die diese Installation eingerichtet hat/u)).toBeInTheDocument();
    expect(screen.getByTestId('backup-nightly-import-switch')).toBeChecked();
  });

  it('shows no nightly switch without an import folder', async () => {
    mockApi(routes(withServer({})));
    renderApp('/settings/backup');
    await screen.findByTestId('backup-start');
    expect(screen.queryByTestId('backup-nightly-import')).not.toBeInTheDocument();
  });

  it('says in the restore dialog what happens to the exports', async () => {
    const user = userEvent.setup();
    mockApi(routes(withServer({ importFolder: true })));
    renderApp('/settings/backup');
    const rows = await screen.findAllByTestId('backup-archive');
    await user.click(within(rows[0]!).getByTestId('backup-restore-open'));
    expect(await screen.findByTestId('backup-restore-dialog')).toHaveTextContent('ersetzen sie die Exporte auf diesem Server');
  });

  it('shows the reason when a start is refused', async () => {
    const user = userEvent.setup();
    mockApi(routes(withServer({}), { 'POST /api/installation/backups': () => fail(409, 'backup_busy', 'busy') }));
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-start'));
    expect(await screen.findByText(/Es läuft gerade ein anderer Auftrag/u)).toBeInTheDocument();
  });
});

describe('restore from a backup', () => {
  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    const rows = await screen.findAllByTestId('backup-archive');
    await user.click(within(rows[0]!).getByTestId('backup-restore-open'));
    return screen.findByTestId('backup-restore-dialog');
  }

  it('names what happens and needs password, code and the confirmation before it sends', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(withServer({}), { 'POST /api/installation/restore': () => ({ status: 202, body: { job: job({ id: 'job-r', kind: 'restore', step: 'open', archiveName: ARCHIVES[0]!.name }) } }) }));
    renderApp('/settings/backup');
    const dialog = await openDialog(user);
    expect(dialog).toHaveTextContent('ganzen Installation');
    expect(dialog).toHaveTextContent('geht verloren');
    expect(dialog).toHaveTextContent('Alle Personen werden abgemeldet');
    const submit = screen.getByTestId('backup-restore-submit');
    expect(submit).toBeDisabled();
    await user.click(screen.getByTestId('backup-restore-understood'));
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(api.callsTo('POST /api/installation/restore')).toHaveLength(0);
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.').length).toBeGreaterThan(0);

    await user.type(screen.getByLabelText('Aktuelles Passwort'), 'ein-sehr-langes-passwort-2026');
    await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
    await user.click(submit);
    await waitFor(() => expect(api.callsTo('POST /api/installation/restore')).toHaveLength(1));
    expect(api.callsTo('POST /api/installation/restore')[0]!.body).toEqual({ archiveName: ARCHIVES[0]!.name, currentPassword: 'ein-sehr-langes-passwort-2026', code: '123456' });
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('marie.restoreJob')).toBe('job-r');
    expect(screen.getByTestId('restore-step-open')).toHaveAttribute('data-state', 'running');
    expect(screen.getByTestId('restore-step-database')).toHaveAttribute('data-state', 'open');
  });

  it('shows a refused password in the dialog', async () => {
    const user = userEvent.setup();
    mockApi(routes(withServer({}), { 'POST /api/installation/restore': () => fail(403, 'reauthentication_failed', 'no') }));
    renderApp('/settings/backup');
    await openDialog(user);
    await user.click(screen.getByTestId('backup-restore-understood'));
    await user.type(screen.getByLabelText('Aktuelles Passwort'), 'falsch-falsch-falsch-1');
    await user.type(screen.getByLabelText(/Code aus der App/u), '123456');
    await user.click(screen.getByTestId('backup-restore-submit'));
    expect(await screen.findByText('Passwort oder Code stimmen nicht.')).toBeInTheDocument();
    expect(screen.getByTestId('backup-restore-dialog')).toBeInTheDocument();
  });

  it('follows the job after a reload, survives 503 and an unreachable server, and ends with the sign-in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.sessionStorage.setItem('marie.restoreJob', 'job-r');
    const answers: unknown[] = [
      { status: 200, body: { job: job({ id: 'job-r', kind: 'restore', step: 'database' }) } },
      { status: 503, body: { error: { reason: 'maintenance', message: 'maintenance' } } },
      { status: 200, body: { job: job({ id: 'job-r', kind: 'restore', step: 'swap' }) } },
      { status: 200, body: { job: job({ id: 'job-r', kind: 'restore', status: 'done', step: null, finishedAt: '2026-12-19T10:09:00.000Z' }) } },
    ];
    const api = mockApi(routes(withServer({}), { 'GET /api/installation/restore/job-r': () => answers.shift() as never }));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(screen.getByTestId('restore-step-database')).toHaveAttribute('data-state', 'running');
    expect(screen.getByTestId('restore-step-migrate')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('restore-step-open')).toHaveAttribute('data-state', 'done');
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(screen.getByText(/antwortet gerade nicht/u)).toBeInTheDocument();
    expect(screen.getByTestId('restore-step-database')).toHaveAttribute('data-state', 'running');
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(screen.getByTestId('restore-step-swap')).toHaveAttribute('data-state', 'running');
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByTestId('backup-restore-done')).toHaveTextContent('Bitte melden Sie sich neu an.');
    expect(screen.getByTestId('backup-restore-signin')).toHaveAttribute('href', '/sign-in');
    // Dropped in an effect, just after the text is there.
    await waitFor(() => expect(window.sessionStorage.getItem('marie.restoreJob')).toBeNull());
    expect(api.callsTo('GET /api/installation/restore/job-r').length).toBe(4);
  });

  it('a restore found on the server is followed without a break, and the page itself asks no more meanwhile', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = job({ id: 'job-r', kind: 'restore', step: 'database' });
    let answered = 0;
    const api = mockApi(
      routes(withServer({ job: running }), {
        // slower than the page would ask for its own state: a break in the polling would show as a request that never counts
        'GET /api/installation/restore/job-r': async () => {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          answered += 1;
          return { body: { job: running } };
        },
      }),
    );
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    const asked = api.callsTo('GET /api/installation/backup').length;
    for (let round = 0; round < 8; round += 1) await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(answered).toBeGreaterThanOrEqual(2);
    expect(api.callsTo('GET /api/installation/backup').length).toBe(asked);
  });

  it('says that nothing was changed when a restore fails before it touched anything', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.sessionStorage.setItem('marie.restoreJob', 'job-r');
    mockApi(
      routes(withServer({}), {
        'GET /api/installation/restore/job-r': () => ({ body: { job: job({ id: 'job-r', kind: 'restore', status: 'failed', step: 'open', error: { code: 'archive_newer_version', changed: false } }) } }),
      }),
    );
    renderApp('/settings/backup');
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByTestId('backup-restore-failed')).toHaveTextContent('neueren MARIE-Version');
    expect(screen.getByTestId('backup-job-changed')).toHaveTextContent('Es wurde nichts verändert.');
    expect(screen.getByTestId('restore-step-open')).toHaveAttribute('data-state', 'failed');
    expect(screen.getByTestId('restore-step-database')).toHaveAttribute('data-state', 'open');
  });

  it('warns that the state may have changed when the restore was interrupted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.sessionStorage.setItem('marie.restoreJob', 'job-r');
    mockApi(
      routes(withServer({}), {
        'GET /api/installation/restore/job-r': () => ({ body: { job: job({ id: 'job-r', kind: 'restore', status: 'failed', step: 'files', error: { code: 'interrupted', changed: true } }) } }),
      }),
    );
    renderApp('/settings/backup');
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByTestId('backup-restore-failed')).toHaveTextContent('deploy/marie restore');
    expect(screen.getByTestId('backup-job-changed')).toHaveTextContent('kann verändert sein');
  });
});
