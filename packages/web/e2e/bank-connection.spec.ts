/**
 * Connecting a bank account in a real browser (ADR-0032, slice 2b), against a fake `BankConnection` that the harness hands to the
 * server: no call to a provider. The fake plays the bank: it "redirects" to the return page of MARIE itself, answers "waiting"
 * once and then "connected". The person searches, chooses a bank, comes back, sees the active connection and ends it.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { WebServerOptions } from '@marie/server';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const OWN_IBAN = 'AT611904300234573201';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let searches = 0;
let continues = 0;

const fakeBank: NonNullable<WebServerOptions['bankFetch']> = {
  async searchBanks() {
    searches += 1;
    return [
      { id: 'fake-1', name: 'Muster Bank', country: 'AT', redirect: true, beta: true },
      { id: 'fake-2', name: 'Passwort Bank', country: 'AT', redirect: false, beta: false },
    ];
  },
  async startConnection({ returnUrl }) {
    // The bank sends the person straight back to MARIE.
    return { kind: 'redirect', flow: 'flow-1', url: returnUrl };
  },
  async continueConnection() {
    continues += 1;
    if (continues === 1) return { kind: 'waiting', flow: 'flow-1', retryAfterSeconds: 1 };
    return { kind: 'connected', accounts: [{ iban: OWN_IBAN, currency: 'EUR', name: null, ownerName: null, bic: null }], connectionData: 'fake-connection-data' };
  },
  async fetchTransactions() {
    throw new Error('not used here');
  },
  async fetchBalance() {
    throw new Error('not used here');
  },
};

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ bankFetch: fakeBank });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('connect: search, choose a bank, the bank sends the person back, the connection is active', async () => {
  await page.goto('/bank');
  const panel = page.getByTestId('bank-connection');
  await expect(panel).toContainText('nicht mit der Bank verbunden');
  await panel.getByRole('button', { name: 'Bank verbinden' }).click();

  const dialog = page.getByTestId('connect-dialog');
  await expect(dialog.getByLabel(/^Abruf ab/u)).not.toHaveValue('');
  await dialog.getByLabel(/^Bank suchen/u).fill('Mu');
  await dialog.getByTestId('bank-search-submit').click();
  await expect(dialog.getByText('Muster Bank')).toBeVisible();
  await expect(dialog.getByText('Beta', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Passwort Bank/u })).toBeDisabled();
  expect(searches).toBe(1);
  await expectAccessible(page, 'connect dialog');

  await dialog.getByRole('radio', { name: /Muster Bank/u }).check();
  await dialog.getByTestId('connect-confirm').click();

  // The fake bank returns the browser to MARIE; the page asks once, then again after the pause the server named.
  await expect(page).toHaveURL(/\/bank\/connection\/return\?account=/u);
  await expect(page.getByTestId('connected-note')).toContainText('Muster Bank ist mit dem Bankkonto verbunden', { timeout: 15_000 });
  expect(continues).toBe(2);
  await expectAccessible(page, 'return page');

  await page.getByTestId('return-back').click();
  await expect(page).toHaveURL(/\/bank/u);
  const facts = page.getByTestId('connection-facts');
  await expect(facts).toContainText('Muster Bank');
  await expect(facts).toContainText('Abruf ab');
  await expect(facts).toContainText('Zustimmung bis');
  await expect(page.getByRole('button', { name: 'Bank verbinden' })).toHaveCount(0);
});

test('end: the last day, the confirmation, a quiet line and "Bank verbinden" again', async () => {
  await page.goto('/bank');
  await page.getByRole('button', { name: /Verbindung zu Muster Bank beenden/u }).click();
  const dialog = page.getByTestId('end-dialog');
  await expect(dialog).toContainText('nicht rückgängig');
  await dialog.getByTestId('end-confirm').click();
  await expect(page.getByTestId('connection-ended')).toContainText('Verbindung beendet, Abruf bis');
  await expect(page.getByRole('button', { name: 'Bank verbinden' })).toBeVisible();
});
