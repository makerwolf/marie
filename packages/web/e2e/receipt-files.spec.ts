/**
 * Several files of a receipt in a real browser (ADR-0065): the second page taken over from a receipt of its own, the strip and the keys that turn from one file to the next,
 * a file added from the disk, arranging, splitting a file off, a file handed in after the booking, and a phone. Its own server and database.
 */
import { writeFileSync } from 'node:fs';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf, makePng } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseId = '';

const secondPage = makePdf(['Papier Hofer GmbH', 'Rechnung RE-77, Seite 2', 'Summe 120,00 EUR inkl. 20 % USt']);
let firstId = '';
let secondId = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { kind: string; id: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

type Detail = { extractionState: { jobRunning: boolean }; status: string; files: { id: string; role: string }[]; unreadPages: number };
const capture = async (fileName: string, bytes: Buffer): Promise<string> => (await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName, contentBase64: bytes.toString('base64') })).receipt.id;
/** The rules read a text PDF in the background; a command that touches the receipt waits until the job is over (job_running). */
const settled = async (id: string): Promise<Detail> => {
  let detail = await owner.command<Detail>('receipt.get', { id });
  for (let attempt = 0; attempt < 60 && detail.extractionState.jobRunning; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    detail = await owner.command<Detail>('receipt.get', { id });
  }
  return detail;
};

test('the second page is taken over from a receipt of its own: strip, keys, reading the new page', async () => {
  firstId = await capture('rechnung-seite1.pdf', makePdf(['Papier Hofer GmbH', 'Rechnung RE-77 vom 15.03.2026', 'Summe 120,00 EUR inkl. 20 % USt']));
  secondId = await capture('rechnung-seite2.pdf', secondPage);
  // Both are read by the rules (no model here) while they lie in the inbox.
  await expect.poll(async () => (await settled(firstId)).status, { timeout: 20_000 }).toBe('needs_review');
  await settled(secondId);

  await page.goto(`/receipts/${firstId}`);
  await expect(page.getByTestId('file-strip')).toHaveCount(0);
  await page.getByTestId('add-file').click();
  const dialog = page.getByTestId('add-file-dialog');
  await dialog.getByTestId('add-source-existing').check();
  await dialog.getByTestId('take-search').fill('seite2');
  await expect(dialog.getByTestId(`take-${secondId}`)).toBeVisible();
  await expect(dialog.getByTestId(`take-${firstId}`)).toHaveCount(0);
  await dialog.getByTestId(`take-${secondId}`).check();
  await captureScreen(page, 'files-30-take-over');
  await page.getByTestId('add-file-confirm').click();

  const strip = page.getByTestId('file-strip');
  await expect(strip.getByRole('button')).toHaveText(['Seite 1', 'Seite 2']);
  await expect(strip.getByRole('button', { name: /Seite 1: rechnung-seite1\.pdf/u })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: /Seite 1 von 1 des Dokuments rechnung-seite1\.pdf/u })).toBeVisible();

  // Page Down at the last page of a file goes to the first page of the next file; Page Up goes back.
  await page.getByRole('region', { name: /Dokument rechnung-seite1\.pdf/u }).focus();
  await page.keyboard.press('PageDown');
  await expect(strip.getByRole('button', { name: /Seite 2: rechnung-seite2\.pdf/u })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: /Seite 1 von 1 des Dokuments rechnung-seite2\.pdf/u })).toBeVisible();
  await page.keyboard.press('PageUp');
  await expect(strip.getByRole('button', { name: /Seite 1:/u })).toHaveAttribute('aria-pressed', 'true');
  await strip.getByRole('button', { name: /Seite 2:/u }).click();
  await expect(page.getByRole('img', { name: /rechnung-seite2\.pdf/u })).toBeVisible();
  // The page is really drawn after the change of the file, not only named.
  await expect.poll(() => page.locator('canvas').first().evaluate((node) => {
    const canvas = node as HTMLCanvasElement;
    const context = canvas.getContext('2d');
    if (context === null || canvas.width === 0) return 0;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let at = 0; at < data.length; at += 4) if ((data[at + 3] ?? 0) > 200 && (data[at] ?? 255) < 100) dark += 1;
    return dark;
  })).toBeGreaterThan(50);

  // The new page was not read: the notice offers the reading (it replaces values, and says so).
  await expect(page.getByTestId('unread-pages')).toContainText('Die Werte dieses Belegs stammen aus einer früheren Lesung');
  await captureScreen(page, 'files-31-two-pages');

  // The other receipt is set aside and says where its files are.
  await page.goto(`/receipts/${secondId}`);
  await expect(page.getByTestId('merged-note')).toContainText('Die Dateien dieses Belegs liegen jetzt bei einem anderen Beleg.');
  await expect(page.getByTestId('merged-link')).toHaveAttribute('href', `/receipts/${firstId}`);
  await expect(page.getByTestId('reopen')).toHaveCount(0);
  await expect(page.getByTestId('add-file')).toHaveCount(0);
  await captureScreen(page, 'files-32-merged');
});

