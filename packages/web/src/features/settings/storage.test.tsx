import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Archive, StorageUse } from '../../api/backup';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { archivesToRemove, parseKeepDays, storageSummary } from './backupModel';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const GB = 1024 ** 3;
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const archive = (name: string, days: number, kind: Archive['kind'] = 'backup'): Archive => ({ name, sizeBytes: GB, createdAt: daysAgo(days), kind });
const ARCHIVES = [archive('new', 1), archive('ten', 10), archive('forty', 40), archive('up', 50, 'upload')];
const USE: StorageUse = {
  measuredAt: daysAgo(0),
  disk: { totalBytes: 100 * GB, freeBytes: 60 * GB },
  parts: { backups: 4 * GB, files: 2 * GB, database: GB, imports: null, diagnostics: 0 },
  nightly: { measuredAt: daysAgo(0), archives: 12, bytes: 6 * GB, newestAt: daysAgo(0), oldestAt: daysAgo(12), disk: { totalBytes: 100 * GB, freeBytes: 60 * GB }, sameDisk: true, keepDays: 30 },
};
const status = (keepDays: number | null, overrides: Record<string, unknown> = {}) => ({
  isInstallationOwner: true,
  keySet: true,
  keySetAt: daysAgo(60),
  keyFingerprint: 'ab12cd34',
  keyCount: 1,
  lastBackup: null,
  keepDays,
  server: { archives: ARCHIVES, job: null },
  ...overrides,
});
const routes = (body: () => unknown, extra: Record<string, Handler> = {}) =>
  signedInRoutes({ 'GET /api/installation/backup': () => ok(body()), 'GET /api/installation/storage': () => ok(USE), ...extra });

describe('the numbers behind the storage card', () => {
  it('splits the disk into backups, the rest and what is free; the nightly folder counts there only if the host says so', () => {
    expect(storageSummary(USE)).toEqual({ backupBytes: 10 * GB, bar: { backups: 10, rest: 30 }, otherBytes: 27 * GB, low: false });
    for (const sameDisk of [false, null]) {
      expect(storageSummary({ ...USE, nightly: { ...USE.nightly!, sameDisk } })).toMatchObject({ backupBytes: 10 * GB, bar: { backups: 4, rest: 36 }, otherBytes: 33 * GB });
    }
    expect(storageSummary({ ...USE, disk: null })).toMatchObject({ bar: null, otherBytes: null });
    expect(storageSummary({ ...USE, disk: { totalBytes: 100 * GB, freeBytes: 9 * GB } }).low).toBe(true);
    expect(storageSummary({ ...USE, disk: { totalBytes: 2000 * GB, freeBytes: 150 * GB } }).low).toBe(false);
    // more in the parts than is used (measured one after the other): nothing negative
    expect(storageSummary({ ...USE, disk: { totalBytes: 100 * GB, freeBytes: 99 * GB } })).toMatchObject({ bar: { backups: 1, rest: 0 }, otherBytes: 0 });
  });

  it('knows which archives a number of days would remove: never the newest made here', () => {
    const names = (days: number): string[] => archivesToRemove(ARCHIVES, days, Date.now()).map((a) => a.name);
    expect(names(30)).toEqual(['forty', 'up']);
    expect(names(0)).toEqual([]);
    expect(archivesToRemove([archive('only', 90), archive('up', 1, 'upload')], 7, Date.now())).toEqual([]);
  });

  it('takes whole days from 1 to 3650', () => {
    expect([parseKeepDays(' 14 '), parseKeepDays('3650')]).toEqual([14, 3650]);
    for (const bad of ['', '0', '3651', '1,5', '-3', 'x']) expect(parseKeepDays(bad), bad).toBeUndefined();
  });
});

