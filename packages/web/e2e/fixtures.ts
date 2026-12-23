import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { startHarness, type Harness } from './harness.ts';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Screenshots are written only when asked for: MARIE_E2E_SCREENSHOTS=1 (to .data/e2e-screenshots, which git ignores) or
 * MARIE_E2E_SCREENSHOTS=<directory>. The path is printed at the end of the run. The checks of a run do not need them.
 */
const SCREENSHOTS = process.env['MARIE_E2E_SCREENSHOTS'] ?? '';
export const SCREENSHOTS_ENABLED = SCREENSHOTS !== '' && SCREENSHOTS !== '0';
export const SCREENSHOT_DIR = SCREENSHOTS_ENABLED && SCREENSHOTS !== '1' ? resolve(SCREENSHOTS) : join(REPOSITORY_ROOT, '.data', 'e2e-screenshots');

/** Writes `<folder>/<name>.png` under the screenshot directory, if screenshots were asked for. */
export async function saveScreenshot(page: Page, folder: string, name: string, fullPage = true): Promise<void> {
  if (!SCREENSHOTS_ENABLED) return;
  const dir = join(SCREENSHOT_DIR, folder);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage });
}

/**
 * The page has drawn what it was just told. The tests run with `prefers-reduced-motion`, under which the app's colour
 * fades end at once (styles/base.css), so two frames replace the fixed waits that used to sit here.
 */
export async function painted(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/**
 * The server and database of a worker, for the files that do not start their own (app.spec.ts, dev-proxy.spec.ts).
 * Only a test that names `harness` may depend on it: an override of `baseURL` used to, and Playwright sets up the
 * context options for every hook, so each worker started a second server and database that no test used.
 */
interface WorkerFixtures {
  readonly harness: Harness;
}

export const test = base.extend<object, WorkerFixtures>({
  harness: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      if ((process.env['MARIE_TEST_DATABASE_URL'] ?? '') === '') throw new Error('MARIE_TEST_DATABASE_URL is not set (see .env.example): the end-to-end tests need PostgreSQL.');
      const harness = await startHarness();
      await use(harness);
      await harness.stop();
    },
    { scope: 'worker' },
  ],
});

export { expect };

/** A browser for a whole story: one context (its cookies are the session), one page, and the list of every URL the pages requested. */
export async function openApp(browser: Browser, harness: Harness): Promise<{ context: BrowserContext; page: Page; requests: string[] }> {
  const context = await browser.newContext({
    baseURL: harness.origin,
    locale: 'de-AT',
    timezoneId: 'Europe/Vienna',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
  });
  const requests: string[] = [];
  context.on('request', (request) => requests.push(request.url()));
  return { context, page: await context.newPage(), requests };
}

/** The built app talks to its own origin and to nobody else: no fonts, no analytics, no CDN. */
export function expectNoForeignRequests(requests: readonly string[], origin: string): void {
  expect(requests.length, 'the pages made requests at all').toBeGreaterThan(5);
  const foreign = requests.filter((url) => !url.startsWith(`${origin}/`) && !url.startsWith('data:') && !url.startsWith('blob:') && !url.startsWith('about:'));
  expect(foreign, 'requests to another origin').toEqual([]);
}

/** The contrast of the page's colours is checked in a real browser: zero serious or critical violations, whatever the theme. */
/**
 * The rules of the check whose result depends on colours. A theme is a set of colours and changes nothing else, so a
 * page that passed every rule in the light theme needs only these in the dark one (`coloursOnly`): about a third less
 * time per check, and the checks are some 40 % of the run (2026-12-19).
 */
const COLOUR_RULES = ['color-contrast', 'link-in-text-block'];

