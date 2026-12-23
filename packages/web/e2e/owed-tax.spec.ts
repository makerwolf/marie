/**
 * A purchase whose VAT the recipient owes, in a real browser (ADR-0057, 2026-12-22): a line stored with tax says so and is not changed by itself,
 * the button sets the tax to 0, and the receipt then counts with its whole amount. The tax of an unpaid purchase stands above the figures of its VAT
 * period and one press books it (ADR-0070). Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let receiptId = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: '2026-12-15T10:00:00Z' });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const list = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const telecomId = (list.accounts.find((account) => account.templateKey === 'AT:ea.telecom') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'dienst.pdf', contentBase64: makePdf(['Example Services Ltd', 'Invoice X-1', 'Total 120.00 EUR, VAT 0 %']).toString('base64') });
  receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId, kind: 'invoice', supplierName: 'Example Services Ltd', documentNumber: 'X-1', issueDate: '2026-11-12', currency: 'EUR', grossTotal: 120_00,
    lines: [{ description: 'Dienst November', accountId: telecomId, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 100_00, tax: 20_00 }],
  });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('a line stored with tax asks for the invoice; one press sets the tax to 0 and the whole amount counts', async () => {
  await page.goto(`/receipts/${receiptId}`);
  const owed = page.getByTestId('owed-tax');
  await expect(owed).toContainText('In dieser Zeile steht noch Steuer');
  await expect(owed).not.toContainText('Die Rechnung enthält keine Umsatzsteuer');
  await expect(page.getByLabel('Steuersatz in %')).toHaveCount(0);
  const settle = async (): Promise<void> => owed.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await captureScreen(page, '01-owed-wrong', { settle });

  await owed.getByRole('button', { name: 'Steuer auf 0 setzen' }).click();
  await expect(owed).toContainText(/MARIE rechnet 20\s% \(24,00\s€\) für die UVA/u);
  await expect(page.getByTestId('total-net')).toContainText(/120,00\s€/u);
  await captureScreen(page, '02-owed-right', { settle });
  // As tall as the form: a field half under the sticky bar would fail the target-size check.
  await page.setViewportSize({ width: 360, height: 2600 });
  await captureScreen(page, '03-owed-phone', { settle });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.keyboard.press('Control+s');
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  const stored = await owner.command<{ lines: { net: number; tax: number }[] }>('receipt.get', { id: receiptId });
  expect(stored.lines).toMatchObject([{ net: 120_00, tax: 0 }]);
});

test('the VAT period names the unpaid purchase and one press books its tax', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'ware.pdf', contentBase64: makePdf(['Beispiel Handel GmbH', 'Rechnung W-1', 'Summe 8,98 EUR']).toString('base64') });
  const list = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  await owner.command('receipt.update', {
    id: captured.receipt.id, kind: 'invoice', supplierName: 'Beispiel Handel GmbH', documentNumber: 'W-1', issueDate: '2026-10-10', serviceDateFrom: '2026-10-09', serviceDateTo: '2026-10-09', currency: 'EUR', grossTotal: 8_98,
    lines: [{ description: 'Kabel', accountId: list.accounts.find((account) => account.templateKey === 'AT:ea.office_supplies')?.id, taxCodeKey: 'AT:vat.intra_community_acquisition', net: 8_98, tax: 0 }],
  });
  await owner.command('receipt.mark_ready', { id: captured.receipt.id });

  await page.goto('/vat/month/2026/10');
  const box = page.getByTestId('vat-owed-tax');
  await expect(box).toContainText('Beispiel Handel GmbH');
  await expect(box).toContainText(/Netto 8,98\s€, Steuer 1,80\s€/u);
  await captureScreen(page, '04-owed-unpaid');
  await page.setViewportSize({ width: 360, height: 2600 });
  await captureScreen(page, '05-owed-unpaid-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  await box.getByRole('button', { name: 'Steuer jetzt buchen' }).click();
  await expect(box).toHaveCount(0);
  for (const [line, amount] of [['070', /8,98\s€/u], ['072', /8,98\s€/u], ['065', /1,80\s€/u]] as const) await expect(page.locator(`tr[data-line="${line}"]`)).toContainText(amount);
  await captureScreen(page, '06-owed-booked');

  await page.goto(`/receipts/${captured.receipt.id}`);
  await expect(page.getByText('Die Steuer ist schon gebucht')).toBeVisible();
  await captureScreen(page, '07-owed-receipt');
});
