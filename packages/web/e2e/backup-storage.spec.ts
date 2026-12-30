/**
 * The storage card of the page "Backup" in a real browser against the real server (ADR-0034, amendment of 2026-12-30): what the archives take, the report of
 * the host, and the days after which old backups go. The backup worker is stood in for by its heartbeat file; that it deletes is tested with the worker.
 */
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const MB = 1024 * 1024;
let root: string;
let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

/** What the running worker does every five seconds; the server's clock runs ahead of the real one. */
async function heartbeat(): Promise<void> {
  const file = join(root, 'backups', 'heartbeat');
  await writeFile(file, '');
  await utimes(file, harness.now(), new Date(harness.now().getTime() + 60_000));
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  root = await mkdtemp(join(tmpdir(), 'marie-e2e-storage-'));
  const archives = join(root, 'backups', 'archives');
  await mkdir(archives, { recursive: true });
  await mkdir(join(root, 'files'));
  await writeFile(join(root, 'files', 'receipt'), Buffer.alloc(3 * MB));
  for (const [name, days] of [['marie-backup-20261229T100000Z-00000001', 1], ['marie-backup-20261210T100000Z-00000002', 20], ['marie-before-restore-20261101T100000Z-00000003', 60]] as const) {
    const at = new Date(Date.now() - days * 86_400_000);
    await writeFile(join(archives, `${name}.tar.enc`), Buffer.alloc(2 * MB));
    await utimes(join(archives, `${name}.tar.enc`), at, at);
  }
  await writeFile(
    join(root, 'backups', 'host.json'),
    JSON.stringify({ measuredAt: new Date().toISOString(), archives: 14, bytes: 14 * 30 * MB, newestAt: new Date().toISOString(), oldestAt: new Date(Date.now() - 14 * 86_400_000).toISOString(), disk: null, sameDisk: true, keepDays: 30 }),
  );
  harness = await startHarness({ backupDirectory: join(root, 'backups'), storageDirectories: { files: join(root, 'files') } });
  const owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await rm(root, { recursive: true, force: true });
});

test('the page says what is free, what the backups take and what is kept', async () => {
  await heartbeat();
  await page.goto('/settings/backup');
  await expect(page.getByTestId('backup-storage-free')).toContainText('frei von');
  await expect(page.getByTestId('backup-storage-row-backups')).toContainText('3 Backups');
  await expect(page.getByTestId('backup-storage-row-backups')).toContainText('6 MB');
  await expect(page.getByTestId('backup-storage-row-nightly')).toContainText('14 Backups');
  await expect(page.getByTestId('backup-storage-row-files')).toContainText('3 MB');
  await expect(page.getByTestId('backup-keep-state')).toContainText('Nächtliche Backups löscht der Server nach 30 Tagen');
  await page.getByTestId('backup-keep-switch').check();
  await heartbeat();
  await captureScreen(page, 'backup-storage', { settle: () => page.getByTestId('backup-storage-card').scrollIntoViewIfNeeded() });
});

test('days that delete something are asked about first and stay after a reload', async () => {
  await page.getByTestId('backup-keep-days').fill('10');
  await page.getByTestId('backup-keep-days').press('Enter');
  const dialog = page.getByTestId('backup-keep-dialog');
  await expect(dialog).toContainText('2 Backups dieser Seite sind älter als 10 Tage (4 MB)');
  await captureScreen(page, 'backup-storage-confirm', { fullPage: false, locales: ['de-AT'] });
  await heartbeat();
  await page.getByTestId('backup-keep-confirm').click();
  await expect(page.getByTestId('backup-keep-state')).toContainText('älter als 10 Tage');
  await expect(page.getByTestId('backup-keep-saved')).toHaveText('Gespeichert.');
  await heartbeat();
  await page.reload();
  await expect(page.getByTestId('backup-keep-days')).toHaveValue('10');
});

test('on a phone nothing runs over the edge', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await heartbeat();
  await page.reload();
  await expect(page.getByTestId('backup-storage-bar')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-backup-storage', { locales: ['de-AT'] });
});