export async function expectAccessible(page: Page, label: string, options: { coloursOnly?: boolean } = {}): Promise<void> {
  const builder = new AxeBuilder({ page });
  const results = await (options.coloursOnly === true ? builder.withRules(COLOUR_RULES) : builder.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])).analyze();
  const serious = results.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
  const summary = serious.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.target.join(' ')).slice(0, 3).join(' | ')}`);
  expect(summary, `serious accessibility violations on ${label}`).toEqual([]);
}

type Locale = 'de-AT' | 'en';
type Theme = 'light' | 'dark';
export const COMBOS: readonly { locale: Locale; theme: Theme }[] = [
  { locale: 'de-AT', theme: 'light' },
  { locale: 'de-AT', theme: 'dark' },
  { locale: 'en', theme: 'light' },
  { locale: 'en', theme: 'dark' },
];

/** Applies language and theme to the open page the way the app does: stored choice, then the `storage` event other tabs would send. */
async function applyPreferences(page: Page, locale: Locale, theme: Theme): Promise<void> {
  await page.evaluate(
    ([nextLocale, nextTheme]) => {
      localStorage.setItem('marie.locale', nextLocale as string);
      localStorage.setItem('marie.theme', nextTheme as string);
      window.dispatchEvent(new StorageEvent('storage', { key: 'marie.locale', newValue: nextLocale as string }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'marie.theme', newValue: nextTheme as string }));
    },
    [locale, theme],
  );
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await painted(page);
}

/**
 * The page as it is now, in both languages and both themes: the accessibility check in each (all rules in the light
 * theme, the colour rules in the dark one), and a screenshot of each if screenshots were asked for.
 * Afterwards the page is back in German, light. `locales` limits the languages (a test about widths, not about words).
 */
export async function captureScreen(page: Page, name: string, options: { fullPage?: boolean; accessibility?: boolean; settle?: () => Promise<void>; locales?: readonly Locale[] } = {}): Promise<void> {
  for (const { locale, theme } of COMBOS) {
    if (options.locales !== undefined && !options.locales.includes(locale)) continue;
    await applyPreferences(page, locale, theme);
    // A language switch reflows the page; `settle` puts the part under test back into clear view
    // (sticky bars cover what scrolls under them, and a half-covered control fails the target-size check).
    if (options.settle !== undefined) await options.settle();
    await saveScreenshot(page, `${locale}-${theme}`, name, options.fullPage ?? true);
    // Every language is checked in full in the light theme first (COMBOS), the dark theme adds the colours.
    if (options.accessibility !== false) await expectAccessible(page, `${name} (${locale}, ${theme})`, { coloursOnly: theme === 'dark' });
  }
  await applyPreferences(page, 'de-AT', 'light');
}

/** A request with what the API requires of a client that is not the page itself (it holds the page's session cookie). */
/** Opens the panel behind the button "Filter" of the list toolbar (ADR-0055) if it is closed. */
export async function openFilterPanel(page: Page): Promise<void> {
  const button = page.getByTestId('filter-button');
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

/** Opens the calendar of a date field and checks that it hangs at the field, inside the window, with nothing over it. */
export async function openCalendar(page: Page, input: Locator, label: string): Promise<Locator> {
  await page.getByRole('button', { name: `Kalender öffnen: ${label}`, exact: true }).click();
  const calendar = page.getByRole('dialog', { name: 'Kalender' });
  await expect(calendar).toBeVisible();
  await expect
    .poll(async () => {
      const [field, panel, size] = [await input.boundingBox(), await calendar.boundingBox(), page.viewportSize()];
      if (field === null || panel === null || size === null) return 'not shown';
      const inside = panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= size.width && panel.y + panel.height <= size.height;
      const gap = Math.min(Math.abs(panel.y - (field.y + field.height)), Math.abs(field.y - (panel.y + panel.height)));
      return inside && Math.abs(panel.x - field.x) <= 1 && gap <= 6 ? 'at the field' : JSON.stringify({ field, panel, size });
    })
    .toBe('at the field');
  // A click without `force` on a day fails where something lies over it.
  await calendar.locator('[data-day]:not([aria-disabled])').last().click({ trial: true });
  return calendar;
}

export async function api<T>(context: BrowserContext, origin: string, path: string, body: unknown): Promise<T> {
  const response = await context.request.post(`${origin}${path}`, {
    headers: { 'X-Marie-Request': '1', Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    data: body,
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}
