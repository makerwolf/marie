/**
 * Colour themes (ADR-0061) in a real browser: "Wald" chosen by keyboard and still there after a reload, an own theme uploaded and chosen,
 * a file that fails the contrast check refused with its pairs, the own theme deleted, and the accessibility check of the settings page in
 * every built-in theme, light and dark. Its own server and database; the tests build on each other.
 */
import { BUILTIN_THEMES, resolveTheme, type Palette } from '@marie/shared-ui/browser';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, painted, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

const FOREST = resolveTheme(BUILTIN_THEMES.forest);
const FOREST_LIGHT_ACCENT = (FOREST.light as Palette).accent;
const FOREST_DARK_ACCENT = (FOREST.dark as Palette).accent;
const OWN = { format: 'marie-theme', version: 1, name: 'Mein Blau', light: { accent: '#1f4fa3' }, dark: { accent: '#8fb4ff' } };
const BLASS = { format: 'marie-theme', version: 1, name: 'Zu blass', light: { 'text-muted': '#cccccc' } };

const themeSelect = (): ReturnType<Page['getByLabel']> => page.getByLabel('Farbschema', { exact: true });
const modeSelect = (): ReturnType<Page['getByLabel']> => page.getByLabel('Hell / Dunkel', { exact: true });
const accent = (): Promise<string> => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
const json = (value: unknown): { name: string; mimeType: string; buffer: Buffer } => ({ name: 'farbschema.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  const owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('keyboard only: "Wald" is chosen, applies at once and is still there after a reload', async () => {
  await page.goto('/settings/appearance');
  await expect(themeSelect()).toBeEnabled();
  const standardAccent = await accent();
  expect(standardAccent).not.toBe(FOREST_LIGHT_ACCENT);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme-chosen');
  await themeSelect().focus();
  await page.keyboard.type('Wald');
  await expect(themeSelect().locator('option:checked')).toHaveText('Wald');
  await expect(page.locator('html')).toHaveAttribute('data-theme-chosen', '');
  await expect.poll(accent).toBe(FOREST_LIGHT_ACCENT);

  // The server has it: a reload shows it before and after the app is up.
  await page.reload();
  await expect.poll(accent).toBe(FOREST_LIGHT_ACCENT);
  await expect(themeSelect().locator('option:checked')).toHaveText('Wald');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('marie.themeColors') as string).light.accent)).toBe(FOREST_LIGHT_ACCENT);

  // The browser copy alone is enough for the first paint: no session needed (the sign-in page).
  await page.goto('/sign-in');
  await expect.poll(accent).toBe(FOREST_LIGHT_ACCENT);
  await page.goto('/settings/appearance');
});

test('the mode choice of this browser picks the palette of the theme', async () => {
  await modeSelect().selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(accent).toBe(FOREST_DARK_ACCENT);
  await modeSelect().selectOption('light');
  await expect.poll(accent).toBe(FOREST_LIGHT_ACCENT);
});

for (const [label, key] of [
  ['Standard', 'standard'],
  ['Hoher Kontrast', 'high-contrast'],
  ['Wald', 'forest'],
  ['Graphit', 'graphite'],
] as const) {
  test(`the appearance page passes the accessibility check in "${label}", light and dark`, async () => {
    await page.goto('/settings/appearance');
    await themeSelect().selectOption({ label });
    await expect(themeSelect().locator('option:checked')).toHaveText(label);
    const palette = resolveTheme(BUILTIN_THEMES[key]);
    for (const mode of ['light', 'dark'] as const) {
      await modeSelect().selectOption(mode);
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      if (key !== 'standard') await expect.poll(accent).toBe((palette[mode] as Palette).accent);
      await painted(page);
      await expectAccessible(page, `settings in ${label} (${mode})`);
    }
    await modeSelect().selectOption('light');
  });
}

test('an own theme is uploaded, chosen, and a file with too little contrast is refused with its pairs', async () => {
  await page.goto('/settings/appearance');
  const upload = page.getByLabel('Farbschema hochladen');
  await upload.setInputFiles(json(BLASS));
  const refusal = page.getByRole('alert').filter({ hasText: 'Die Farben sind zu schwer lesbar' });
  await expect(refusal).toBeVisible();
  await expect(refusal.getByRole('listitem').first()).toContainText(/Hell: text-muted auf (bg|surface|surface-sunken), gefunden \d,\d\d : 1, nötig 4,5 : 1/u);
  await expect(page.getByTestId('own-theme')).toHaveCount(0);

  await upload.setInputFiles({ name: 'kaputt.json', mimeType: 'application/json', buffer: Buffer.from('{ nope') });
  await expect(page.getByRole('alert').filter({ hasText: 'keine gültige JSON-Datei' })).toBeVisible();

  await upload.setInputFiles(json({ ...OWN, light: { fancy: '#000000' } }));
  await expect(page.getByRole('alert').filter({ hasText: '„light.fancy“ gibt es in einem Farbschema nicht.' })).toBeVisible();

  await upload.setInputFiles(json(OWN));
  await expect(page.getByRole('status').filter({ hasText: 'Das Farbschema „Mein Blau“ wurde hinzugefügt' })).toBeVisible();
  await expect(page.getByTestId('own-theme')).toHaveCount(1);
  await themeSelect().selectOption({ label: 'Mein Blau' });
  await expect.poll(accent).toBe(OWN.light.accent);
  await page.reload();
  await expect.poll(accent).toBe(OWN.light.accent);
  await expectAccessible(page, 'settings with an own theme');
});

test('the own theme is deleted after asking and nothing is chosen afterwards', async () => {
  await page.goto('/settings/appearance');
  const row = page.getByTestId('own-theme');
  await expect(row).toContainText('Gewählt');
  await row.getByRole('button', { name: 'Farbschema „Mein Blau“ löschen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Es ist gerade gewählt');
  await dialog.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByTestId('own-theme')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme-chosen');
  await expect(themeSelect().locator('option:checked')).toContainText('Keine Wahl');
  await page.reload();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme-chosen');
  expect(await page.evaluate(() => localStorage.getItem('marie.themeColors'))).toBeNull();
});
