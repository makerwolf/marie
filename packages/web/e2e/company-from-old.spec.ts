/**
 * The company data of the old system as a proposal on the company page, in a real browser: the server has no import folder at all, so the
 * only way is the token (a fake of the old system answers; invented data, no network). The token is typed in, the proposal is looked at, the
 * ticked fields are taken into the form (nothing is saved yet), the ordinary save button saves, and the profile shows the values after a reload.
 * Its own server and database.
 */
import { SYNTHETIC_SEV_CLIENT, fakeSevdeskFetch } from '@marie/import-sevdesk/testing';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let owner: Owner;

/** An invented token: the fake of the old system accepts exactly this one and answers 401 to anything else. */
const TOKEN = 'invented-e2e-company-token-0123456789';
const fakeOldSystem = fakeSevdeskFetch({ token: TOKEN });

const capture = (name: string): Promise<void> => captureScreen(page, name, { settle: () => page.evaluate(() => window.scrollTo(0, 0)) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ importFetchTesting: { fetch: fakeOldSystem.fetch, delayMs: 0, sleep: async () => undefined } });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('an empty company profile takes the data of the old system: fetched with a token, looked at, taken into the form, saved by the ordinary button', async () => {
  await page.goto('/settings/company');
  const section = page.getByTestId('company-from-old');
  await expect(section.getByRole('heading', { name: 'Aus dem alten System übernehmen' })).toBeVisible();
  // no export is chosen and the server has no import folder: only the token path is there
  await expect(section.getByRole('button', { name: 'Aus dem gewählten Export lesen' })).toHaveCount(0);
  const token = section.getByLabel('Token des alten Systems');
  await expect(token).toHaveAttribute('type', 'password');
  await expect(section.getByRole('button', { name: 'Firmendaten abrufen' })).toBeDisabled();
  await capture('95-company-from-old-start');

  // a refused token: a sentence, an empty field, nothing proposed
  await token.fill('invented-wrong-token-fedcba9876543210');
  await section.getByRole('button', { name: 'Firmendaten abrufen' }).click();
  await expect(section.getByText('Das alte System hat den Token nicht angenommen.')).toBeVisible();
  await expect(token).toHaveValue('');
  await expect(page.getByTestId('company-proposal')).toHaveCount(0);

  await token.fill(TOKEN);
  await section.getByRole('button', { name: 'Firmendaten abrufen' }).click();
  await expect(token).toHaveValue('');
  const proposal = page.getByTestId('company-proposal');
  await expect(proposal).toBeVisible();
  // every field of "Meine Firma" is empty: every row is ticked
  for (const field of ['legalName', 'addressLine1', 'postalCode', 'city', 'vatId', 'iban', 'defaultPaymentDays']) await expect(proposal.locator(`[data-field="${field}"] input[type="checkbox"]`)).toBeChecked();
  await expect(proposal.getByText('Das Land wird nicht übernommen', { exact: false })).toBeVisible();
  await expect(proposal.getByText('Die Umsatzsteuer-Behandlung', { exact: false })).toBeVisible();
  await capture('96-company-from-old-proposal');

  // taking over fills the form and saves nothing
  await proposal.getByRole('button', { name: 'Ausgewählte ins Formular übernehmen' }).click();
  await expect(page.getByTestId('company-taken-status')).toContainText('ins Formular übernommen');
  await expect(page.getByLabel('Name laut Firmenbuch oder Gewerbe')).toHaveValue(String(SYNTHETIC_SEV_CLIENT['name']));
  await expect(page.getByTestId('taken-legalName')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Name laut Firmenbuch oder Gewerbe')).toHaveValue('');
  await expect(page.getByTestId('taken-legalName')).toHaveCount(0);

  // again, and this time saved with the ordinary button
  await page.getByTestId('company-from-old').getByLabel('Token des alten Systems').fill(TOKEN);
  await page.getByTestId('company-from-old').getByRole('button', { name: 'Firmendaten abrufen' }).click();
  await page.getByTestId('company-proposal').getByRole('button', { name: 'Ausgewählte ins Formular übernehmen' }).click();
  await expect(page.getByTestId('taken-vatId')).toBeVisible();
  await capture('97-company-from-old-taken');
  await page.getByTestId('company-form').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('taken-legalName')).toHaveCount(0);

  await page.reload();
  await expect(page.getByLabel('Name laut Firmenbuch oder Gewerbe')).toHaveValue(String(SYNTHETIC_SEV_CLIENT['name']));
  await expect(page.getByRole('textbox', { name: 'Ort', exact: true })).toHaveValue(String(SYNTHETIC_SEV_CLIENT['addressCity']));
  await expect(page.getByLabel('Zahlungsziel in Tagen')).toHaveValue('14');
  await expect(page.getByLabel('IBAN')).toHaveValue('AT611904300234573201');
  // the proposal now agrees with the profile: nothing left to take
  await page.getByTestId('company-from-old').getByLabel('Token des alten Systems').fill(TOKEN);
  await page.getByTestId('company-from-old').getByRole('button', { name: 'Firmendaten abrufen' }).click();
  await expect(page.getByTestId('company-proposal')).toContainText('gleich');
  await expect(page.getByTestId('company-proposal').getByRole('button', { name: 'Ausgewählte ins Formular übernehmen' })).toBeDisabled();
  await capture('98-company-from-old-equal');
});
