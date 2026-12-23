/**
 * Reversing a posted entry ("Stornieren") in a real browser: a booked receipt is reversed with the keyboard only (the original
 * links to the reversal and the reversal back, the receipt is "bereit" again), an entry in a submitted VAT period gets a dialog
 * that names the period, links to it and offers no confirm button, and the dialog on a phone. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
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
const keyboardCase: { receiptId: string; entryId: string; reversalId: string } = { receiptId: '', entryId: '', reversalId: '' };

/** A receipt that goes through the real commands: captured, filled in, ready, booked and posted. */
async function bookReceipt(name: string, options: { net: number; tax: number; paymentDate: string }): Promise<{ receiptId: string; entryId: string }> {
  counter += 1;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${name}.pdf`, contentBase64: makePdf([name, `Rechnung ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: name, documentNumber: String(counter), issueDate: options.paymentDate, currency: 'EUR',
    netTotal: options.net, taxTotal: options.tax, grossTotal: options.net + options.tax,
    lines: [{ description: name, accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: options.net, tax: options.tax }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate: options.paymentDate, paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
  return { receiptId: id, entryId: booked.entry.id };
}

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

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('a booked receipt is reversed with the keyboard only; original and reversal link to each other; the receipt is ready again', async () => {
  const booked = await bookReceipt('Bürobedarf Hofer', { net: 10_000, tax: 2000, paymentDate: '2026-05-10' });
  keyboardCase.receiptId = booked.receiptId;
  keyboardCase.entryId = booked.entryId;
  await page.goto(`/journal/${booked.entryId}`);
  await expect(page.getByRole('heading', { level: 1, name: /^Buchung \d+/u })).toBeVisible();

  // Tab to the action in the page header and open the dialog with Enter.
  await tabsTo(page, (name) => name === 'Stornieren');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Buchung stornieren?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('reverse-counter')).toContainText('Sie bekommt das Datum der Buchung: 10. Mai 2026');
  await expect(dialog.getByTestId('reverse-vat')).toContainText('Mai 2026');
  await expect(dialog.getByTestId('effect-receipt')).toContainText('wieder „bereit“');
  await expect(dialog.getByTestId('effect-receipt')).toContainText('Bürobedarf Hofer');
  await captureScreen(page, '60-reverse-dialog', { fullPage: false });

  // Focus is inside the dialog; the reason is typed, the confirm button is reached by Tab.
  await expect(dialog.getByLabel('Grund (freiwillig)')).toBeFocused();
  await page.keyboard.type('falsch gebucht');
  await tabsTo(page, (name) => name === 'Buchung stornieren', 10);
  await page.keyboard.press('Enter');
  const result = dialog.getByTestId('reverse-result');
  await expect(result).toContainText('Die Buchung ist storniert.');
  await expect(result.getByRole('link', { name: 'Beleg öffnen' })).toBeVisible();

  // Close with the keyboard: focus goes to the link to the reversal on the original.
  await tabsTo(page, (name) => name === 'Schließen', 10);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('reversed-by-link')).toBeFocused();
  await expect(page.getByText('Storniert durch')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stornieren' })).toHaveCount(0);
  await expect(page.locator('.status-reversed')).toContainText('Storniert');
  await captureScreen(page, '61-reversed-original');

  // The original links to the reversal and the reversal back; the reversal carries the description.
  await page.getByTestId('reversed-by-link').click();
  await expect(page.getByText('Storno: ')).toBeVisible();
  await expect(page.getByText('falsch gebucht').first()).toBeVisible();
  keyboardCase.reversalId = page.url().split('/').pop() as string;
  await expect(page.getByRole('button', { name: 'Stornieren' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Ursprüngliche Buchung ansehen' }).click();
  await expect(page).toHaveURL(new RegExp(`/journal/${booked.entryId}$`, 'u'));

  // The receipt is ready again and can be booked once more.
  const receipt = await owner.command<{ status: string }>('receipt.get', { id: booked.receiptId });
  expect(receipt.status).toBe('ready');
  await page.goto(`/receipts/${booked.receiptId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Hofer');
  await expect(page.getByTestId('receipt-entries')).toHaveCount(0);
});

test('an entry with VAT in a submitted period: the dialog names the period, links to it and offers no confirm button', async () => {
  const filed = await bookReceipt('Druckerei Wolf', { net: 5000, tax: 1000, paymentDate: '2026-07-15' });
  const filing = await owner.command<{ id: string }>('vat_return.prepare', { period: { kind: 'month', year: 2026, month: 7 } });
  await owner.command('vat_return.mark_submitted', { filingId: filing.id, submittedOn: '2026-08-20' });
  await page.goto(`/journal/${filed.entryId}`);
  await page.getByRole('button', { name: 'Stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buchung stornieren?' });
  const blocker = dialog.getByTestId('blocker-period_filed');
  await expect(blocker).toContainText('Juli 2026');
  await expect(blocker).toContainText('Starten Sie zuerst unter Umsatzsteuer die Korrektur');
  await expect(dialog.getByRole('button', { name: 'Buchung stornieren' })).toHaveCount(0);
  await captureScreen(page, '62-reverse-dialog-filed', { fullPage: false });
  await blocker.getByRole('link', { name: 'Zum Zeitraum Juli 2026' }).click();
  await expect(page.getByRole('heading', { name: 'Juli 2026', level: 1 })).toBeVisible();

  // The real command is refused with the same code.
  const refused = await owner.attempt('journal.reverse', { id: filed.entryId });
  expect(refused.status).toBe(422);
  expect(refused.body.error.code).toBe('period_filed');
});

test('phone: the dialog at 360 px is readable, reachable and gives focus back', async () => {
  const booked = await bookReceipt('Papierwaren Maier', { net: 2000, tax: 400, paymentDate: '2026-05-20' });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/journal/${booked.entryId}`);
  const open = page.getByRole('button', { name: 'Stornieren' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Buchung stornieren?' });
  await expect(dialog.getByTestId('reverse-effects')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Buchung stornieren' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-60-reverse-dialog', { fullPage: false });
  await expectAccessible(page, 'reverse dialog on a phone');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the journal sorted by a column; on a phone the sort buttons stand above the rows', async () => {
  await page.goto('/journal');
  const table = page.getByRole('table');
  const amount = table.getByRole('columnheader', { name: 'Betrag' });
  await expect(page.getByTestId('journal-sort')).toBeHidden();
  await amount.getByRole('button').click();
  await expect(amount).toHaveAttribute('aria-sort', 'descending');
  await expect(amount.getByRole('button')).toBeFocused();
  await expect(table.locator('tbody tr').first()).toContainText(/120,00\s€/u);
  await captureScreen(page, '63-journal-sorted');
  await page.setViewportSize({ width: 360, height: 740 });
  const bar = page.getByTestId('journal-sort');
  await expect(bar).toBeVisible();
  await expect(amount).toHaveCount(0);
  await bar.getByRole('button', { name: /Betrag\s*: absteigend/u }).click();
  await expect(bar.getByRole('button', { name: /Betrag\s*: aufsteigend/u })).toBeFocused();
  await expect(table.locator('tbody tr').first()).toContainText(/24,00\s€/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-63-journal-sorted');
  await page.setViewportSize({ width: 1280, height: 800 });
});
