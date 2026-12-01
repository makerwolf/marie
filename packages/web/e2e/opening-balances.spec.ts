/**
 * Opening balances in a real browser (ADR-0027, slice 1): the page in the settings, a bank account with no balance, setting
 * it, changing it, taking it away again, the cash box that asks for a 1 January without an import, and the accessibility
 * check. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: 'AT611904300234573201', startDate: '2026-01-01' });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('set, change and remove the opening balance of a bank account from the settings', async () => {
  await page.goto('/settings');
  await page.getByTestId('opening-balances-link').click();
  await expect(page).toHaveURL(/\/settings\/opening-balances$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Eröffnungssalden' })).toBeVisible();
  await expect(page.getByTestId('opening-carry-over')).toContainText('keinen Stichtag');

  const bank = page.getByTestId('opening-row').filter({ has: page.getByRole('heading', { name: 'Girokonto', exact: true }) });
  await expect(bank.getByTestId('opening-amount')).toHaveText('nicht gesetzt');
  await expect(bank).toContainText('Saldo heute laut MARIE');
  await captureScreen(page, '200-opening-balances');

  const field = bank.getByLabel('Neuer Eröffnungssaldo für Girokonto');
  await field.fill('1.234,56');
  await bank.getByRole('button', { name: /speichern/iu }).click();
  await expect(page.getByTestId('opening-result')).toContainText('Eröffnungssaldo von Girokonto gesetzt');
  await expect(bank.getByTestId('opening-amount')).toContainText('1.234,56');
  await expect(bank.getByTestId('opening-ledger-balance')).toContainText('1.234,56');

  await bank.getByLabel('Neuer Eröffnungssaldo für Girokonto').fill('-50,00');
  await bank.getByRole('button', { name: /speichern/iu }).click();
  await expect(page.getByTestId('opening-result')).toContainText('geändert auf');
  await expect(bank.getByTestId('opening-amount')).toContainText('50,00');
  await expect(bank.getByTestId('opening-ledger-balance')).toContainText('-50,00');
  await captureScreen(page, '201-opening-balances-set');

  await bank.getByLabel('Neuer Eröffnungssaldo für Girokonto').fill('');
  await bank.getByRole('button', { name: /speichern/iu }).click();
  await expect(page.getByTestId('opening-result')).toContainText('entfernt');
  await expect(bank.getByTestId('opening-amount')).toHaveText('nicht gesetzt');
});

test('the cash box asks for a 1 January without an import, with the keyboard only', async () => {
  await page.goto('/settings/opening-balances');
  const cash = page.getByTestId('opening-row').filter({ has: page.getByRole('heading', { name: 'Kassa', exact: true }) });
  await cash.getByLabel('Neuer Eröffnungssaldo für Kassa').focus();
  await page.keyboard.type('100');
  await page.keyboard.press('Tab');
  await page.keyboard.type('15.3.2026');
  await page.keyboard.press('Enter');
  await expect(cash.getByText('Ein Eröffnungssaldo gehört auf einen 1. Jänner.')).toBeVisible();
  await cash.getByLabel(/^Erster Tag des ersten Jahres/u).fill('1.1.2026');
  await cash.getByRole('button', { name: /speichern/iu }).click();
  await expect(page.getByTestId('opening-result')).toContainText('Eröffnungssaldo von Kassa gesetzt');
  await expect(cash.getByTestId('opening-amount')).toContainText('100,00');
  await captureScreen(page, '202-opening-balances-cash');
});

// A carry-over date comes from a completed import run, which this harness cannot set up: the form for the VAT of the old
// time is covered by the component tests and by the server tests; here the state without an import.
test('the VAT of the old time says that it needs an import and offers no form without one', async () => {
  await page.goto('/settings/opening-balances');
  await expect(page.getByRole('heading', { level: 2, name: 'Umsatzsteuer aus der Zeit davor' })).toBeVisible();
  await expect(page.getByTestId('opening-vat-none')).toContainText('braucht es einen Import');
  await expect(page.getByTestId('opening-vat-add')).toHaveCount(0);
  await captureScreen(page, '203-opening-balances-vat-none');
});
