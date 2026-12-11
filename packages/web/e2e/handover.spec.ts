/**
 * The handover package in a real browser (ADR-0048 section 7): an owner with one booked receipt that has a file opens "Übergabepaket",
 * looks at the preview, downloads the package, and the test opens the ZIP: the README, `journal.csv` with the entry and the receipt's
 * file under `dokumente/belege/`. The access log then shows the export.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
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
let saved = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness({ startAt: SERVER_START });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'papier.pdf', contentBase64: makePdf(['Papier Huber', 'Rechnung P-1 vom 10.03.2026']).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: 'Papier Huber', documentNumber: 'P-1', issueDate: '2026-03-10', currency: 'EUR',
    netTotal: 10_000, taxTotal: 2_000, grossTotal: 12_000,
    lines: [{ description: 'Papier', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2_000 }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate: '2026-03-10', paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the owner opens the page from the settings and sees the preview of a year', async () => {
  await page.goto('/settings');
  await page.getByTestId('handover-link').click();
  await expect(page.getByRole('heading', { name: 'Übergabepaket', level: 1 })).toBeVisible();
  await page.getByLabel('Zeitraum wählen').selectOption('2026');
  await page.getByRole('button', { name: 'Vorschau anzeigen' }).click();
  const preview = page.getByTestId('handover-preview');
  await expect(preview).toContainText('1 Beleg');
  await expect(preview).toContainText('1 Dokument');
  await expect(page.getByTestId('handover-contents')).toContainText('journal.csv');
  await captureScreen(page, 'handover-preview');
  await expectAccessible(page, 'handover page');
});

test('the download is a ZIP with the README, the journal and the receipt file', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('handover-download').click()]);
  expect(download.suggestedFilename()).toBe('uebergabepaket_2026-01-01_2026-12-31.zip');
  const folder = mkdtempSync(join(tmpdir(), 'marie-handover-'));
  saved = join(folder, download.suggestedFilename());
  await download.saveAs(saved);
  const names = execFileSync('unzip', ['-Z1', saved], { encoding: 'utf8' }).split('\n').filter((line) => line !== '');
  expect(names).toContain('LIESMICH.txt');
  expect(names).toContain('journal.csv');
  const document = names.find((name) => name.startsWith('dokumente/belege/'));
  expect(document, names.join(', ')).toBeDefined();
  expect(document).toContain('papier.pdf');
  const journal = execFileSync('unzip', ['-p', saved, 'journal.csv'], { encoding: 'utf8' });
  expect(journal).toContain('Papier');
  const readme = execFileSync('unzip', ['-p', saved, 'LIESMICH.txt'], { encoding: 'utf8' });
  expect(readme).toContain('Übergabepaket');
});

test('the access log shows the export', async () => {
  await page.goto('/settings/access-log');
  const table = page.getByTestId('access-table');
  await expect(table).toBeVisible();
  await expect(table).toContainText('exportiert');
  await expect(table).toContainText(/Papier Huber|P-1/u);
});
