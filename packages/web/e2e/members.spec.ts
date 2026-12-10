/**
 * A tax advisor who books, from the invitation to the end of the access, in real browsers against the real server (ADR-0048,
 * slice 1): the owner invites on the page "Personen"; the advisor opens the link in a fresh browser (no session), chooses a
 * password, sets up the authenticator and signs in; the advisor sees "Belege" with its upload button but no way to issue an
 * invoice or to open "Personen"; the owner ends the access and the advisor's next page lands on the sign-in.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const ADVISOR = { name: 'Berta Beraterin', email: 'berta@kanzlei.example', password: 'ein-anderes-langes-passwort-2026' };

let harness: Harness;
let owner: Owner;
let ownerContext: BrowserContext;
let ownerPage: Page;
let ownerRequests: string[] = [];
let advisorContext: BrowserContext;
let advisorPage: Page;
let advisorRequests: string[] = [];
let invitationPath = '';
let advisorSecret = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context: ownerContext, page: ownerPage, requests: ownerRequests } = await openApp(browser, harness));
  await ownerContext.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  // The advisor's browser has no cookie at all.
  ({ context: advisorContext, page: advisorPage, requests: advisorRequests } = await openApp(browser, harness));
});

test.afterAll(async () => {
  expectNoForeignRequests(ownerRequests, harness.origin);
  expectNoForeignRequests(advisorRequests, harness.origin);
  await ownerContext.close();
  await advisorContext.close();
  await harness.stop();
});

test('the owner invites a tax advisor who books and gets the link once', async () => {
  await ownerPage.goto('/settings');
  await ownerPage.getByTestId('members-link').click();
  await expect(ownerPage.getByRole('heading', { name: 'Personen', level: 1 })).toBeVisible();
  await expectAccessible(ownerPage, 'members page');

  await ownerPage.getByRole('button', { name: 'Person einladen' }).click();
  const dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Name').fill(ADVISOR.name);
  await dialog.getByLabel('E-Mail-Adresse').fill(ADVISOR.email);
  // "Steuerberatung, bucht" is the first choice for an advisor; the agent switch starts off.
  await expect(dialog.getByLabel('Zugang', { exact: true })).toHaveValue('advisor_books');
  await expect(dialog.getByLabel('Darf einen eigenen Agenten verbinden')).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Einladung erstellen' }).click();

  const link = await dialog.getByLabel('Link zur Einladung').inputValue();
  invitationPath = new URL(link, harness.origin).pathname;
  expect(invitationPath).toMatch(/^\/invitation\/[A-Za-z0-9_-]+$/u);
  await expect(dialog).toContainText('nur jetzt');
  await dialog.getByRole('button', { name: 'Fertig' }).click();

  await expect(ownerPage.getByTestId('members-invitations')).toContainText(ADVISOR.name);
  await expect(ownerPage.getByTestId('members-invitations')).toContainText('Steuerberatung, bucht');
});

test('the advisor opens the link without a session, chooses a password and sets up the authenticator', async () => {
  await advisorPage.goto(invitationPath);
  await expect(advisorPage.getByRole('heading', { level: 1, name: 'Einladung zu Muster Beratung' })).toBeVisible();
  await expect(advisorPage.getByText(ADVISOR.email)).toBeVisible();
  await expect(advisorPage.getByText(/Steuerberatung, bucht/u).first()).toBeVisible();
  await expectAccessible(advisorPage, 'invitation page');

  await advisorPage.getByLabel('Passwort', { exact: true }).fill(ADVISOR.password);
  await advisorPage.getByRole('button', { name: 'Weiter zum Authenticator' }).click();
  await expect(advisorPage.getByTestId('totp-secret')).toBeVisible();
  advisorSecret = ((await advisorPage.getByTestId('totp-secret').textContent()) ?? '').replace(/\s+/gu, '');
  expect(advisorSecret).toMatch(/^[A-Z2-7]{16,}$/u);
  await advisorPage.getByLabel('Code aus der App').fill(harness.freshCode(advisorSecret));
  await advisorPage.getByRole('button', { name: 'Code bestätigen' }).click();

  await expect(advisorPage.getByTestId('recovery-codes').getByRole('listitem')).toHaveCount(10);
  await advisorPage.getByLabel('Ich habe die Codes gespeichert.').check();
  await advisorPage.getByRole('button', { name: 'Weiter zur Anmeldung' }).click();
  await expect(advisorPage.getByRole('heading', { level: 1, name: 'Anmelden' })).toBeVisible();
});

test('the link works once only', async ({ browser }) => {
  const { context, page } = await openApp(browser, harness);
  await page.goto(invitationPath);
  await expect(page.getByTestId('invitation-dead')).toContainText('Diese Einladung gilt nicht mehr.');
  await context.close();
});

test('the advisor signs in, sees Belege with its upload button, but no way to issue an invoice or to open Personen', async () => {
  await advisorPage.getByLabel('E-Mail-Adresse').fill(ADVISOR.email);
  await advisorPage.getByLabel('Passwort', { exact: true }).fill(ADVISOR.password);
  await advisorPage.getByRole('button', { name: 'Weiter' }).click();
  await advisorPage.getByLabel('Sechsstelliger Code').fill(harness.freshCode(advisorSecret));
  await advisorPage.getByRole('button', { name: 'Anmelden' }).click();
  await expect(advisorPage).toHaveURL(/\/$/u);
  await expect(advisorPage.getByText('Steuerberatung', { exact: true }).first()).toBeVisible();

  await advisorPage.goto('/receipts');
  await expect(advisorPage.getByRole('heading', { name: 'Belege', level: 1 })).toBeVisible();
  await expect(advisorPage.getByRole('button', { name: 'Belege hochladen' })).toBeVisible();

  await advisorPage.goto('/invoices');
  await expect(advisorPage.getByRole('heading', { name: 'Rechnungen', level: 1 })).toBeVisible();
  await expect(advisorPage.getByTestId('new-invoice')).toHaveCount(0);

  await advisorPage.goto('/settings');
  await expect(advisorPage.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await expect(advisorPage.getByTestId('members-link')).toHaveCount(0);
  await expect(advisorPage.getByText('Sie haben Zugang als Steuerberatung, die bucht')).toBeVisible();
  await expectAccessible(advisorPage, 'settings of an advisor who books');
});

test('the owner ends the access and the advisor lands on the sign-in at the next page', async () => {
  await ownerPage.goto('/settings/members');
  await expect(ownerPage.getByTestId('members-active')).toContainText(ADVISOR.name);
  await ownerPage.getByRole('button', { name: `Zugang von ${ADVISOR.name} beenden` }).click();
  const dialog = ownerPage.getByRole('dialog');
  await expect(dialog).toContainText('Was die Person gebucht und erfasst hat, bleibt');
  await dialog.getByRole('button', { name: 'Zugang beenden' }).click();
  await expect(ownerPage.getByText(`Der Zugang von ${ADVISOR.name} ist beendet.`)).toBeVisible();
  await expect(ownerPage.getByTestId('members-ended')).toContainText(ADVISOR.name);
  await expect(ownerPage.getByTestId('members-active')).not.toContainText(ADVISOR.name);

  await advisorPage.goto('/receipts');
  await expect(advisorPage).toHaveURL(/\/sign-in/u);
});
