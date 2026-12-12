/**
 * The recapitulative statement ("Zusammenfassende Meldung", ADR-0051 slice 5) in a real browser against the real server: an Austrian
 * standard organization, two EU business customers, two service invoices (EU B2B) and one invoice for an intra-Community supply of goods
 * issued through commands, then from the VAT page to the list, the period with its rows, a row opened by keyboard, the link to an
 * invoice, the CSV, the accessibility check and a phone. Its own server and database.
 */
import { readFile } from 'node:fs/promises';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

// The server's clock: mid-December 2026, so that February 2026 is a finished period.
const SERVER_START = '2026-12-15T10:00:00Z';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 150): Promise<void> => {
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      return (element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
    });
    if (matches(name)) return;
  }
  throw new Error('The keyboard never reached the element.');
};

const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function issue(contactId: string, date: string, line: Record<string, unknown>): Promise<string> {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId, issueDate: date, serviceFrom: date, dueDate: date, lines: [line] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((entry) => entry.severity === 'warning').map((entry) => entry.id) });
  return draft.id;
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789',
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', email: 'office@muster.example', defaultPaymentDays: 14,
  });
  const create = async (input: Record<string, unknown>): Promise<string> => (await owner.command<{ contact: { id: string } }>('contact.create', input)).contact.id;
  ids['berlin'] = await create({ kind: 'company', name: 'Berliner Beratung GmbH', addressLine1: 'Unter den Linden 1', postalCode: '10117', city: 'Berlin', country: 'DE', vatId: 'DE123456789', isCustomer: true });
  ids['paris'] = await create({ kind: 'company', name: 'Maison Dupont SARL', addressLine1: 'Rue de Rivoli 1', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR32123456789', isCustomer: true });
  // February 2026: two services to Berlin (1 234,56 and 100,00; the cents are cut off in the sum 1 334), goods to Paris (500,99).
  ids['service1'] = await issue(ids['berlin'] as string, '2026-02-10', { description: 'Beratung Februar', unitPrice: 1234_56, taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service' });
  ids['service2'] = await issue(ids['berlin'] as string, '2026-02-20', { description: 'Workshop', unitPrice: 100_00, taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service' });
  ids['goods'] = await issue(ids['paris'] as string, '2026-02-12', { description: 'Lieferung Geräte', unitPrice: 500_99, taxCodeKey: 'AT:vat.exempt.intra_community_supply' });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('from the VAT page to the list of periods: the empty ones say there is nothing to report', async () => {
  await page.goto('/vat?year=2026');
  await page.getByTestId('zm-link').click();
  await expect(page).toHaveURL(/\/vat\/zm\?year=2026$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Zusammenfassende Meldung 2026' })).toBeVisible();
  const table = page.getByTestId('zm-periods');
  await expect(table.getByTestId('zm-period')).toHaveCount(12);
  const february = table.getByTestId('zm-period').filter({ hasText: 'Februar 2026' });
  await expect(february).toContainText('2 Zeilen');
  await expect(february).toContainText('2026');
  await expect(table.getByTestId('zm-period').filter({ hasText: 'Jänner 2026' })).toContainText('Nichts zu melden');
  await captureScreen(page, '204-zm-periods');
});

test('the period: rows as they are typed, cents cut off, a total, and the notes', async () => {
  await page.getByTestId('zm-period').filter({ hasText: 'Februar 2026' }).getByRole('link', { name: /öffnen/u }).click();
  await expect(page).toHaveURL(/\/vat\/zm\/month\/2026\/2$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Zusammenfassende Meldung Februar 2026' })).toBeVisible();
  const rows = page.getByTestId('zm-row');
  await expect(rows).toHaveCount(2);
  const berlin = page.locator('[data-testid="zm-row"][data-vat-id="DE123456789"]');
  await expect(berlin).toContainText('Sonstige Leistung');
  await expect(berlin.getByTestId('zm-amount')).toHaveText('1334');
  await expect(berlin).toContainText('Berliner Beratung GmbH');
  const paris = page.locator('[data-testid="zm-row"][data-vat-id="FR32123456789"]');
  await expect(paris).toContainText('Lieferung von Waren');
  await expect(paris.getByTestId('zm-amount')).toHaveText('500');
  await expect(page.getByTestId('zm-total-amount')).toHaveText('1834');
  await expect(page.getByTestId('zm-note-figures_for_typing')).toContainText('MARIE übermittelt nichts');
  await expect(page.getByText('Cent werden abgeschnitten, nicht gerundet')).toBeVisible();
  await expect(page.getByTestId('zm-problems')).toHaveCount(0);
});

test('keyboard only: a row opens to its invoices, the link leads to the invoice', async () => {
  await page.goto('/vat/zm/month/2026/2');
  await expect(page.getByTestId('zm-row')).toHaveCount(2);
  await tabsTo(page, (name) => /Rechnungen zu DE123456789/u.test(name));
  const toggle = page.getByRole('button', { name: /Rechnungen zu DE123456789/u });
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const documents = page.getByTestId('zm-documents');
  await expect(documents.getByRole('listitem')).toHaveCount(3);
  await expect(documents).toContainText('Genaue Summe: 1.334,56');
  await expect(documents).toContainText('Eingetippt wird 1334');
  await captureScreen(page, '205-zm-period');
  await page.keyboard.press('Tab');
  await expect(documents.getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/invoices/${ids['service1']}$`, 'u'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('2026-0001');
  await expect(page.locator('main')).toContainText('Berliner Beratung GmbH');
});

test('the CSV: one line per row in whole euros, with the numbers of the invoices', async () => {
  await page.goto('/vat/zm/month/2026/2');
  const download = page.waitForEvent('download');
  await page.getByTestId('zm-csv').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^zm-2026-.*\.csv$/u);
  const text = (await readFile((await file.path()) as string)).toString('utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  expect(text).toContain('DE123456789;sonstige Leistung;1334;2026-0001 | 2026-0002');
  expect(text).toContain('FR32123456789;Lieferung;500;2026-0003');
});

test('the invoice for the goods carries the note of the intra-Community supply', async () => {
  await page.goto(`/invoices/${ids['goods']}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('2026-0003');
  await expect(page.locator('main')).toContainText('Maison Dupont SARL');
  await expect(page.locator('main')).toContainText('Steuerfreie innergemeinschaftliche Lieferung gemäß Art. 6 Abs. 1');
});

test('an empty period says nothing is to be reported and offers no file', async () => {
  await page.goto('/vat/zm/month/2026/1');
  await expect(page.getByTestId('zm-empty')).toContainText('Nichts zu melden');
  await expect(page.getByTestId('zm-csv')).toBeDisabled();
  await captureScreen(page, '206-zm-empty', { fullPage: false });
});

test('the list and the period fit a phone without sideways scrolling', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/vat/zm?year=2026');
  await expect(page.getByTestId('zm-period')).toHaveCount(12);
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '207-zm-periods-phone', { locales: ['de-AT'] });
  await page.goto('/vat/zm/month/2026/2');
  await expect(page.getByTestId('zm-row')).toHaveCount(2);
  await page.getByRole('button', { name: /Rechnungen zu DE123456789/u }).click();
  await expect(page.getByTestId('zm-documents')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '208-zm-period-phone', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});
