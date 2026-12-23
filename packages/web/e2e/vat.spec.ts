/**
 * The VAT return in a real browser: two receipts booked in July 2026, the overview, the period with its drill-down to the entry
 * and the receipt, prepare, export (a download that parses as XML), mark as submitted, the lock (a booking and a reversal into July
 * are refused in plain words), start a correction, a drift, a keyboard-only pass, and a phone. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openCalendar, test } from './fixtures.ts';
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
const entries: Record<string, string> = {};
const receipts: Record<string, string> = {};

/** A receipt that goes through the real commands: captured, filled in, ready, booked as a draft and (by default) posted. */
async function bookReceipt(name: string, options: { net: number; tax: number; paymentDate: string; post?: boolean }): Promise<{ receiptId: string; entryId: string }> {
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
  if (options.post !== false) await owner.command('journal.post', { id: booked.entry.id });
  return { receiptId: id, entryId: booked.entry.id };
}

const today = (): string => {
  const now = new Date();
  return `${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()}`;
};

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
  const first = await bookReceipt('Bürobedarf Hofer', { net: 10_000, tax: 2000, paymentDate: '2026-07-10' });
  const second = await bookReceipt('Druckerei Wolf', { net: 5000, tax: 1000, paymentDate: '2026-07-15' });
  Object.assign(entries, { first: first.entryId, second: second.entryId });
  Object.assign(receipts, { first: first.receiptId, second: second.receiptId });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('overview: the periods of the year with their state', async () => {
  await page.goto('/vat?year=2026');
  await expect(page.getByRole('heading', { name: 'Umsatzsteuer', level: 1 })).toBeVisible();
  await expect(page.getByTestId('vat-frequency')).toContainText('monatlich');
  const table = page.getByRole('table', { name: 'Meldezeiträume des Jahres' });
  await expect(table.getByRole('row')).toHaveCount(13);
  const july = table.getByRole('row', { name: /Juli 2026/u });
  await expect(july).toContainText('Zahlen vorhanden');
  await expect(july).toContainText(/Guthaben 30,00\s€/u);
  await expect(table.getByRole('row', { name: /August 2026/u })).toContainText('Nichts gebucht');
  // The "Hinweise" cell is a real table cell in every row, so the row dividers run through the whole table.
  const cells = await table.getByTestId('notes-cell').evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display));
  expect(cells).toHaveLength(12);
  expect(new Set(cells)).toEqual(new Set(['table-cell']));
  const borders = await table.locator('tbody tr').evaluateAll((rows) => rows.slice(0, -1).map((row) => Array.from(row.children).map((cell) => getComputedStyle(cell).borderBottomWidth)));
  for (const row of borders) expect(new Set(row), 'every cell of a row has the same divider').toEqual(new Set(['1px']));
  await captureScreen(page, '40-vat-overview');
  await page.getByRole('radio', { name: 'Quartale' }).check();
  await expect(page.getByRole('table', { name: 'Meldezeiträume des Jahres' }).getByRole('row')).toHaveCount(5);
  await expect(page.getByRole('row', { name: /3\. Quartal 2026/u })).toContainText('Zahlen vorhanden');
  await page.getByRole('radio', { name: 'Monate' }).check();
});

test('period: the figures, the drill-down to the entry and the receipt, the estimate', async () => {
  await page.goto('/vat?year=2026');
  await page.getByRole('link', { name: 'Juli 2026 öffnen' }).click();
  await expect(page.getByRole('heading', { name: 'Juli 2026', level: 1 })).toBeVisible();
  const lines = page.getByTestId('vat-lines');
  await expect(lines.locator('tr[data-line="060"]')).toContainText(/30,00\s€/u);
  await lines.locator('tr[data-line="060"]').getByRole('button', { name: /2 Buchungen ansehen/u }).click();
  const drill = page.getByRole('region', { name: 'Buchungen hinter Kz 060' });
  await expect(drill.getByRole('row')).toHaveCount(3);
  await expect(drill.getByText('Vorsteuer · Steuer').first()).toBeVisible();
  const estimate = page.getByTestId('vat-estimate');
  await expect(estimate).toContainText('Schätzung');
  await expect(estimate).toContainText('Voraussichtliches Guthaben');
  await captureScreen(page, '41-vat-period-figures');

  // From a figure to its booking, and from the booking to the receipt.
  await drill.getByRole('link', { name: /Buchung \d+/u }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: /^Buchung \d+/u })).toBeVisible();
  await page.getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/Hofer|Wolf/u);
});