test('a file from the disk: several at once, an attachment, a file that exists already; unsaved input stays', async () => {
  await page.goto(`/receipts/${firstId}`);
  const supplier = page.getByTestId('review-form').getByLabel('Lieferant', { exact: true });
  await supplier.fill('Papier Hofer (geändert)');
  await page.getByTestId('add-file').click();
  const dialog = page.getByTestId('add-file-dialog');

  // The bytes of the page that was taken over: refused, with the way out.
  await dialog.getByTestId('add-file-input').setInputFiles([{ name: 'nochmal.pdf', mimeType: 'application/pdf', buffer: secondPage }]);
  await page.getByTestId('add-file-confirm').click();
  await expect(dialog.getByTestId('add-duplicate')).toContainText('gehört schon zu einem anderen Beleg');
  await expect(dialog.getByTestId('add-duplicate')).toContainText('Anderen Beleg übernehmen');

  // The refused file goes out of the list; two new files as attachments, sent one after the other.
  await dialog.getByRole('button', { name: 'Entfernen: nochmal.pdf' }).click();
  await expect(dialog.getByTestId('add-file-pick')).toBeFocused();

  // A drag from the desktop, made by the browser itself: the area shows it and takes the file; beside the area nothing happens, the page stays.
  const onDisk = test.info().outputPath('gezogen.pdf');
  writeFileSync(onDisk, makePdf(['Gezogene Datei']));
  const devtools = await page.context().newCDPSession(page);
  const drag = async (type: 'dragEnter' | 'dragOver' | 'drop', x: number, y: number): Promise<void> => {
    await devtools.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], files: [onDisk], dragOperationsMask: 1 } });
  };
  const area = dialog.getByTestId('add-file-area');
  await area.scrollIntoViewIfNeeded();
  const box = await area.boundingBox();
  if (box === null) throw new Error('the area is not shown');
  const [x, y] = [box.x + 30, box.y + 30];
  await drag('dragEnter', 5, 5);
  await drag('dragOver', 5, 5);
  await expect(area).toHaveAttribute('data-over', 'false');
  await drag('drop', 5, 5);
  await expect(dialog.getByTestId('add-picked-row')).toHaveCount(0);
  await drag('dragEnter', x, y);
  await drag('dragOver', x, y);
  await expect(area).toHaveAttribute('data-over', 'true');
  await captureScreen(page, 'files-37-drag-over', { locales: ['de-AT'], accessibility: false });
  await drag('drop', x, y);
  await expect(dialog.getByTestId('add-picked-row')).toHaveText([/gezogen\.pdf/u]);
  await dialog.getByRole('button', { name: 'Entfernen: gezogen.pdf' }).click();
  await dialog.getByTestId('add-role-attachment').check();
  await dialog.getByTestId('add-file-input').setInputFiles([
    { name: 'lieferschein.pdf', mimeType: 'application/pdf', buffer: makePdf(['Lieferschein 5512', 'Papier A4, 5 Pakete']) },
    { name: 'zeiten.pdf', mimeType: 'application/pdf', buffer: makePdf(['Stundenzettel', 'Dezember 2026']) },
  ]);
  await expect(dialog.getByTestId('add-picked')).toContainText('2 Dateien gewählt');
  await captureScreen(page, 'files-33-add-dialog', { locales: ['de-AT'] });
  await page.getByTestId('add-file-confirm').click();
  await expect(page.getByTestId('file-strip').getByRole('button')).toHaveText(['Seite 1', 'Seite 2', 'Anlage 1', 'Anlage 2']);
  // Adding files did not rebuild the form.
  await expect(supplier).toHaveValue('Papier Hofer (geändert)');
  await expect(page.getByText('Nicht gespeicherte Änderungen').first()).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible();
});

