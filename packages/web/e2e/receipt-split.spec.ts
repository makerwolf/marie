/**
 * One PDF with several invoices in a real browser (ADR-0066): the first reading finds two documents by their page counters and proposes the cut, the person splits as proposed,
 * and two receipts remain, each naming its pages of the one file. The document is invented. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makeMultiPagePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

const bundle = makeMultiPagePdf([
  ['Seite 1 von 2', 'Rechnungsnummer AB-1', 'Papier Alpha GmbH', 'Rechnungsdatum 05.03.2026'],
  ['Rechnungsnummer AB-1', 'Seite 2 von 2', 'Gesamtbetrag 120,00 EUR', 'davon 20 % USt 20,00 EUR'],
  ['Seite 1 von 1', 'Rechnungsnummer CD-9', 'Toner Beta GmbH', 'Rechnungsdatum 06.03.2026', 'Gesamtbetrag 60,00 EUR', 'davon 20 % USt 10,00 EUR'],
]);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

type Detail = { id: string; status: string; extractionState: { jobRunning: boolean }; extraction: { documentRanges?: unknown[] } | null; files: { pageFrom: number | null; pageTo: number | null }[] };

test('a file with two invoices: the notice, split as proposed, two receipts with their pages', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'sammelrechnung.pdf', contentBase64: bundle.toString('base64') });
  const id = captured.receipt.id;
  // The first reading by the rules stores the proposal, not values.
  await expect
    .poll(async () => (await owner.command<Detail>('receipt.get', { id })).extraction?.documentRanges?.length ?? 0, { timeout: 30_000 })
    .toBe(2);

  await page.goto(`/receipts/${id}`);
  const notice = page.getByTestId('several-documents');
  await expect(notice).toBeVisible();
  await expect(page.getByText('Diese Datei enthält vermutlich 2 Rechnungen')).toBeVisible();
  await expect(notice).toContainText('Seiten 1–2, Seite 3');
  await expectAccessible(page, 'split notice');

  await page.getByTestId('split-accept').click();
  await expect(notice).toHaveCount(0);

  // Two receipts hold the one file, each with its pages.
  const list = await owner.command<{ receipts: { id: string }[] }>('receipt.list', { limit: 50 });
  expect(list.receipts).toHaveLength(2);
  const details = await Promise.all(list.receipts.map((receipt) => owner.command<Detail>('receipt.get', { id: receipt.id })));
  const ranges = details.map((detail) => `${detail.files[0]?.pageFrom}-${detail.files[0]?.pageTo}`).sort();
  expect(ranges).toEqual(['1-2', '3-3']);

  // The review page of the first part says which pages it holds.
  await expect(page.getByTestId('range-note')).toContainText('Seiten 1–2 von 3');
});
