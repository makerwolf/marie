/**
 * Receipt recognition at an external service (ADR-0063), in a real browser against the real server and a mock OpenAI-compatible provider on a
 * loopback port (no consent and no token are needed there): choose "another address", save, check, upload a receipt, see where it was read.
 * Its own server and database. Consent and token for a public host are covered by the component tests; no request goes to a real provider.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { startMockOpenAi, type MockOpenAi } from '../../extraction/src/openai-chat/mock-openai.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePng } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

/** What the mock answers to every page: the check's invented page reads 47,60 Euro gross, and a receipt may carry the same values. */
const ANSWER = {
  documentKind: 'invoice', supplierName: 'Probe Handel GmbH', supplierAddress: '', supplierVatId: '', documentNumber: '2026-0042', issueDate: '15.01.2026', dueDate: '',
  serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '39,67', taxTotal: '7,93', grossTotal: '47,60', taxLines: [{ rate: '20 %', base: '39,67', tax: '7,93', subject: 'Beratung' }], iban: '', paymentReference: '', subject: '',
};
const USAGE = { prompt_tokens: 3000, completion_tokens: 250 };

let harness: Harness;
let owner: Owner;
let provider: MockOpenAi;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  provider = await startMockOpenAi({ models: ['vision-test'], chat: { content: JSON.stringify(ANSWER), usage: USAGE } });
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await provider.close();
});

test('an own address: choose the external service, save, check', async () => {
  await page.goto('/settings/extraction');
  await expect(page.getByRole('heading', { name: 'Belegerkennung', level: 1 })).toBeVisible();
  await page.getByTestId('extraction-choice-external').check();
  await expect(page.getByTestId('extraction-external')).toBeVisible();
  await expect(page.getByTestId('extraction-leaves')).toContainText('die Bilder der Seiten');
  // the table of known destinations lists Hetzner; an own address needs none of its consent
  await expect(page.getByTestId('extraction-consent')).toBeVisible();
  await page.getByTestId('extraction-dest-own').check();
  await page.getByLabel('Basisadresse des Dienstes').fill(provider.url);
  await expect(page.getByTestId('extraction-consent')).toHaveCount(0);
  await page.getByLabel('Modell', { exact: true }).fill('vision-test');
  await page.getByTestId('extraction-ext-save').click();
  await expect(page.getByTestId('extraction-ext-saved')).toContainText('MARIE liest Belege jetzt bei');
  await expect(page.getByTestId('extraction-state-model')).toContainText('vision-test');

  await page.getByTestId('extraction-ext-check-button').click();
  await expect(page.getByTestId('extraction-ext-check-ok')).toBeVisible();
  await expect(page.getByTestId('extraction-step-reading')).toHaveAttribute('data-result', 'ok');
  await expect(page.getByTestId('extraction-ext-models')).toContainText('vision-test');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectAccessible(page, 'receipt recognition page, external service checked');
  await captureScreen(page, 'extraction-external');
});

test('a receipt is read by the provider and the review says where', async () => {
  const reads = () => provider.requests.filter((request) => request.path === '/v1/chat/completions').length;
  const before = reads();
  await page.goto('/receipts');
  await page.getByTestId('file-input').setInputFiles([{ name: 'beleg.png', mimeType: 'image/png', buffer: makePng(480, 640, 3) }]);
  const question = page.getByTestId('upload-question-hint');
  await expect(question).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(reads).toBeGreaterThan(before);
  await page.getByTestId('uploads').getByRole('link', { name: 'Beleg öffnen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);
  await expect(page.getByTestId('extraction-from')).toContainText(`Gelesen von vision-test bei ${new URL(provider.url).host}`);
  await expectAccessible(page, 'review of a receipt read at the external service');
});

test('turning the reading off on the page stores off', async () => {
  await page.goto('/settings/extraction');
  await page.getByRole('radio', { name: /Ohne Belegerkennung arbeiten/u }).check();
  await page.getByTestId('extraction-save').click();
  await expect(page.getByTestId('extraction-saved')).toContainText('arbeitet ohne Belegerkennung');
});
