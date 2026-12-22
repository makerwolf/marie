/**
 * The private share of a receipt line in a real browser (ADR-0051, slice 3): a telephone receipt of 120,00 with 20 % private, set with
 * the keyboard only, booked as paid; the preview with the split, the page "Privat", the report E 1a and the VAT return of the month.
 * Also the sentence at the field when the booking refuses the share, and the phone. Its own server and database.
 */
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
let telecomId = '';
let receiptId = '';

const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const list = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  telecomId = (list.accounts.find((account) => account.templateKey === 'AT:ea.telecom') as { id: string }).id;
  // A telephone bill that was captured and half filled in: the share is set in the browser.
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'telefon.pdf', contentBase64: makePdf(['A1 Telekom', 'Rechnung T-2026-11', 'Gesamt 120,00 EUR inkl. 20 % USt']).toString('base64') });
  receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId, kind: 'till_receipt', supplierName: 'A1 Telekom', documentNumber: 'T-2026-11', issueDate: '2026-11-12', currency: 'EUR',
    netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00,
    lines: [{ description: 'Handyvertrag November', accountId: telecomId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
  });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('keyboard only: the share is set on the line, its effect shows, it is saved, marked ready and booked with the split in the preview', async () => {
  await page.goto(`/receipts/${receiptId}`);
  await expect(page.getByTestId('review-form')).toBeVisible();
  const toggle = page.getByRole('checkbox', { name: 'Privatanteil' });
  await expect(toggle).not.toBeChecked();
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  // The asset choice gives way: a line of 120 Euro has only its fold, and with a share even that is gone (the component tests
  // cover the disabled switch above the limit).
  await expect(page.getByTestId('asset-line')).toHaveCount(0);
  // On the way stand the explanations (the "i") of the switch and of the field.
  for (const about of ['Privatanteil', 'Privatanteil in Prozent']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: `Erklärung zu: ${about}`, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Privatanteil in Prozent')).toBeFocused();
  await page.keyboard.type('20');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Erklärung zu: Wie ermittelt?' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Wie ermittelt?')).toBeFocused();
  await page.keyboard.type('geschätzt');
  const effect = page.getByTestId('private-share-effect');
  await expect(effect).toContainText(/Betrieblich: netto 80,00\s€, Vorsteuer 16,00\s€/u);
  await expect(effect).toContainText(/Privat: 24,00\s€ \(brutto, ohne Vorsteuer\)/u);
  await captureScreen(page, '01-share-review', { settle: async () => page.getByTestId('private-share-line').scrollIntoViewIfNeeded() });

  await page.keyboard.press('Control+s');
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  // One key marks the receipt ready and opens the booking.
  await page.keyboard.press('Control+Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // The button waits while the bank movements are looked for (as a person waits for the line to go away).
  await expect(dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByTestId('post-entry')).toBeVisible();
  // The split before anything is posted: the private part as its own row, and what it means.
  await expect(dialog.getByText(/Davon privat: 24,00\s€/u)).toBeVisible();
  await expect(dialog.getByTestId('private-share-row')).toHaveCount(1);
  const rows = dialog.locator('tbody tr');
  await expect(rows.filter({ hasText: 'Privatanteil' })).toContainText(/24,00\s€/u);
  await expect(rows.filter({ hasText: 'Telefon' })).toContainText(/80,00\s€/u);
  await expect(dialog.locator('tfoot')).toContainText(/120,00\s€/u);
  await captureScreen(page, '02-share-preview', { fullPage: false });
  await dialog.getByTestId('post-entry').focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
});

test('the booked receipt shows the share and its note, read only', async () => {
  await page.goto(`/receipts/${receiptId}`);
  await expect(page.getByTestId('private-share-line')).toContainText('Privatanteil: 20 % · ermittelt: geschätzt');
  await expect(page.getByRole('checkbox', { name: 'Privatanteil' })).toHaveCount(0);
});

test('the page Privat shows 24,00 as the private share of an expense, linked to the receipt; the totals count it', async () => {
  await page.goto('/private?year=2026');
  const row = page.getByTestId('private-row');
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-kind', 'private_share');
  await expect(row).toContainText(/24,00\s€/u);
  await expect(page.getByTestId('private-rows').getByRole('columnheader', { name: 'Privatanteil einer Ausgabe' })).toBeVisible();
  await expect(page.getByTestId('private-totals')).toContainText(/24,00\s€/u);
  await row.getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`/receipts/${receiptId}$`, 'u'));
  await page.goto('/private?year=2026');
  await captureScreen(page, '03-share-private-page');
});

