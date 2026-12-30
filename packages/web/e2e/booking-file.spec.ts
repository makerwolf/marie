/**
 * The booking file for the tax advisor's program (ADR-0080) in a real browser: a tax advisor who only reads opens the page from the overview, uploads the chart of
 * accounts of the office as a CSV, assigns the accounts, looks at the preview and downloads the ZIP; the test reads the booking file in it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const ADVISOR = { name: 'Berta Beraterin', email: 'berta@kanzlei.example', password: 'ein-anderes-langes-passwort-2026' };
const CHART = 'Konto;Bezeichnung;USt\r\n2800;Bank;\r\n4000;Erlöse 20 %;20\r\n7600;Büromaterial;20\r\n7690;Sonstiger Aufwand;20\r\n';

let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseName = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: '2026-12-15T10:00:00Z' });
  const owner = await bootstrapOwner(harness);
  const { accounts } = await owner.command<{ accounts: { id: string; name: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const expense = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies') as { id: string; name: string };
  expenseName = expense.name;
  const { receipt } = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'papier.pdf', contentBase64: makePdf(['Papier Huber', 'Rechnung P-1 vom 10.11.2026']).toString('base64') });
  await owner.command('receipt.update', {
    id: receipt.id, kind: 'invoice', supplierName: 'Papier Huber', documentNumber: 'P-1', issueDate: '2026-11-10', currency: 'EUR',
    netTotal: 10_000, taxTotal: 2_000, grossTotal: 12_000,
    lines: [{ description: 'Papier', accountId: expense.id, taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2_000 }],
  });
  await owner.command('receipt.mark_ready', { id: receipt.id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id: receipt.id, paymentDate: '2026-11-10', paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });

  // The owner invites on the page, the advisor accepts in a browser of its own.
  const own = await openApp(browser, harness);
  await own.context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await own.page.goto('/settings/members');
  await own.page.getByRole('button', { name: 'Person einladen' }).click();
  const dialog = own.page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(ADVISOR.name);
  await dialog.getByLabel('E-Mail-Adresse').fill(ADVISOR.email);
  await dialog.getByLabel('Zugang', { exact: true }).selectOption('advisor_reads');
  await dialog.getByRole('button', { name: 'Einladung erstellen' }).click();
  const link = new URL(await dialog.getByLabel('Link zur Einladung').inputValue(), harness.origin).pathname;
  await own.context.close();

  ({ context, page, requests } = await openApp(browser, harness));
  await page.goto(link);
  await page.getByLabel('Passwort', { exact: true }).fill(ADVISOR.password);
  await page.getByRole('button', { name: 'Weiter zum Authenticator' }).click();
  await expect(page.getByTestId('totp-secret')).toBeVisible();
  const secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').replace(/\s+/gu, '');
  await page.getByLabel('Code aus der App').fill(harness.freshCode(secret));
  await page.getByRole('button', { name: 'Code bestätigen' }).click();
  await page.getByLabel('Ich habe die Codes gespeichert.').check();
  await page.getByRole('button', { name: 'Weiter zur Anmeldung' }).click();
  await page.getByLabel('E-Mail-Adresse').fill(ADVISOR.email);
  await page.getByLabel('Passwort', { exact: true }).fill(ADVISOR.password);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('Sechsstelliger Code').fill(harness.freshCode(secret));
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page).toHaveURL(/\/$/u);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the advisor finds the page on the overview and uploads the chart of the office', async () => {
  await page.getByTestId('overview-handover').getByRole('link', { name: /Kontenplan/u }).click();
  await expect(page.getByRole('heading', { name: 'Buchungen für die Steuerberatung', level: 1 })).toBeVisible();
  await page.getByTestId('chart-file').setInputFiles({ name: 'Kontenplan.csv', mimeType: 'text/csv', buffer: Buffer.from(CHART, 'latin1') });
  const found = page.getByTestId('chart-found');
  await expect(found).toContainText('4 Konten gefunden.');
  await expect(found.getByRole('cell', { name: 'Büromaterial' })).toBeVisible();
  await captureScreen(page, 'booking-file-upload');
  await expectAccessible(page, 'upload of a chart of accounts');
  await found.getByRole('button', { name: 'Kontenplan übernehmen' }).click();
  await expect(page.getByTestId('chart-status')).toContainText('4 Konten');
  await expect(page.getByTestId('chart-status')).toContainText(ADVISOR.name);
});

test('the preview names the open accounts; the advisor assigns them', async () => {
  await page.getByRole('button', { name: 'Vorschau anzeigen' }).click();
  await expect(page.getByTestId('booking-file-preview')).toContainText('Es fehlen noch Kontonummern');
  await expect(page.getByTestId('booking-file-download')).toHaveCount(0);

  await page.getByRole('button', { name: `Vorschlag für ${expenseName} übernehmen` }).click();
  await expect(page.getByRole('combobox', { name: `Nummer für ${expenseName}`, exact: true })).toHaveValue('7600 Büromaterial');
  const bankRow = page.getByTestId('assignment-row').filter({ hasText: /^Bank/u });
  const bank = bankRow.getByRole('combobox', { name: /^Nummer für/u });
  if ((await bank.inputValue()) === '') {
    await bank.fill('2800');
    await expect(page.getByRole('option', { name: '2800 Bank' })).toBeVisible();
    await bank.press('Enter');
  }
  await expect(bank).toHaveValue('2800 Bank');
  await expect(page.getByTestId('assignments-open')).toContainText('Alle Konten sind zugeordnet.');
  await expect(page.getByTestId('booking-file-preview')).toContainText('1 Buchung in der Datei');
  await captureScreen(page, 'booking-file');
  await expectAccessible(page, 'booking file page');
});

test('the download holds the entry with the numbers of the office and the receipt; it is not handed over twice', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('booking-file-download').click()]);
  expect(download.suggestedFilename()).toBe('rzl_2026-11-01_2026-11-30.zip');
  const saved = join(mkdtempSync(join(tmpdir(), 'marie-booking-file-')), download.suggestedFilename());
  await download.saveAs(saved);
  const rows = execFileSync('unzip', ['-p', saved, 'buchungen.csv'], { encoding: 'latin1' }).split('\r\n').filter((row) => row !== '').map((row) => row.split(';'));
  expect(rows.map((row) => [row[0], row[1], row[6], row[7], row[8]])).toEqual([
    ['7600', '2800', '100,00', '0,00', '20,00'],
    ['2800', '7600', '0,00', '120,00', '0,00'],
  ]);
  const names = execFileSync('unzip', ['-Z1', saved], { encoding: 'utf8' }).split('\n');
  expect(names).toContain((rows[0]?.[36] ?? '').replace('\\', '/'));

  await expect(page.getByTestId('booking-file-runs')).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await page.getByRole('button', { name: 'Vorschau anzeigen' }).click();
  await expect(page.getByTestId('booking-file-preview')).toContainText('1 Buchung war schon in einer früheren Datei');
  await expect(page.getByTestId('booking-file-download')).toHaveCount(0);
});
