import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { SetupPage } from './Setup';

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  Reflect.deleteProperty(window, 'isSecureContext');
});

const KEY = btoa('b'.repeat(32));
const SECRET = btoa('s'.repeat(32));
const ARCHIVE = { name: 'upload-1.tar.enc', sizeBytes: 1_048_576, createdAt: '2026-12-20T09:00:00.000Z', kind: 'upload' };
const job = (overrides: Record<string, unknown> = {}) => ({ id: 'job-1', kind: 'restore', status: 'running', step: 'open', archiveName: ARCHIVE.name, startedAt: '2026-12-20T10:00:00.000Z', finishedAt: null, error: null, ...overrides });
const file = () => new File(['x'], 'marie-backup.tar.enc', { type: 'application/octet-stream' });

async function openRestore(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('setup-restore-open'));
  return screen.findByRole('heading', { name: 'Aus einem Backup wiederherstellen' });
}

async function fillAll(user: ReturnType<typeof userEvent.setup>, overrides: { backupKey?: string } = {}) {
  await user.type(screen.getByLabelText('Einrichtungstoken'), ' the-token ');
  await user.upload(screen.getByLabelText('Backup-Datei'), file());
  await user.type(screen.getByLabelText('Backup-Schlüssel'), overrides.backupKey ?? KEY);
  await user.type(screen.getByLabelText('MARIE_SECRET_KEY'), SECRET.slice(0, 20) + '\n ' + SECRET.slice(20));
}