test('the report E 1a holds the business part only, and the VAT return deducts the input tax of the business part only', async () => {
  await page.goto('/year-end?year=2026');
  await expect(page.locator('[data-testid="report-line"][data-line="9230"]')).toContainText(/80,00\s€/u);
  const computed = await owner.command<{ lines: { lineKey: string; amount: number }[] }>('vat_return.compute', { period: { kind: 'month', year: 2026, month: 11 } });
  expect(computed.lines.find((line) => line.lineKey === '060')?.amount).toBe(16_00);
});

test('the booking refuses a share on a reverse-charge code, and the review says so at the field', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'ausland.pdf', contentBase64: makePdf(['Cloud Ltd', 'Invoice 7', 'Total 50,00 EUR']).toString('base64') });
  const id = captured.receipt.id;
  const codes = await owner.command<{ codes: { key: string; direction: string; category: string }[] }>('tax_code.list', { on: '2026-11-20' });
  const reverse = codes.codes.find((code) => code.key.includes('reverse'));
  test.skip(reverse === undefined, 'the country module has no reverse-charge code under that name');
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: 'Cloud Ltd', documentNumber: '7', issueDate: '2026-11-20', currency: 'EUR', netTotal: 50_00, taxTotal: 0, grossTotal: 50_00,
    lines: [{ description: 'Cloud', accountId: telecomId, taxCodeKey: reverse?.key ?? null, net: 50_00, tax: 0, privateShareBp: 2000, privateShareNote: null }],
  });
  await owner.command('receipt.mark_ready', { id });
  await page.goto(`/receipts/${id}`);
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByText(/Mit diesem Steuercode ist kein Privatanteil möglich/u)).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.getByTestId('private-share-refusal')).toContainText('Mit diesem Steuercode ist kein Privatanteil möglich');
  await captureScreen(page, '04-share-refused', { settle: async () => page.getByTestId('private-share-line').scrollIntoViewIfNeeded() });
});

