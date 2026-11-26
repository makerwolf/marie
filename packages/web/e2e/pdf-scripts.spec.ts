/**
 * A PDF that carries JavaScript (an OpenAction, a names tree, link, URI and form actions that show an alert, set a flag on
 * the page and call out to another site) is opened in the review screen. The document is drawn, and nothing runs: no alert,
 * no flag, no request to the address the script names, nothing for WebAssembly or a script sandbox, no policy violation.
 */
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { SCRIPT_MARKER, makeScriptedPdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';
import type { BrowserContext, Page } from '@playwright/test';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

test.beforeAll(async ({ browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  await context.close();
  await harness.stop();
});

test('a PDF with scripts is drawn and none of its scripts runs, and nothing is requested that it names', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'skript.pdf', contentBase64: makeScriptedPdf(['Skript Test GmbH', 'Rechnung S-1']).toString('base64') });
  const dialogs: string[] = [];
  const consoleProblems: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  page.on('console', (message) => (message.type() === 'error' || message.type() === 'warning') && consoleProblems.push(message.text()));
  const popups: string[] = [];
  context.on('page', (opened) => popups.push(opened.url()));
  // Anything for the address the scripts name is answered and noted, so that a request would be seen even if it were blocked.
  const evil: string[] = [];
  await context.route(/evil\.example/u, (route) => {
    evil.push(route.request().url());
    return route.abort();
  });

  await page.goto(`/receipts/${captured.receipt.id}`);
  const stage = page.getByRole('region', { name: /Dokument skript\.pdf/u });
  await expect(stage).toBeVisible();
  // The page was drawn onto a canvas by pdf.js (it needs the worker and the data files of this origin).
  await expect(stage.locator('canvas').first()).toBeVisible();
  await expect.poll(async () => stage.locator('canvas').first().evaluate((canvas) => (canvas as HTMLCanvasElement).width)).toBeGreaterThan(100);
  // Not blank: something was painted (the text and the rules of the page).
  expect(
    await stage.locator('canvas').first().evaluate((canvas) => {
      const element = canvas as HTMLCanvasElement;
      const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
      if (data === undefined) return false;
      for (let index = 0; index < data.length; index += 4) if ((data[index] ?? 255) < 128) return true;
      return false;
    }),
  ).toBe(true);

  // Give a script every chance: more time, a click on every place a link or field was.
  await page.waitForTimeout(1500);
  await stage.locator('canvas').first().click({ position: { x: 60, y: 120 } });
  await stage.locator('canvas').first().click({ position: { x: 60, y: 200 } });
  await page.waitForTimeout(500);

  expect(dialogs, 'an alert of the PDF').toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __pdfScriptRan?: boolean }).__pdfScriptRan)).toBeUndefined();
  expect(evil, 'requests to the address the PDF names').toEqual([]);
  expect(requests.filter((url) => /evil\.example/u.test(url))).toEqual([]);
  expect(popups, 'windows the PDF opened').toEqual([]);
  expect(consoleProblems.filter((text) => /content security policy|refused to|evil\.example|MARIE-PDF/iu.test(text))).toEqual([]);
  expect(consoleProblems.join('\n')).not.toContain(SCRIPT_MARKER);

  // What it did load: its own files only, no WebAssembly, no script sandbox.
  const own = requests.filter((url) => url.startsWith(`${harness.origin}/pdfjs/`));
  expect(own.filter((url) => /\.wasm|quickjs/u.test(url))).toEqual([]);
  expectNoForeignRequests(requests, harness.origin);
});
