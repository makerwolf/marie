/**
 * The settings page "Kategorien" in a real browser (ADR-0052): the default private share of a category set, changed and removed (by
 * keyboard), the filters, an own category assigned to a category of the annual report and taken back, a phone, and the link from the
 * review of a receipt. Its own server and database; the tests build on each other.
 */
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const SERVER_START = '2026-12-15T10:00:00Z';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let telecomId = '';
let ownId = '';
let archivedId = '';

type AccountRow = { id: string; templateKey: string | null; defaultPrivateShareBp: number | null; defaultPrivateShareNote: string | null; reportsAs: string | null };
const accounts = async (): Promise<AccountRow[]> => (await owner.command<{ accounts: AccountRow[] }>('account.list', {})).accounts;
const accountOf = async (id: string): Promise<AccountRow> => (await accounts()).find((account) => account.id === id) as AccountRow;
const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const rowOf = (name: string): Locator => page.getByTestId('category-row').filter({ hasText: name });
const toggleOf = (row: Locator): Locator => row.locator('button[aria-expanded]');

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const list = await accounts();
  telecomId = (list.find((account) => account.templateKey === 'AT:ea.telecom') as AccountRow).id;
  ownId = (await owner.command<{ id: string }>('account.create', { key: '7999', name: 'Mein Sonderkonto', kind: 'expense' })).id;
  archivedId = (await owner.command<{ id: string }>('account.create', { key: '7998', name: 'Altes Sonderkonto', kind: 'expense' })).id;
  await owner.command('account.set_private_share_default', { accountId: archivedId, shareBp: 1000, note: 'früher' });
  await owner.command('account.set_active', { id: archivedId, active: false });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the settings lead to the page; the list holds expense categories only and says what a default does', async () => {
  await page.goto('/settings');
  await page.getByTestId('categories-link').click();
  await expect(page).toHaveURL(/\/settings\/categories$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Kategorien' })).toBeVisible();
  await expect(page.getByTestId('categories-future-note')).toContainText('ändert keinen Beleg');
  await expect(rowOf('Mein Sonderkonto')).toContainText('Eigene');
  await expect(rowOf('Mein Sonderkonto').getByTestId('category-summary')).toContainText('Nicht zugeordnet');
  await expect(page.getByTestId('category-row').filter({ hasText: /^Bank (?!\w)/u })).toHaveCount(0);
  await expect(page.getByTestId('category-row').filter({ hasText: 'Altes Sonderkonto' })).toHaveCount(0);
  await expect(page.getByTestId('categories-archived-count')).toContainText('1 archivierte Kategorie, davon 1 mit Vorgabe.');
  await expect(rowOf('Telefon')).toHaveCount(1);
});

test('keyboard only: a default is set with its note', async () => {
  await page.goto('/settings/categories');
  const row = rowOf('Telefon');
  const toggle = toggleOf(row);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(row.getByLabel('Privatanteil in Prozent')).toBeFocused();
  await page.keyboard.type('20');
  await page.keyboard.press('Tab');
  await expect(row.getByLabel('Wie ermittelt?')).toBeFocused();
  await page.keyboard.type('geschätzt');
  await page.keyboard.press('Tab');
  const save = row.getByRole('button', { name: /^Vorgabe speichern/u });
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('status')).toContainText(/Vorgabe für „.+“ gespeichert\./u);
  await expect(row.getByTestId('category-summary')).toContainText(/Privatanteil 20\s%/u);
  expect(await accountOf(telecomId)).toMatchObject({ defaultPrivateShareBp: 2000, defaultPrivateShareNote: 'geschätzt' });
  await captureScreen(page, '01-categories-default', { settle: async () => row.scrollIntoViewIfNeeded() });
});

test('the default is changed, a wrong percentage is refused, and it is removed again', async () => {
  await page.goto('/settings/categories');
  const row = rowOf('Telefon');
  await toggleOf(row).click();
  const percent = row.getByLabel('Privatanteil in Prozent');
  await expect(percent).toHaveValue('20');
  await expect(row.getByLabel('Wie ermittelt?')).toHaveValue('geschätzt');
  await percent.fill('150');
  await expect(row.getByText(/größer als 0 und höchstens 100/u)).toBeVisible();
  await expect(row.getByRole('button', { name: /^Vorgabe speichern/u })).toBeDisabled();
  await percent.fill('12,5');
  await row.getByRole('button', { name: /^Vorgabe speichern/u }).click();
  await expect(row.getByTestId('category-summary')).toContainText(/12,5\s%/u);
  expect(await accountOf(telecomId)).toMatchObject({ defaultPrivateShareBp: 1250, defaultPrivateShareNote: 'geschätzt' });
  await row.getByRole('button', { name: /^Vorgabe entfernen/u }).click();
  await expect(row.getByTestId('category-summary')).toContainText('Keine Vorgabe');
  await expect(row.getByRole('button', { name: /^Vorgabe entfernen/u })).toHaveCount(0);
  expect(await accountOf(telecomId)).toMatchObject({ defaultPrivateShareBp: null, defaultPrivateShareNote: null });
});

