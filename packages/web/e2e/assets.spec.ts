/**
 * The asset register in a real browser (ADR-0028, slice 1): a receipt line above the low-value limit is capitalised in the
 * review (with the keyboard), the receipt is booked, and the asset is in the register with its planned depreciation, its
 * plan and a link back to the receipt. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

// The server's clock: mid-December 2026, whatever the day of the run (posting 2026 is allowed from 1 December 2026 on).
const SERVER_START = '2026-12-15T10:00:00Z';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let receiptId = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 120): Promise<void> => {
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

test('a line above the limit is capitalised in the review, with the hint, the proposed life and the minimum of a car', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'kamera.pdf',
    contentBase64: makePdf(['Foto Handel GmbH', 'Rechnung K-77 vom 15.03.2026', 'Kamera Z8', 'Summe 3.600,00 EUR inkl. 20 % USt']).toString('base64'),
  });
  receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId,
    kind: 'invoice',
    supplierName: 'Foto Handel GmbH',
    documentNumber: 'K-77',
    issueDate: '2026-03-15',
    currency: 'EUR',
    netTotal: 3000_00,
    taxTotal: 600_00,
    grossTotal: 3600_00,
    lines: [{ description: 'Kamera Z8', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 3000_00, tax: 600_00 }],
  });

  await page.goto(`/receipts/${receiptId}`);
  const line = page.getByTestId('amount-line').first();
  // Above the limit: said so, before anything is chosen.
  await expect(line.getByTestId('asset-limit')).toContainText(/Über 1\.000,00\s€: Einen Gegenstand, den Sie länger als ein Jahr nutzen, müssen Sie als Anlage aktivieren\./u);
  await expect(line.getByLabel('Anlagenklasse')).toHaveCount(0);

  // The keyboard reaches the switch and turns it on with Space.
  await line.getByLabel('Betrag laut Beleg').focus();
  await tabsTo(page, (name) => name === 'Als Anlage aktivieren');
  await page.keyboard.press('Space');
  await expect(line.getByLabel('Bezeichnung')).toHaveValue('Kamera Z8');
  await expect(line.getByLabel('In Betrieb genommen am')).toHaveValue('15.03.2026');

  // A class fills the proposed life; the car says why it may not be shorter and the form refuses a shorter one.
  await line.getByLabel('Anlagenklasse').selectOption({ label: 'Pkw und Kombi' });
  await expect(line.getByLabel('Nutzungsdauer in Jahren')).toHaveValue('8');
  await expect(line.getByText(/Mindestens 8 Jahre/u)).toBeVisible();
  await line.getByLabel('Nutzungsdauer in Jahren').fill('6');
  await page.keyboard.press('Control+s');
  await expect(line.getByText('Die Nutzungsdauer ist kürzer als das Minimum dieser Klasse.')).toBeVisible();

  await line.getByLabel('Anlagenklasse').selectOption({ label: 'Kamera und Objektive' });
  await expect(line.getByLabel('Nutzungsdauer in Jahren')).toHaveValue('5');
  await line.getByLabel('Anschrift des Lieferanten').fill('Hauptstraße 1, 1010 Wien');
  await captureScreen(page, '40-review-asset');

  await page.keyboard.press('Control+s');
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('amount-line').first().getByRole('checkbox', { name: 'Als Anlage aktivieren' })).toBeChecked();
  await expect(page.getByTestId('amount-line').first().getByLabel('Nutzungsdauer in Jahren')).toHaveValue('5');
  await expect(page.getByTestId('amount-line').first().getByLabel('Anschrift des Lieferanten')).toHaveValue('Hauptstraße 1, 1010 Wien');
});

test('the receipt is booked and the asset is in the register with its planned depreciation', async () => {
  await page.getByTestId('mark-ready').click();
  await expect(page.locator('.status-r-ready')).toBeVisible();
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Bezahlt am').fill('20.3.2026');
  await dialog.getByRole('radio', { name: /Bank/u }).check();
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByTestId('post-entry')).toBeVisible();
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();

  // The navigation leads to the register, next to the journal.
  await page.goto('/journal');
  await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Anlagen' }).click();
  await expect(page).toHaveURL(/\/assets$/u);
  await page.goto('/assets?year=2026');
  await expect(page.getByRole('heading', { level: 1, name: 'Anlageverzeichnis' })).toBeVisible();
  const row = page.getByTestId('asset-row').filter({ hasText: 'Kamera Z8' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Kamera und Objektive');
  await expect(row).toContainText('Foto Handel GmbH');
  await expect(row).toContainText('Hauptstraße 1, 1010 Wien');
  await expect(row).toContainText('15.03.2026');
  await expect(row).toContainText(/3\.000,00\s€/u);
  await expect(row).toContainText('5 Jahre');
  // 3 000 / 5 = 600 for the full first year (put into service before 30 June); 2 400 are left at the end of it.
  await expect(row).toContainText(/600,00\s€\s+geplant/u);
  await expect(row).toContainText(/2\.400,00\s€/u);
  const totals = page.getByTestId('asset-totals');
  await expect(totals).toContainText(/3\.000,00\s€/u);
  await expect(totals).toContainText(/600,00\s€/u);
  await expect(page.getByTestId('assets-planned-note')).toContainText('noch nicht gebucht');
  await captureScreen(page, '41-asset-register');

  // The receipt link leads back to the booked receipt.
  await row.getByRole('link', { name: /Beleg zu Kamera Z8/u }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Foto Handel GmbH');
  await expect(page.locator('.status-r-booked')).toBeVisible();
});

test('the register downloads as a PDF file that is not empty', async () => {
  await page.goto('/assets?year=2026');
  const group = page.getByRole('group', { name: 'Anlageverzeichnis 2026 herunterladen' });
  const download = page.waitForEvent('download');
  await group.getByRole('button', { name: 'PDF' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/u);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile((await file.path()) as string);
  expect(bytes.length).toBeGreaterThan(500);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
});

test('the detail shows the plan for every year, and the pages fit a phone', async () => {
  await page.goto('/assets?year=2026');
  await page.getByTestId('asset-row').getByRole('link', { name: 'Kamera Z8', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kamera Z8' })).toBeVisible();
  const plan = page.getByTestId('asset-plan');
  await expect(plan.getByRole('row')).toHaveCount(6);
  await expect(plan.getByRole('row').nth(1)).toContainText('2026');
  await expect(plan.getByRole('row').nth(1)).toContainText(/600,00\s€/u);
  await expect(plan.getByRole('row').nth(5)).toContainText('2030');
  await expect(plan.getByRole('row').nth(5)).toContainText(/0,00\s€/u);
  await captureScreen(page, '42-asset-detail');

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/assets?year=2026');
  await expect(page.getByTestId('asset-row')).toHaveCount(1);
  expect(await noOverflow(page)).toBe(true);
  await page.getByTestId('asset-row').getByRole('link', { name: 'Kamera Z8', exact: true }).click();
  await expect(page.getByTestId('asset-plan')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.goto(`/receipts/${receiptId}`);
  await expect(page.getByTestId('review-form')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
});

// Before the depreciation of 2026 is posted (an entry dated 31 December would stand after the disposal date): sell the camera
// on a fixed day, see the block and the marker in the register, take it back. Half-year rule: in service 20 March, sold 30 June:
// 3 000 / 5 / 2 = 300 depreciation, 2 700 book value.
test('the asset is sold from its detail, shows the disposal and the marker in the register, and the disposal is taken back', async () => {
  await page.goto('/assets?year=2026');
  await page.getByTestId('asset-row').getByRole('link', { name: 'Kamera Z8', exact: true }).click();
  const action = page.getByRole('button', { name: 'Ausscheiden', exact: true });
  await expect(action).toBeVisible();
  await tabsTo(page, (name) => name === 'Ausscheiden');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /Anlage ausscheiden: Kamera Z8/u });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Eine Entnahme ins Privatvermögen kann MARIE noch nicht buchen.');
  await expect(dialog).toContainText('Erlöse aus Anlagenverkauf');
  // a return to the supplier: nothing is depreciated, all that is left goes out against the refund
  await dialog.getByRole('radio', { name: /Zurückgegeben/u }).check();
  await expect(dialog.getByTestId('dispose-preview-depreciation')).toContainText(/0,00\s€/u);
  await expect(dialog.getByTestId('dispose-preview-book-value')).toContainText(/3\.000,00\s€/u);
  await expect(dialog).toContainText('Buchwert ausgeschiedener Anlagen');
  await captureScreen(page, '46-asset-return');
  await dialog.getByRole('radio', { name: /Verkauft/u }).check();
  await dialog.getByLabel('Datum des Ausscheidens').fill('30.6.2026');
  await dialog.getByLabel('Verkaufserlös, netto').fill('2.000,00');
  await expect(dialog.getByTestId('dispose-preview-depreciation')).toContainText(/300,00\s€/u);
  await expect(dialog.getByTestId('dispose-preview-book-value')).toContainText(/2\.700,00\s€/u);
  await expect(dialog.getByTestId('dispose-preview')).toContainText('Annahme');
  await captureScreen(page, '47-asset-dispose');

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });

  await dialog.getByTestId('confirm-dispose').click();
  const result = dialog.getByTestId('dispose-result');
  await expect(result).toContainText('Die Anlage ist ausgeschieden (Verkauft, 30.06.2026).');
  await expect(result).toContainText(/Abschreibung\s300,00\s€/u);
  await expect(result).toContainText(/Buchwert\s2\.700,00\s€/u);
  await expect(result.getByRole('link', { name: 'Buchung öffnen' })).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  // The detail: the block, the plan ends in 2026, the action is the undo.
  const block = page.getByTestId('asset-disposal');
  await expect(block).toContainText('30.06.2026');
  await expect(block).toContainText('Verkauft');
  await expect(block).toContainText(/2\.000,00\s€/u);
  await expect(block).toContainText(/2\.700,00\s€/u);
  await expect(page.getByTestId('asset-plan').getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Ausscheiden', exact: true })).toHaveCount(0);
  await captureScreen(page, '48-asset-disposed');

  // The register of 2026 marks it, and it is gone from 2027.
  await page.goto('/assets?year=2026');
  const row = page.getByTestId('asset-row').filter({ hasText: 'Kamera Z8' });
  await expect(row.getByTestId('asset-disposed')).toContainText('verkauft am 30.06.2026');
  await expect(row.getByTestId('asset-disposed')).toContainText(/Buchwert beim Ausscheiden:\s2\.700,00\s€/u);
  await captureScreen(page, '49-asset-register-disposed');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/assets?year=2027');
  await expect(page.getByTestId('asset-row')).toHaveCount(0);

  // Take it back, with a confirmation first.
  await page.goto('/assets?year=2026');
  await page.getByTestId('asset-row').getByRole('link', { name: 'Kamera Z8', exact: true }).click();
  await page.getByRole('button', { name: 'Ausscheiden rückgängig machen' }).click();
  const undo = page.getByRole('dialog', { name: 'Ausscheiden rückgängig machen?' });
  await expect(undo).toBeVisible();
  await undo.getByRole('button', { name: 'Rückgängig machen' }).click();
  await expect(page.getByTestId('asset-disposal')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ausscheiden', exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-plan').getByRole('row')).toHaveCount(6);
});

test('before December of a year the register says when posting becomes possible and offers no button', async () => {
  // The plan has an amount for 2027; the server's clock stands in December 2026.
  await page.goto('/assets?year=2027');
  await expect(page.getByTestId('asset-row')).toHaveCount(1);
  await expect(page.getByTestId('post-depreciation-later')).toContainText('Die AfA 2027 kann ab dem 1. Dezember 2027 gebucht werden.');
  await expect(page.getByRole('button', { name: 'AfA 2027 buchen' })).toHaveCount(0);
  await expect(page.getByTestId('asset-row')).toContainText(/geplant/u);
});

test('the overview shows the planned depreciation and a waiting item, the register posts it after a preview, and both change', async () => {
  await page.goto('/');
  const planned = page.getByTestId('overview-planned-depreciation');
  await expect(planned).toContainText('Geplante AfA (noch nicht gebucht)');
  await expect(planned).toContainText(/600,00\s€/u);
  await expect(page.getByTestId('overview-result-after-planned')).toBeVisible();
  await captureScreen(page, '43-overview-planned-depreciation');
  await page.getByRole('link', { name: 'AfA 2026 buchen' }).click();
  await expect(page).toHaveURL(/\/assets\?year=2026$/u);

  // The button, reached with the keyboard; the preview first, nothing is posted yet.
  const button = page.getByRole('button', { name: 'AfA 2026 buchen' });
  await expect(button).toBeVisible();
  await expect(page.getByTestId('asset-row')).toHaveCount(1);
  await tabsTo(page, (name) => name === 'AfA 2026 buchen');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'AfA 2026 buchen' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('post-depreciation-preview')).toContainText('Kamera Z8');
  await expect(dialog.getByTestId('post-depreciation-total')).toContainText(/600,00\s€/u);
  await expect(dialog).toContainText('31.12.2026');
  await captureScreen(page, '44-post-depreciation-preview');

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });

  await dialog.getByTestId('confirm-post-depreciation').click();
  const result = dialog.getByTestId('post-depreciation-result');
  await expect(result).toContainText('1 Abschreibung gebucht');
  await expect(result.getByRole('link', { name: 'Buchung öffnen' })).toBeVisible();
  await captureScreen(page, '45-post-depreciation-result');
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  // The register: posted, linked to the entry; the button is gone.
  const row = page.getByTestId('asset-row').filter({ hasText: 'Kamera Z8' });
  await expect(row.getByRole('link', { name: /Abschreibung von Kamera Z8 im Journal öffnen/u })).toHaveText('gebucht');
  await expect(row).not.toContainText('geplant');
  await expect(page.getByRole('button', { name: 'AfA 2026 buchen' })).toHaveCount(0);
  await expect(page.getByTestId('post-depreciation-done')).toBeVisible();
  await expect(page.getByTestId('asset-totals-posted')).toContainText(/600,00\s€/u);
  await captureScreen(page, '46-asset-register-posted');
  await row.getByRole('link', { name: /Abschreibung von Kamera Z8 im Journal öffnen/u }).click();
  await expect(page).toHaveURL(/\/journal\/[0-9a-f-]{36}$/u);
  await expect(page.getByText(/Depreciation 2026: Kamera Z8/u)).toBeVisible();

  // The detail: the posted year is linked, the later years are planned.
  await page.goto('/assets?year=2026');
  await page.getByTestId('asset-row').getByRole('link', { name: 'Kamera Z8', exact: true }).click();
  const plan = page.getByTestId('asset-plan');
  await expect(plan.getByRole('row').nth(1).getByRole('link', { name: 'gebucht: Abschreibung 2026 im Journal öffnen' })).toBeVisible();
  await expect(plan.getByRole('row').nth(2)).toContainText('geplant');

  // The overview: nothing is left to post. The planned line stays until 31 December (the entry is dated after today).
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: 'Jahr bisher' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'AfA 2026 buchen' })).toHaveCount(0);

  // Posting again asks for nothing: no button, and the server would post nothing.
  await page.goto('/assets?year=2026');
  await expect(page.getByTestId('post-depreciation-done')).toBeVisible();
});

test('without a completed import there is no carry-over date: no "Anlage übernehmen", and a line says why', async () => {
  // The harness cannot make a completed import run, so the dialog itself is covered by the component tests.
  await page.goto('/assets?year=2026');
  await expect(page.getByTestId('take-over-unavailable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Anlage übernehmen' })).toHaveCount(0);
  await expect(page.getByTestId('asset-candidates')).toHaveCount(0);
});

test('a line up to the limit offers the asset choice only behind a fold, by keyboard; the low-value category removes it', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const officeId = (accounts.accounts.find((account) => account.templateKey === 'AT:ea.office_supplies') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'monitor.pdf',
    contentBase64: makePdf(['Elektro Handel GmbH', 'Rechnung E-12 vom 10.12.2026', 'Monitor', 'Summe 600,00 EUR inkl. 20 % USt']).toString('base64'),
  });
  await owner.command('receipt.update', {
    id: captured.receipt.id,
    kind: 'invoice',
    supplierName: 'Elektro Handel GmbH',
    documentNumber: 'E-12',
    issueDate: '2026-12-10',
    currency: 'EUR',
    netTotal: 500_00,
    taxTotal: 100_00,
    grossTotal: 600_00,
    lines: [{ description: 'Monitor', accountId: officeId, taxCodeKey: 'AT:vat.standard', net: 500_00, tax: 100_00 }],
  });

  await page.goto(`/receipts/${captured.receipt.id}`);
  const line = page.getByTestId('amount-line').first();
  // Up to the limit nothing but one quiet question: no switch, no limit sentence.
  const fold = line.getByTestId('asset-fold');
  await expect(fold).toBeVisible();
  await expect(fold).toContainText('Trotzdem als Anlage aktivieren?');
  await expect(line.getByRole('checkbox', { name: 'Als Anlage aktivieren' })).toHaveCount(0);
  await captureScreen(page, '50-review-asset-fold', { settle: async () => line.getByTestId('asset-fold').scrollIntoViewIfNeeded() });

  // The keyboard reaches the question, Enter opens it, the switch is next, Space turns it on.
  await line.getByLabel('Betrag laut Beleg').focus();
  await tabsTo(page, (name) => name === 'Trotzdem als Anlage aktivieren?');
  await page.keyboard.press('Enter');
  await expect(line.getByTestId('asset-limit')).toContainText(/Bis 1\.000,00\s€ setzen Sie eine Anschaffung in der Regel sofort ab/u);
  const toggle = line.getByRole('checkbox', { name: 'Als Anlage aktivieren' });
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
  await expect(line.getByLabel('Bezeichnung')).toHaveValue('Monitor');
  await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();

  // The low-value category is the choice "deduct at once": the block is gone.
  const category = line.getByRole('combobox', { name: 'Kategorie' });
  await category.fill('Geringwertige');
  await expect(page.getByRole('listbox', { name: 'Kategorie' }).getByRole('option').first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(category).toHaveValue(/Geringwertige/u);
  await expect(line.getByTestId('asset-line')).toHaveCount(0);
});