test('prepare, export as a file that parses as XML, mark as submitted', async () => {
  await page.goto('/vat/month/2026/7');
  await expect(page.getByRole('heading', { name: 'Juli 2026', level: 1 })).toBeVisible();
  await page.getByTestId('prepare').click();
  await expect(page.getByText('Vorbereitet: Der Stand ist festgehalten.')).toBeVisible();
  await expect(page.locator('.status-v-prepared')).toBeVisible();
  await captureScreen(page, '42-vat-period-prepared');

  // Export: the tax number is asked for in the dialog; wrong format first.
  await page.getByTestId('export').click();
  const dialog = page.getByRole('dialog');
  await captureScreen(page, '43-vat-export-dialog', { fullPage: false });
  await dialog.getByLabel('Steuernummer').fill('12345');
  await dialog.getByRole('button', { name: 'Datei herunterladen' }).click();
  await expect(dialog.getByText('Bitte geben Sie genau neun Ziffern ein.')).toBeVisible();
  await dialog.getByLabel('Steuernummer').fill('12-345/6789');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Datei herunterladen' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.xml$/u);
  const { readFile } = await import('node:fs/promises');
  const content = await readFile((await file.path()) as string, 'utf8');
  const parsed = await page.evaluate((text) => {
    const document_ = new DOMParser().parseFromString(text, 'application/xml');
    return { error: document_.querySelector('parsererror') !== null, root: document_.documentElement.localName };
  }, content);
  expect(parsed.error).toBe(false);
  expect(parsed.root.length).toBeGreaterThan(0);
  expect(content).toContain('123456789');
  await expect(dialog.getByLabel('Steuernummer')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  // Marking says what it locks.
  await page.getByTestId('submit').click();
  const submit = page.getByRole('dialog');
  await expect(submit.getByText(/sperrt den Zeitraum/u)).toContainText('01.07.2026 bis 31.07.2026');
  await captureScreen(page, '44-vat-submit-dialog', { fullPage: false });
  // A date in a dialog: its calendar lies over the dialog, and Escape closes the calendar only.
  const submittedOn = submit.getByLabel('Eingereicht am');
  const calendar = await openCalendar(page, submittedOn, 'Eingereicht am');
  // Today at the latest: the last day shown is a later one, and no choice.
  await expect(calendar.locator('[data-day]').last()).toHaveAttribute('aria-disabled', 'true');
  await captureScreen(page, '44b-vat-submit-calendar', { fullPage: false, locales: ['de-AT'] });
  await page.keyboard.press('Escape');
  await expect(calendar).toHaveCount(0);
  await expect(submittedOn).toBeVisible();
  await submittedOn.fill(today());
  await submit.getByLabel('Referenz (optional)').fill('FO-4711');
  await submit.getByTestId('confirm-submit').click();
  await expect(page.getByText(/Als eingereicht markiert/u)).toBeVisible();
  await expect(page.locator('.status-v-submitted')).toContainText('Eingereicht');
  await captureScreen(page, '45-vat-period-submitted');
});

test('the lock: a booking into July is refused in plain words; a reversal does not change July', async () => {
  const third = await bookReceipt('Spätes Büro', { net: 2000, tax: 400, paymentDate: '2026-07-20', post: false });
  await page.goto(`/receipts/${third.receiptId}`);
  await page.getByTestId('open-draft').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText('Nicht gebucht').first()).toBeVisible();
  await expect(dialog.getByRole('alert').last()).toContainText('als eingereicht markiert');
  await expect(dialog.getByText(/Der Entwurf bleibt bestehen/u)).toBeVisible();
  await captureScreen(page, '46-booking-refused', { fullPage: false });
  await dialog.getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(dialog.getByRole('heading', { name: 'Beleg buchen' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();

  // A reversal dated in a later month keeps the tax point of the original: it is refused, July stays as submitted.
  const refused = await owner.attempt('journal.reverse', { id: entries['first'], entryDate: '2026-08-05' });
  expect(refused.status).toBe(422);
  expect(refused.body.error.code).toBe('period_filed');
  await page.goto('/vat/month/2026/7');
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="060"]')).toContainText(/30,00\s€/u);
  await expect(page.getByTestId('vat-compare')).toHaveCount(0);

  // The lock is said where the entry and its receipt are shown, with a link to the period.
  await page.goto(`/journal/${entries['first']}`);
  const lock = page.getByTestId('entry-lock');
  await expect(lock).toContainText('Juli 2026');
  await expect(lock).toContainText('kann nicht storniert werden');
  await captureScreen(page, '47-entry-locked');
  await lock.getByRole('link', { name: /Zum Zeitraum Juli 2026/u }).click();
  await expect(page.getByRole('heading', { name: 'Juli 2026', level: 1 })).toBeVisible();
  await page.goto(`/receipts/${receipts['first']}`);
  await expect(page.getByTestId('entry-lock-note').first()).toContainText('gesperrt (Zeitraum Juli 2026 eingereicht)');
});

test('start a correction: the period is open again, the state shows it', async () => {
  await page.goto('/vat/month/2026/7');
  await page.getByTestId('correct').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Der Zeitraum wird wieder frei/u)).toBeVisible();
  await captureScreen(page, '47-vat-correct-dialog', { fullPage: false });
  await dialog.getByTestId('confirm-correct').click();
  await expect(page.getByText('Korrektur begonnen. Der Zeitraum ist wieder frei.')).toBeVisible();
  await expect(page.locator('.status-v-correction')).toBeVisible();
  await captureScreen(page, '48-vat-period-correction');

  // Open again: the reversal is possible now and July changes.
  const reversal = await owner.attempt('journal.reverse', { id: entries['first'], entryDate: '2026-08-05' });
  expect(reversal.status).toBe(200);
  await page.reload();
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="060"]')).toContainText(/10,00\s€/u);
  await page.goto('/vat?year=2026');
  await expect(page.getByRole('row', { name: /Juli 2026/u })).toContainText('Korrektur begonnen');
  await captureScreen(page, '49-vat-overview-states');
});