describe('restore during the first-run setup', () => {
  it('shows nothing about a backup when the server offers none', () => {
    mockApi({});
    renderIn(<SetupPage stage="none" restore="none" onSignedIn={() => undefined} />);
    expect(screen.queryByTestId('setup-restore-offer')).not.toBeInTheDocument();
    renderIn(<SetupPage stage="none" onSignedIn={() => undefined} />);
    expect(screen.queryByText('Haben Sie schon ein Backup von MARIE?')).not.toBeInTheDocument();
  });

  it('offers it above the account form and leads back to "Neu beginnen"', async () => {
    mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    expect(screen.getByText('Haben Sie schon ein Backup von MARIE?')).toBeInTheDocument();
    expect(screen.getByLabelText('Name Ihres Unternehmens')).toBeInTheDocument();
    await openRestore(user);
    expect(screen.getByText(/Ohne das Wiederherstellungsblatt lässt sich das Backup nicht öffnen/u)).toBeInTheDocument();
    expect(screen.getByText(/mit der E-Mail-Adresse, dem Passwort und der Authenticator-App von damals/u)).toBeInTheDocument();
    expect(screen.getByLabelText('Backup-Schlüssel')).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByLabelText('MARIE_SECRET_KEY')).toHaveAttribute('type', 'password');
    await user.click(screen.getByTestId('setup-restore-back'));
    expect(await screen.findByLabelText('Name Ihres Unternehmens')).toBeInTheDocument();
  });

  it('warns that the keys cross the network unencrypted outside a secure context', async () => {
    mockApi({});
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    expect(screen.getByTestId('setup-restore-insecure')).toHaveTextContent('unverschlüsselt');
  });

  it('waits while the backup service starts and shows the form once it is there', async () => {
    let asked = 0;
    mockApi({ 'GET /api/setup': () => ok({ needed: true, stage: 'none', restore: ++asked < 2 ? 'starting' : 'available' }) });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="starting" onSignedIn={() => undefined} />);
    await openRestore(user);
    expect(await screen.findByTestId('setup-restore-starting')).toBeInTheDocument();
    expect(await screen.findByTestId('setup-restore-form', undefined, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByTestId('setup-restore-starting')).not.toBeInTheDocument();
  });

  it('with a setup link: shows no token field and sends the token of the link', async () => {
    window.history.replaceState(null, '', '/setup#token=link-token_1');
    const api = mockApi({ 'POST /api/setup/restore/archives': () => ok({ archives: [ARCHIVE] }), 'POST /api/setup/restore': () => ({ status: 202, body: { job: job() } }) });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    expect(screen.queryByLabelText('Einrichtungstoken')).not.toBeInTheDocument();
    expect(screen.getByTestId('setup-token-from-link')).toBeInTheDocument();
    await user.click(screen.getByTestId('setup-restore-list'));
    await user.click(await screen.findByRole('radio', { name: /upload-1\.tar\.enc/u }));
    expect(api.callsTo('POST /api/setup/restore/archives')[0]!.body).toEqual({ setupToken: 'link-token_1' });
    await user.type(screen.getByLabelText('Backup-Schlüssel'), KEY);
    await user.type(screen.getByLabelText('MARIE_SECRET_KEY'), SECRET);
    await user.click(screen.getByTestId('setup-restore-submit'));
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    expect(api.callsTo('POST /api/setup/restore')[0]!.body).toMatchObject({ setupToken: 'link-token_1' });
  });

  it('with a setup link the server refuses: the token field comes back, empty, also on the account form', async () => {
    window.history.replaceState(null, '', '/setup#token=old');
    mockApi({ 'POST /api/setup/restore/archives': () => fail(403, 'invalid_setup_token', 'Wrong token.') });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    await user.click(screen.getByTestId('setup-restore-list'));
    const field = await screen.findByLabelText('Einrichtungstoken');
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(window.sessionStorage.getItem('marie.setupToken')).toBeNull();
  });

  it('checks both keys before it sends anything', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    await user.type(screen.getByLabelText('Einrichtungstoken'), 'the-token');
    await user.upload(screen.getByLabelText('Backup-Datei'), file());
    await user.type(screen.getByLabelText('Backup-Schlüssel'), 'zu-kurz');
    await user.click(screen.getByTestId('setup-restore-submit'));
    expect(screen.getByLabelText('Backup-Schlüssel')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Backup-Schlüssel')).toHaveFocus();
    expect(screen.getByLabelText('MARIE_SECRET_KEY')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls).toHaveLength(0);
  });

  it('uploads, starts, shows the progress without the safety backup and ends with the way to sign in', async () => {
    let polls = 0;
    const api = mockApi({
      'POST /api/setup/restore/upload': () => ({ status: 201, body: { archive: ARCHIVE } }),
      'POST /api/setup/restore': () => ({ status: 202, body: { job: job() } }),
      'GET /api/installation/restore/job-1': () => ok({ job: ++polls < 2 ? job({ step: 'database' }) : job({ status: 'done', step: 'swap', finishedAt: '2026-12-20T10:03:00.000Z' }) }),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    await fillAll(user);
    await user.click(screen.getByTestId('setup-restore-submit'));

    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    const upload = api.callsTo('POST /api/setup/restore/upload')[0]!;
    expect(upload.headers.get('X-Marie-Setup-Token')).toBe('the-token');
    expect(decodeURIComponent(upload.headers.get('X-Marie-File-Name')!)).toBe('marie-backup.tar.enc');
    expect(api.callsTo('POST /api/setup/restore')[0]!.body).toEqual({ setupToken: 'the-token', archiveName: ARCHIVE.name, backupKey: KEY, secretKey: SECRET });
    expect(window.sessionStorage.getItem('marie.restoreJob')).toBe('job-1');
    expect(screen.getByTestId('restore-step-open')).toBeInTheDocument();
    expect(screen.queryByTestId('restore-step-safety_backup')).not.toBeInTheDocument();

    expect(await screen.findByTestId('backup-restore-done', undefined, { timeout: 8000 })).toHaveTextContent('neues Wiederherstellungsblatt');
    expect(screen.getByTestId('backup-restore-signin')).toHaveAttribute('href', '/sign-in');
    // Dropped in an effect, just after the text is there.
    await waitFor(() => expect(window.sessionStorage.getItem('marie.restoreJob')).toBeNull());
    // The keys were never kept in a storage.
    expect(JSON.stringify({ ...window.sessionStorage, ...window.localStorage })).not.toContain(KEY);
  }, 15_000);

  it('a start that the server refuses for the key names the field and keeps the uploaded file', async () => {
    let starts = 0;
    const api = mockApi({
      'POST /api/setup/restore/upload': () => ({ status: 201, body: { archive: ARCHIVE } }),
      'POST /api/setup/restore': () => (++starts === 1 ? fail(400, 'bad_request', 'no', { code: 'invalid_backup_key' }) : { status: 202, body: { job: job() } }),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    await fillAll(user);
    await user.click(screen.getByTestId('setup-restore-submit'));
    expect(await screen.findByText(/Dieser Backup-Schlüssel ist nicht gültig/u)).toBeInTheDocument();
    expect(screen.getByLabelText('Backup-Schlüssel')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('setup-restore-chosen')).toHaveTextContent('schon hochgeladen');

    await user.clear(screen.getByLabelText('Backup-Schlüssel'));
    await user.type(screen.getByLabelText('Backup-Schlüssel'), SECRET);
    await user.click(screen.getByTestId('setup-restore-submit'));
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    expect(api.callsTo('POST /api/setup/restore/upload')).toHaveLength(1);
    expect(api.callsTo('POST /api/setup/restore')).toHaveLength(2);
  });

  it('a job that fails on the key leads back to the form with the archive remembered', async () => {
    const api = mockApi({
      'POST /api/setup/restore/upload': () => ({ status: 201, body: { archive: ARCHIVE } }),
      'POST /api/setup/restore': () => ({ status: 202, body: { job: job() } }),
      'GET /api/installation/restore/job-1': () => ok({ job: job({ status: 'failed', step: 'open', error: { code: 'archive_not_opened', changed: false } }) }),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    await fillAll(user);
    await user.click(screen.getByTestId('setup-restore-submit'));
    expect(await screen.findByTestId('backup-restore-failed', undefined, { timeout: 8000 })).toHaveTextContent('Der Backup-Schlüssel öffnet dieses Backup nicht');
    await user.click(screen.getByTestId('backup-restore-close'));
    expect(await screen.findByTestId('setup-restore-form')).toBeInTheDocument();
    expect(screen.getByTestId('setup-restore-chosen')).toHaveTextContent('schon hochgeladen');
    expect(screen.getByLabelText('Backup-Schlüssel')).toHaveValue(KEY);
    expect(api.callsTo('POST /api/setup/restore/upload')).toHaveLength(1);
    expect(window.sessionStorage.getItem('marie.restoreJob')).toBeNull();
  }, 15_000);

  it('takes a backup that lies on the server, listed only when asked, with the token', async () => {
    const api = mockApi({
      'POST /api/setup/restore/archives': () => ok({ archives: [ARCHIVE] }),
      'POST /api/setup/restore': () => ({ status: 202, body: { job: job() } }),
    });
    const user = userEvent.setup();
    renderIn(<SetupPage stage="none" restore="available" onSignedIn={() => undefined} />);
    await openRestore(user);
    expect(api.callsTo('POST /api/setup/restore/archives')).toHaveLength(0);
    await user.click(screen.getByTestId('setup-restore-list'));
    expect(screen.getByLabelText('Einrichtungstoken')).toHaveAttribute('aria-invalid', 'true');
    await user.type(screen.getByLabelText('Einrichtungstoken'), 'the-token');
    await user.click(screen.getByTestId('setup-restore-list'));
    await user.click(await screen.findByRole('radio', { name: /upload-1\.tar\.enc/u }));
    expect(api.callsTo('POST /api/setup/restore/archives')[0]!.body).toEqual({ setupToken: 'the-token' });
    await user.type(screen.getByLabelText('Backup-Schlüssel'), KEY);
    await user.type(screen.getByLabelText('MARIE_SECRET_KEY'), SECRET);
    await user.click(screen.getByTestId('setup-restore-submit'));
    await screen.findByTestId('backup-restore-progress');
    expect(api.callsTo('POST /api/setup/restore')[0]!.body.archiveName).toBe(ARCHIVE.name);
  });

  it('after a reload during the restore the progress shows although the server answers 503 everywhere', async () => {
    window.sessionStorage.setItem('marie.restoreJob', 'job-1');
    const maintenance = () => fail(503, 'maintenance', 'Maintenance.');
    mockApi({
      'GET /api/setup': maintenance,
      'GET /api/auth/session': maintenance,
      'GET /api/installation/restore/job-1': maintenance,
    });
    renderApp('/setup');
    expect(await screen.findByTestId('backup-restore-progress')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Backup wird wiederhergestellt' })).toBeInTheDocument();
    expect(await screen.findByText(/Der Server antwortet gerade nicht/u, undefined, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByTestId('restore-step-safety_backup')).not.toBeInTheDocument();
    // The progress stays: nothing in the page redirects or replaces it.
    expect(screen.getByTestId('backup-restore-progress')).toBeInTheDocument();
  }, 15_000);

  it('a job the server does not know claims nothing: the setup status is asked again, and a set-up installation leads to the sign-in', async () => {
    window.sessionStorage.setItem('marie.restoreJob', 'job-1');
    mockApi({ 'GET /api/installation/restore/job-1': () => fail(404, 'not_found', 'Unknown.'), 'GET /api/setup': () => ok({ needed: false, stage: 'complete', restore: 'none' }), 'GET /api/auth/session': () => fail(401, 'unauthenticated', 'No session.') });
    renderApp('/setup');
    expect(await screen.findByLabelText('E-Mail-Adresse', undefined, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByTestId('backup-restore-done')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('marie.restoreJob')).toBeNull();
  }, 15_000);
});

describe('a sheet that no longer fits', () => {
  const STATUS = { isInstallationOwner: true, keySet: true, keySetAt: '2026-12-05T08:00:00.000Z', keyFingerprint: 'ab12cd34', keyCount: 1, lastBackup: null, sheetOutdated: true };

  it('is warned about at the top of the page "Sicherung"', async () => {
    mockApi(signedInRoutes({ 'GET /api/installation/storage': () => fail(404, 'not_found', 'no'), 'GET /api/installation/backup': () => ok(STATUS) }));
    renderApp('/settings/backup');
    const warning = await screen.findByTestId('backup-outdated');
    expect(warning).toHaveTextContent('Das alte Blatt passt nicht mehr');
    expect(screen.getByText('Das Wiederherstellungsblatt passt nicht mehr')).toBeInTheDocument();
    expect(screen.getByText(/Es öffnet die alten Backups/u)).toBeInTheDocument();
  });

  it('shows no warning when the server does not say it', async () => {
    mockApi(signedInRoutes({ 'GET /api/installation/storage': () => fail(404, 'not_found', 'no'), 'GET /api/installation/backup': () => ok({ ...STATUS, sheetOutdated: undefined }) }));
    renderApp('/settings/backup');
    await screen.findByTestId('backup-key-state');
    expect(screen.queryByTestId('backup-outdated')).not.toBeInTheDocument();
  });

  it('puts the item on the overview list even though a key exists', async () => {
    const { setupItems } = await import('../overview/SetupList');
    const t = (key: string): string => key;
    const setup = { origin: 'new', taxProfile: true, listDismissed: false, items: { company: null, importCompleted: null, bankAccounts: null, bankFetchKey: null, bankConnections: null, mail: null } } as never;
    const item = (sheetOutdated: boolean) => setupItems(setup, t as never, { ...STATUS, sheetOutdated }).find((entry) => entry.id === 'backupKey')!;
    expect(item(false).done).toBe(true);
    expect(item(true).done).toBe(false);
    expect(item(true).state).toBe('setup.item.backup.state.outdated');
  });
});
