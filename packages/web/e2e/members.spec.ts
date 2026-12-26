/**
 * A tax advisor who books, from the invitation to the end of the access, in real browsers against the real server (ADR-0048,
 * slice 1): the owner invites on the page "Personen"; the advisor opens the link in a fresh browser (no session), chooses a
 * password, sets up the authenticator and signs in; the advisor sees "Belege" with its upload button but no way to issue an
 * invoice or to open "Personen"; the advisor uploads a receipt and the owner finds it in the list of what the advisor did (new entries are
 * counted on "Personen" and on the overview, and the count is gone after the owner opened the list); the owner ends the access and the
 * advisor's next page lands on the sign-in.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openFilterPanel, test } from './fixtures.ts';
import { makePng } from './files.ts';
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
  await expect(advisorPage.getByRole('button', { name: 'Beleg hochladen' })).toBeVisible();

  await advisorPage.goto('/invoices');
  await expect(advisorPage.getByRole('heading', { name: 'Rechnungen', level: 1 })).toBeVisible();
  await expect(advisorPage.getByTestId('new-invoice')).toHaveCount(0);

  await advisorPage.goto('/settings');
  await expect(advisorPage.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await expect(advisorPage.getByTestId('members-link')).toHaveCount(0);
  await expectAccessible(advisorPage, 'settings of an advisor who books');
  await advisorPage.getByTestId('account-link').click();
  await expect(advisorPage.getByText('Sie haben Zugang als Steuerberatung, die bucht')).toBeVisible();
  await expectAccessible(advisorPage, 'profile of an advisor who books');
});

test('the advisor uploads a receipt; the owner sees the new entries on the overview and on Personen, reads them in the list, and the count is gone afterwards', async () => {
  await advisorPage.goto('/receipts');
  await advisorPage.getByTestId('file-input').setInputFiles([{ name: 'beleg-der-beratung.png', mimeType: 'image/png', buffer: makePng(320, 240, 7) }]);
  await expect(advisorPage.getByTestId('uploads').getByText('Neu im Eingang')).toHaveCount(1);

  // The overview of the owner says it in one line.
  await ownerPage.goto('/');
  const hint = ownerPage.getByTestId('overview-member-activity');
  await expect(hint).toContainText(/Ihre Steuerberatung hat seit Ihrem letzten Besuch \d+ (Sache|Dinge) bearbeitet/u);

  // "Personen" counts the new entries of the advisor and links to the list.
  await ownerPage.goto('/settings/members');
  const row = ownerPage.getByTestId('members-active').locator('tr', { hasText: ADVISOR.name });
  await expect(row.getByTestId('member-last-active')).toContainText('Zuletzt aktiv am');
  await expect(row.getByTestId('member-activity-new')).toContainText(/\d+ neu(e|er) Eintr(ag|äge) seit Ihrem letzten Besuch/u);
  await row.getByTestId('member-activity-new').click();

  await expect(ownerPage).toHaveURL(/\/settings\/members\/[0-9a-f-]{36}\/activity$/u);
  await expect(ownerPage.getByRole('heading', { level: 1, name: `Was ${ADVISOR.name} gemacht hat` })).toBeVisible();
  const entries = ownerPage.getByTestId('member-activity');
  const captured = entries.locator('tr', { hasText: 'Beleg hochgeladen' });
  await expect(captured).toHaveCount(1);
  await expect(captured.getByText('neu')).toBeVisible();
  await expect(captured.getByRole('link', { name: 'Beleg ansehen' })).toBeVisible();
  await expect(captured).toContainText('Selbst');
  await expectAccessible(ownerPage, 'what a member did');

  // Back on "Personen" the count is gone and the quiet link is there; the overview has no line any more.
  await ownerPage.getByRole('link', { name: 'Zurück zu den Personen' }).click();
  await expect(row.getByTestId('member-activity-link')).toHaveText(`Was hat ${ADVISOR.name} gemacht?`);
  await expect(row.getByTestId('member-activity-new')).toHaveCount(0);
  await ownerPage.goto('/');
  await expect(ownerPage.getByRole('heading', { name: 'Was zu tun ist' })).toBeVisible();
  await expect(ownerPage.getByTestId('overview-member-activity')).toHaveCount(0);
});

test('the owner asks about the receipt; the advisor sees the counter, opens the inquiry and answers; the owner sees "beantwortet" and sets it done', async () => {
  await ownerPage.goto('/receipts');
  await ownerPage.getByRole('link', { name: /beleg-der-beratung\.png/u }).first().click();
  const ownerPanel = ownerPage.getByTestId('inquiry-panel');
  await expect(ownerPanel.getByText('Zu dieser Sache gibt es noch keine Rückfrage.')).toBeVisible();
  await ownerPanel.getByRole('button', { name: 'Steuerberatung fragen' }).click();
  const dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Ihre Frage').fill('Ist dieser Beleg voll abzugsfähig?\nBitte kurz prüfen.');
  await expectAccessible(ownerPage, 'ask the tax advisor');
  await dialog.getByRole('button', { name: 'Senden' }).click();
  await expect(ownerPage.getByText('Ihre Rückfrage ist gesendet.')).toBeVisible();
  await expect(ownerPanel.getByTestId('inquiry-row')).toContainText('offen');
  await expect(ownerPanel.getByTestId('inquiry-row')).toContainText('Ist dieser Beleg voll abzugsfähig?');

  // The advisor sees the counter in the navigation and the inquiry under "Wartet auf Sie".
  await advisorPage.goto('/');
  const navLink = advisorPage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: /Rückfragen/u });
  await expect(navLink.getByTestId('inquiries-badge')).toContainText('1');
  await navLink.click();
  await expect(advisorPage.getByRole('heading', { name: 'Rückfragen', level: 1 })).toBeVisible();
  await expect(advisorPage.getByRole('tab', { name: 'Wartet auf Sie (1)' })).toHaveAttribute('aria-selected', 'true');
  const row = advisorPage.getByTestId('inquiry-row');
  await expect(row).toContainText('1 neuer Beitrag');
  await expect(row.getByRole('link', { name: 'Beleg', exact: true })).toBeVisible();
  await expectAccessible(advisorPage, 'inquiries page');
  await row.getByRole('link', { name: /Gefragt von/u }).click();

  await expect(advisorPage.getByTestId('inquiry-new')).toContainText('1 neuer Beitrag seit Ihrem letzten Besuch');
  await expect(advisorPage.getByTestId('inquiry-posts')).toContainText('Ist dieser Beleg voll abzugsfähig?');
  await expect(advisorPage.getByTestId('inquiry-done')).toHaveCount(0);
  await advisorPage.getByLabel('Neuer Beitrag').fill('Ja, voll abzugsfähig.');
  await advisorPage.getByRole('button', { name: 'Beitrag senden' }).click();
  await expect(advisorPage.getByText('Ihr Beitrag ist gesendet.')).toBeVisible();
  await expect(advisorPage.getByTestId('inquiry-post')).toHaveCount(2);
  await expectAccessible(advisorPage, 'inquiry view');
  // Opening the view marked it read: the counter is gone.
  await advisorPage.goto('/');
  await expect(advisorPage.getByTestId('inquiries-badge')).toHaveCount(0);

  // The owner sees "beantwortet" at the receipt and in the view, and sets it done.
  await ownerPage.reload();
  await expect(ownerPanel.getByTestId('inquiry-row')).toContainText('beantwortet');
  await captureScreen(ownerPage, '235-receipt-inquiry', { settle: () => ownerPanel.evaluate((panel) => panel.scrollIntoView({ block: 'center' })) });
  await expect(ownerPage.getByTestId('inquiries-badge')).toContainText('1');

  // While the inquiry is not done, the receipt list marks the row and the filter finds it by id.
  await ownerPage.goto('/receipts');
  const receiptRow = ownerPage.getByRole('link', { name: /beleg-der-beratung\.png/u }).first();
  await expect(receiptRow.getByTestId('inquiry-mark')).toContainText('1 offene Rückfrage');
  await openFilterPanel(ownerPage);
  await ownerPage.getByRole('checkbox', { name: 'Mit offener Rückfrage' }).check();
  await expect(ownerPage.locator('[data-receipt-row]')).toHaveCount(1);
  await expect(ownerPage.locator('[data-receipt-row]').first()).toContainText('beleg-der-beratung.png');
  await receiptRow.click();
  await ownerPanel.getByRole('link', { name: /Gefragt von/u }).click();
  await expect(ownerPage.getByTestId('inquiry-posts')).toContainText('Ja, voll abzugsfähig.');
  await ownerPage.getByTestId('inquiry-done').click();
  await expect(ownerPage.getByTestId('inquiry-done-note')).toContainText('Ein neuer Beitrag öffnet sie wieder.');
  await ownerPage.getByRole('link', { name: 'Alle Rückfragen' }).first().click();
  await ownerPage.getByRole('tab', { name: 'Erledigt' }).click();
  await expect(ownerPage.getByTestId('inquiry-row')).toContainText('erledigt');

  // Done: the receipt list carries no mark any more.
  await ownerPage.goto('/receipts');
  await expect(ownerPage.getByRole('link', { name: /beleg-der-beratung\.png/u }).first()).toBeVisible();
  await expect(ownerPage.getByTestId('inquiry-mark')).toHaveCount(0);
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
