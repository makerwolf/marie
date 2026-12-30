/**
 * Meine Firma and the contacts in a real browser against the real server: the navigation, the data printed on invoices with
 * its format hints, the number series with the server's warning, a company without an address, a sole proprietor (a person
 * who is a business), search, filters and archive. Its own server and database. (Part of invoices.spec.ts until 2026-12-04.)
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};

const YEAR = new Date().getFullYear();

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

test('navigation: seventeen areas in three groups, and "Meine Firma" under Einstellungen', async () => {
  await page.goto('/journal');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(nav.getByRole('link')).toHaveCount(17);
  const names = await nav.getByRole('link').allTextContents();
  expect(names.map((name) => name.trim())).toEqual(['Übersicht', 'Angebote', 'Kalkulator', 'Rechnungen', 'Belege', 'Bank', 'Freigaben', 'Rückfragen', 'Journal', 'Anlagen', 'Jahresabschluss', 'Privat', 'Umsatzsteuer', 'Kontakte', 'Artikel', 'Agenten', 'Einstellungen']);
  await nav.getByRole('link', { name: 'Einstellungen' }).click();
  await page.getByTestId('company-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Meine Firma' })).toBeVisible();
});

test('Meine Firma: the data printed on invoices, format hints that never say "valid", and the number series with the server warning', async () => {
  await page.goto('/settings/company');
  const form = page.getByTestId('company-form');
  await expect(form.getByText('Diese Daten stehen auf Ihren Rechnungen')).toBeVisible();
  await expect(form).toContainText('eingefroren');
  await expect(form).toContainText('Es sind noch keine Firmendaten erfasst');
  await form.getByLabel('Name laut Firmenbuch oder Gewerbe').fill('Muster Beratung GmbH');
  await form.getByLabel('Straße und Hausnummer').fill('Hauptstraße 12');
  await form.getByLabel('Postleitzahl').fill('1010');
  await form.getByLabel('Ort', { exact: true }).fill('Wien');
  await form.getByLabel('UID-Nummer').fill('ATU1234');
  await expect(form.getByTestId('identifier-hint').first()).toContainText('Format nicht erkannt');
  await form.getByLabel('UID-Nummer').fill('ATU12345678');
  await expect(form.getByTestId('identifier-hint').first()).toContainText('Format geprüft.');
  await expect(form).not.toContainText(/\bgültig\b/u);
  await form.getByLabel('Steuernummer').fill('12 345/6789');
  await form.getByLabel('Kontoinhaber').fill('Muster Beratung GmbH');
  await form.getByLabel('IBAN').fill('AT611904300234573201');
  await form.getByLabel('BIC').fill('BKAUATWW');
  await form.getByLabel('E-Mail-Adresse').fill('office@muster.example');
  await form.getByLabel('Firmenbuchnummer').fill('FN 123456 a');
  await form.getByLabel('Zahlungsziel in Tagen').fill('14');
  await form.getByLabel('Fußzeile der Rechnung').fill('Vielen Dank für Ihren Auftrag.');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByText('Gespeichert.')).toBeVisible();

  const sequences = page.getByTestId('sequences');
  await expect(sequences.locator('[data-scope="invoice"]')).toContainText('{YYYY}-{seq:4}');
  await expect(sequences.locator('[data-scope="cancellation"]')).toContainText('ST-{YYYY}-{seq:4}');
  await captureScreen(page, '70-company');

  await sequences.locator('[data-scope="invoice"]').getByRole('button', { name: 'Ändern' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('sequence-warning')).toContainText('lückenlos');
  await dialog.getByLabel('Muster').fill('RE-{YYYY}-{seq:5}');
  await expect(dialog.getByTestId('sequence-example')).toContainText(`RE-${YEAR}-00001`);
  await dialog.getByLabel('Muster').fill('{seq:4}');
  await expect(dialog.getByTestId('sequence-example')).toContainText('jährlichem Neubeginn');
  await dialog.getByLabel('Muster').fill('{YYYY}-{seq:4}');
  await expect(dialog.getByTestId('sequence-example')).toContainText(`${YEAR}-0001`);
  await captureScreen(page, '71-sequence-dialog', { fullPage: false });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
});

test('contacts: a company without an address, a sole proprietor (a person who is a business), search and filters, archive', async () => {
  await page.goto('/contacts');
  await expect(page.getByText('Keine Kontakte gefunden')).toBeVisible();
  await page.getByRole('link', { name: 'Neuer Kontakt' }).first().click();
  const form = page.getByTestId('contact-form');
  await form.getByLabel('Name', { exact: true }).fill('Kundin Moser GmbH');
  await form.getByLabel('UID-Nummer').fill('ATU99999999');
  await expect(form.getByTestId('identifier-hint')).toContainText('Format geprüft.');
  await captureScreen(page, '72-contact-form');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kundin Moser GmbH' })).toBeVisible();
  ids['moser'] = page.url().split('/').pop() as string;

  // A sole proprietor: a person, and a business.
  await page.goto('/contacts/new');
  const person = page.getByTestId('contact-form');
  await person.getByRole('radio', { name: 'Person' }).check();
  await expect(person.getByRole('checkbox', { name: /Handelt als Unternehmer/u })).not.toBeChecked();
  await person.getByRole('checkbox', { name: /Handelt als Unternehmer/u }).check();
  await person.getByLabel('Name', { exact: true }).fill('Huber Einzelunternehmen');
  await person.getByLabel('Straße und Hausnummer').fill('Dorfplatz 1');
  await person.getByLabel('Postleitzahl').fill('5020');
  await person.getByLabel('Ort', { exact: true }).fill('Salzburg');
  await person.getByRole('checkbox', { name: /Einverständnis zu elektronischen Rechnungen/u }).check();
  await person.getByLabel('Einverständnis seit').fill('1.11.2026');
  await person.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Huber Einzelunternehmen' })).toBeVisible();
  await page.reload();
  const reloaded = page.getByTestId('contact-form');
  await expect(reloaded.getByRole('radio', { name: 'Person' })).toBeChecked();
  await expect(reloaded.getByRole('checkbox', { name: /Handelt als Unternehmer/u })).toBeChecked();
  await expect(reloaded.getByLabel('Einverständnis seit')).toHaveValue('01.11.2026');
  ids['huber'] = page.url().split('/').pop() as string;
  const stored = await owner.command<{ contact: { isBusiness: boolean; kind: string } }>('contact.get', { id: ids['huber'] });
  expect(stored.contact).toMatchObject({ kind: 'person', isBusiness: true });

  // Customers in other countries, through the API (the form is covered above).
  const berlin = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Berliner Beratung GmbH', addressLine1: 'Unter den Linden 1', postalCode: '10117', city: 'Berlin', country: 'DE', vatId: 'DE123456789', isCustomer: true, defaultLanguage: 'en' });
  const zurich = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Zürcher AG', addressLine1: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH', isCustomer: true });
  await owner.command('contact.create', { kind: 'company', name: 'Lieferant Wolf OG', city: 'Graz', country: 'AT', isCustomer: false, isSupplier: true });
  ids['berlin'] = berlin.contact.id;
  ids['zurich'] = zurich.contact.id;

  await page.goto('/contacts');
  const table = page.getByTestId('contact-table');
  await expect(table.getByRole('row')).toHaveCount(6);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('ATU9999');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText('Kundin Moser GmbH');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');
  await page.getByRole('radio', { name: 'Lieferanten' }).check();
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('radio', { name: 'Alle' }).check();
  await captureScreen(page, '73-contacts');

  // Sorted by the place, then back to the name.
  const place = table.getByRole('columnheader', { name: 'Ort' });
  await place.getByRole('button').click();
  await expect(place).toHaveAttribute('aria-sort', 'ascending');
  await expect(place.getByRole('button')).toBeFocused();
  await expect(table.getByRole('row')).toHaveCount(6);
  await captureScreen(page, '73b-contacts-sorted');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-73b-contacts-sorted');
  await page.setViewportSize({ width: 1280, height: 800 });
  await table.getByRole('columnheader', { name: 'Name' }).getByRole('button').click();
  await expect(page).not.toHaveURL(/sort=/u);
  await table.getByRole('button', { name: 'Lieferant Wolf OG archivieren' }).click();
  await expect(table.getByRole('row')).toHaveCount(5);
  await page.getByLabel('Archivierte anzeigen').check();
  await expect(table).toContainText('archiviert');
});

test('contact persons: a person and a shared inbox of a company, its address for e-invoices, and the search finds the company by the person (ADR-0071)', async () => {
  await page.goto(`/contacts/${ids['berlin']}`);
  const form = page.getByTestId('contact-form');
  await form.getByLabel('Adresse für E-Rechnungen').fill('invoices@berliner-beratung.example');
  await form.getByLabel('Referenz des Kunden').fill('04011000-12345-06');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect
    .poll(async () => (await owner.command<{ contact: { eInvoiceAddress: string | null } }>('contact.get', { id: ids['berlin'] })).contact.eInvoiceAddress)
    .toBe('invoices@berliner-beratung.example');
  const stored = await owner.command<{ contact: { eInvoiceAddressScheme: string; buyerReference: string } }>('contact.get', { id: ids['berlin'] });
  expect(stored.contact).toMatchObject({ eInvoiceAddressScheme: 'EM', buyerReference: '04011000-12345-06' });

  const section = page.getByRole('region', { name: 'Ansprechpersonen' });
  await expect(section).toContainText('Noch keine Ansprechperson.');
  await section.getByRole('button', { name: 'Neue Ansprechperson' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog).toContainText('Geben Sie einen Namen oder eine Abteilung an.');
  await dialog.getByLabel('Name', { exact: true }).fill('Anna Berger');
  await dialog.getByLabel('Funktion').fill('Einkauf');
  await dialog.getByLabel('E-Mail').fill('anna.berger@berliner-beratung.example');
  await dialog.getByLabel('Telefon').fill('+49 30 1234567');
  await dialog.getByRole('checkbox', { name: 'Angebote' }).check();
  await captureScreen(page, '74-contact-person-dialog', { fullPage: false });
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(section.getByTestId('contact-persons')).toContainText('Anna Berger');

  await section.getByRole('button', { name: 'Neue Ansprechperson' }).click();
  await dialog.getByLabel('Abteilung').fill('Buchhaltung');
  await dialog.getByLabel('E-Mail').fill('buchhaltung@berliner-beratung.example');
  await dialog.getByRole('checkbox', { name: 'Rechnungen' }).check();
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(section.getByTestId('contact-persons').getByRole('listitem')).toHaveCount(2);
  await expect(section).toContainText('Standard für: Rechnungen');
  await captureScreen(page, '75-contact-persons');
  await page.setViewportSize({ width: 390, height: 844 });
  await captureScreen(page, '75-contact-persons-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto('/contacts');
  const table = page.getByTestId('contact-table');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('anna berger');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText('Berliner Beratung GmbH');
});