test('drift: a booking after the preparation is shown against the stored state', async () => {
  await bookReceipt('August Papier', { net: 10_000, tax: 2000, paymentDate: '2026-08-12' });
  await page.goto('/vat/month/2026/8');
  await page.getByTestId('prepare').click();
  await expect(page.locator('.status-v-prepared')).toBeVisible();
  await bookReceipt('August Toner', { net: 5000, tax: 1000, paymentDate: '2026-08-14' });
  await page.reload();
  const compare = page.getByTestId('vat-compare');
  await expect(compare).toContainText('Seit der Vorbereitung hat sich etwas geändert');
  await expect(compare.getByRole('row', { name: /060/u })).toContainText(/20,00\s€/u);
  await expect(compare.getByRole('row', { name: /060/u })).toContainText(/30,00\s€/u);
  await expect(page.getByTestId('submit')).toBeDisabled();
  await captureScreen(page, '50-vat-period-drift');
  await page.goto('/vat?year=2026');
  await expect(page.getByRole('row', { name: /August 2026/u })).toContainText('Zahlen weichen ab');
});

test('problems: an entry the form cannot place is shown with what to do', async () => {
  const draft = await owner.attempt('journal.draft.create', {
    entryDate: '2026-09-10', description: 'Handbuchung mit fremdem Steuercode',
    lines: [
      { accountId: expenseId, amount: 1200, currency: 'EUR', tax: { code: 'AT:vat.gibt_es_nicht', rateBp: 2000, baseAmount: 1000, amount: 200, pointDate: '2026-09-10' } },
      { accountId: expenseId, amount: -1200, currency: 'EUR' },
    ],
  });
  test.skip(draft.status !== 200, 'the ledger refuses such an entry already');
  const posted = await owner.attempt('journal.post', { id: draft.body.id });
  test.skip(posted.status !== 200, 'the ledger refuses to post such an entry');
  await page.goto('/vat/month/2026/9');
  await expect(page.getByTestId('vat-errors')).toContainText('Was zu tun ist');
  await expect(page.getByTestId('prepare')).toBeDisabled();
  await captureScreen(page, '51-vat-period-problems');
});

