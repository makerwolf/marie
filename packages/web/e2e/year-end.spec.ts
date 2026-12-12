/**
 * The annual report E 1a in a real browser (ADR-0051, slice 1): bookings of 2025 and 2026 made through commands (a paid income, receipts,
 * a hospitality receipt, an own account), the page with its lines and the previous year, the way down to a booking and its receipt, the
 * block "In keiner Kennzahl" with an assignment by keyboard only, the CSV and PDF files, the accessibility check and a phone. Its own
 * server and database.
 */
import { readFile } from 'node:fs/promises';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

// The server's clock: mid-December 2026, whatever the day of the run.
const SERVER_START = '2026-12-15T10:00:00Z';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let counter = 0;
const ids: Record<string, string> = {};

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 150): Promise<void> => {
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      const labelled = element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '';
      return labelled.replace(/\s+/gu, ' ').trim();
    });
    if (matches(name)) return;
  }
  throw new Error('The keyboard never reached the element.');
};

const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** A receipt that goes through the real commands: captured, filled in, ready, booked and posted. */
async function bookReceipt(name: string, options: { accountId: string; net: number; tax: number; taxCodeKey: string; paymentDate: string }): Promise<string> {
  counter += 1;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${name}.pdf`, contentBase64: makePdf([name, `Rechnung ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: name, documentNumber: String(counter), issueDate: options.paymentDate, currency: 'EUR',
    netTotal: options.net, taxTotal: options.tax, grossTotal: options.net + options.tax,
    lines: [{ description: name, accountId: options.accountId, taxCodeKey: options.taxCodeKey, net: options.net, tax: options.tax }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate: options.paymentDate, paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
  return id;
}

async function bookIncome(accountId: string, paymentDate: string, net: number): Promise<void> {
  const booked = await owner.command<{ entry: { id: string } }>('booking.record_income', {
    paymentDate, paymentAccount: 'bank', description: 'Honorar', lines: [{ accountId, taxCodeKey: 'AT:vat.standard', net, tax: net / 5 }],
  });
  await owner.command('journal.post', { id: booked.entry.id });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);

  const list = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const byTemplate = (key: string): string => (list.accounts.find((account) => account.templateKey === `AT:ea.${key}`) as { id: string }).id;
  const revenue = byTemplate('revenue_services');
  // 2025: income 600, expense 30. 2026: income 1 000, office supplies 100, hospitality 40 (9200, half of it back in 9280).
  await bookIncome(revenue, '2025-05-10', 600_00);
  ids['office'] = byTemplate('office_supplies');
  await bookReceipt('Papier 2025', { accountId: ids['office'] as string, net: 30_00, tax: 6_00, taxCodeKey: 'AT:vat.standard', paymentDate: '2025-06-02' });
  await bookIncome(revenue, '2026-03-10', 1000_00);
  ids['officeReceipt'] = await bookReceipt('Bürobedarf Hofer', { accountId: ids['office'] as string, net: 100_00, tax: 20_00, taxCodeKey: 'AT:vat.standard', paymentDate: '2026-04-08' });
  await bookReceipt('Gasthaus Wolf', { accountId: byTemplate('hospitality'), net: 40_00, tax: 0, taxCodeKey: 'AT:vat.input.none', paymentDate: '2026-05-20' });
  // An own account: no template key, so no line of the form.
  const own = await owner.command<{ id: string }>('account.create', { key: '7999', name: 'Mein Sonderkonto', kind: 'expense' });
  const booked = await owner.command<{ entry: { id: string } }>('booking.record_expense', {
    paymentDate: '2026-06-15', paymentAccount: 'bank', description: 'Sonderausgabe', lines: [{ accountId: own.id, taxCodeKey: 'AT:vat.input.none', net: 50_00, tax: 0 }],
  });
  await owner.command('journal.post', { id: booked.entry.id });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the navigation leads to the report; lines show the year, the previous year and the difference', async () => {
  await page.goto('/journal');
  await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Jahresabschluss' }).click();
  await expect(page).toHaveURL(/\/year-end$/u);
  await page.goto('/year-end?year=2026');
  await expect(page.getByRole('heading', { level: 1, name: 'Einnahmen-Ausgaben-Rechnung E 1a 2026' })).toBeVisible();
  await expect(page.getByTestId('year-end-notes')).toContainText('MARIE übermittelt nichts an das Finanzamt');

  const revenue = page.locator('[data-testid="report-line"][data-line="9040"]');
  await expect(revenue).toContainText(/1\.000,00\s€/u);
  await expect(revenue).toContainText(/600,00\s€/u);
  await expect(revenue).toContainText(/400,00\s€/u);
  // The mandatory line is there with nothing in it.
  await expect(page.locator('[data-testid="report-line"][data-line="9050"]')).toContainText('Pflichtfeld');
  // Hospitality: the whole in 9200 (as booked), half of it in the correction 9280.
  await expect(page.locator('[data-testid="report-line"][data-line="9200"]')).toContainText(/40,00\s€/u);
  await expect(page.locator('[data-testid="report-line"][data-line="9280"]')).toContainText(/20,00\s€/u);
  await expect(page.getByTestId('year-end-after-table')).toBeVisible();
  await expect(page.getByTestId('allowance')).toContainText('einmal pro Person und Jahr');
  await expect(page.getByTestId('not-kept')).toContainText('Nicht in MARIE geführt');
  await expect(page.getByTestId('unassigned')).toContainText('Mein Sonderkonto');
});

