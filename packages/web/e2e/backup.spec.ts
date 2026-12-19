/**
 * The backup key and the recovery sheet in a real browser against the real server (ADR-0034): the page before a key exists,
 * the key and its sheet, the confirmation, the status, and a second key whose sheet lists both. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let firstKey = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

async function confirmWithPasswordAndCode(): Promise<void> {
  await page.getByLabel('Aktuelles Passwort').fill(owner.password);
  await page.getByLabel('Code aus der App oder Wiederherstellungscode').fill(harness.freshCode(owner.secret));
}

test('the overview names the missing key and leads to the page, which warns before it asks', async () => {
  await page.goto('/');
  const item = page.getByTestId('setup-item-backupKey');
  await expect(item).toContainText('Offen');
  await item.getByRole('link', { name: 'Backup-Schlüssel erstellen' }).click();
  await expect(page).toHaveURL(/\/settings\/backup$/u);
  await expect(page.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();
  await expect(page.getByTestId('backup-key-state')).toContainText('Noch keiner gesetzt');
  await expect(page.getByTestId('backup-last')).toContainText('Noch kein Backup verzeichnet.');
  await expect(page.getByTestId('backup-warning')).toContainText('kann danach nicht mehr angezeigt werden');
  await expectAccessible(page, 'backup page without a key');
});

test('creating the key shows the sheet once; it is left only after the checkbox', async () => {
  await page.goto('/settings/backup');
  await confirmWithPasswordAndCode();
  await page.getByTestId('backup-submit').click();

  const sheet = page.getByTestId('backup-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'MARIE – Wiederherstellungsblatt' })).toBeVisible();
  await expect(page.getByTestId('backup-sheet-origin')).toContainText(harness.origin);
  await expect(page.getByTestId('backup-sheet-secret-key')).not.toBeEmpty();
  firstKey = (await page.getByTestId('backup-sheet-current-key').textContent()) ?? '';
  expect(firstKey).toMatch(/^[A-Za-z0-9+/]+=*$/u);
  await expect(page.getByTestId('backup-sheet-earlier')).toHaveCount(0);
  await expect(sheet).toContainText('deploy/setup.sh --recovery');
  await expectAccessible(page, 'recovery sheet');

  // Leaving before the checkbox asks first; staying keeps the sheet.
  await page.getByRole('navigation', { name: 'Pfad' }).getByRole('link', { name: 'Einstellungen' }).click();
  await expect(page.getByTestId('backup-leave-dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Beim Blatt bleiben' }).click();
  await expect(sheet).toBeVisible();

  const done = page.getByTestId('backup-sheet-done');
  await expect(done).toBeDisabled();
  await page.getByLabel('Ich habe das Blatt gesichert').check();
  await expect(done).toBeEnabled();
  await done.click();

  await expect(page.getByTestId('backup-sheet')).toHaveCount(0);
  await expect(page.getByTestId('backup-key-state')).toContainText('Vorhanden');
  await expect(page.getByTestId('backup-key-fingerprint')).toHaveText(/^[0-9a-f]{8}$/u);
  await expect(page.getByTestId('backup-key-count')).toHaveText('1');
  // The keys are gone from the page, and a reload does not bring them back.
  await page.reload();
  await expect(page.getByTestId('backup-key-state')).toContainText('Vorhanden');
  expect(await page.content()).not.toContain(firstKey);
  await expectAccessible(page, 'backup page with a key');

  await page.goto('/');
  await expect(page.getByTestId('setup-item-backupKey')).toHaveAttribute('data-done', 'true');
});

test('a second key puts both keys on the new sheet', async () => {
  await page.goto('/settings/backup');
  await page.getByTestId('backup-replace').click();
  await expect(page.getByRole('heading', { name: 'Neuen Backup-Schlüssel setzen', level: 2 })).toBeVisible();
  await expect(page.getByTestId('backup-warning')).toContainText('Ohne das Blatt');
  await confirmWithPasswordAndCode();
  await page.getByTestId('backup-submit').click();

  await expect(page.getByTestId('backup-sheet')).toBeVisible();
  const secondKey = (await page.getByTestId('backup-sheet-current-key').textContent()) ?? '';
  expect(secondKey).not.toBe(firstKey);
  await expect(page.getByTestId('backup-sheet-earlier')).toContainText('Kennung');
  await expect(page.getByTestId('backup-sheet-earlier-key')).toHaveText(firstKey);
  await expectAccessible(page, 'recovery sheet with two keys');

  await page.getByLabel('Ich habe das Blatt gesichert').check();
  await page.getByTestId('backup-sheet-done').click();
  await expect(page.getByTestId('backup-key-count')).toHaveText('2');
});

test('a wrong code is refused with a sentence and no sheet appears', async () => {
  await page.goto('/settings/backup');
  await page.getByTestId('backup-replace').click();
  await page.getByLabel('Aktuelles Passwort').fill(owner.password);
  await page.getByLabel('Code aus der App oder Wiederherstellungscode').fill('000000');
  await page.getByTestId('backup-submit').click();
  await expect(page.getByRole('alert').filter({ hasText: /stimmen nicht|Zu viele/u })).toBeVisible();
  await expect(page.getByTestId('backup-sheet')).toHaveCount(0);
});
