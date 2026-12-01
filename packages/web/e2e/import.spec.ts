/**
 * The import from another system in a real browser (ADR-0024, step 3a): the settings page links to it, the steps, the choice of a
 * synthetic sealed export from the import folder of the server (a temp folder, `MARIE_IMPORT_DIR` of the harness), the refusal of an
 * export whose files changed, the years without a default, the counts per year, the dry-run report and the run page with its
 * confirmation. The export is invented data from `@marie/import-sevdesk/testing`. Its own server and database.
 *
 * Not covered here: the three mappings and the documents that fall out (their screens come next, and a run with an account mapping
 * needs them). The run at the end goes without mappings, so it imports the closed years and what needs no mapping.
 */
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let folder = '';
let owner: Owner;

/** The page back at its top: after a click that scrolled, the sticky bars would cover the first lines (and a covered link fails the target-size check). */
const capture = (name: string): Promise<void> => captureScreen(page, name, { settle: () => page.evaluate(() => window.scrollTo(0, 0)) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  folder = await mkdtemp(join(tmpdir(), 'marie-e2e-import-'));
  // One sealed export, one whose file was changed after it was sealed, and one without a manifest.
  await writeExport(join(folder, 'export-sealed'), openYearExport());
  await writeExport(join(folder, 'export-tampered'), openYearExport());
  await appendFile(join(folder, 'export-tampered', 'vouchers.json'), ' ');
  await writeExport(join(folder, 'export-unsealed'), openYearExport());
  await rm(join(folder, 'export-unsealed', 'manifest.json'));

  harness = await startHarness({ importDirectory: folder });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await rm(folder, { recursive: true, force: true });
});

