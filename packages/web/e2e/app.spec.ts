/**
 * The first-slice story in a real browser against the real server: set up, sign in, see data, manage sessions.
 * The tests build on each other (serial): one server, one database.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { api, captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, SCREENSHOT_DIR, SCREENSHOTS_ENABLED, test } from './fixtures.ts';

test.describe.configure({ mode: 'serial' });

const account = { email: 'inhaberin@example.test', name: 'Maria Muster', password: 'ein-sehr-langes-passwort-2026', organization: 'Muster Beratung' };
let secret = '';
let recoveryCodes: string[] = [];

// One browser for the whole story: its cookies are the session that the later tests build on.
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

test.beforeAll(async ({ browser, harness }) => {
  ({ context, page, requests } = await openApp(browser, harness));
});

test.afterAll(async ({ harness }) => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  if (SCREENSHOTS_ENABLED) console.log(`\nScreenshots: ${SCREENSHOT_DIR}`);
});

test('first run: account, authenticator, recovery codes, first sign-in, tax settings', async ({ harness }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/u);
  await expect(page.getByRole('heading', { name: 'MARIE einrichten' })).toBeVisible();
  await captureScreen(page, '01-setup-account');

  // Nothing filled in: every missing field is named, none is sent.
  await page.getByRole('button', { name: 'Weiter zum Authenticator' }).click();
  await expect(page.getByText('Bitte füllen Sie dieses Feld aus.').first()).toBeVisible();

  // A wrong token is refused with a sentence that says where the right one is.
  await page.getByLabel('Einrichtungstoken').fill('not-the-token');
  await page.getByLabel('Ihr Name').fill(account.name);
  await page.getByLabel('E-Mail-Adresse').fill(account.email);
  await page.getByLabel('Passwort', { exact: true }).fill(account.password);
  await page.getByLabel('Name Ihres Unternehmens').fill(account.organization);
  await page.getByRole('button', { name: 'Weiter zum Authenticator' }).click();
  await expect(page.getByRole('alert')).toContainText('Einrichtungstoken stimmt nicht');

  await page.getByLabel('Einrichtungstoken').fill(harness.setupToken);
  await page.getByRole('button', { name: 'Weiter zum Authenticator' }).click();

  await expect(page.getByRole('heading', { name: 'Authenticator-App verbinden' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'QR-Code für die Authenticator-App' })).toBeVisible();
  secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').replace(/\s/gu, '');
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/u);
  await captureScreen(page, '02-setup-authenticator');

  await page.getByLabel('Code aus der App').fill('000000');
  await page.getByRole('button', { name: 'Code bestätigen' }).click();
  await expect(page.getByRole('alert')).toContainText('Code');
  await page.getByLabel('Code aus der App').fill(harness.freshCode(secret));
  await page.getByRole('button', { name: 'Code bestätigen' }).click();

  await expect(page.getByRole('heading', { name: 'Wiederherstellungscodes sichern' })).toBeVisible();
  recoveryCodes = await page.getByTestId('recovery-codes').getByRole('listitem').allTextContents();
  expect(recoveryCodes).toHaveLength(10);
  const continueButton = page.getByRole('button', { name: 'Weiter zur Anmeldung' });
  await expect(continueButton).toBeDisabled();
  await captureScreen(page, '03-setup-codes');
  await page.getByLabel('Ich habe die Codes gespeichert.').check();
  await continueButton.click();

  // The code that confirmed the key is used up: the next one is needed.
  await expect(page.getByRole('heading', { name: 'Zum ersten Mal anmelden' })).toBeVisible();
  await captureScreen(page, '04-setup-signin');
  await page.getByLabel('Sechsstelliger Code').fill(harness.freshCode(secret));
  await page.getByRole('button', { name: 'Anmelden' }).click();

  // The first question comes before the tax settings (ADR-0033).
  await expect(page.getByRole('heading', { name: 'Woher kommen Ihre Daten?' })).toBeVisible();
  await captureScreen(page, '05-start-origin');
  await page.getByRole('button', { name: 'Neu beginnen' }).click();
  await expect(page.getByRole('heading', { name: 'Steuerangaben festlegen' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Regelbesteuerung/u })).toBeChecked();
  await expect(page.getByText('Einnahmen-Ausgaben-Rechnung')).toBeVisible();
  await captureScreen(page, '05-start-tax-settings');
  await page.getByRole('radio', { name: /Kleinunternehmer/u }).check();
  await page.getByRole('radio', { name: /Regelbesteuerung/u }).check();
  await page.getByRole('button', { name: 'Einrichtung abschließen' }).click();

  // The first page after the set-up is the overview; an empty book has nothing open.
  await expect(page).toHaveURL(/\/$/u);
  await expect(page.getByRole('heading', { name: 'Übersicht', level: 1 })).toBeVisible();
  await expect(page.getByText('Nichts offen.')).toBeVisible();
  await page.goto('/journal');
  await expect(page.getByRole('heading', { name: 'Journal', level: 1 })).toBeVisible();
  await expect(page.getByTestId('journal-empty')).toContainText('Noch keine Buchungen');
  await captureScreen(page, '06-journal-empty');
});

test('shell: navigation, command palette, shortcuts help', async () => {
  await page.goto('/journal');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  for (const name of ['Übersicht', 'Belege', 'Rechnungen', 'Angebote', 'Freigaben', 'Journal', 'Umsatzsteuer', 'Kontakte', 'Agenten', 'Einstellungen']) await expect(nav.getByRole('link', { name })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Journal' })).toHaveAttribute('aria-current', 'page');

  await nav.getByRole('link', { name: 'Belege' }).click();
  await expect(page.getByRole('heading', { name: 'Belege', level: 1 })).toBeVisible();
  await nav.getByRole('link', { name: 'Freigaben' }).click();
  await expect(page.getByRole('heading', { name: 'Freigaben', level: 1 })).toBeVisible();
  await expect(page.getByText('Keine offenen Freigaben')).toBeVisible();
  await captureScreen(page, '07-approvals-empty');
  await page.goto('/vat');
  await expect(page.getByRole('heading', { name: 'Umsatzsteuer', level: 1 })).toBeVisible();

  // Command palette: keyboard only.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('combobox', { name: 'Suchen oder Befehl eingeben' });
  await expect(palette).toBeFocused();
  await captureScreen(page, '08-command-palette', { fullPage: false });
  await palette.fill('einst');
  await expect(page.getByRole('listbox', { name: 'Treffer' }).getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings$/u);

  // Shortcuts: `?` opens the help, Escape closes it, `g` then `j` goes to the journal.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Tastenkürzel' })).toBeVisible();
  await captureScreen(page, '09-shortcuts-help', { fullPage: false });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.keyboard.press('g');
  await page.keyboard.press('j');
  await expect(page).toHaveURL(/\/journal$/u);
});

test('sign out; wrong code; right code; recovery code; back to the intended page', async ({ harness }) => {
  await page.goto('/journal');
  await page.getByRole('button', { name: /Benutzermenü für/u }).click();
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect(page).toHaveURL(/\/sign-in/u);
  await captureScreen(page, '10-signin');

  // The intended page is kept through the sign-in.
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fsettings$/u);

  // Wrong password: the same sentence whatever is wrong.
  await page.getByLabel('E-Mail-Adresse').fill(account.email);
  await page.getByLabel('Passwort', { exact: true }).fill('falsches-passwort-123');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('alert')).toContainText('E-Mail-Adresse oder Passwort stimmen nicht');

  await page.getByLabel('Passwort', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('heading', { name: 'Code eingeben' })).toBeVisible();
  await captureScreen(page, '11-signin-code');

  await page.getByLabel('Sechsstelliger Code').fill('000000');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('alert')).toContainText('Code stimmt nicht');
  await page.getByLabel('Sechsstelliger Code').fill(harness.freshCode(secret));
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page).toHaveURL(/\/settings$/u);

  // A recovery code works once, in any case.
  await page.getByRole('button', { name: /Benutzermenü für/u }).click();
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await page.getByLabel('E-Mail-Adresse').fill(account.email);
  await page.getByLabel('Passwort', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Wiederherstellungscode verwenden' }).click();
  await page.getByLabel('Wiederherstellungscode').fill((recoveryCodes[0] ?? '').toUpperCase());
  await page.getByRole('button', { name: 'Anmelden' }).click();
  // Without an intended page the sign-in leads to the first page of the app, the overview.
  await expect(page).toHaveURL(/\/$/u);
});

test('journal: entries made through the API, with accounts, tax and status', async ({ harness }) => {
  await page.goto('/journal');
  const { accounts } = await api<{ accounts: { id: string; kind: string; name: string; defaultTaxCode: string | null }[] }>(context, harness.origin, '/api/commands/account.list', { activeOnly: true });
  const expense = accounts.find((candidate) => candidate.kind === 'expense');
  const asset = accounts.find((candidate) => candidate.kind === 'asset');
  expect(expense && asset, 'the installed chart has an expense and an asset account').toBeTruthy();
  const lines = (amount: number) => [
    { accountId: (expense as { id: string }).id, amount, currency: 'EUR', tax: { code: expense?.defaultTaxCode ?? 'AT:input_20', rateBp: 2000, baseAmount: Math.round(amount / 1.2), amount: amount - Math.round(amount / 1.2) } },
    { accountId: (asset as { id: string }).id, amount: -amount, currency: 'EUR' },
  ];
  const draft = await api<{ id: string }>(context, harness.origin, '/api/commands/journal.draft.create', { entryDate: '2026-03-15', description: 'Büromaterial März', lines: lines(12_000) });
  await api(context, harness.origin, '/api/commands/journal.post', { id: draft.id });
  await api(context, harness.origin, '/api/commands/journal.draft.create', { entryDate: '2026-03-20', description: 'Entwurf Software-Abo', lines: lines(4_990) });

  await page.reload();
  const row = page.getByRole('row', { name: /Büromaterial März/u });
  await expect(row).toContainText('Gebucht');
  await expect(row).toContainText(/120,00\s€/u);
  await expect(page.getByRole('row', { name: /Entwurf Software-Abo/u })).toContainText('Entwurf');
  await captureScreen(page, '12-journal-list');

  await page.getByRole('link', { name: 'Büromaterial März' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Buchung \d+/u })).toBeVisible();
  await expect(page.getByRole('cell', { name: /20\s?%/u })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: new RegExp((expense as { name: string }).name, 'u') })).toBeVisible();
  await captureScreen(page, '13-journal-detail');
});

test('settings: sessions, end all others (the other browser is sent to sign-in and comes back), password', async ({ browser, harness }) => {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mein Konto', level: 2 })).toBeVisible();
  await captureScreen(page, '14-settings');
  await page.getByTestId('sessions-link').click();
  await expect(page).toHaveURL(/\/settings\/sessions$/u);
  await expect(page.getByRole('heading', { name: 'Sitzungen', level: 1 })).toBeVisible();
  await expect(page.getByText('Diese Sitzung')).toBeVisible();

  // A second browser signs in.
  const other = await browser.newContext({ baseURL: harness.origin, locale: 'de-AT' });
  const otherPage = await other.newPage();
  await otherPage.goto('/journal');
  await otherPage.getByLabel('E-Mail-Adresse').fill(account.email);
  await otherPage.getByLabel('Passwort', { exact: true }).fill(account.password);
  await otherPage.getByRole('button', { name: 'Weiter' }).click();
  await otherPage.getByLabel('Sechsstelliger Code').fill(harness.freshCode(secret));
  await otherPage.getByRole('button', { name: 'Anmelden' }).click();
  await expect(otherPage).toHaveURL(/\/journal$/u);

  await page.reload();
  await expect(page.getByRole('list', { name: 'Angemeldete Geräte' }).getByRole('listitem')).toHaveCount(2);
  await captureScreen(page, '14-settings-sessions');

  await page.getByRole('button', { name: 'Alle anderen beenden' }).click();
  await expect(page.getByText('Eine andere Sitzung wurde beendet.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Angemeldete Geräte' }).getByRole('listitem')).toHaveCount(1);

  // The other browser finds out on its next request and returns to the same page after signing in again.
  await otherPage.getByRole('link', { name: 'Einstellungen' }).first().click();
  await expect(otherPage).toHaveURL(/\/sign-in\?redirect=%2Fsettings$/u);
  await otherPage.getByLabel('E-Mail-Adresse').fill(account.email);
  await otherPage.getByLabel('Passwort', { exact: true }).fill(account.password);
  await otherPage.getByRole('button', { name: 'Weiter' }).click();
  await otherPage.getByLabel('Sechsstelliger Code').fill(harness.freshCode(secret));
  await otherPage.getByRole('button', { name: 'Anmelden' }).click();
  await expect(otherPage).toHaveURL(/\/settings$/u);
  await other.close();

  // Password change: asks for the old password and a fresh code; the new password works at the next sign-in.
  const next = 'ein-neues-langes-passwort-2027';
  await page.goto('/settings');
  await page.getByTestId('security-link').click();
  await expect(page.getByRole('heading', { name: 'Anmeldung und Sicherheit', level: 1 })).toBeVisible();
  await expect(page.getByLabel('Aktuelles Passwort')).toHaveCount(0);
  await captureScreen(page, '14-settings-security');
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await page.getByLabel('Aktuelles Passwort').first().fill(account.password);
  await page.getByLabel('Code aus der App oder Wiederherstellungscode').first().fill(harness.freshCode(secret));
  await page.getByLabel('Neues Passwort').fill(next);
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await expect(page.getByText(/Das Passwort ist geändert/u)).toBeVisible();
  account.password = next;
});

test('phone width: 360 px, every screen readable and operable', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/journal');
  await expect(page.getByRole('heading', { name: 'Journal', level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-12-journal-list');
  await page.getByRole('link', { name: 'Büromaterial März' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-13-journal-detail');
  await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Einstellungen' }).click();
  await expect(page.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await captureScreen(page, 'phone-14-settings');
  await expectAccessible(page, 'settings on a phone');
});
