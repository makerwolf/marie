/**
 * The items catalogue (ADR-0036) in a real browser against the real server: an item is created in the form, found in the list, chosen
 * by keyboard in the description of an invoice line (the line takes name, text, unit, price and account, and the draft stores the
 * item), archived (no longer offered, cannot be deleted while a line uses it) and restored. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let draftUrl = '';

async function saved(target: Page): Promise<void> {
  await expect(target.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH',
    addressLine1: 'Hauptstraße 12',
    postalCode: '1010',
    city: 'Wien',
    country: 'AT',
    vatId: 'ATU12345678',
    taxNumber: '12 345/6789',
    bankAccountHolder: 'Muster Beratung GmbH',
    iban: 'AT611904300234573201',
    bic: 'BKAUATWW',
    email: 'office@muster.example',
    defaultPaymentDays: 14,
  });
  await owner.command('contact.create', { kind: 'person', isBusiness: true, name: 'Huber Einzelunternehmen', addressLine1: 'Dorfplatz 1', postalCode: '5020', city: 'Salzburg', country: 'AT', isCustomer: true });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('an item is created in the form and found in the list by its number', async () => {
  await page.goto('/items');
  await expect(page.getByRole('heading', { level: 1, name: 'Artikel' })).toBeVisible();
  await expect(page.getByText('Keine Artikel gefunden')).toBeVisible();
  await page.getByRole('link', { name: 'Neuer Artikel' }).first().click();
  const form = page.getByTestId('item-form');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByText('Bitte füllen Sie dieses Feld aus.').first()).toBeVisible();
  await form.getByLabel(/^Bezeichnung/u).fill('Workshop Projektstart');
  await form.getByLabel('Artikelnummer').fill('WS-1');
  // The editor is a chunk of its own: a person waits for it, as the test does (the field is found when its text box exists).
  const description = form.getByRole('textbox', { name: 'Beschreibung' });
  await description.fill('Ganztägig vor Ort');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(form.getByRole('button', { name: 'Fett' })).toHaveAttribute('aria-pressed', 'true');
  await expect(description.locator('strong')).toHaveText('Ganztägig vor Ort');
  await form.getByLabel('Einheit').selectOption('day');
  await form.getByLabel(/^Preis netto/u).fill('450,00');
  await expectAccessible(page, 'items-new');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page).toHaveURL(/\/items$/u);
  const table = page.getByTestId('item-table');
  await expect(table.getByRole('link', { name: 'Workshop Projektstart' })).toBeVisible();
  await expect(table).toContainText('WS-1');
  await expect(table).toContainText(/450,00\s€/u);
  await page.getByPlaceholder('Nummer, Bezeichnung oder Text').fill('ws-1');
  await expect(table.getByRole('link', { name: 'Workshop Projektstart' })).toBeVisible();
  await page.getByPlaceholder('Nummer, Bezeichnung oder Text').fill('gibt-es-nicht');
  await expect(page.getByText('Keine Artikel gefunden')).toBeVisible();
  await captureScreen(page, 'items-list');
});

test('the item is chosen by keyboard in the description of an invoice line and the line takes its values', async () => {
  await page.goto('/invoices');
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('huber');
  await page.getByRole('option', { name: /Huber Einzelunternehmen/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  draftUrl = page.url();
  await expect(page.getByTestId('tax-suggestion')).toContainText('Normalsteuersatz');
  await page.getByTestId('add-line').click();
  const name = page.locator('#line-0-name');
  await name.focus();
  await page.keyboard.type('work');
  const option = page.getByRole('option', { name: /Workshop Projektstart/u });
  await expect(option).toBeVisible();
  // Enter chooses only an option that is shown: it is, so the line is filled.
  await page.keyboard.press('Enter');
  await expect(name).toHaveValue('Workshop Projektstart');
  const lineDescription = page.getByRole('textbox', { name: 'Beschreibung' });
  await expect(lineDescription).toHaveText('Ganztägig vor Ort');
  // The formatting of the item goes along into the line.
  await expect(lineDescription.locator('strong')).toHaveText('Ganztägig vor Ort');
  await expect(page.locator('#line-0-unit')).toHaveValue('day');
  await expect(page.locator('#line-0-price')).toHaveValue('450,00');
  await saved(page);
  await expect(page.getByTestId('line-result-0')).toContainText(/Netto 450,00\s€/u);
  // The copied price stays editable and the line keeps its item.
  await page.locator('#line-0-price').fill('400,00');
  await saved(page);
  await expect(page.getByTestId('line-result-0')).toContainText(/Netto 400,00\s€/u);
  await page.reload();
  await expect(page.locator('#line-0-name')).toHaveValue('Workshop Projektstart');
  await expect(page.getByRole('textbox', { name: 'Beschreibung' })).toHaveText('Ganztägig vor Ort');
  await expect(page.getByRole('textbox', { name: 'Beschreibung' }).locator('strong')).toHaveText('Ganztägig vor Ort');
  await expect(page.locator('#line-0-price')).toHaveValue('400,00');
  // Tab leaves the text for the next field: nothing traps the focus.
  await page.getByRole('textbox', { name: 'Beschreibung' }).click();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Beschreibung' })).not.toBeFocused();
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  const list = await owner.command<{ documents: { id: string }[] }>('invoice.list', { type: 'invoice', limit: 5 });
  const id = draftUrl.split('/').pop() as string;
  const draft = await owner.command<{ document: { lines: { itemId: string | null }[] } }>('invoice.get', { id });
  expect(list.documents.length).toBeGreaterThan(0);
  expect(draft.document.lines[0]?.itemId).not.toBeNull();
  await captureScreen(page, 'items-in-invoice-line');
});

test('free text stays possible, an item in use cannot be deleted, and an archived item is no longer offered until it is restored', async () => {
  await page.goto(draftUrl);
  await page.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(page.locator('#line-1-name')).toBeFocused();
  await page.locator('#line-1-name').fill('Reisekosten');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await saved(page);

  await page.goto('/items');
  await page.getByRole('link', { name: 'Workshop Projektstart' }).click();
  await expect(page.getByText(/kann nicht gelöscht werden/u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Artikel löschen' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archivieren' }).click();
  await expect(page.getByText('Archiviert').first()).toBeVisible();

  await page.goto(draftUrl);
  await page.getByTestId('add-line').click();
  await page.locator('#line-2-name').focus();
  await page.keyboard.type('work');
  await expect(page.getByRole('listbox')).toHaveCount(0);

  await page.goto('/items');
  await page.getByRole('radio', { name: 'Archivierte' }).check();
  await page.getByRole('button', { name: 'Workshop Projektstart wiederherstellen' }).click();
  await expect(page.getByText('Keine archivierten Artikel')).toBeVisible();

  await page.goto(draftUrl);
  await page.getByTestId('add-line').click();
  await page.locator('#line-2-name').focus();
  await page.keyboard.type('work');
  await expect(page.getByRole('option', { name: /Workshop Projektstart/u })).toBeVisible();
});

test('an unused item can be deleted after a confirmation', async () => {
  await owner.command('item.create', { name: 'Altlast', unitPriceNet: 1000 });
  await page.goto('/items');
  await page.getByRole('link', { name: 'Altlast' }).click();
  await page.getByRole('button', { name: 'Artikel löschen' }).click();
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(page).toHaveURL(/\/items$/u);
  await expect(page.getByRole('link', { name: 'Altlast' })).toHaveCount(0);
});
