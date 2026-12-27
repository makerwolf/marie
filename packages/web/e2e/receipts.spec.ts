/**
 * Step 2 in a real browser: the receipt inbox (upload, drag and drop, duplicates, refusals), the review (document viewer,
 * amount block, dates, save, ready), booking with preview, posting, the journal link back, the access log, reject and
 * reopen, the frozen state, a pass with the keyboard only, and a phone. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openFilterPanel, test } from './fixtures.ts';
import { makeCiiXml, makePdf, makePng } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseName = '';

const invoicePdf = makePdf(['Buerobedarf Hofer GmbH', 'Rechnung 2026-0042 vom 15.03.2026', 'Papier und Toner', 'Summe 12,00 EUR inkl. 20 % USt', 'Zweiter Satz 5,50 EUR inkl. 10 % USt']);
const receiptPng = makePng(480, 640, 1);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { kind: string; name: string }[] }>('account.list', { activeOnly: true });
  expenseName = (accounts.accounts.find((account) => account.kind === 'expense') as { name: string }).name;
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

test('inbox: empty state, upload of several files, a duplicate, a refusal, drag and drop', async () => {
  await page.goto('/receipts');
  await expect(page.getByTestId('receipts-empty')).toContainText('Belege kommen auf zwei Wegen');
  await captureScreen(page, '20-inbox-empty');

  // Several files at once, through the file input behind the button.
  await page.getByTestId('file-input').setInputFiles([
    { name: 'rechnung-hofer.pdf', mimeType: 'application/pdf', buffer: invoicePdf },
    { name: 'kassabon.png', mimeType: 'image/png', buffer: receiptPng },
  ]);
  // Two files: first the question "one receipt or several?" (ADR-0065 section 6); here it is a receipt each.
  await page.getByTestId('pages-each').click();
  const uploads = page.getByTestId('uploads');
  // The invoice PDF has a text layer: the rules read it, and its row says where it is now.
  await expect(uploads.getByText('Gelesen, jetzt unter „Zu prüfen“')).toHaveCount(1);
  await expect(uploads.getByText('Neu im Eingang')).toHaveCount(1);

  // The same bytes again: not a second receipt, but a link to the one that exists.
  await page.getByTestId('file-input').setInputFiles([{ name: 'nochmal.pdf', mimeType: 'application/pdf', buffer: invoicePdf }]);
  await expect(uploads.getByText('Schon vorhanden')).toBeVisible();
  await expect(uploads.getByRole('link', { name: 'Vorhandenen Beleg öffnen' })).toBeVisible();

  // Something that is not a document: refused, with the reason.
  await page.getByTestId('file-input').setInputFiles([{ name: 'virus.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ this is not a pdf') }]);
  await expect(uploads.getByRole('alert')).toContainText('Abgelehnt');

  // Dragging a file over the page shows two zones, one for an expense and one for income; the drop on a zone says which it is.
  const dropped = makePng(320, 240, 5).toString('base64');
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'abgelegt.png', { type: 'image/png' }));
    for (const type of ['dragenter', 'dragover']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, dropped);
  await expect(page.getByTestId('drop-overlay')).toBeVisible();
  await expect(page.getByTestId('drop-income')).toContainText('nicht Ihre eigenen Rechnungen');
  await captureScreen(page, '21-inbox-drop-overlay', { fullPage: false });
  await page.getByTestId('drop-expense').evaluate((zone, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'abgelegt.png', { type: 'image/png' }));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, dropped);
  await expect(uploads.getByText('Neu im Eingang')).toHaveCount(2);
  await expect(page.getByTestId('drop-overlay')).toBeHidden();
  await captureScreen(page, '22-inbox-uploads');

  // The list: newest first, with the file type and what is missing.
  // The invoice PDF has a text layer: the rules of ADR-0060 read it on the server and it moved on to "Zu prüfen"; the two pictures wait in the inbox.
  const rows = page.locator('[data-receipt-row]');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('abgelegt.png');
  await expect(rows.first()).toContainText('Lieferant fehlt');
  await expect(rows.first()).toContainText('PNG');
  await page.goto('/receipts?status=needs_review');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('rechnung-hofer.pdf');
});

test('inbox keyboard: arrows move between receipts, Enter opens one, tabs switch the state', async () => {
  await page.goto('/receipts');
  const rows = page.locator('[data-receipt-row]');
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rows.first()).toBeFocused();

  await page.getByRole('tab', { name: 'Zu prüfen' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/status=ready/u);
  await expect(page.getByTestId('receipts-empty')).toContainText('Nichts bereit zum Buchen');
  // The search (ADR-0067): nothing in this tab, so the page offers all receipts, where each row names its status.
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('rechnung-gibt-es-nicht');
  await expect(page.getByTestId('receipts-search-empty')).toBeVisible();
  await page.getByTestId('search-all').click();
  await expect(page).toHaveURL(/status=all/u);
  await expect(page).toHaveURL(/q=rechnung-gibt-es-nicht/u);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('status-marker')).toHaveCount(3);
  await page.getByRole('tab', { name: 'Eingang' }).click();
  await rows.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);
});

test('review of a PDF: the document fitted to height, zoom, rotation, pages; every view in the access log', async () => {
  await page.goto('/receipts?status=needs_review');
  await page.getByRole('link', { name: /rechnung-hofer\.pdf/u }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('rechnung-hofer.pdf');
  const canvas = page.getByRole('img', { name: /Seite 1 von 1/u });
  await expect(canvas).toBeVisible();
  // Fitted to the height of its pane, not to the page's own size.
  const stage = page.getByRole('region', { name: /Dokument rechnung-hofer\.pdf/u });
  await expect
    .poll(async () => {
      const box = await canvas.boundingBox();
      const pane = await stage.boundingBox();
      return box !== null && pane !== null ? Math.abs(pane.height - box.height) : 999;
    })
    .toBeLessThan(40);
  const fitted = await canvas.boundingBox();

  // Layout: the bar on top keeps its height, the document pane reaches the bottom of the window, nothing scrolls but the panes.
  expect(((await page.getByRole('banner').boundingBox())?.height ?? 999)).toBeLessThan(70);
  await page.setViewportSize({ width: 1280, height: 620 });
  const innerHeight = await page.evaluate(() => window.innerHeight);
  await expect.poll(async () => innerHeight - (((await stage.boundingBox())?.y ?? 0) + ((await stage.boundingBox())?.height ?? 0))).toBeLessThan(40);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => { const pane = document.getElementById('review-pane-fields') as HTMLElement; return pane.scrollHeight > pane.clientHeight; })).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => Math.abs(((await canvas.boundingBox())?.height ?? 0) - (fitted?.height ?? 0))).toBeLessThan(3);
  await captureScreen(page, '23-review-pdf');

  // Keys: w fits the width (the page becomes wider than tall in a landscape pane only if rotated); + zooms; r rotates.
  await page.getByRole('button', { name: 'Vergrößern' }).click();
  const zoomed = await canvas.boundingBox();
  expect((zoomed?.height ?? 0)).toBeGreaterThan((fitted?.height ?? 0) * 1.1);
  await page.keyboard.press('h');
  await expect.poll(async () => Math.abs(((await canvas.boundingBox())?.height ?? 0) - (fitted?.height ?? 0))).toBeLessThan(3);
  await page.keyboard.press('r');
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan(fitted?.width ?? 0);
  await page.keyboard.press('r');
  await page.keyboard.press('r');
  await page.keyboard.press('r');
  await expect(page.getByRole('button', { name: 'Nächste Seite' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Höhe' })).toHaveAttribute('aria-pressed', 'true');

  // The file was read through the API: it is in the access log (owner's view).
  const log = await owner.command<{ entries: { channel: string; fileId: string; actorType: string }[] }>('file_access.list', { limit: 50 });
  expect(log.entries.some((entry) => entry.channel === 'ui' && entry.actorType === 'user')).toBe(true);
  // Looking is a view; only the viewer's download button asks for `?download=1`, and that is logged as a download (ADR-0019).
  const kinds = async (kind: string): Promise<number> => (await owner.command<{ entries: unknown[] }>('file_access.list', { limit: 100, kind })).entries.length;
  expect(await kinds('view')).toBeGreaterThan(0);
  expect(await kinds('download')).toBe(0);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Datei herunterladen' }).click()]);
  expect(saved.suggestedFilename()).toContain('rechnung-hofer');
  await expect.poll(() => kinds('download')).toBe(1);
});

test('review: dates in the Austrian way, two rates entered gross, the linked pair, save, ready', async () => {
  const fields = page.getByTestId('review-form');
  await fields.getByLabel('Lieferant', { exact: true }).fill('Bürobedarf Hofer GmbH');
  await fields.getByLabel('UID-Nummer des Lieferanten').fill('ATU12345678');
  await fields.getByLabel('Belegnummer').fill('2026-0042');

  // Dates: typed short, read at once, written out in full when the field is left.
  const issue = fields.getByLabel('Belegdatum');
  await issue.fill('1503');
  await expect(fields.getByText(/Gelesen als .*15\. März/u).first()).toBeVisible();
  await issue.fill('31.2.2026');
  await expect(fields.getByText('Diesen Tag gibt es nicht.')).toBeVisible();
  await issue.fill('15.3.26');
  await issue.blur();
  await expect(issue).toHaveValue('15.03.2026');

  // Line 1: 12,00 gross at 20 % (chip), the category by searching, the tax code from the list.
  const lines = page.getByTestId('amount-line');
  const first = lines.nth(0);
  await first.getByLabel('Betrag laut Beleg').fill('12,00');
  await first.getByRole('button', { name: '20 %' }).click();
  const category = first.getByRole('combobox', { name: 'Kategorie' });
  await category.fill(expenseName.slice(0, 4));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(category).toHaveValue(expenseName);
  await expect(first.getByTestId('line-result')).toContainText(/Netto 10,00\s€ · Steuer 2,00\s€ · Brutto 12,00\s€/u);

  // The linked pair: typing the tax gives the rate, typing the rate gives the tax.
  const tax = first.locator('input[id$="-tax"]');
  await tax.fill('2,00');
  await expect(first.getByLabel(/Steuersatz in %/u)).toHaveValue('20');
  await first.getByLabel(/Steuersatz in %/u).fill('10');
  await expect(tax).toHaveValue(/1,09/u);
  await first.getByRole('button', { name: '20 %' }).click();
  await expect(tax).toHaveValue(/2,00/u);

  // A bare 1.234 is ambiguous and refused with a hint.
  await first.getByLabel('Betrag laut Beleg').fill('1.234');
  await expect(first.getByText(/Nicht eindeutig/u)).toBeVisible();
  await first.getByLabel('Betrag laut Beleg').fill('12,00');

  // Line 2: other rate, net.
  await page.getByRole('button', { name: 'Zeile hinzufügen' }).click();
  const second = lines.nth(1);
  await second.getByLabel('Betrag laut Beleg').fill('5,50');
  await second.getByRole('button', { name: '10 %' }).click();
  const category2 = second.getByRole('combobox', { name: 'Kategorie' });
  await category2.fill(expenseName.slice(0, 4));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  // The chip chose the tax code that goes with the rate.
  await expect(second.getByLabel('Steuercode')).not.toHaveValue('');

  // Totals are text, the sums of the lines, from the server.
  await expect(page.getByTestId('total-net')).toContainText(/15,00\s€/u);
  await expect(page.getByTestId('total-tax')).toContainText(/2,50\s€/u);
  await expect(page.getByTestId('total-gross')).toContainText(/17,50\s€/u);
  await expect(page.getByTestId('totals').locator('input')).toHaveCount(0);
  await captureScreen(page, '24-review-amounts');

  // Save with Ctrl+S, reload: it is all there.
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('review-form').getByLabel('Lieferant', { exact: true })).toHaveValue('Bürobedarf Hofer GmbH');
  await expect(page.getByTestId('amount-line')).toHaveCount(2);
  await expect(page.getByTestId('total-gross')).toContainText(/17,50\s€/u);

  // Ready.
  await page.getByTestId('mark-ready').click();
  await expect(page.locator('.status-r-ready')).toBeVisible();
  await captureScreen(page, '25-review-ready');
});

test('booking: payment date and account, the draft and its warnings before posting, post, the entry, the journal and back', async () => {
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Leistungsdatum')).toHaveValue('15.03.2026');
  await dialog.getByLabel('Bezahlt am').fill('20.3.2026');
  // The booking text starts as supplier and number; a changed one is the text of the entry.
  await expect(dialog.getByLabel('Buchungstext (freiwillig)')).toHaveValue('Bürobedarf Hofer GmbH 2026-0042');
  await dialog.getByLabel('Buchungstext (freiwillig)').fill('Büromaterial für das Frühjahr');
  await captureScreen(page, '26-book-form', { fullPage: false });
  await dialog.getByRole('radio', { name: /Bank/u }).check();
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();

  // The preview: a draft with its lines, before anything is posted.
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  await expect(dialog.getByRole('table', { name: 'Buchungszeilen' })).toBeVisible();
  await captureScreen(page, '27-book-preview', { fullPage: false });
  // Another receipt waits for review, so the main button reads "Buchen und weiter"; this test looks at the done step.
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await captureScreen(page, '28-book-done', { fullPage: false });
  await dialog.getByRole('link', { name: 'Buchung im Journal ansehen' }).click();

  // The journal entry carries a link back to its receipt.
  await expect(page.getByRole('heading', { level: 1, name: /^Buchung \d+/u })).toBeVisible();
  await page.getByRole('link', { name: 'Beleg öffnen' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Bürobedarf Hofer GmbH');

  // Frozen: read-only, with the reason and the link to its entry.
  await expect(page.locator('.status-r-booked')).toBeVisible();
  await expect(page.getByText('Gebucht: nicht mehr änderbar')).toBeVisible();
  await expect(page.getByTestId('receipt-entries').getByRole('link')).toContainText(/Buchung \d+/u);
  await expect(page.getByTestId('review-form').getByLabel('Lieferant', { exact: true })).toBeDisabled();
  await captureScreen(page, '29-review-frozen');

  // The journal, newest first, with the amount from the list and the receipt link in the row.
  await page.goto('/journal');
  const row = page.getByRole('row', { name: /Büromaterial für das Frühjahr/u });
  await expect(row).toContainText(/17,50\s€/u);
  await expect(row.getByRole('link', { name: 'Beleg ansehen' })).toBeVisible();
  await captureScreen(page, '30-journal-with-receipt');
});

test('reject with a reason, find it under Abgelehnt, open it again', async () => {
  await page.goto('/receipts');
  await page.getByRole('link', { name: /kassabon\.png/u }).click();
  // An image is shown from a blob, fitted to the pane.
  await expect(page.getByRole('img', { name: /Bild kassabon\.png/u })).toBeVisible();
  await captureScreen(page, '31-review-image');
  await page.getByTestId('reject').click();
  const dialog = page.getByRole('dialog', { name: 'Beleg ablehnen' });
  await dialog.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(dialog.getByText('Bitte füllen Sie dieses Feld aus.')).toBeVisible();
  await dialog.getByLabel('Begründung').fill('Gehört nicht zum Unternehmen: ein privater Einkauf, der versehentlich mit den anderen Belegen fotografiert und hochgeladen wurde');
  await dialog.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(page.getByText('Gehört nicht zum Unternehmen')).toBeVisible();
  await expect(page.locator('.status-r-rejected')).toBeVisible();
  await captureScreen(page, '32-review-rejected');
  await page.getByRole('link', { name: /‹ Belege/u }).click();
  await expect(page).toHaveURL(/status=rejected/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(1);
  await expect(page.locator('[data-receipt-row]').getByTestId('rejected-reason')).toContainText('Gehört nicht zum Unternehmen');
  await captureScreen(page, '32b-receipts-rejected');
  await page.locator('[data-receipt-row]').first().click();
  await page.getByTestId('reopen').click();
  await expect(page.locator('.status-r-inbox')).toBeVisible();
});

test('keyboard only: from the list to a booked receipt and on to the next', async () => {
  // A receipt to work through.
  await owner.command('receipt.capture', { fileName: 'tastatur.pdf', contentBase64: makePdf(['Tastatur Test GmbH', 'Rechnung T-1', 'Gesamt 24,00 EUR']).toString('base64') });
  await page.goto('/journal');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('g');
  await page.keyboard.press('r');
  await expect(page).toHaveURL(/\/receipts/u);
  // A person tabs once the list is there; tabbing earlier walks past the row before it is rendered.
  await expect(page.getByRole('link', { name: /tastatur\.pdf/u })).toBeVisible();
  await tabsTo(page, (name) => /tastatur\.pdf/u.test(name));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review-form')).toBeVisible();

  await tabsTo(page, (name) => name.startsWith('Lieferant'));
  await page.keyboard.type('Tastatur Test GmbH');
  await tabsTo(page, (name) => name.startsWith('Belegdatum'));
  await page.keyboard.type('0204');
  await tabsTo(page, (name) => name.startsWith('Kategorie'));
  await page.keyboard.type(expenseName.slice(0, 4));
  // Enter chooses only an option that is shown (the accounts may still be loading).
  await expect(page.getByRole('listbox', { name: 'Kategorie' }).getByRole('option').first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await tabsTo(page, (name) => name.startsWith('Betrag laut Beleg'));
  await page.keyboard.type('24,00');
  await tabsTo(page, (name) => name === '20 %');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('line-result').first()).toContainText(/Netto 20,00\s€/u);
  await expect(page.getByLabel('Steuercode').first()).not.toHaveValue('');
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
  // "Buchen und weiter" posts and goes on to the next receipt that needs work (the reopened one), which says what was booked.
  await expect(dialog.getByTestId('post-entry')).toHaveText('Buchen und weiter');
  const bookedUrl = page.url();
  await dialog.getByTestId('post-entry').focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(bookedUrl);
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByTestId('review-form')).toBeVisible();
  await expect(page.getByTestId('just-booked')).toContainText(/Der vorige Beleg .* wurde gebucht, Buchung Nr\. \d+\./u);
});

test('unsaved changes are not lost silently', async () => {
  await page.goto('/receipts');
  await page.locator('[data-receipt-row]').first().click();
  await page.getByTestId('review-form').getByLabel('Lieferant', { exact: true }).fill('Geänderter Name');
  await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Journal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nicht gespeicherte Änderungen' });
  await expect(dialog).toBeVisible();
  await captureScreen(page, '33-leave-guard', { fullPage: false });
  await dialog.getByRole('button', { name: 'Hierbleiben' }).click();
  await expect(page.getByTestId('review-form').getByLabel('Lieferant', { exact: true })).toHaveValue('Geänderter Name');
  await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Journal' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern und gehen' }).click();
  await expect(page).toHaveURL(/\/journal$/u);
});

// The e2e server has no exchange-rate source wired (the harness does what `MARIE_FX_FETCH=off` does in `pnpm server`): nothing
// is fetched, the rate is typed.
test('foreign currency: a USD receipt with reverse charge is booked with the paid Euro amount and a rate typed by hand', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'usd-abo.pdf', contentBase64: makePdf(['Cloud Tools Inc.', 'Invoice INV-4711', 'Total 100.00 USD']).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id,
    kind: 'invoice',
    supplierName: 'Cloud Tools Inc.',
    documentNumber: 'INV-4711',
    issueDate: '2026-03-10',
    currency: 'EUR',
    netTotal: 100_00,
    taxTotal: 0,
    grossTotal: 100_00,
    lines: [{ description: 'Subscription', accountId: expenseId, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 100_00, tax: 0 }],
  });

  // Rates stored beforehand (the e2e server fetches none): the supply day and the payment day.
  await owner.command('fx_rate.set', { currency: 'USD', date: '2026-03-10', rate: '1.1' });
  await owner.command('fx_rate.set', { currency: 'USD', date: '2026-03-20', rate: '1.0850' });

  // The currency is set on the review page: the amounts follow it, and it is saved with the receipt.
  await page.goto(`/receipts/${id}`);
  await page.getByLabel('Währung').fill('usd');
  await expect(page.getByTestId('total-gross')).toContainText(/100,00\s\$/u);
  await page.getByTestId('mark-ready').click();
  await expect(page.locator('.status-r-ready')).toBeVisible();
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('book-foreign')).toContainText('Europäischen Zentralbank');
  await dialog.getByLabel('Bezahlt am').fill('20.3.2026');
  // The link to the bank page is gone where the dialog searches the bank movements itself.
  await expect(dialog.getByRole('radio', { name: /Andere Kontobewegung suchen/u })).toBeVisible();
  await expect(dialog.getByTestId('book-fx-bank-hint')).toHaveCount(0);

  // The rate of the supply day (10.3.) with the tax base that follows, and a suggestion for the paid amount from the payment day (20.3.).
  const vatLine = dialog.getByTestId('book-fx-vat-line');
  await expect(vatLine).toContainText('1 EUR = 1,1000 USD');
  await expect(vatLine).toContainText('von Hand eingegeben');
  await expect(dialog.getByTestId('book-fx-tax-base')).toContainText(/90,91\s€/u);
  const suggestion = dialog.getByTestId('book-fx-suggestion');
  await expect(suggestion).toContainText('Nach dem von Hand eingegebenen Kurs vom 20.03.2026 wären das');
  await expect(suggestion).toContainText(/92,17\s€/u);
  await expect(suggestion).toContainText('Kontoauszug');
  await expect(dialog.getByLabel('Bezahlter Betrag in EUR')).toHaveValue('');
  await suggestion.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog.getByLabel('Bezahlter Betrag in EUR')).toHaveValue('92,17');
  await dialog.getByLabel('Bezahlter Betrag in EUR').fill('');

  // The paid amount is required.
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByText('Bitte geben Sie den bezahlten Betrag ein.')).toBeVisible();
  await dialog.getByLabel('Bezahlter Betrag in EUR').fill('92,50');
  await expectAccessible(page, 'booking dialog with the rate line and the suggestion');
  await dialog.getByText('Kurs für die Umsatzsteuer selbst eingeben').click();
  await dialog.getByLabel('Kurs (USD für 1 EUR)').fill('1,0800');
  await expect(vatLine).toContainText('1 EUR = 1,0800 USD');
  await expect(dialog.getByTestId('book-fx-tax-base')).toContainText(/92,59\s€/u);
  await captureScreen(page, '31-book-foreign-form', { fullPage: false });
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();

  // The preview shows both: the document in its currency with the rate, and what was paid.
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  const block = dialog.getByTestId('fx-block');
  await expect(block.getByTestId('fx-document')).toContainText(/100,00\s\$/u);
  await expect(block.getByTestId('fx-vat-rate')).toContainText('1 EUR = 1,0800 USD');
  await expect(block.getByTestId('fx-vat-rate')).toContainText('von Hand eingegeben');
  await expect(block.getByTestId('fx-paid')).toContainText(/92,50\s€/u);
  await expect(block.getByTestId('fx-implied-rate')).toContainText('1 EUR = 1,08108108 USD');
  await expect(dialog.getByTestId('line-original').first()).toContainText(/100,00\s\$/u);
  await captureScreen(page, '32-book-foreign-preview', { fullPage: false });
  // With another receipt waiting the main button goes on to it; this test stays on the done step ("Nur buchen" exists only then).
  await (dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry'))).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  // The booked receipt keeps the conversion.
  await expect(page.locator('.status-r-booked')).toBeVisible();
  const fx = page.getByTestId('fx-block');
  await expect(fx.getByTestId('fx-paid')).toContainText(/92,50\s€/u);
  await expect(fx.getByTestId('fx-vat-rate')).toContainText('von Hand eingegeben');
  await expect(fx).toContainText('Darum weichen die beiden Beträge in EUR voneinander ab');
  await expectAccessible(page, 'booked foreign-currency receipt');
  await captureScreen(page, '33-review-foreign-booked');
});

test('phone: the review has two tabs, document and fields', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/receipts');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-20-inbox');
  await page.locator('[data-receipt-row]').first().click();
  const documentTab = page.getByRole('tab', { name: 'Dokument' });
  const fieldsTab = page.getByRole('tab', { name: 'Felder' });
  await expect(fieldsTab).toHaveAttribute('aria-selected', 'true');
  await captureScreen(page, 'phone-23-review-fields');
  await documentTab.click();
  await expect(page.getByRole('region', { name: /Dokument/u }).first()).toBeVisible();
  await captureScreen(page, 'phone-24-review-document');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await fieldsTab.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(documentTab).toBeFocused();
  await expectAccessible(page, 'review on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});


test('e-invoice: an uploaded CII file arrives with its values proposed and the note where they come from', async () => {
  await page.goto('/receipts');
  await page.getByTestId('file-input').setInputFiles([{ name: 'e-rechnung-gamma.xml', mimeType: 'application/xml', buffer: makeCiiXml('GAMMA-2026-7') }]);
  await expect(page.getByTestId('uploads').getByText('Neu im Eingang')).toHaveCount(1);
  await page.getByTestId('uploads').getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);

  await expect(page.getByText('Aus der E-Rechnung gelesen')).toBeVisible();
  await expect(page.getByTestId('extraction-from')).toContainText('CII / ZUGFeRD · Factur-X');
  const fields = page.getByTestId('review-form');
  await expect(fields.getByLabel('Lieferant', { exact: true })).toHaveValue('Papier Gamma GmbH');
  await expect(fields.getByLabel('UID-Nummer des Lieferanten')).toHaveValue('ATU33333333');
  await expect(fields.getByLabel('Belegnummer')).toHaveValue('GAMMA-2026-7');
  await expect(fields.getByLabel('Belegdatum')).toHaveValue('10.06.2026');
  const line = page.getByTestId('amount-line').first();
  await expect(line.getByTestId('line-result')).toContainText(/Netto 100,00\s€ · Steuer 20,00\s€ · Brutto 120,00\s€/u);
  // Nothing is decided for the person: no category yet, and the receipt waits for review.
  await expect(line.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('');
  await page.goto('/receipts?status=needs_review');
  await expect(page.getByRole('link', { name: /Papier Gamma GmbH/u })).toBeVisible();
});

test('rules over the text of a PDF: without a model, an uploaded invoice arrives with its values proposed and the note says where they come from', async () => {
  const textPdf = makePdf(['Papier Delta GmbH', 'UID ATU44444444', 'Rechnungsnummer: DELTA-2026-9', 'Rechnungsdatum: 12.06.2026', 'Nettobetrag 100,00 EUR', 'USt 20 % 20,00 EUR', 'Gesamtbetrag 120,00 EUR']);
  await page.goto('/receipts');
  await page.getByTestId('file-input').setInputFiles([{ name: 'rechnung-delta.pdf', mimeType: 'application/pdf', buffer: textPdf }]);
  await expect(page.getByTestId('uploads').getByText('Gelesen, jetzt unter „Zu prüfen“')).toHaveCount(1);
  await captureScreen(page, '38-rules-upload');
  await page.getByTestId('uploads').getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);

  // No model is set up; the rules read the text layer on the server.
  await expect(page.getByText('Aus dem Text des PDFs gelesen')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('extraction-from')).toContainText('Nichts hat den Server verlassen');
  await expect(page.getByTestId('extraction-from')).toContainText('kein Modell');
  const fields = page.getByTestId('review-form');
  await expect(fields.getByLabel('Belegnummer')).toHaveValue('DELTA-2026-9');
  await expect(fields.getByLabel('Belegdatum')).toHaveValue('12.06.2026');
  await expect(fields.getByLabel('UID-Nummer des Lieferanten')).toHaveValue('ATU44444444');
  // The supplier's name is never taken from the guess of the reader: nothing in the books knows this supplier.
  await expect(fields.getByLabel('Lieferant', { exact: true })).toHaveValue('');
  await expect(page.getByTestId('amount-line').first().getByTestId('line-result')).toContainText(/Brutto 120,00\s€/u);
  await captureScreen(page, '39-rules-review');

  // The totals area (nothing of this is saved): the sums next to what the document states.
  const totals = page.getByTestId('totals');
  await expect(page.getByTestId('total-gross')).toContainText(/120,00\s€/u);
  await expect(page.getByTestId('totals-match').or(page.getByTestId('totals-unsure'))).toBeVisible();
  await totals.scrollIntoViewIfNeeded();
  await captureScreen(page, 'totals-1-match', { fullPage: false, settle: () => totals.scrollIntoViewIfNeeded() });
  const line = page.getByTestId('amount-line').first();
  await line.getByLabel('Betrag laut Beleg').fill('96,00');
  await expect(page.getByTestId('totals-differ')).toContainText(/Es fehlen 24,00\s€/u);
  await expect(page.getByTestId('document-gross')).toContainText(/120,00\s€/u);
  const intoView = () => page.getByTestId('totals-drop').evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await intoView();
  await captureScreen(page, 'totals-2-differs', { fullPage: false, settle: intoView });
  await page.setViewportSize({ width: 360, height: 740 });
  await intoView();
  await captureScreen(page, 'phone-totals-2-differs', { fullPage: false, settle: intoView });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await line.getByLabel('Betrag laut Beleg').fill('120,00');
  await line.getByLabel('Steuercode').selectOption('AT:vat.input.none');
  await expect(totals).toContainText('Die Umsatzsteuer dieses Belegs wird nicht abgezogen.');
  await expect(page.getByTestId('total-tax')).toContainText(/0,00\s€/u);
  await expect(page.getByTestId('total-gross')).toContainText(/120,00\s€/u);
  await totals.scrollIntoViewIfNeeded();
  await captureScreen(page, 'totals-4-not-deducted', { fullPage: false, settle: () => totals.scrollIntoViewIfNeeded() });
  // Leave without saving: later tests find the receipt as it was read.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByTestId('total-gross')).toContainText(/120,00\s€/u);

  // The note does not claim that nothing can be read.
  await expect(page.getByText('Das Dokument wurde noch nicht gelesen')).toHaveCount(0);
  await page.goto('/receipts?status=needs_review');
  await expect(page.getByRole('link', { name: /rechnung-delta\.pdf|DELTA-2026-9/u })).toBeVisible();
});

test('model proposal: the note and the marks on the fields (the answer of receipt.get is a model run; no model is started)', async () => {
  await page.goto('/receipts');
  await page.getByTestId('file-input').setInputFiles([{ name: 'e-rechnung-delta.xml', mimeType: 'application/xml', buffer: makeCiiXml('DELTA-2026-8') }]);
  await expect(page.getByTestId('uploads').getByText('Neu im Eingang')).toHaveCount(1);
  const field = (name: string, level: string, reasons: string[]) => ({ name, confidence: level === 'supported' ? 0.95 : 0.4, level, reasons, unchanged: true });
  // The server side of the model is tested with a mock Ollama in packages/server; here the page gets the answer such a run leads to.
  await page.route('**/api/commands/receipt.get', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    body['extraction'] = {
      method: 'model',
      outcome: 'applied',
      provider: 'ollama',
      model: 'qwen-vision:7b',
      modelDigest: null,
      pipelineVersion: 'p',
      durationMs: 1000,
      problems: [{ code: 'nothing_found', message: 'x' }],
      fields: [
        field('supplierName', 'supported', ['grounded', 'role_confirmed']),
        field('supplierVatId', 'check', ['format_invalid']),
        field('documentNumber', 'doubt', ['not_grounded', 'role_conflict']),
        field('issueDate', 'check', ['role_unknown']),
        field('lines', 'check', ['arithmetic_failed']),
        field('grossTotal', 'doubt', ['arithmetic_failed']),
      ],
      createdAt: '2026-12-02T10:00:00.000Z',
    };
    body['extractionState'] = { providerOn: true, provider: 'ollama', model: 'qwen-vision:7b', setting: 'ollama' as const, jobRunning: false };
    await route.fulfill({ response, json: body });
  });
  await page.getByTestId('uploads').getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);

  await expect(page.getByText('Von einem lokalen Modell gelesen')).toBeVisible();
  await expect(page.getByTestId('extraction-from')).toContainText('qwen-vision:7b');
  await expect(page.getByTestId('extraction-look')).toContainText('Bitte prüfen Sie 5 Felder.');
  await expect(page.getByTestId('extraction-problems')).toContainText('Im Dokument wurde kein Wert gefunden.');

  const form = page.getByTestId('review-form');
  const supplier = form.getByLabel('Lieferant', { exact: true });
  await expect(supplier).toHaveAccessibleDescription(/Im Dokument gefunden/u);
  await expect(form.getByLabel('UID-Nummer des Lieferanten')).toHaveAccessibleDescription(/Bitte prüfen.*Schreibweise ist nicht gültig/u);
  await expect(form.getByLabel('Belegnummer')).toHaveAccessibleDescription(/Unsicher.*Nicht im Text des Dokuments gefunden/u);
  await expect(page.getByTestId('lines-mark')).toContainText('Bitte prüfen');
  await expect(page.locator('#amounts-info')).toContainText('Die Summen gehen nicht auf.');
  await expect(page.getByTestId('field-mark')).toHaveCount(6);
  // As on the phone below: the window is as tall as the form, so that no control lies half under the sticky bar.
  await captureScreen(page, '34-review-model-marks', {
    settle: async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const tall = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 1280, height: Math.min(Math.max(tall + 40, 800), 4000) });
    },
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  // The reason stands behind the "i" beside the label, in sight only while it is open.
  const why = form.getByRole('button', { name: 'Erklärung zu: UID-Nummer des Lieferanten' });
  await why.click();
  await expect(page.locator('.info-tip-bubble')).toContainText('Schreibweise ist nicht gültig');
  await page.keyboard.press('Escape');
  await expect(page.locator('.info-tip-bubble')).toHaveCount(0);
  await expect(why).toBeFocused();

  // An edit takes the mark of that field away; restoring the text brings it back.
  await supplier.press('End');
  await supplier.pressSequentially('X');
  await expect(page.getByTestId('field-mark')).toHaveCount(5);
  await expect(supplier).not.toHaveAccessibleDescription(/Im Dokument gefunden/u);
  await supplier.press('Backspace');
  await expect(page.getByTestId('field-mark')).toHaveCount(6);

  // A phone: no sideways scrolling, the marks wrap.
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(page.getByRole('tab', { name: 'Felder' })).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await form.getByRole('button', { name: 'Erklärung zu: Leistungszeitraum bis' }).click();
  await expect(page.locator('.info-tip-bubble')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  // The sticky bar covers what scrolls under it, and a half-covered field fails the target-size check. Which field that
  // is depends on the height of everything above it (in some full runs it was the tax code of a line, 2026-12-10 to
  // 2026-12-19), so the window is made as tall as the form: the check is about the width of a phone.
  await captureScreen(page, 'phone-34-review-model-marks', {
    settle: async () => {
      await page.setViewportSize({ width: 360, height: 740 });
      const tall = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 360, height: Math.min(Math.max(tall + 40, 740), 4000) });
    },
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.unroute('**/api/commands/receipt.get');
});