test('arranging by keyboard, and splitting a file off as a receipt of its own', async () => {
  await page.goto(`/receipts/${firstId}`);
  await page.getByTestId('arrange-files').click();
  const dialog = page.getByTestId('arrange-dialog');
  const rows = dialog.getByTestId('arrange-row');
  await expect(rows).toHaveCount(4);
  // The first file stays a page; an attachment cannot come first.
  await expect(rows.nth(0).getByTestId('arrange-role')).toBeDisabled();
  await expect(rows.nth(0).getByTestId('arrange-why')).toContainText('Die erste Datei ist immer eine Seite.');
  await expect(rows.nth(2).getByTestId('arrange-up')).toBeEnabled();
  // Moves with the keyboard only: the focus stays on the button that moved.
  await rows.nth(3).getByTestId('arrange-up').focus();
  await page.keyboard.press('Enter');
  await expect(rows.nth(2).getByTestId('arrange-up')).toBeFocused();
  await rows.nth(1).getByTestId('arrange-role').selectOption('attachment');
  await expect(page.getByTestId('file-strip').getByRole('button')).toHaveText(['Seite 1', 'Anlage 1', 'Anlage 2', 'Anlage 3']);
  await rows.nth(1).getByTestId('arrange-role').selectOption('page');
  await captureScreen(page, 'files-34-arrange');

  await rows.nth(3).getByTestId('arrange-detach').click();
  await expect(dialog.getByTestId('detached')).toContainText('ist jetzt ein eigener Beleg im Eingang');
  const link = dialog.getByTestId('detached-link');
  await expect(link).toHaveAttribute('href', /\/receipts\/[0-9a-f-]{36}$/u);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('file-strip').getByRole('button')).toHaveCount(3);
});

test('a file handed in after the booking: the booking stays, the file says when it came', async () => {
  const id = await capture('buero.pdf', makePdf(['Buero Plus GmbH', 'Rechnung B-1 vom 10.03.2026', 'Summe 120,00 EUR inkl. 20 % USt']));
  await settled(id);
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: 'Buero Plus GmbH', documentNumber: 'B-1', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00,
    lines: [{ description: 'Papier', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate: '2026-03-10', paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });

  await page.goto(`/receipts/${id}`);
  await expect(page.getByTestId('arrange-files')).toHaveCount(0);
  await page.getByRole('button', { name: 'Datei nachreichen' }).click();
  const dialog = page.getByTestId('add-file-dialog');
  await expect(dialog.getByTestId('late-note')).toContainText('Die Buchung ändert sich dadurch nicht');
  await dialog.getByTestId('add-file-input').setInputFiles([{ name: 'seite-zwei.pdf', mimeType: 'application/pdf', buffer: makePdf(['Buero Plus GmbH', 'Rechnung B-1, Seite 2']) }]);
  await captureScreen(page, 'files-35-late-dialog', { locales: ['de-AT'] });
  await page.getByTestId('add-file-confirm').click();
  const strip = page.getByTestId('file-strip');
  await expect(strip.getByRole('button')).toHaveText(['Seite 1', 'Seite 2']);
  await expect(strip.getByTestId('file-late')).toContainText(/nachgereicht am \d\d\.\d\d\.\d{4}/u);
  await expect(page.getByTestId('unread-pages')).toHaveCount(0);
  const after = await settled(id);
  expect(after.status).toBe('booked');
  await captureScreen(page, 'files-36-late-file');
});