test('the filter "Nur mit Vorgabe", the search and the switch for archived categories', async () => {
  await owner.command('account.set_private_share_default', { accountId: telecomId, shareBp: 2000, note: 'geschätzt' });
  await page.goto('/settings/categories');
  await expect(page.getByTestId('category-row').first()).toBeVisible();
  const all = await page.getByTestId('category-row').count();
  expect(all).toBeGreaterThan(5);
  await page.getByLabel('Nur mit Vorgabe').check();
  await expect(page.getByTestId('category-row')).toHaveCount(1);
  await expect(rowOf('Telefon')).toHaveCount(1);
  await page.getByRole('switch', { name: 'Archivierte anzeigen' }).check();
  await expect(page.getByTestId('category-row')).toHaveCount(2);
  const old = rowOf('Altes Sonderkonto');
  await expect(old).toContainText('Archiviert');
  await toggleOf(old).click();
  await expect(old.getByTestId('category-archived-default')).toContainText('wirkt wieder, sobald die Kategorie aktiv ist');
  await page.getByRole('switch', { name: 'Archivierte anzeigen' }).uncheck();
  await page.getByLabel('Nur mit Vorgabe').uncheck();
  await expect(page.getByTestId('category-row')).toHaveCount(all);
  await page.getByLabel('Name oder Nummer suchen').fill('sonderkonto');
  await expect(page.getByTestId('category-row')).toHaveCount(1);
  await page.getByLabel('Name oder Nummer suchen').fill('7999');
  await expect(rowOf('Mein Sonderkonto')).toHaveCount(1);
  await page.getByLabel('Name oder Nummer suchen').fill('gibtesnicht');
  await expect(page.getByTestId('categories-empty')).toContainText('Keine Kategorie passt');
});

test('an own category is assigned to a category of the annual report and taken back; a category of the template has no such section', async () => {
  await page.goto('/settings/categories');
  const tel = rowOf('Telefon');
  await toggleOf(tel).click();
  await expect(tel.getByTestId('category-report')).toHaveCount(0);
  const row = rowOf('Mein Sonderkonto');
  await toggleOf(row).click();
  const report = row.getByTestId('category-report');
  await report.getByLabel('Zählt als').selectOption({ index: 1 });
  await report.getByRole('button', { name: /^Zuordnen/u }).click();
  await expect(row.getByTestId('category-summary')).toContainText('zählt als');
  expect((await accountOf(ownId)).reportsAs).not.toBeNull();
  await expect(report.getByRole('link', { name: 'Jahresabschluss öffnen' })).toHaveAttribute('href', '/year-end');
  await report.getByRole('button', { name: /^Zuordnung zurücknehmen/u }).click();
  await expect(row.getByTestId('category-summary')).toContainText('Nicht zugeordnet');
  expect((await accountOf(ownId)).reportsAs).toBeNull();
});

test('a phone: the page and an open row fit the width; both languages and themes pass the accessibility check', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/settings/categories');
  await expect(page.getByTestId('category-row').first()).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  const row = rowOf('Mein Sonderkonto');
  await toggleOf(row).click();
  await expect(row.getByTestId('category-report')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '02-categories-phone', { locales: ['de-AT'], settle: async () => row.scrollIntoViewIfNeeded() });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/settings/categories');
  await toggleOf(rowOf('Mein Sonderkonto')).click();
  await captureScreen(page, '03-categories-open');
});

test('the review of a receipt links to the page', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'handy.pdf', contentBase64: makePdf(['Drei', 'Rechnung 9', 'Gesamt 120,00 EUR']).toString('base64') });
  await owner.command('receipt.update', {
    id: captured.receipt.id, kind: 'invoice', supplierName: 'Drei', documentNumber: '9', issueDate: '2026-11-25', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00,
    lines: [{ description: 'Handy', accountId: telecomId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, privateShareBp: 1000, privateShareNote: null }],
  });
  await page.goto(`/receipts/${captured.receipt.id}`);
  const hint = page.getByTestId('private-share-default-hint');
  await expect(hint).toContainText('als Vorgabe');
  await hint.getByRole('link', { name: 'Alle Vorgaben ansehen und ändern' }).click();
  await expect(page).toHaveURL(/\/settings\/categories$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Kategorien' })).toBeVisible();
});
