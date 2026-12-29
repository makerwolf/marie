/**
 * Connecting a bank account in a real browser (ADR-0032, slice 2b), against a fake `BankConnection` that the harness hands to the
 * server: no call to a provider. The fake plays the bank: it "redirects" to the return page of MARIE itself, answers "waiting"
 * once and then "connected". The person searches, chooses a bank, comes back, sees the active connection and ends it.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YaxiArchives, type WebServerOptions } from '@marie/server';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, saveScreenshot, test } from './fixtures.ts';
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
let fetches = 0;
let bankAsksForPerson = false;
let archiveDirectory = '';
let yaxiArchives: YaxiArchives;

/** Days by the server's clock (UTC): the browser's local day can already be the next one, and the fetch asks no later day than the server's today. */
const daysAgo = (count: number): string => new Date(Date.now() - count * 86_400_000).toISOString().slice(0, 10);
const TODAY = daysAgo(0);
const FIRST_DAY = daysAgo(1);
const BEFORE_FIRST_DAY = daysAgo(2);
const german = (iso: string): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const entry = (name: string, amount: number, bookingDate: string, reference: string) => ({
  entry: { bookingDate, valueDate: bookingDate, amount, currency: 'EUR', counterpartyName: name, counterpartyIban: null, remittance: `Zahlung ${name}`, endToEndId: null, bankReference: null, details: [] },
  entryReference: reference,
});

const fakeBank: ReturnType<NonNullable<WebServerOptions['bankFetch']>['connectionFor']> = {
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
  async fetchTransactions({ connectionData }) {
    fetches += 1;
    if (bankAsksForPerson) return { kind: 'failed', reason: 'needs_person', message: null, connectionData };
    // The same answer every time: the second fetch finds everything known. One entry lies before the first day, one is not booked yet.
    const entries = [entry('Kunde Abruf Eins', 12_000, TODAY, 'ref-1'), entry('Lieferant Abruf Zwei', -4_500, TODAY, 'ref-2'), entry('Kunde Abruf Drei', 3_000, TODAY, 'ref-3'), entry('Kunde Vortag', 999, BEFORE_FIRST_DAY, 'ref-0')];
    return { kind: 'fetched', entries, pending: 1, raw: new TextEncoder().encode(JSON.stringify({ fake: true })), connectionData };
  },
  async fetchBalance({ connectionData }) {
    return { kind: 'balance', booked: null, currency: 'EUR', connectionData };
  },
};

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const ersteConnect = {
    check: async () => ({ kind: 'ok' as const, wallet: { walletId: 'e2e-wallet', walletSecret: 'e2e-wallet-secret' }, certificateUntil: daysAgo(-20) }),
    connectionFor: () => fakeBank,
  };
  archiveDirectory = await mkdtemp(join(tmpdir(), 'marie-e2e-archives-'));
  yaxiArchives = new YaxiArchives({ directory: archiveDirectory, log: () => undefined });
  harness = await startHarness({ bankFetch: { connectionFor: () => fakeBank, environment: 'integration', ersteConnect, yaxiArchives } });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
});

/** The key of the organization's YAXI account, entered on the settings page; saving makes one check call (a search), which the counts leave out. */
async function enterKey(): Promise<void> {
  await page.goto('/settings/bank-fetch');
  await page.getByLabel('Schlüssel-ID').fill('e2e-key');
  await page.getByLabel('Geheimnis (Secret)', { exact: true }).fill('ZTJlLXNlY3JldC1mb3ItdGVzdHM=');
  await page.getByTestId('bank-key-save').click();
  await expect(page.getByTestId('bank-key-id')).toHaveText('e2e-key');
  searches = 0;
}