describe('the storage card', () => {
  it('shows what is free, what all backups take and every part', async () => {
    mockApi(routes(() => status(null)));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-storage-free')).toHaveTextContent('60 GB frei von 100 GB');
    expect(screen.getByTestId('backup-storage-backups')).toHaveTextContent('10 GB');
    expect(screen.getByRole('img', { name: /belegen 10 Prozent, alles andere 30 Prozent/u })).toBeInTheDocument();
    expect(screen.getByTestId('backup-storage-row-backups')).toHaveTextContent('4 Backups');
    expect(screen.getByTestId('backup-storage-row-nightly')).toHaveTextContent('12 Backups');
    expect(screen.getByTestId('backup-storage-row-other')).toHaveTextContent('27 GB');
    // not on this server, or empty
    expect(screen.queryByTestId('backup-storage-row-imports')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-storage-row-diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-storage-low')).not.toBeInTheDocument();
    expect(screen.getByTestId('backup-keep-state')).toHaveTextContent('Noch nichts eingestellt');
  });

  it('warns when the disk is almost full, and says when the host has reported nothing', async () => {
    mockApi(routes(() => status(0), { 'GET /api/installation/storage': () => ok({ ...USE, disk: { totalBytes: 100 * GB, freeBytes: 5 * GB }, nightly: null }) }));
    renderApp('/settings/backup');
    expect(await screen.findByTestId('backup-storage-low')).toBeInTheDocument();
    expect(screen.getByTestId('backup-storage-nightly-none')).toBeInTheDocument();
    expect(screen.queryByTestId('backup-storage-row-nightly')).not.toBeInTheDocument();
    expect(screen.getByTestId('backup-keep-state')).toHaveTextContent('nie automatisch gelöscht');
  });

  it('asks before days are saved that delete something, and saves them after the answer', async () => {
    const user = userEvent.setup();
    let saved: number | null = null;
    const api = mockApi(
      routes(() => status(saved), {
        'PUT /api/installation/backup-settings': (request) => {
          saved = (request.body as { keepDays: number }).keepDays;
          return ok({ keepDays: saved });
        },
      }),
    );
    renderApp('/settings/backup');
    await user.click(await screen.findByTestId('backup-keep-switch'));
    const field = screen.getByTestId('backup-keep-days');
    expect(field).toHaveValue('30');
    await user.clear(field);
    await user.type(field, '0');
    await user.click(screen.getByTestId('backup-keep-save'));
    expect(field).toHaveAccessibleDescription(/ganze Zahl von 1 bis 3650/u);
    await user.clear(field);
    await user.type(field, '7');
    await user.click(screen.getByTestId('backup-keep-save'));
    const dialog = await screen.findByTestId('backup-keep-dialog');
    expect(dialog).toHaveTextContent('3 Backups dieser Seite sind älter als 7 Tage (3 GB)');
    expect(dialog).toHaveTextContent('auch die nächtlichen');
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(api.callsTo('PUT /api/installation/backup-settings')).toHaveLength(0);
    await user.click(screen.getByTestId('backup-keep-save'));
    await user.click(await screen.findByTestId('backup-keep-confirm'));
    await waitFor(() => expect(screen.getByTestId('backup-keep-state')).toHaveTextContent('älter als 7 Tage'));
    expect(screen.getByTestId('backup-keep-saved')).toHaveTextContent('Gespeichert.');
    expect(api.callsTo('PUT /api/installation/backup-settings').map((call) => call.body)).toEqual([{ keepDays: 7 }]);
    expect(screen.queryByTestId('backup-keep-dialog')).not.toBeInTheDocument();
  });

  it('saves without a question when nothing is old enough or it is switched off, and shows a refusal', async () => {
    const user = userEvent.setup();
    let refuse = false;
    const api = mockApi(
      routes(() => status(90), { 'PUT /api/installation/backup-settings': (request) => (refuse ? fail(403, 'not_installation_owner', 'no') : ok(request.body)) }),
    );
    renderApp('/settings/backup');
    const field = await screen.findByTestId('backup-keep-days');
    expect(field).toHaveValue('90');
    await user.clear(field);
    await user.type(field, '60');
    await user.click(screen.getByTestId('backup-keep-save'));
    await waitFor(() => expect(api.callsTo('PUT /api/installation/backup-settings')).toHaveLength(1));
    refuse = true;
    await user.click(screen.getByTestId('backup-keep-switch'));
    await user.click(screen.getByTestId('backup-keep-save'));
    expect(await within(screen.getByTestId('backup-keep')).findByRole('alert')).toBeInTheDocument();
    expect(api.callsTo('PUT /api/installation/backup-settings').map((call) => call.body)).toEqual([{ keepDays: 60 }, { keepDays: 0 }]);
  });

  it('is not there for anybody but the installation owner', async () => {
    const api = mockApi(routes(() => status(null, { isInstallationOwner: false })));
    renderApp('/settings/backup');
    await screen.findByTestId('backup-not-owner');
    expect(screen.queryByTestId('backup-storage-card')).not.toBeInTheDocument();
    expect(api.callsTo('GET /api/installation/storage')).toHaveLength(0);
  });
});
