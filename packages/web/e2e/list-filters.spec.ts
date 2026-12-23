/**
 * The period and amount filters of the lists (ADR-0053) in a real browser: receipts narrowed by "Dieser Monat" and by an
 * amount, the chips taken away again, invoices found by an amount in the search. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openFilterPanel, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseId = '';
let counter = 0;

const iso = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const TODAY = iso(new Date());
// A date outside this month that the Austrian module knows (its rules start on 2026-01-01): 5 January of this year, or of the year before in January.
const LONG_AGO = `${new Date().getMonth() === 0 ? new Date().getFullYear() - 1 : new Date().getFullYear()}-01-05`;

/** A booked receipt through the real commands. */
async function bookReceipt(name: string, issueDate: string, net: number): Promise<void> {
  counter += 1;
  const tax = Math.round(net / 5);
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${name}.pdf`, contentBase64: makePdf([name, `Rechnung ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: name, documentNumber: `F-${counter}`, issueDate, currency: 'EUR', netTotal: net, taxTotal: tax, grossTotal: net + tax,
    lines: [{ description: name, accountId: expenseId, taxCodeKey: 'AT:vat.standard', net, tax }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate: issueDate, paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  await bookReceipt('Papier Huber', TODAY, 10_000);
  await bookReceipt('Toner Berger', TODAY, 50_000);
  await bookReceipt('Altlast Moser', LONG_AGO, 20_000);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('receipts: "Dieser Monat" and an amount narrow the list, the chips take them back', async () => {
  await page.goto('/receipts?status=booked');
  await expect(page.locator('[data-receipt-row]')).toHaveCount(3);
  // Newest first by document date: the old one is last.
  await expect(page.locator('[data-receipt-row]').last()).toContainText('Altlast Moser');

  await page.getByLabel('Zeitraum', { exact: true }).selectOption('thisMonth');
  await expect(page).toHaveURL(/period=this-month/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(2);
  await expect(page.getByTestId('list-filter-chips')).toContainText('Dieser Monat');
  await expectAccessible(page, 'receipts with a period');

  await openFilterPanel(page);
  await page.getByLabel('Betrag von').fill('500,00');
  await page.getByLabel('Betrag von').press('Enter');
  await expect(page).toHaveURL(/min=50000/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(1);
  await expect(page.locator('[data-receipt-row]')).toContainText('Toner Berger');
  await expectAccessible(page, 'receipts with a period and an amount');
  await captureScreen(page, '139-receipts-filter-panel');

  // The tab link keeps the filters.
  await expect(page.getByRole('tab', { name: 'Bereit' })).toHaveAttribute('href', /period=this-month.*min=50000|min=50000.*period=this-month/u);

  // Taking back the amount chip shows the second receipt of the month again; the period stays.
  await page.getByRole('button', { name: /Betrag|ab 500,00|500,00/u }).first().click();
  await expect(page).not.toHaveURL(/min=/u);
  await expect(page).toHaveURL(/period=this-month/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(2);
  await page.getByRole('button', { name: /Dieser Monat/u }).first().click();
  await expect(page).not.toHaveURL(/period=/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(3);
});

test('receipts: a period of one\'s own stands in one row and has a calendar', async () => {
  const desktop = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.goto('/receipts?status=booked');
  const select = page.getByLabel('Zeitraum', { exact: true });
  await select.selectOption('custom');
  const from = page.getByLabel('Zeitraum von');
  const boxes = await Promise.all([page.locator('#receipt-search'), select, from, page.getByLabel('Zeitraum bis'), page.getByTestId('filter-button')].map((control) => control.boundingBox()));
  expect(new Set(boxes.map((box) => Math.round(box?.y ?? -1))).size, JSON.stringify(boxes)).toBe(1);
  expect(new Set(boxes.map((box) => Math.round(box?.height ?? -1))).size, JSON.stringify(boxes)).toBe(1);

  await captureScreen(page, '139a-receipts-period-custom');

  await from.fill('15.01.2026');
  await page.getByRole('button', { name: 'Kalender öffnen: Zeitraum von' }).click();
  const calendar = page.getByRole('dialog', { name: 'Kalender' });
  await expect(calendar.getByRole('grid', { name: 'Jänner 2026' })).toBeVisible();
  await expectAccessible(page, 'receipts with the calendar of the period');
  await captureScreen(page, '139b-receipts-period-calendar', { fullPage: false });
  // On a phone the calendar stays inside the window.
  await page.setViewportSize({ width: 360, height: 740 });
  await expect
    .poll(async () => {
      const box = await calendar.boundingBox();
      return box !== null && box.x >= 0 && box.x + box.width <= 360 && box.y >= 0 && box.y + box.height <= 740;
    })
    .toBe(true);
  await captureScreen(page, '139c-receipts-period-calendar-phone', { fullPage: false, locales: ['de-AT'] });
  await page.setViewportSize(desktop);
  // Safari gives the focus to the page, not to the button that is pressed (this is Chromium made to do the same): the calendar stays open.
  await page.evaluate(() => {
    window.addEventListener('mousedown', (event) => {
      if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest('button') === null) return;
      event.preventDefault();
      event.target.closest<HTMLElement>('[tabindex]:not(button)')?.focus();
    });
  });
  for (const [name, month] of [['Nächster Monat', 'Februar 2026'], ['Nächstes Jahr', 'Februar 2027'], ['Voriges Jahr', 'Februar 2026'], ['Voriger Monat', 'Jänner 2026']] as const) {
    await calendar.getByRole('button', { name }).click();
    await expect(calendar.getByRole('grid', { name: month })).toBeVisible();
  }
  await calendar.getByRole('button', { name: /^Dienstag, 20\. Jänner 2026/u }).click();
  await expect(calendar).toBeHidden();
  await expect(from).toHaveValue('20.01.2026');
  await expect(page).toHaveURL(/2026-01-20/u);
});

test('receipts: the direction choice sits in the bar and stays in the address', async () => {
  await page.goto('/receipts?status=booked');
  await openFilterPanel(page);
  await page.getByLabel('Anzeigen', { exact: true }).selectOption('income');
  await expect(page).toHaveURL(/dir=income/u);
  await expect(page.getByTestId('filtered-empty')).toBeVisible();
  await page.getByLabel('Anzeigen', { exact: true }).selectOption('');
  await expect(page).not.toHaveURL(/dir=/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(3);
});

test('invoices: an amount in the search finds the invoice; a period narrows it', async () => {
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Beispiel Kunde GmbH', addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  for (const [price, issueDate] of [[10_000, TODAY], [25_000, LONG_AGO]] as const) {
    const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, issueDate, serviceFrom: issueDate, dueDate: issueDate, lines: [{ name: 'Beratung', unitPrice: price }] });
    const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
    await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((entry) => entry.severity === 'warning').map((entry) => entry.id) });
  }
  const listed = await owner.command<{ documents: { number: string; issueDate: string; totals: { gross: number } }[] }>('invoice.list', { status: 'issued', type: 'invoice' });
  const target = listed.documents.find((document) => document.issueDate === LONG_AGO) as { number: string; totals: { gross: number } };
  const amountText = (target.totals.gross / 100).toFixed(2).replace('.', ',');

  await page.goto('/invoices');
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill(amountText);
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByTestId('invoice-table')).toContainText(target.number);

  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');
  await page.getByLabel('Zeitraum', { exact: true }).selectOption('thisMonth');
  await expect(page).toHaveURL(/period=this-month/u);
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByTestId('invoice-table')).not.toContainText(target.number);
  await expectAccessible(page, 'invoices with a period');
  await page.getByRole('button', { name: /Dieser Monat/u }).first().click();
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(2);
});