/** The block "Verbindung zur Bank" stands behind a button unless the connection needs the person. */
async function openBlock(): Promise<void> {
  const toggle = page.getByTestId('connection-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('bank-connection')).toBeHidden();
  await toggle.click();
  await expect(page.getByTestId('bank-connection')).toBeVisible();
}

test('key: without one the bank page points to the settings; the key is entered there and never shown again', async () => {
  await page.goto('/bank');
  await openBlock();
  const note = page.getByTestId('connection-unavailable');
  await expect(note).toContainText('nicht eingerichtet');
  await expectAccessible(page, 'bank page without a key');
  await note.getByRole('link', { name: 'Bankabruf einrichten' }).click();
  await expect(page).toHaveURL(/\/settings\/bank-fetch$/u);
  await expect(page.getByTestId('bank-key-integration')).toBeVisible();
  await expect(page.getByLabel('Geheimnis (Secret)', { exact: true })).toHaveAttribute('type', 'password');
  await expectAccessible(page, 'bank fetch key page without a key');

  await enterKey();
  await expect(page.getByTestId('bank-key-facts')).toContainText('Geheimnis gespeichert');
  await expect(page.getByLabel('Geheimnis (Secret)', { exact: true })).toHaveCount(0);
  expect(await page.content()).not.toContain('ZTJlLXNlY3JldC1mb3ItdGVzdHM=');
  await expectAccessible(page, 'bank fetch key page with a key');
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await rm(archiveDirectory, { recursive: true, force: true });
});

test('connect: search, choose a bank, the bank sends the person back, the connection is active', async () => {
  await page.goto('/bank');
  await openBlock();
  const panel = page.getByTestId('bank-connection');
  await expect(panel).toContainText('nicht mit der Bank verbunden');
  await panel.getByRole('button', { name: 'Bank verbinden' }).click();

  const dialog = page.getByTestId('connect-dialog');
  await expect(dialog.getByLabel(/^Abruf ab/u)).not.toHaveValue('');
  await dialog.getByLabel(/^Abruf ab/u).fill(german(FIRST_DAY));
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
  await openBlock();
  const facts = page.getByTestId('connection-facts');
  await expect(facts).toContainText('Muster Bank');
  await expect(facts).toContainText('Abruf ab');
  await expect(facts).toContainText('Zustimmung bis');
  await expect(page.getByRole('button', { name: 'Bank verbinden' })).toHaveCount(0);
});

test('fetch: "Jetzt abrufen" brings the movements and a statement "Abruf"; a second press finds nothing new', async () => {
  await page.goto('/bank');
  // The fetch needs no opening of the block.
  await page.getByRole('button', { name: 'Jetzt abrufen' }).click();
  await expect(page.getByTestId('fetch-result')).toHaveText('3 neue Bewegungen (1 noch nicht gebucht, 1 vor dem ersten Tag).');
  await expect(page.getByTestId('connection-toggle')).toHaveAttribute('aria-expanded', 'false');
  await openBlock();
  const panel = page.getByTestId('bank-connection');
  await expect(panel.getByTestId('connection-last-fetch')).toContainText('neue Bewegungen abgerufen');
  expect(fetches).toBe(1);
  await expectAccessible(page, 'connection panel after a fetch');

  const list = page.getByTestId('bank-tx-list');
  await expect(list).toContainText('Kunde Abruf Eins');
  await expect(list).toContainText('Lieferant Abruf Zwei');
  await expect(list).not.toContainText('Kunde Vortag');

  await page.goto('/bank?view=statements');
  const row = page.getByTestId('statement-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Abruf von der Bank');
  await expectAccessible(page, 'statements after a fetch');

  await page.goto('/bank');
  await page.getByRole('button', { name: 'Jetzt abrufen' }).click();
  await expect(page.getByTestId('fetch-result')).toHaveText('Keine neuen Bewegungen (3 schon bekannt, 1 noch nicht gebucht, 1 vor dem ersten Tag).');
  expect(fetches).toBe(2);
});

test('renew: the bank asks for the person again, "Verbindung erneuern" goes to the bank and back, the connection stays', async () => {
  bankAsksForPerson = true;
  await page.goto('/bank');
  await openBlock();
  const panel = page.getByTestId('bank-connection');
  await page.getByRole('button', { name: 'Jetzt abrufen' }).click();
  await expect(panel.getByText('Die Verbindung muss erneuert werden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Jetzt abrufen' })).toHaveCount(0);
  await expectAccessible(page, 'connection panel that needs the person');

  // A connection that needs the person opens the block by itself.
  await page.reload();
  await expect(page.getByTestId('connection-toggle')).toHaveAttribute('aria-expanded', 'true');

  bankAsksForPerson = false;
  await panel.getByRole('button', { name: 'Verbindung erneuern' }).click();
  // The fake bank sends the person straight back; the connection is finished on the return page.
  await expect(page).toHaveURL(/\/bank\/connection\/return\?account=/u);
  await expect(page.getByTestId('renewed-note')).toContainText('Die Verbindung zu Muster Bank ist erneuert', { timeout: 15_000 });
  await expectAccessible(page, 'return page after renewing');

  await page.getByTestId('return-back').click();
  await openBlock();
  await expect(page.getByTestId('bank-connection').getByText('Die Verbindung muss erneuert werden')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Jetzt abrufen' })).toBeVisible();
  await expect(page.getByTestId('connection-last-fetch')).toContainText('Verbindung erneuert');
  await expect(page.getByTestId('connection-facts')).toContainText('Muster Bank');
});

test('diagnostic archives: the page offers one for download, on the desktop and on a phone', async () => {
  await page.goto('/settings/bank-fetch');
  await expect(page.getByTestId('yaxi-archives-none')).toBeVisible();
  const organizationId = (await (await page.request.get('/api/auth/session')).json()).organization.id as string;
  await yaxiArchives.keep('ticket-1', organizationId, async () => 'sealed-for-yaxi');
  await page.reload();
  const card = page.getByTestId('yaxi-archives');
  await expect(card.getByTestId('yaxi-archive')).toHaveCount(1);
  await expectAccessible(page, 'bank fetch page with a diagnostic archive');
  await card.scrollIntoViewIfNeeded();
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-archives');
  const [download] = await Promise.all([page.waitForEvent('download'), card.getByRole('link', { name: /^Herunterladen/u }).click()]);
  expect(download.suggestedFilename()).toMatch(/^yaxi-\d{8}T\d{6}Z-.*ticket-1\.txt$/u);
  expect(await readFile(await download.path(), 'utf8')).toBe('Trace for ticket ticket-1:\nsealed-for-yaxi\n');
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectAccessible(page, 'bank fetch page with a diagnostic archive on a phone');
  await card.scrollIntoViewIfNeeded();
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-archives-phone');
  if (size !== null) await page.setViewportSize(size);
});

test('remove the key: the connection stays, its fetch is paused with a link; entering the key again resumes it', async () => {
  await page.goto('/settings/bank-fetch');
  await page.getByTestId('bank-key-remove').click();
  const dialog = page.getByTestId('bank-key-remove-dialog');
  await expect(dialog).toContainText('Verbindungen zu Ihren Banken bleiben');
  await expectAccessible(page, 'remove key dialog');
  await dialog.getByTestId('bank-key-remove-confirm').click();
  await expect(page.getByTestId('bank-key-none')).toBeVisible();

  await page.goto('/bank');
  const panel = page.getByTestId('bank-connection');
  await expect(panel.getByTestId('connection-paused')).toContainText('Der Abruf ist pausiert');
  await expect(panel.getByTestId('connection-facts')).toContainText('Muster Bank');
  await expect(page.getByRole('button', { name: 'Jetzt abrufen' })).toHaveCount(0);
  await expectAccessible(page, 'connection panel with a paused fetch');
  await panel.getByRole('link', { name: 'Bankabruf einrichten' }).click();
  await expect(page).toHaveURL(/\/settings\/bank-fetch$/u);

  await enterKey();
  await page.goto('/bank');
  await openBlock();
  await expect(page.getByRole('button', { name: 'Jetzt abrufen' })).toBeVisible();
  await expect(page.getByTestId('connection-paused')).toHaveCount(0);
});

test('end: the last day, the confirmation, a quiet line and "Bank verbinden" again', async () => {
  await page.goto('/bank');
  await openBlock();
  await page.getByRole('button', { name: /Verbindung beenden: Muster Bank/u }).click();
  const dialog = page.getByTestId('end-dialog');
  await expect(dialog).toContainText('nicht rückgängig');
  await dialog.getByTestId('end-confirm').click();
  await expect(page.getByTestId('connection-ended')).toContainText('Verbindung beendet, Abruf bis');
  await expect(page.getByRole('button', { name: 'Bank verbinden' })).toBeVisible();
});

test('Erste Connect: the form of the second provider, filled from files and pasted text, keeps no secret on the page', async () => {
  await page.goto('/settings/bank-fetch');
  const form = page.getByTestId('erste-form');
  await expect(form).toBeVisible();
  await expectAccessible(page, 'bank fetch page with the form of Erste Connect');
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-erste-form');

  await form.getByRole('radio', { name: 'Testumgebung' }).check();
  await form.getByLabel('Client-ID').fill('e2e-client');
  await form.locator('input[name="erste-client-secret"]').fill('e2e-client-secret');
  await form.locator('input[name="erste-api-key"]').fill('e2e-api-key');
  const certificate = '-----BEGIN CERTIFICATE-----\nZTJlLWNlcnQ\n-----END CERTIFICATE-----\n';
  await form.getByLabel(/^Zertifikat: Datei/u).setInputFiles({ name: 'client.pem', mimeType: 'application/x-pem-file', buffer: Buffer.from(certificate) });
  await form.getByLabel(/^Privater Schlüssel: oder den Text/u).fill('-----BEGIN PRIVATE KEY-----\nZTJlLXByaXZhdGU\n-----END PRIVATE KEY-----\n');
  await expect(form.getByText('Datei „client.pem“ gewählt.')).toBeVisible();
  await expect(form.getByTestId('erste-privateKey-taken')).toHaveText('Text eingefügt.');
  expect(await page.content()).not.toContain('ZTJlLXByaXZhdGU');
  await expectAccessible(page, 'filled form of Erste Connect');
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-erste-filled');
  await page.setViewportSize({ width: 360, height: 800 });
  await expectAccessible(page, 'filled form of Erste Connect on a phone');
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-erste-filled-phone');

  await form.getByTestId('erste-save').click();
  await expect(page.getByTestId('erste-facts')).toContainText('e2e-client');
  await expect(page.getByTestId('erste-certificate-soon')).toBeVisible();
  await expect(page.getByTestId('erste-form')).toHaveCount(0);
  expect(await page.content()).not.toContain('e2e-client-secret');
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-erste-saved-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expectAccessible(page, 'bank fetch page with both providers');
  await saveScreenshot(page, 'de-AT-light', 'bank-fetch-erste-saved');
});