test('keyboard only: the overview, a period, the drill-down, prepare, export', async () => {
  await page.goto('/journal');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('g');
  await page.keyboard.press('v');
  await expect(page).toHaveURL(/\/vat/u);
  await expect(page.getByRole('table', { name: 'Meldezeiträume des Jahres' })).toBeVisible();
  await tabsTo(page, (name) => name === 'August 2026 öffnen');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'August 2026', level: 1 })).toBeVisible();
  await expect(page.getByTestId('vat-lines')).toBeVisible();
  await tabsTo(page, (name) => /Buchung(en)? ansehen/u.test(name));
  await page.keyboard.press('Space');
  await expect(page.getByRole('region', { name: /Buchungen hinter Kz/u })).toBeVisible();
  await tabsTo(page, (name) => /Neu vorbereiten|^Vorbereiten$/u.test(name));
  // "Vorbereitet" stands there already from the tests before, so the sentence does not say that the new preparation
  // is done: in busy runs the export then named the old one, which the new one had discarded (2026-12-19). A person
  // sees the button busy; the test waits for the answer and for the page to have read the period again.
  const prepared = page.waitForResponse((response) => response.url().endsWith('/api/commands/vat_return.prepare'));
  await page.keyboard.press('Enter');
  expect((await prepared).ok()).toBe(true);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Vorbereitet: Der Stand ist festgehalten.')).toBeVisible();
  await tabsTo(page, (name) => name.startsWith('Datei exportieren'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.type('123456789');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  expect((await download).suggestedFilename()).toMatch(/\.xml$/u);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('filed in another system: record it, the period is locked and computes nothing, withdraw it', async () => {
  // A draft with VAT in October that is still waiting to be posted.
  const draft = await bookReceipt('Oktober Papier', { net: 3000, tax: 600, paymentDate: '2026-10-12', post: false });
  await page.goto('/vat/month/2026/10');
  await expect(page.getByRole('heading', { name: 'Oktober 2026', level: 1 })).toBeVisible();
  await expect(page.getByTestId('prepare')).toBeVisible();
  await page.getByTestId('record-external').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/sperrt dann den Zeitraum 01\.10\.2026 bis 31\.10\.2026 und berechnet dafür nichts/u)).toBeVisible();
  await captureScreen(page, '52-vat-record-external-dialog', { fullPage: false });
  await dialog.getByLabel('Eingereicht am').fill(today());
  await dialog.getByLabel('Referenz (optional)').fill('FO-ALT-10');
  await dialog.getByLabel('Notiz (optional)').fill('aus dem alten System');
  await dialog.getByTestId('confirm-record-external').click();

  // The period shows as filed elsewhere: no figures, no prepare, no export, no correction.
  await expect(page.getByText('Erfasst. Der Zeitraum ist gesperrt, MARIE berechnet dafür nichts.')).toBeVisible();
  const card = page.getByTestId('vat-external');
  await expect(card).toContainText('in einem anderen System eingereicht');
  await expect(card).toContainText('FO-ALT-10');
  await expect(page.locator('.status-v-external')).toBeVisible();
  for (const testId of ['prepare', 'export', 'submit', 'correct', 'vat-lines']) await expect(page.getByTestId(testId)).toHaveCount(0);
  await expectAccessible(page, 'VAT period filed in another system');
  await captureScreen(page, '53-vat-period-external');

  // The overview names it and shows no amount.
  await page.goto('/vat?year=2026');
  const october = page.getByRole('row', { name: /Oktober 2026/u });
  await expect(october).toContainText('In anderem System eingereicht');
  await expect(october).toContainText('Betrag unbekannt');

  // The lock is real, and said where the entry is shown (no "start a correction" for it).
  const refused = await owner.attempt('journal.post', { id: draft.entryId });
  expect(refused.status).toBe(422);
  expect(refused.body.error.code).toBe('period_filed');
  await page.goto(`/journal/${draft.entryId}`);
  await expect(page.getByTestId('entry-lock')).toContainText('in einem anderen System eingereicht');
  await expect(page.getByTestId('entry-lock')).not.toContainText('Korrektur');
  await captureScreen(page, '54-entry-locked-external');

  // Withdrawing needs a reason; the period is ordinary again and the draft can be posted. First a look at 360 px.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/vat/month/2026/10');
  await expect(page.getByTestId('vat-external')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page, 'VAT period filed in another system on a phone');
  await captureScreen(page, 'phone-42-vat-period-external');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('withdraw-external').click();
  const withdraw = page.getByRole('dialog');
  await withdraw.getByTestId('confirm-withdraw-external').click();
  await expect(withdraw.getByText('Bitte füllen Sie dieses Feld aus.')).toBeVisible();
  await withdraw.getByLabel('Begründung').fill('Falscher Monat');
  await withdraw.getByTestId('confirm-withdraw-external').click();
  await expect(page.getByText('Die Erfassung ist zurückgenommen. Der Zeitraum ist wieder frei.')).toBeVisible();
  await expect(page.getByTestId('vat-lines')).toBeVisible();
  await expect(page.getByTestId('record-external')).toBeVisible();
  expect((await owner.attempt('journal.post', { id: draft.entryId })).status).toBe(200);
});