test('a line opens down to the booking and the link leads to the receipt', async () => {
  await page.goto('/year-end?year=2026');
  const toggle = page.getByRole('button', { name: /^Übrige Betriebsausgaben/u });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const account = page.getByRole('button', { name: /^Büromaterial/u });
  await account.focus();
  await page.keyboard.press('Enter');
  const row = page.getByTestId('ledger-line').filter({ hasText: 'Bürobedarf Hofer' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('08.04.2026');
  await expect(row).toContainText(/100,00\s€/u);
  await row.getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`/receipts/${ids['officeReceipt']}$`, 'u'));
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Bürobedarf Hofer');
});

test('the page is accessible in both languages and themes and fits a phone', async () => {
  await page.goto('/year-end?year=2026');
  await page.getByRole('button', { name: /^Übrige Betriebsausgaben/u }).click();
  await page.getByRole('button', { name: /^Mein Sonderkonto/u }).click();
  await expect(page.getByTestId('ledger-line')).toHaveCount(1);
  await captureScreen(page, '90-year-end');

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/year-end?year=2026');
  await expect(page.getByTestId('year-end-report')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.getByRole('button', { name: /^Übrige Betriebsausgaben/u }).click();
  await expect(page.getByTestId('report-accounts')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '91-year-end-phone', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('an own account is assigned with the keyboard only and then counts in its line', async () => {
  await page.goto('/year-end?year=2026');
  const block = page.getByTestId('unassigned');
  await expect(block).toContainText('Mein Sonderkonto');
  await tabsTo(page, (name) => name === 'Zählt als');
  await expect(page.getByLabel('Zählt als')).toBeFocused();
  await page.keyboard.type('Sonstige');
  await expect(page.getByLabel('Zählt als')).toHaveValue('AT:ea.other_expenses');
  await tabsTo(page, (name) => name === 'Zuordnen: Mein Sonderkonto');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('unassigned')).toHaveCount(0);
  // 100 (office supplies) and 50 (the own account) now stand in line 9230.
  await expect(page.locator('[data-testid="report-line"][data-line="9230"]')).toContainText(/150,00\s€/u);

  await page.getByRole('button', { name: /^Übrige Betriebsausgaben/u }).click();
  const own = page.getByTestId('report-account').filter({ hasText: 'Mein Sonderkonto' });
  await expect(own.getByTestId('counts-as')).toContainText('Zählt als Sonstige Betriebsausgaben');
  // Taking it back puts the account into the block again.
  await own.getByRole('button', { name: 'Zuordnung zurücknehmen: Mein Sonderkonto' }).click();
  await expect(page.getByTestId('unassigned')).toContainText('Mein Sonderkonto');
});

test('the report downloads as CSV and PDF', async () => {
  await page.goto('/year-end?year=2026');
  const group = page.getByRole('group', { name: 'Bericht 2026 herunterladen' });
  const csvDownload = page.waitForEvent('download');
  await group.getByRole('button', { name: 'CSV' }).click();
  const csv = await csvDownload;
  expect(csv.suggestedFilename()).toMatch(/\.csv$/u);
  const text = (await readFile((await csv.path()) as string)).toString('utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  expect(text).toContain('9040');
  expect(text).toContain('9280');

  const pdfDownload = page.waitForEvent('download');
  await group.getByRole('button', { name: 'PDF' }).click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/u);
  const bytes = await readFile((await pdf.path()) as string);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
});

test('the overview links to the report of the year', async () => {
  await page.goto('/');
  await page.getByRole('link', { name: /^E 1a-Bericht \d{4}$/u }).click();
  await expect(page).toHaveURL(/\/year-end\?year=\d{4}$/u);
  await expect(page.getByRole('heading', { level: 1, name: /^Einnahmen-Ausgaben-Rechnung E 1a \d{4}$/u })).toBeVisible();
});
