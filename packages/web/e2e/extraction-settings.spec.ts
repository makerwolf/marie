/**
 * Receipt recognition set up in the web app (ADR-0056), in a real browser against the real server and a mock Ollama on a loopback
 * port: the hint while nothing is decided, the page with the check, the model list and the save, the hint gone afterwards, and the offer
 * to read the inbox. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { VISION_MODEL, startMockOllama, type MockOllama } from '../../extraction/src/ollama-vision/mock-ollama.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePng } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let ollama: MockOllama;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  ollama = await startMockOllama({ tags: VISION_MODEL.tags, show: VISION_MODEL.show });
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await ollama.close();
});

test('while nothing is decided the receipt list and the review of an inbox receipt hint at the setup', async () => {
  await page.goto('/receipts');
  await expect(page.getByTestId('extraction-hint')).toContainText('PDFs mit Text liest MARIE auch ohne Modell');
  await page.getByTestId('file-input').setInputFiles([{ name: 'foto.png', mimeType: 'image/png', buffer: makePng(480, 640, 1) }]);
  await expect(page.getByTestId('uploads').getByText('Neu im Eingang')).toHaveCount(1);
  await page.getByTestId('uploads').getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);
  await expect(page.getByText('Das Dokument wurde noch nicht gelesen')).toBeVisible();
  await expectAccessible(page, 'review with the hint');
});

test('the page checks the address, offers the model, saves, and the hints are gone', async () => {
  await page.getByTestId('extraction-hint-setup').click();
  await expect(page).toHaveURL(/\/settings\/extraction$/u);
  await expect(page.getByRole('heading', { name: 'Belegerkennung', level: 1 })).toBeVisible();
  await expect(page.getByTestId('extraction-state-text')).toContainText('Noch nicht entschieden');
  const address = page.getByLabel('Adresse von Ollama');
  await address.fill(ollama.url);
  await page.getByTestId('extraction-check').click();
  await expect(page.getByTestId('extraction-check-ok')).toContainText('Ein Modell kann Bilder lesen');
  await expect(page.getByLabel('Modell', { exact: true })).toHaveValue('vision-test:8b');
  await expect(page.getByTestId('extraction-here')).toContainText('verlassen ihn nicht');
  // The click scrolled the page: back to the top, or the sticky bar covers the breadcrumb link "Einstellungen" (and a covered link fails the target-size check).
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectAccessible(page, 'receipt recognition page after the check');
  await page.getByTestId('extraction-save').click();
  await expect(page.getByTestId('extraction-saved')).toContainText('Die Belegerkennung ist eingeschaltet');
  await expect(page.getByTestId('extraction-state-model')).toContainText('vision-test:8b');
  await expect(page.getByTestId('extraction-stored-ok')).toBeVisible();

  const offer = page.getByTestId('extraction-inbox-read');
  await expect(offer).toHaveText('1 Beleg im Eingang lesen lassen');
  await offer.click();
  await expect(page.getByTestId('extraction-queued')).toContainText('Ein Beleg wurde zum Lesen vorgemerkt');

  await page.goto('/receipts');
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(page.getByTestId('extraction-hint')).toHaveCount(0);
});

test('a dropped file without a hint: the page asks what it is for, the model starts with the button only', async () => {
  const reads = () => ollama.requests.filter((request) => request.path === '/api/chat').length;
  await expect(page.locator('[data-receipt-row]').first()).toBeVisible();
  await page.waitForTimeout(500); // the run of the inbox receipt of the test before has ended
  const before = reads();
  const drop = (name: string, width: number) =>
    page.evaluate(
      ([base64, fileName]) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(base64!), (char) => char.charCodeAt(0))], fileName!, { type: 'image/png' }));
        document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      },
      [makePng(width, 640, 2).toString('base64'), name],
    );
  await drop('tankstelle.png', 480);
  const field = page.getByTestId('upload-question-hint');
  await expect(field).toBeFocused();
  expect(reads()).toBe(before);
  await expectAccessible(page, 'receipts with the question before the reading');
  await captureScreen(page, 'extraction-question');
  await page.keyboard.type('Tankrechnung Firmenauto');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('upload-item-hint')).toHaveText('Hinweis beim Beleg gespeichert: „Tankrechnung Firmenauto“');
  await expect(page.getByTestId('upload-question')).toHaveCount(0);
  await expect.poll(reads).toBeGreaterThan(before);

  // The next file: the hint used before is a button, no list covers the button that starts the reading.
  await drop('tankstelle-2.png', 500);
  await expect(field).toBeFocused();
  const question = page.getByTestId('upload-question');
  const used = question.getByRole('button', { name: 'Tankrechnung Firmenauto' });
  await expect(used).toBeVisible();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await used.click();
  await expect(field).toHaveValue('Tankrechnung Firmenauto');
  await expectAccessible(page, 'receipts with a hint used before');
  await captureScreen(page, 'extraction-question-used');
  await question.getByRole('button', { name: 'Beleg lesen lassen' }).click();
  await expect(question).toHaveCount(0);
});

test('choosing "Ohne Belegerkennung arbeiten" on the page stores off', async () => {
  await page.goto('/settings/extraction');
  await page.getByRole('radio', { name: /Ohne Belegerkennung arbeiten/u }).check();
  await page.getByTestId('extraction-save').click();
  await expect(page.getByTestId('extraction-saved')).toContainText('arbeitet ohne Belegerkennung');
  await expect(page.getByTestId('extraction-state-text')).toContainText('Aus');
});