test('phone: overview and period at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/vat?year=2026');
  await expect(page.getByRole('heading', { name: 'Umsatzsteuer', level: 1 })).toBeVisible();
  await captureScreen(page, 'phone-40-vat-overview');
  await page.goto('/vat/month/2026/7');
  await expect(page.getByTestId('vat-lines')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-41-vat-period');
  await expectAccessible(page, 'VAT period on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('line 020: the number of the § 6 Abs. 1 provision is asked for, stored with the prepared return and exported as VST', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const incomeId = (accounts.accounts.find((account) => account.kind === 'income') as { id: string }).id;
  const booked = await owner.command<{ entry: { id: string } }>('booking.record_income', {
    paymentDate: '2026-10-10', paymentAccount: 'bank', description: 'Vermietung Oktober',
    lines: [{ accountId: incomeId, taxCodeKey: 'AT:vat.exempt.no_deduction_counted', net: 50_000, tax: 0 }],
  });
  await owner.command('journal.post', { id: booked.entry.id });

  await page.goto('/vat/month/2026/10');
  await expect(page.getByRole('heading', { name: 'Oktober 2026', level: 1 })).toBeVisible();
  await expect(page.getByTestId('vat-errors')).toContainText('Zur Zeile 020 verlangt die U 30 die Ziffer des § 6 Abs. 1 UStG');
  await expect(page.getByTestId('prepare')).toBeDisabled();
  const field = page.getByRole('textbox', { name: 'Ziffer des § 6 Abs. 1 UStG' });
  await expect(page.getByTestId('vat-parameters')).toContainText('zum Beispiel 16 für die Vermietung von Geschäftsräumen');
  await field.fill('16');
  await page.getByTestId('apply-exemptSection').click();
  await expect(page.getByTestId('vat-errors')).toHaveCount(0);
  await captureScreen(page, '46-vat-period-exempt-section');

  await page.getByTestId('prepare').click();
  await expect(page.getByText('Vorbereitet: Der Stand ist festgehalten.')).toBeVisible();
  await page.getByTestId('export').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Steuernummer').fill('123456789');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Datei herunterladen' }).click();
  const { readFile } = await import('node:fs/promises');
  const content = await readFile((await (await download).path()) as string, 'utf8');
  expect(content).toContain('<VST>16</VST>');
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  // Seen again after a reload, the stored number is in the field and the period has no problem.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Ziffer des § 6 Abs. 1 UStG' })).toHaveValue('16');
  await expect(page.getByTestId('vat-errors')).toHaveCount(0);
});
