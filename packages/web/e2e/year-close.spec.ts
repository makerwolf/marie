/**
 * Closing a year in a real browser (ADR-0051, slice 2): the clock stands in January 2027; 2026 has an asset whose depreciation is not
 * posted, a receipt in review and open VAT periods. The checklist shows the blocker and the points that "should" be done, the depreciation
 * is posted through a command, the year is closed by keyboard only (points accepted, the year typed), afterwards the page says closed and a
 * booking into the year is refused. Its own server and database (a second spec file because of the clock).
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const SERVER_START = '2027-01-15T10:00:00Z';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let counter = 0;
let officeAccount = '';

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

async function capture(name: string, line: Record<string, unknown>, issueDate: string, net: number): Promise<string> {
  counter += 1;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${name}.pdf`, contentBase64: makePdf([name, `Rechnung ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: name, documentNumber: String(counter), issueDate, currency: 'EUR', netTotal: net, taxTotal: 0, grossTotal: net, lines: [{ description: name, taxCodeKey: 'AT:vat.input.none', net, tax: 0, ...line }],
  });
  return id;
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);

  const list = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const byTemplate = (key: string): string => (list.accounts.find((account) => account.templateKey === `AT:ea.${key}`) as { id: string }).id;
  officeAccount = byTemplate('office_supplies');
  const income = await owner.command<{ entry: { id: string } }>('booking.record_income', {
    paymentDate: '2026-03-10', paymentAccount: 'bank', description: 'Honorar', lines: [{ accountId: byTemplate('revenue_services'), taxCodeKey: 'AT:vat.standard', net: 1000_00, tax: 200_00 }],
  });
  await owner.command('journal.post', { id: income.entry.id });
  // An asset: booked and posted, its depreciation of 2026 is not.
  const asset = await capture('Kamera Foto Handel', { accountId: null, asset: { designation: 'Kamera Z8', assetClass: 'AT:asset.camera', inServiceDate: '2026-03-01', usefulLifeYears: 5, supplierAddress: 'Hauptstraße 1, 1010 Wien' } }, '2026-03-01', 3000_00);
  await owner.command('receipt.mark_ready', { id: asset });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id: asset, paymentDate: '2026-03-02', paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
  // A receipt that stays in review.
  await capture('Papier Hofer', { accountId: officeAccount }, '2026-11-02', 40_00);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the overview and the report lead to the page; the checklist shows the blocker, the points that should be done and why the button waits', async () => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Jahr 2026 abschließen' }).click();
  await expect(page).toHaveURL(/\/year-end\/close\?year=2026$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Jahr 2026 abschließen' })).toBeVisible();

  const item = (key: string) => page.locator(`[data-testid="close-item"][data-key="${key}"]`);
  await expect(item('year_not_over')).toContainText('erledigt');
  await expect(item('depreciation_missing')).toContainText('offen');
  await expect(item('depreciation_missing')).toContainText('für 1 Anlage noch nicht gebucht');
  await expect(item('depreciation_missing').getByRole('link', { name: 'Anlagenverzeichnis 2026 öffnen' })).toHaveAttribute('href', '/assets?year=2026');
  await expect(item('receipts_unbooked')).toContainText('1 Beleg mit Belegdatum in 2026 ist noch nicht gebucht');
  await expect(page.getByTestId('close-locks')).toContainText('niemand mehr etwas mit einem Datum in 2026 buchen');
  await expect(page.getByRole('heading', { level: 2, name: 'Es gibt kein Zurück' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Jahr 2026 endgültig abschließen' })).toBeDisabled();
  await expect(page.getByTestId('close-year-reason')).toContainText('Erst wenn alles unter „Was vorher erledigt sein muss“ erledigt ist.');
  await captureScreen(page, '92-year-close-checklist');

  // The link row keeps the year when a person switches to the report and back.
  await page.getByRole('navigation', { name: 'Bereiche des Jahresabschlusses' }).getByRole('link', { name: 'Bericht E 1a' }).click();
  await expect(page).toHaveURL(/\/year-end\?year=2026$/u);
  await expect(page.getByTestId('year-closed-mark')).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Bereiche des Jahresabschlusses' }).getByRole('link', { name: 'Jahr abschließen' }).click();
  await expect(page).toHaveURL(/\/year-end\/close\?year=2026$/u);
});

test('the checklist fits a phone', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/year-end/close?year=2026');
  await expect(page.getByTestId('year-close')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '93-year-close-phone', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('after the depreciation is posted the blocker is gone and the open points have to be accepted', async () => {
  await owner.command('asset.post_depreciation', { year: 2026 });
  await page.goto('/year-end/close?year=2026');
  await expect(page.locator('[data-testid="close-item"][data-key="depreciation_missing"]')).toContainText('erledigt');
  const button = page.getByRole('button', { name: 'Jahr 2026 endgültig abschließen' });
  await expect(button).toBeDisabled();
  await expect(page.getByTestId('close-year-reason')).toContainText('„Trotzdem abschließen“');
  await expect(page.getByRole('checkbox', { name: 'Trotzdem abschließen: Belege sind noch nicht gebucht' })).toBeVisible();
});

test('the year is closed with the keyboard only: points accepted, the year typed, Escape and Enter', async () => {
  await page.goto('/year-end/close?year=2026');
  const boxes = page.getByRole('checkbox');
  await expect(boxes.first()).toBeVisible();
  const count = await boxes.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    await tabsTo(page, (name) => name.startsWith('Trotzdem abschließen'));
    await page.keyboard.press('Space');
  }
  await expect(boxes.first()).toBeChecked();
  const button = page.getByRole('button', { name: 'Jahr 2026 endgültig abschließen' });
  await expect(button).toBeEnabled();
  await tabsTo(page, (name) => name === 'Jahr 2026 endgültig abschließen');
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog');
  const field = dialog.getByLabel('Tippen Sie zur Bestätigung das Jahr ein: 2026');
  await expect(field).toBeFocused();
  await expect(dialog.getByTestId('close-dialog-accepted')).toContainText('Sie schließen ab, obwohl noch offen ist');
  await expect(dialog.getByTestId('close-dialog-accepted')).toContainText('1 Beleg');
  await page.keyboard.type('2025');
  await expect(dialog.getByRole('button', { name: 'Jahr 2026 abschließen' })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await captureScreen(page, '94-year-close-dialog', { fullPage: false });

  // Escape closes; the dialog may be opened again only after its content has left the document.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('close-year-field')).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await page.keyboard.type('2026');
  await expect(dialog.getByRole('button', { name: 'Jahr 2026 abschließen' })).toBeEnabled();
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('year-closed')).toContainText('Das Jahr 2026 wurde abgeschlossen.');
  await expect(page.getByRole('heading', { level: 1, name: 'Das Jahr 2026 ist abgeschlossen' })).toBeVisible();
  await expect(page.getByTestId('year-closed')).toContainText(/Abgeschlossen am \d{1,2}\. \p{L}+ 20\d\d\./u);
  await expect(page.getByTestId('close-item')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /endgültig abschließen/u })).toHaveCount(0);
});

test('the closed year is shown on the page and the report, in all languages and on a phone; nothing can be booked into it', async () => {
  await page.goto('/year-end/close?year=2026');
  await expect(page.getByTestId('year-closed')).toBeVisible();
  await captureScreen(page, '95-year-closed');

  await page.getByRole('link', { name: 'Den Bericht E 1a 2026 ansehen' }).click();
  await expect(page).toHaveURL(/\/year-end\?year=2026$/u);
  await expect(page.getByTestId('year-closed-mark')).toContainText('abgeschlossen');

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/year-end/close?year=2026');
  await expect(page.getByTestId('year-closed')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '96-year-closed-phone', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });

  // A draft can still be written; posting it into the closed year is refused.
  const draft = await owner.command<{ entry: { id: string } }>('booking.record_expense', {
    paymentDate: '2026-12-20', paymentAccount: 'bank', description: 'Zu spät', lines: [{ accountId: officeAccount, taxCodeKey: 'AT:vat.input.none', net: 10_00, tax: 0 }],
  });
  const refused = await owner.attempt('journal.post', { id: draft.entry.id });
  expect(refused.status).toBe(422);
  expect(refused.body.error.code).toBe('period_closed');

  // The overview no longer asks for it.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: 'Was auf Sie wartet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Jahr 2026 abschließen' })).toHaveCount(0);
});