test('income receipt: uploaded as Einnahme, marked and filtered in the list, reviewed with an income category and 20 %, booked as received', async () => {
  const accounts = await owner.command<{ accounts: { kind: string; name: string }[] }>('account.list', { activeOnly: true });
  const incomeName = (accounts.accounts.find((account) => account.kind === 'income') as { name: string }).name;
  const payoutPdf = makePdf(['Plattform Ltd', 'Auszahlungsabrechnung GS-2026-7 vom 10.04.2026', 'Summe 12,00 EUR inkl. 20 % USt']);

  await page.goto('/receipts');
  // Without dragging, a second button says that the file is income.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('upload-income').click()]);
  await chooser.setFiles([{ name: 'auszahlung-plattform.pdf', mimeType: 'application/pdf', buffer: payoutPdf }]);
  const uploads = page.getByTestId('uploads');
  await expect(uploads.getByText('Gelesen, jetzt unter „Zu prüfen“')).toBeVisible();
  await expect(uploads).toContainText('Einnahme');
  await captureScreen(page, '34-income-upload');

  // The list: the income row carries a mark; the filter keeps it in the address. The rules of ADR-0060 read the text of the PDF, so it waits under "Zu prüfen".
  await page.getByRole('tab', { name: 'Zu prüfen' }).click();
  await expect(page.getByTestId('income-mark')).toHaveCount(1);
  await openFilterPanel(page);
  await page.getByLabel('Anzeigen', { exact: true }).selectOption('income');
  await expect(page).toHaveURL(/dir=income/u);
  await expect(page.locator('[data-receipt-row]')).toHaveCount(1);
  await page.getByLabel('Anzeigen', { exact: true }).selectOption('expense');
  await expect(page).toHaveURL(/dir=expense/u);
  await expect(page.getByTestId('income-mark')).toHaveCount(0);
  await page.getByLabel('Anzeigen', { exact: true }).selectOption('');
  await expect(page).not.toHaveURL(/dir=/u);

  // Review: the kinds, the issuer, income categories, 20 % from the output codes.
  await page.getByRole('tab', { name: 'Zu prüfen' }).click();
  await page.locator('[data-receipt-row]').filter({ has: page.getByTestId('income-mark') }).click();
  await expect(page.getByTestId('direction-value')).toHaveText('Einnahme');
  const fields = page.getByTestId('review-form');
  await expect(fields.getByLabel('Aussteller', { exact: true })).toBeVisible();
  await expect(fields.getByLabel('Lieferant', { exact: true })).toHaveCount(0);
  await fields.getByLabel('Art des Belegs').selectOption({ label: 'Gutschrift statt Rechnung' });
  const kindInfo = page.getByRole('button', { name: 'Erklärung zu: Art des Belegs' });
  await kindInfo.click();
  await expect(page.locator('.info-tip-bubble')).toContainText('§ 11 Abs 7 und 8 UStG');
  await page.keyboard.press('Escape');
  await expect(page.locator('.info-tip-bubble')).toHaveCount(0);
  await fields.getByLabel('Aussteller', { exact: true }).fill('Plattform Ltd');
  await fields.getByLabel('Belegnummer').fill('GS-2026-7');
  await fields.getByLabel('Belegdatum').fill('10.4.2026');
  const line = page.getByTestId('amount-line').first();
  await line.getByLabel('Betrag laut Beleg').fill('12,00');
  await line.getByRole('button', { name: '20 %' }).click();
  const category = line.getByRole('combobox', { name: 'Kategorie' });
  await category.fill(incomeName.slice(0, 4));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(category).not.toHaveValue('');
  await expect(line.getByLabel('Steuercode')).not.toHaveValue('');
  await expect(line.getByTestId('line-result')).toContainText(/Netto 10,00\s€ · Steuer 2,00\s€ · Brutto 12,00\s€/u);
  await captureScreen(page, '35-income-review-lines');
  await page.getByTestId('direction-block').scrollIntoViewIfNeeded();
  await captureScreen(page, '35-income-review');
  await page.getByTestId('mark-ready').click();
  await expect(page.locator('.status-r-ready')).toBeVisible();

  // A phone: the review of an income receipt does not scroll sideways.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Felder' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('direction-value')).toHaveText('Einnahme');
  await expect(kindInfo).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-35-income-review');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();

  // Booking: the words speak of money received.
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Einnahmebeleg buchen' })).toBeVisible();
  await dialog.getByLabel('Erhalten am').fill('12.4.2026');
  await expect(dialog.getByText('Eingegangen auf')).toBeVisible();
  await dialog.getByRole('radio', { name: /Bank/u }).check();
  await captureScreen(page, '36-income-book', { fullPage: false });
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator('.status-r-booked')).toBeVisible();

});