test('the settings page leads to the import, which starts at the export and lists all eight steps', async () => {
  await page.goto('/settings');
  await page.getByTestId('import-link').click();
  await expect(page.getByRole('heading', { name: 'Import aus dem alten System', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Schritte des Imports' });
  await expect(nav.getByRole('listitem')).toHaveCount(8);
  await expect(nav.getByTestId('import-step-source')).toContainText('Noch nicht gewählt');
  await expect(nav.getByTestId('import-step-scope')).toContainText('Noch nicht festgelegt');
  await expect(nav.getByTestId('import-step-report')).toContainText('Wartet auf Export und Jahre');
  const list = page.getByRole('group', { name: 'Exporte im Importordner' });
  await expect(list.getByRole('radio')).toHaveCount(3);
  await capture('90-import-source-empty');
});

test('source: an export whose files changed is refused, one without a manifest is said so, the sealed one is chosen', async () => {
  await page.goto('/settings/import');
  const list = page.getByRole('group', { name: 'Exporte im Importordner' });
  await list.getByRole('radio', { name: /export-tampered/u }).check();
  await page.getByRole('button', { name: 'Diesen Export wählen' }).click();
  await expect(page.getByText(/Die Dateien des Exports stimmen nicht mit seinem Manifest überein/u)).toBeVisible();
  await expect(page.getByTestId('import-step-source')).toContainText('Noch nicht gewählt');

  await list.getByRole('radio', { name: /export-unsealed/u }).check();
  await page.getByRole('button', { name: 'Diesen Export wählen' }).click();
  await expect(page.getByText('Der Export export-unsealed ist gewählt.')).toBeVisible();
  await expect(page.getByTestId('import-seal')).toContainText('Dieser Export hat kein Manifest');

  await list.getByRole('radio', { name: /export-sealed/u }).check();
  await page.getByRole('button', { name: 'Diesen Export wählen' }).click();
  await expect(page.getByText('Der Export export-sealed ist gewählt.')).toBeVisible();
  await expect(page.getByTestId('import-seal')).toContainText('Das Siegel stimmt');
  await expect(page.getByTestId('import-step-source')).toContainText('Gewählt: export-sealed');
  await capture('91-import-source-chosen');
});

test('years: no default for the closed year, then the counts per year of the saved choice', async () => {
  await page.getByTestId('import-step-scope').click();
  const form = page.getByTestId('import-scope-form');
  await expect(form.getByRole('radio')).toHaveCount(2);
  await expect(form.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByText('Die Zahlen erscheinen, sobald Export und Jahre gespeichert sind.')).toBeVisible();
  await expect(page.getByText('Ein abgeschlossenes Jahr lässt sich nie wieder öffnen')).toBeVisible();

  await form.getByRole('textbox', { name: 'Umstiegsdatum' }).fill('30.11.2026');
  await form.getByRole('button', { name: 'Jahre speichern' }).click();
  await expect(form.getByText('Wählen Sie, ob ein Jahr abgeschlossen ist.')).toBeVisible();

  await form.getByRole('radio', { name: /Bis zu diesem Jahr/u }).check();
  await form.getByRole('textbox', { name: 'Jahr', exact: true }).fill('2025');
  await form.getByRole('button', { name: 'Jahre speichern' }).click();
  await expect(form.getByText('Die Jahre sind gespeichert.')).toBeVisible();
  const counts = page.getByRole('table', { name: 'Zahlen je Jahr' });
  await expect(counts).toBeVisible();
  await expect(counts).toContainText('bleibt offen, noch nicht importiert');
  await expect(page.getByTestId('import-step-scope')).toContainText('Umstieg 30.11.2026, abgeschlossen bis 2025');
  await capture('92-import-years');
});

test('report: the dry run says what would come over, with reasons in plain words and the raw code beside them', async () => {
  await page.getByTestId('import-step-report').click();
  await expect(page.getByRole('heading', { name: 'Probelauf-Bericht', level: 2 })).toBeVisible();
  await expect(page.getByText('Was übernommen würde')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Zahlen je Jahr' })).toBeVisible();
  const problems = page.getByRole('table', { name: 'Hinweise nach Grund' });
  await expect(problems).toBeVisible();
  await expect(problems.getByRole('row')).not.toHaveCount(1);
  await capture('93-import-report');
});

test('the four steps that come next say so, and the address keeps the step', async () => {
  await page.goto('/settings/import?step=accounts');
  await expect(page.getByRole('heading', { name: 'Buchungskonten', level: 2 })).toBeVisible();
  await expect(page.getByText('Diese Maske kommt als Nächstes')).toBeVisible();
  await expect(page.getByText(/Kommandozeile/u)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Buchungskonten', level: 2 })).toBeVisible();
  await capture('94-import-later-step');
});

test('run: the start waits for the last closed year to be typed, then the run goes through and its result is shown', async () => {
  await page.goto('/settings/import?step=run');
  const form = page.getByTestId('import-run-form');
  const start = form.getByTestId('import-start');
  // The documents that fall out are undecided, and the screen for them comes next: the start waits for them.
  await expect(form.getByText(/nicht übernommen werden?, fehlt noch eine Entscheidung|nicht übernommen wird, fehlt noch eine Entscheidung/u)).toBeVisible();
  await expect(start).toBeDisabled();
  // Until that screen exists, the decision is made with the command (all of them left out), as an agent or the command line would.
  const listed = await owner.command<{ groups: { reason: string }[] }>('import_draft.list_exceptions', { limit: 1 });
  for (const group of listed.groups) await owner.command('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
  await page.reload();
  await expect(form.getByText('Nichts hält den Start auf.')).toBeVisible();
  await expect(start).toBeDisabled();
  await form.getByRole('textbox', { name: 'Letztes abgeschlossenes Jahr zur Bestätigung' }).fill('2024');
  await expect(start).toBeDisabled();
  await form.getByRole('textbox', { name: 'Letztes abgeschlossenes Jahr zur Bestätigung' }).fill('2025');
  await expect(start).toBeEnabled();
  await capture('95-import-run-ready');

  await start.click();
  await expect(page.getByText('Der Import ist abgeschlossen')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Was der Import gemacht hat')).toBeVisible();
  await expect(page.getByTestId('import-step-run')).toContainText('Abgeschlossen');
  await capture('96-import-run-finished');
});