test('phone: the strip and the buttons above the document, the dialogs', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/receipts/${firstId}`);
  await page.getByRole('tab', { name: 'Dokument' }).click();
  await expect(page.getByTestId('file-strip')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-files-30-strip', { locales: ['de-AT'] });
  await page.getByTestId('arrange-files').click();
  await expect(page.getByTestId('arrange-dialog')).toBeVisible();
  await captureScreen(page, 'phone-files-31-arrange', { locales: ['de-AT'], fullPage: false });
  await page.getByRole('button', { name: 'Fertig' }).click();
  await page.getByTestId('add-file').click();
  await expect(page.getByTestId('add-file-dialog')).toBeVisible();
  await captureScreen(page, 'phone-files-32-add', { locales: ['de-AT'], fullPage: false });
  await page.keyboard.press('Escape');
  await expectAccessible(page, 'review with several files on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('several files at the upload: one receipt with its pages, read together; a receipt each; cancel sends nothing', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/receipts');
  const files = [
    { name: 'tankstelle-seite1.pdf', mimeType: 'application/pdf', buffer: makePdf(['Tankstelle Mayr GmbH', 'Rechnung T-4711 vom 12.03.2026', 'Diesel 60,00 EUR netto']) },
    { name: 'tankstelle-seite2.pdf', mimeType: 'application/pdf', buffer: makePdf(['Tankstelle Mayr GmbH', 'Rechnung T-4711, Seite 2', 'Summe 72,00 EUR inkl. 20 % USt']) },
  ];

  // Cancel: nothing is sent, the list of uploads does not even appear.
  await page.getByTestId('file-input').setInputFiles(files);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '2 Dateien: ein Beleg oder mehrere?' })).toBeVisible();
  await expect(dialog.getByTestId('pages-row')).toHaveCount(2);
  await expect(page.getByTestId('pages-title')).toBeFocused();
  await captureScreen(page, 'files-40-pages-dialog', { fullPage: false });
  await dialog.getByTestId('pages-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('uploads')).toHaveCount(0);

  // One receipt: the order is changed with the keyboard, then both are sent as pages and read once.
  await page.getByTestId('file-input').setInputFiles(files);
  await expect(page.getByTestId('pages-title')).toBeFocused();
  await dialog.getByTestId('pages-down').first().focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByTestId('pages-row').first()).toContainText('tankstelle-seite2.pdf');
  // The focus stays with the row that moved (its "down" is off now, so it takes "up").
  await expect(dialog.getByTestId('pages-row').nth(1).getByTestId('pages-up')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByTestId('pages-row').first()).toContainText('tankstelle-seite1.pdf');
  await dialog.getByTestId('pages-one').click();
  const uploads = page.getByTestId('uploads');
  await expect(uploads.getByTestId('upload-item-pages')).toHaveText('Beleg mit 2 Seiten');
  await expect(uploads.getByText('Gelesen, jetzt unter „Zu prüfen“')).toBeVisible();
  await captureScreen(page, 'files-41-pages-uploaded');
  await uploads.getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page.getByTestId('file-strip').getByRole('button')).toHaveText(['Seite 1', 'Seite 2']);
  // The reading knew both pages: no notice about pages that were not read.
  await expect(page.getByTestId('unread-pages')).toHaveCount(0);
  await expect(page.getByText(/noch nicht gelesen/u)).toHaveCount(0);

  // A receipt each.
  await page.goto('/receipts');
  await page.getByTestId('file-input').setInputFiles([
    { name: 'taxi-1.pdf', mimeType: 'application/pdf', buffer: makePdf(['Taxi Wien', 'Rechnung X-1', 'Summe 20,00 EUR inkl. 10 % USt']) },
    { name: 'taxi-2.pdf', mimeType: 'application/pdf', buffer: makePdf(['Taxi Wien', 'Rechnung X-2', 'Summe 30,00 EUR inkl. 10 % USt']) },
  ]);
  await page.getByTestId('pages-each').click();
  await expect(page.getByTestId('uploads').getByTestId('upload-item-pages')).toHaveCount(0);
  await expect(page.getByTestId('uploads').getByRole('listitem')).toHaveCount(2);
});

test('phone: one photo asks whether another page follows; "Weitere Seite", then one receipt; "Fertig" alone', async ({ browser }) => {
  const phone = await browser.newContext({ baseURL: harness.origin, locale: 'de-AT', timezoneId: 'Europe/Vienna', colorScheme: 'light', reducedMotion: 'reduce', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  await phone.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const mobile = await phone.newPage();
  await mobile.goto('/receipts');
  const photo = (name: string, seed: number) => ({ name, mimeType: 'image/png', buffer: makePng(320, 240, seed) });
  await mobile.getByTestId('file-input').setInputFiles([photo('image.png', 31)]);
  const dialog = mobile.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Gehört noch eine Seite dazu?' })).toBeVisible();
  await expect(dialog.getByTestId('pages-done')).toBeVisible();
  await captureScreen(mobile, 'phone-files-40-another-page', { fullPage: false, locales: ['de-AT'] });
  // The camera names every photo alike.
  await dialog.getByTestId('pages-input').setInputFiles([photo('image.png', 32)]);
  await expect(dialog.getByTestId('pages-row')).toHaveCount(2);
  await expect(dialog.getByRole('heading', { name: '2 Dateien: ein Beleg oder mehrere?' })).toBeVisible();
  await captureScreen(mobile, 'phone-files-41-two-pages', { fullPage: false, locales: ['de-AT'] });
  await dialog.getByTestId('pages-one').click();
  const uploads = mobile.getByTestId('uploads');
  await expect(uploads.getByTestId('upload-item-pages')).toHaveText('Beleg mit 2 Seiten');
  await expect(uploads.getByRole('link', { name: 'Beleg öffnen' })).toBeVisible();
  await uploads.getByRole('link', { name: 'Beleg öffnen' }).click();
  await mobile.getByRole('tab', { name: 'Dokument' }).click();
  await expect(mobile.getByTestId('file-strip').getByRole('button')).toHaveText(['Seite 1', 'Seite 2']);

  // One photo and nothing more: "Fertig" uploads it as a receipt of its own, as before.
  await mobile.goto('/receipts');
  await mobile.getByTestId('file-input').setInputFiles([photo('image.png', 33)]);
  await mobile.getByTestId('pages-done').click();
  await expect(mobile.getByTestId('uploads').getByTestId('upload-item-pages')).toHaveCount(0);
  await expect(mobile.getByTestId('uploads').getByText('Neu im Eingang')).toBeVisible();
  await phone.close();
});

test('a receipt that was stored for more pages and never read offers the first reading without a model', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const stored = await owner.command<{ receipt: { id: string; status: string } }>('receipt.capture', {
    fileName: 'halb.pdf',
    contentBase64: makePdf(['Druckerei Neu GmbH', 'Rechnung D-9 vom 02.03.2026', 'Summe 60,00 EUR inkl. 20 % USt']).toString('base64'),
    morePages: true,
  });
  // Nothing read it after the capture: not the rules either.
  expect((await settled(stored.receipt.id)).status).toBe('inbox');
  await page.goto(`/receipts/${stored.receipt.id}`);
  // The note shows its title and the button at once; why MARIE can read it folds open under "Mehr dazu".
  await expect(page.getByText('Das Dokument wurde noch nicht gelesen')).toBeVisible();
  await expect(page.getByTestId('extract')).toBeVisible();
  await page.getByTestId('extraction-more').getByText('Mehr dazu').click();
  await expect(page.getByText('MARIE kann den Text dieses Dokuments selbst lesen')).toBeVisible();
  await captureScreen(page, 'files-42-first-reading-by-rules');
  await page.getByTestId('extract').click();
  await page.getByTestId('extract-again-confirm').click();
  await expect.poll(async () => (await settled(stored.receipt.id)).status, { timeout: 20_000 }).toBe('needs_review');
});