test('income receipt in US dollars with 20 % tax: the tax stated in Euro is kept, the booking warns when it differs and books the converted tax', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const incomeId = (accounts.accounts.find((account) => account.kind === 'income') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'auszahlung-usd.pdf',
    contentBase64: makePdf(['Platform Inc.', 'Payout statement PAY-2026-9', 'Total 120.00 USD incl. 20.00 USD VAT']).toString('base64'),
    direction: 'income',
  });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id,
    kind: 'other',
    supplierName: 'Platform Inc.',
    documentNumber: 'PAY-2026-9',
    issueDate: '2026-04-10',
    currency: 'USD',
    netTotal: 100_00,
    taxTotal: 20_00,
    grossTotal: 120_00,
    lines: [{ description: 'Payout', accountId: incomeId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
  });

  // Review: the field for the tax the document states in Euro, with its one-line hint.
  await page.goto(`/receipts/${id}`);
  const stated = page.getByLabel('Steuerbetrag in Euro laut Dokument');
  await expect(stated).toBeVisible();
  await expect(page.getByTestId('review-form')).toContainText('warnt, wenn beide voneinander abweichen');
  await stated.fill('15,00');
  await stated.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await captureScreen(page, '37-income-foreign-review', { fullPage: false });
  await page.getByTestId('save').click();
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Steuerbetrag in Euro laut Dokument')).toHaveValue('15,00');
  await page.getByTestId('mark-ready').click();
  await expect(page.locator('.status-r-ready')).toBeVisible();

  // Booking: the words of income, the day of receipt as the day of the rate (cash-basis VAT), a rate typed by hand.
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Einnahmebeleg buchen' })).toBeVisible();
  await dialog.getByLabel('Erhalten am').fill('20.4.2026');
  await expect(dialog.getByTestId('book-fx-rate-day')).toContainText('Tag des Zahlungseingangs');
  await expect(dialog.getByLabel('In EUR gutgeschriebener Betrag')).toBeVisible();
  await dialog.getByLabel('In EUR gutgeschriebener Betrag').fill('96,00');
  await dialog.getByText('Kurs für die Umsatzsteuer selbst eingeben').click();
  await dialog.getByLabel('Kurs (USD für 1 EUR)').fill('1,25');
  await expect(dialog.getByTestId('book-fx-tax-base')).toContainText(/80,00\s€/u);
  await expectAccessible(page, 'booking dialog of an income receipt in a foreign currency');
  await captureScreen(page, '38-income-foreign-book', { fullPage: false });
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();

  // The preview: the warning with both amounts, the entry with the converted tax, what was credited.
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  await expect(dialog.getByTestId('book-warnings')).toContainText(/15,00\s€/u);
  await expect(dialog.getByTestId('book-warnings')).toContainText(/16,00\s€/u);
  const block = dialog.getByTestId('fx-block');
  await expect(block.getByTestId('fx-paid')).toContainText(/96,00\s€/u);
  await expect(block.getByTestId('fx-vat-rate')).toContainText('1 EUR = 1,2500 USD');
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator('.status-r-booked')).toBeVisible();
  await expect(page.getByTestId('fx-block').getByTestId('fx-paid')).toContainText(/96,00\s€/u);
});