test('a phone: the review with the field open and the page Privat fit the width', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'handy.pdf', contentBase64: makePdf(['Drei', 'Rechnung 9', 'Gesamt 24,00 EUR']).toString('base64') });
  await owner.command('receipt.update', {
    id: captured.receipt.id, kind: 'invoice', supplierName: 'Drei', documentNumber: '9', issueDate: '2026-11-25', currency: 'EUR', netTotal: 20_00, taxTotal: 4_00, grossTotal: 24_00,
    lines: [{ description: 'Handy', accountId: telecomId, taxCodeKey: 'AT:vat.standard', net: 20_00, tax: 4_00, privateShareBp: 3350, privateShareNote: 'laut Einzelverbindungsnachweis' }],
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/receipts/${captured.receipt.id}`);
  await expect(page.getByTestId('private-share-effect')).toContainText(/Privat: 8,04\s€/u);
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '05-share-review-phone', { locales: ['de-AT'], settle: async () => page.getByTestId('private-share-line').scrollIntoViewIfNeeded() });
  await page.goto('/private?year=2026');
  await expect(page.getByTestId('private-rows')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, '06-share-private-phone', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test.describe('the default private share of a category (ADR-0051 slice 3)', () => {
  const lineOf = async (id: string): Promise<{ privateShareBp: number; privateShareNote: string | null }> => {
    const detail = await owner.command<{ lines: { privateShareBp: number; privateShareNote: string | null }[] }>('receipt.get', { id });
    const first = detail.lines[0] as { privateShareBp: number; privateShareNote: string | null };
    return { privateShareBp: first.privateShareBp, privateShareNote: first.privateShareNote };
  };
  const newReceipt = async (label: string, accountId: string | null, extra: Record<string, unknown> = {}): Promise<string> => {
    const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${label}.pdf`, contentBase64: makePdf([label, `Rechnung ${label}`, 'Gesamt 120,00 EUR']).toString('base64') });
    await owner.command('receipt.update', {
      id: captured.receipt.id, kind: 'invoice', supplierName: label, documentNumber: label, issueDate: '2026-11-26', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00,
      lines: [{ description: 'Mobilfunk', accountId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, ...extra }],
    });
    return captured.receipt.id;
  };

  test('keyboard only: a share on the line is saved as the default of its category', async () => {
    const id = await newReceipt('Default-Quelle', telecomId, { privateShareBp: 2500, privateShareNote: 'Pauschale' });
    await page.goto(`/receipts/${id}`);
    await expect(page.getByTestId('review-form')).toBeVisible();
    const save = page.getByRole('button', { name: 'Als Vorgabe für diese Kategorie speichern' });
    await expect(save).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Vorgabe entfernen' })).toHaveCount(0);
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Vorgabe für „.+“ gespeichert\./u)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Vorgabe entfernen' })).toBeVisible();
    await expect(save).toBeDisabled();
    await captureScreen(page, '07-share-default-saved', { settle: async () => page.getByTestId('private-share-line').scrollIntoViewIfNeeded() });
    const accounts = await owner.command<{ accounts: { id: string; defaultPrivateShareBp: number | null; defaultPrivateShareNote: string | null }[] }>('account.list', { activeOnly: true });
    expect(accounts.accounts.find((account) => account.id === telecomId)).toMatchObject({ defaultPrivateShareBp: 2500, defaultPrivateShareNote: 'Pauschale' });
  });

  test('a new receipt that gets this category gets the share and the note, which the person can change on the line', async () => {
    const id = await newReceipt('Default-Neu', null);
    await page.goto(`/receipts/${id}`);
    await expect(page.getByTestId('review-form')).toBeVisible();
    const line = page.getByTestId('amount-line').first();
    const category = line.getByRole('combobox', { name: 'Kategorie' });
    await category.fill('Telefon');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(line.getByRole('checkbox', { name: 'Privatanteil' })).toBeChecked();
    await expect(line.getByLabel('Privatanteil in Prozent')).toHaveValue('25');
    await expect(line.getByLabel('Wie ermittelt?')).toHaveValue('Pauschale');
    await expect(line.getByTestId('private-share-from-default')).toContainText('Vorgabe der Kategorie');
    // Changed on the line: the default itself stays.
    await line.getByLabel('Privatanteil in Prozent').fill('10');
    await page.keyboard.press('Control+s');
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    expect(await lineOf(id)).toEqual({ privateShareBp: 1000, privateShareNote: 'Pauschale' });
    await expect(line.getByTestId('private-share-default-hint')).toContainText('hat 25 % als Vorgabe');
    const accounts = await owner.command<{ accounts: { id: string; defaultPrivateShareBp: number | null }[] }>('account.list', { activeOnly: true });
    expect(accounts.accounts.find((account) => account.id === telecomId)?.defaultPrivateShareBp).toBe(2500);
  });

  test('the server gives the default to a line that leaves its share out, and not to one that says 0; a later change of the default changes no receipt', async () => {
    const open = await newReceipt('Default-Server', telecomId);
    expect(await lineOf(open)).toEqual({ privateShareBp: 2500, privateShareNote: 'Pauschale' });
    const explicit = await newReceipt('Default-Null', telecomId, { privateShareBp: 0 });
    expect(await lineOf(explicit)).toEqual({ privateShareBp: 0, privateShareNote: null });
    await owner.command('account.set_private_share_default', { accountId: telecomId, shareBp: 4000 });
    expect(await lineOf(open)).toEqual({ privateShareBp: 2500, privateShareNote: 'Pauschale' });
  });

  test('the default is removed again, and a phone fits the width', async () => {
    const id = await newReceipt('Default-Ende', telecomId, { privateShareBp: 0 });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/receipts/${id}`);
    await expect(page.getByTestId('private-share-default-hint')).toContainText('hat 40 % als Vorgabe');
    expect(await noOverflow(page)).toBe(true);
    await page.getByRole('checkbox', { name: 'Privatanteil' }).check();
    await page.getByLabel('Privatanteil in Prozent').fill('40');
    const remove = page.getByRole('button', { name: 'Vorgabe entfernen' });
    await expect(remove).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await captureScreen(page, '08-share-default-phone', { locales: ['de-AT'], settle: async () => page.getByTestId('private-share-default-actions').scrollIntoViewIfNeeded() });
    await remove.click();
    await expect(page.getByText(/Vorgabe für „.+“ entfernt\./u)).toBeVisible();
    await expect(page.getByTestId('private-share-default-hint')).toHaveCount(0);
    const accounts = await owner.command<{ accounts: { id: string; defaultPrivateShareBp: number | null }[] }>('account.list', { activeOnly: true });
    expect(accounts.accounts.find((account) => account.id === telecomId)?.defaultPrivateShareBp).toBeNull();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
