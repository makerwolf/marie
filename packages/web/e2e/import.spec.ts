/**
 * The import from another system in a real browser (ADR-0024, step 3a): the settings page links to it, the steps, the choice of a
 * synthetic sealed export from the import folder of the server (a temp folder, `MARIE_IMPORT_DIR` of the harness), the refusal of an
 * export whose files changed, the years without a default, the counts per year, the dry-run report and the run page with its
 * confirmation. The export is invented data from `@marie/import-sevdesk/testing`. Its own server and database.
 *
 * Step 3b adds the three mapping screens (bank accounts, booking accounts, issued invoices), filled in the browser. Step 3c adds the
 * screen for the documents that fall out: decided in the browser (one single decision, one take back, a choice that brings a receipt in
 * if the export offers it, an original file opened, the rest by group), so the run starts without a decision from outside.
 */
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeSevdeskFetch, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';
import { makePdf } from './files.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let folder = '';
let owner: Owner;

/** An invented token: the fake of the old system accepts exactly this one and answers 401 to anything else. */
const FETCH_TOKEN = 'invented-e2e-token-0123456789abcdef';
const WRONG_TOKEN = 'invented-wrong-token-fedcba9876543210';
const fakeOldSystem = fakeSevdeskFetch({ token: FETCH_TOKEN });

/** The page back at its top: after a click that scrolled, the sticky bars would cover the first lines (and a covered link fails the target-size check). */
const capture = (name: string): Promise<void> => captureScreen(page, name, { settle: () => page.evaluate(() => window.scrollTo(0, 0)) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  folder = await mkdtemp(join(tmpdir(), 'marie-e2e-import-'));
  harness = await startHarness({ importDirectory: folder, importFetchTesting: { fetch: fakeOldSystem.fetch, delayMs: 0, sleep: async () => undefined } });
  owner = await bootstrapOwner(harness);
  // One sealed export, one whose file was changed after it was sealed, and one without a manifest, in the organization's folder.
  const orgFolder = join(folder, owner.organizationId);
  // Two issued invoices of closed years, one of them paid: the run puts them into the invoice archive (ADR-0067).
  const exported = openYearExport((builder) => {
    builder.invoice({ id: 9001, date: '2025-03-01', status: '1000', positions: [{ rate: 20, net: 10000, text: 'Fotoshooting Produktbilder' }], file: makePdf(['Rechnung RE-9001', 'Corge Kunde GmbH', 'Fotoshooting Produktbilder', 'Gesamtbetrag 120,00 EUR']) });
    builder.transaction(9101, 201, '2025-03-10', { amount: 12000 }).link({ object: 'Invoice', documentId: 9001, transaction: 9101, amount: 12000, date: '2025-03-10' });
    builder.invoice({ id: 9002, date: '2024-04-01', status: '200', positions: [{ rate: 20, net: 2000, text: 'Beratung' }] });
  });
  await writeExport(join(orgFolder, 'export-sealed'), exported);
  await writeExport(join(orgFolder, 'export-tampered'), openYearExport());
  await appendFile(join(orgFolder, 'export-tampered', 'vouchers.json'), ' ');
  await writeExport(join(orgFolder, 'export-unsealed'), openYearExport());
  await rm(join(orgFolder, 'export-unsealed', 'manifest.json'));
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await rm(folder, { recursive: true, force: true });
});

test('the settings page leads to the import, which starts at the export and lists all nine steps', async () => {
  await page.goto('/settings');
  await page.getByTestId('import-link').click();
  await expect(page.getByRole('heading', { name: 'Import aus dem alten System', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Schritte des Imports' });
  await expect(nav.getByRole('listitem')).toHaveCount(9);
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

test('source: the export is fetched from the old system with a token, which is nowhere but in the one request; a refused token says so', async () => {
  await page.goto('/settings/import');
  const section = page.getByTestId('import-fetch');
  await expect(section.getByRole('heading', { name: 'Export aus dem alten System abholen' })).toBeVisible();
  const token = section.getByLabel('Token des alten Systems');
  await expect(token).toHaveAttribute('type', 'password');
  await expect(section.getByRole('button', { name: 'Abruf starten' })).toBeDisabled();
  await capture('90a-import-fetch');

  // A token the old system refuses (the fake answers 401): the fetch fails with the sentence for the code, the field is empty.
  await token.fill(WRONG_TOKEN);
  await section.getByRole('button', { name: 'Abruf starten' }).click();
  await expect(section.getByTestId('import-fetch-failed')).toContainText('Das alte System hat den Token nicht angenommen.', { timeout: 30_000 });
  await expect(token).toHaveValue('');
  await capture('90b-import-fetch-refused');

  // The right token: the fetch runs to its end and the new export is in the list.
  const listBefore = await page.getByRole('group', { name: 'Exporte im Importordner' }).getByRole('radio').count();
  await token.fill(FETCH_TOKEN);
  await section.getByRole('button', { name: 'Abruf starten' }).click();
  await expect(token).toHaveValue('');
  await expect(section.getByTestId('import-fetch-finished')).toContainText('liegt im Importordner', { timeout: 60_000 });
  const list = page.getByRole('group', { name: 'Exporte im Importordner' });
  await expect(list.getByRole('radio')).toHaveCount(listBefore + 1);
  await capture('90c-import-fetch-finished');

  const fetched = list.getByRole('radio', { name: /sevdesk-/u });
  await fetched.check();
  await page.getByRole('button', { name: 'Diesen Export wählen' }).click();
  await expect(page.getByText(/Der Export sevdesk-.* ist gewählt\./u)).toBeVisible();
  await expect(page.getByTestId('import-seal')).toContainText('Das Siegel stimmt');

  // Back to the export the other tests go on with.
  await list.getByRole('radio', { name: /export-sealed/u }).check();
  await page.getByRole('button', { name: 'Diesen Export wählen' }).click();
  await expect(page.getByText('Der Export export-sealed ist gewählt.')).toBeVisible();

  // The token string is in no address and in no storage of the browser.
  for (const secret of [FETCH_TOKEN, WRONG_TOKEN]) {
    expect(page.url()).not.toContain(secret);
    const state = JSON.stringify(await context.storageState());
    expect(state).not.toContain(secret);
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(secret);
    expect(await page.content()).not.toContain(secret);
  }
  // Only GET requests went to the old system (the fake saw nothing else), each with the token in the header.
  expect(fakeOldSystem.requests.every((request) => request.method === 'GET')).toBe(true);

  await page.setViewportSize({ width: 360, height: 740 });
  await expect(section.getByRole('heading', { name: 'Export aus dem alten System abholen' })).toBeVisible();
  await capture('90d-import-fetch-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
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

test('report: the dry run says whether it can start and sorts the notes by what a person does', async () => {
  await page.getByTestId('import-step-report').click();
  await expect(page.getByRole('heading', { name: 'Probelauf-Bericht', level: 2 })).toBeVisible();
  await expect(page.getByText('Was übernommen würde')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Zahlen je Jahr' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Was Sie wissen sollten', level: 3 })).toBeVisible();
  await expect(page.getByText(/Der Import kann so starten\.|Vor dem Import noch zu tun/u)).toBeVisible();
  await expect(page.locator('[data-testid^="import-problems-"]').first()).toBeAttached();
  await capture('93-import-report');
});

/** One row or block of a mapping screen: the first offered category and tax code, as a person would click them. */
async function chooseFirstOffers(block: ReturnType<Page['locator']>): Promise<void> {
  for (const name of ['Kategorie', 'Steuercode']) {
    await block.getByRole('combobox', { name }).click();
    await block.getByRole('listbox', { name }).getByRole('option').first().click();
  }
}

test('bank accounts: nothing is chosen at first; the person decides every account and the mapping becomes complete', async () => {
  await page.goto('/settings/import?step=bank');
  await expect(page.getByRole('heading', { name: 'Bankkonten', level: 2 })).toBeVisible();
  await expect(page.getByTestId('import-mapping-state')).toContainText('Nicht gespeichert');
  const form = page.getByTestId('import-bank-form');
  const selects = form.getByRole('combobox', { name: 'Zuordnung' });
  const count = await selects.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) await expect(selects.nth(index)).toHaveValue('');
  await expect(form.getByRole('textbox', { name: 'Nahtdatum' })).toHaveCount(0);

  // The accounts with transactions become bank accounts (the proposal of the server stays as it is), the others are left out.
  const read = await owner.command<{ mapping: { checkAccounts: { transactionsBeforeUntil: number }[] } }>('import_draft.bank_mapping', {});
  for (let index = 0; index < count; index += 1) {
    await selects.nth(index).selectOption(read.mapping.checkAccounts[index]!.transactionsBeforeUntil > 0 ? 'bank_account' : 'none');
  }
  await expect(page.getByTestId('import-mapping-dirty')).toBeVisible();
  await capture('94a-import-bank');
  await form.getByTestId('import-mapping-save').click();
  await expect(form.getByText('Die Zuordnung ist gespeichert.')).toBeVisible();
  await expect(page.getByTestId('import-mapping-dirty')).toHaveCount(0);
  await expect(page.getByTestId('import-step-bank')).toContainText('Vollständig');
});

test('booking accounts: the offers come from the check, the filter hides decided rows, and the mapping becomes complete', async () => {
  await page.getByTestId('import-step-accounts').click();
  await expect(page.getByRole('heading', { name: 'Buchungskonten', level: 2 })).toBeVisible();
  const form = page.getByTestId('import-account-form');
  const rows = form.locator('section[data-state]');
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  await expect(form.getByRole('combobox', { name: 'Kategorie' }).first()).toHaveValue('');
  await expect(form.getByText('Offen').first()).toBeVisible();
  // the box for an agent is folded at the top while a row is open
  await expect(page.getByTestId('import-agent-box')).toBeVisible();

  // Saving an incomplete mapping is possible: decide the first row only.
  await chooseFirstOffers(rows.first());
  await form.getByTestId('import-mapping-save').click();
  await expect(form.getByText('Die Zuordnung ist gespeichert.')).toBeVisible();
  await expect(page.getByTestId('import-step-accounts')).toContainText(count > 1 ? 'Unvollständig' : 'Vollständig');

  if (count > 1) {
    await form.getByRole('checkbox', { name: /Nur offene Zeilen zeigen/u }).check();
    await expect(form.locator('section[data-state]')).toHaveCount(count - 1);
    await form.getByRole('checkbox', { name: /Nur offene Zeilen zeigen/u }).uncheck();
    for (let index = 1; index < count; index += 1) await chooseFirstOffers(form.locator('section[data-state]').nth(index));
    await form.getByTestId('import-mapping-save').click();
    await expect(form.getByText('Die Zuordnung ist gespeichert.')).toBeVisible();
  }
  await expect(page.getByTestId('import-step-accounts')).toContainText('Vollständig');
  await expect(page.getByTestId('import-agent-box')).toHaveCount(0);
  await capture('94b-import-accounts');
  // The revenue voucher of the export is an income receipt: its row stands apart, under its own heading, apart from the expense rows.
  const income = form.getByTestId('import-income-rows');
  await expect(income.getByRole('heading', { name: 'Einnahmen ohne eigene Rechnung' })).toBeVisible();
  await expect(income.locator('section[data-state]')).toHaveCount(1);
  // Three kinds: income, the refund of an expense (a supplier's credit note), no income.
  await expect(income.getByRole('combobox', { name: 'Art' }).locator('option')).toHaveCount(3);
  await expect(income.getByRole('combobox', { name: 'Art' }).locator('option', { hasText: 'Erstattung einer Ausgabe' })).toHaveCount(1);
  await income.scrollIntoViewIfNeeded();
  await capture('94-import-accounts-revenue');
  // The single positions behind a combination: a dialog, as many rows as the button counts; the form behind it stays clean.
  const lookButton = rows.first().getByTestId('import-positions-open');
  const looked = Number(/\((\d+)\)/u.exec((await lookButton.textContent()) ?? '')?.[1]);
  expect(looked).toBeGreaterThan(0);
  await lookButton.click();
  const positions = page.getByTestId('import-positions');
  await expect(positions).toBeVisible();
  await expect(positions.getByTestId('import-position')).toHaveCount(looked);
  await expect(positions.getByRole('columnheader', { name: 'Lieferant' })).toBeVisible();
  await expect(positions.getByTestId('import-position').first()).toContainText('Zzyzx');
  await capture('94b2-import-accounts-positions');
  await page.getByTestId('import-positions-close').click();
  await expect(positions).toHaveCount(0);
  await expect(page.getByTestId('import-mapping-dirty')).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(form.locator('section[data-state]').first()).toBeVisible();
  await capture('94c-import-accounts-phone');
  // A wide screen: the page uses all of it; the fields of a combination stay one below the other.
  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect(form.locator('section[data-state]').first()).toBeVisible();
  await capture('94d-import-accounts-wide');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('issued invoices: category and output tax code per combination, then the mapping is complete', async () => {
  await page.getByTestId('import-step-invoices').click();
  await expect(page.getByRole('heading', { name: 'Ausgangsrechnungen', level: 2 })).toBeVisible();
  const form = page.getByTestId('import-invoice-form');
  const read = await owner.command<{ rows: unknown[] }>('import_draft.invoice_mapping', {});
  const rows = form.locator('section[data-state]');
  if (read.rows.length === 0) {
    // The synthetic export has no issued invoice in an open year: the screen says that nothing is to be mapped.
    await expect(form.getByText('Die Ausgangsrechnungen offener Jahre brauchen keine Zuordnung.')).toBeVisible();
    await expect(rows).toHaveCount(0);
  } else {
    await expect(rows).toHaveCount(read.rows.length);
    for (let index = 0; index < read.rows.length; index += 1) await chooseFirstOffers(rows.nth(index));
    await form.getByTestId('import-mapping-save').click();
    await expect(form.getByText('Die Zuordnung ist gespeichert.')).toBeVisible();
    await expect(page.getByTestId('import-step-invoices')).toContainText('Vollständig');
  }
  await capture('94d-import-invoices');
});

test('exceptions: single decision and take back and a receipt for review where offered, an original file, the group buttons, and one confirmation for the rest; then the way to the run is open', async () => {
  await page.goto('/settings/import?step=exceptions');
  await expect(page.getByRole('heading', { name: 'Nicht übernommene Belege', level: 2 })).toBeVisible();
  const summary = page.getByTestId('import-exceptions-summary');
  await expect(summary).toContainText('kommen nicht automatisch mit');
  await expect(page.getByTestId('import-step-exceptions')).toContainText('offen');
  type Overview = { groups: { reason: string; total: number; undecided: number; withAlternative: { total: number; undecided: number } }[] };
  const overview = await owner.command<Overview>('import_draft.list_exceptions', { limit: 1 });
  expect(overview.groups.length).toBeGreaterThan(0);
  await capture('94e-import-exceptions');

  // Where the export offers a choice: one single decision and its take back, a receipt for review, then the group buttons.
  const choiceGroups = overview.groups.filter((group) => group.withAlternative.total > 0);
  if (choiceGroups.length > 0) {
    const first = choiceGroups[0]!;
    const block = page.getByTestId(`import-exception-group-${first.reason}`);
    if ((await block.getAttribute('data-open')) !== 'true') await block.getByRole('button', { name: 'Belege zeigen' }).click();
    const row = block.locator('li[data-decision]').first();
    await expect(row).toHaveAttribute('data-decision', 'none');
    await row.getByRole('button', { name: 'Auslassen' }).click();
    await expect(row).toHaveAttribute('data-decision', 'leave_out');
    await expect(row.getByTestId('import-exception-decision')).toHaveText('Wird ausgelassen');
    await row.getByRole('button', { name: 'Zurücknehmen' }).click();
    await expect(row).toHaveAttribute('data-decision', 'none');
    await row.getByRole('button', { name: 'Zur Prüfung übernehmen' }).click();
    await expect(row).toHaveAttribute('data-decision', 'as_receipt_for_review');
    await expect(row.getByTestId('import-exception-decision')).toHaveText('Kommt zur Prüfung');
    await row.getByRole('button', { name: 'Zurücknehmen' }).click();
    await expect(row).toHaveAttribute('data-decision', 'none');
    for (const group of choiceGroups) {
      const section = page.getByTestId(`import-exception-group-${group.reason}`);
      await section.getByTestId('import-exceptions-all-leave_out').click();
      await expect(section.getByTestId('import-exception-group-undecided')).toHaveText('alle entschieden');
    }
  }

  // What stays in the old system (issued invoices, a few kinds of voucher; the synthetic export may have none): read-only documents, then one confirmation.
  // The original of a document is shown from the stay block where there is one, else from a block of the choice.
  const stay = page.getByTestId('import-exceptions-stay');
  const stayBlock = stay.locator('section[data-testid^="import-exception-stay-"]').first();
  const hasStay = (await stayBlock.count()) > 0;
  if (hasStay) {
    await stayBlock.getByRole('button', { name: 'Belege zeigen' }).click();
    await expect(stayBlock.locator('li[data-decision]').first().getByRole('button', { name: 'Auslassen' })).toHaveCount(0);
  }
  const fileRowId = await page.locator('li[data-decision]').filter({ has: page.getByRole('button', { name: 'Original zeigen' }) }).first().getAttribute('data-testid');
  const withFile = page.getByTestId(fileRowId!);
  await withFile.getByRole('button', { name: 'Original zeigen' }).click();
  await expect(withFile.getByTestId('import-exception-original')).toBeVisible();
  await expect(withFile.getByTestId('import-exception-original').getByRole('region')).toBeVisible();
  await capture('94f-import-exceptions-original');
  await withFile.getByRole('button', { name: 'Original ausblenden' }).click();
  await expect(withFile.getByTestId('import-exception-original')).toHaveCount(0);
  if (hasStay) {
    await stay.getByTestId('import-exceptions-stay-confirm').click();
    await expect(stay.getByTestId('import-exceptions-stay-confirmed')).toContainText('Bestätigt:');
  }
  await expect(summary.getByRole('link', { name: 'Weiter zum Start des Imports' })).toBeVisible();
  await expect(page.getByTestId('import-step-exceptions')).toContainText('Alles entschieden');
  await capture('94g-import-exceptions-done');
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(summary).toBeVisible();
  await capture('94h-import-exceptions-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('run: the start waits for the last closed year to be typed, then the run goes through and its result is shown', async () => {
  await page.goto('/settings/import?step=run');
  const form = page.getByTestId('import-run-form');
  const start = form.getByTestId('import-start');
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

test('the invoices of closed years are found in the archive, with their PDF and the entry of the payment', async () => {
  await page.goto('/invoices');
  await page.getByRole('tab', { name: 'Archiv' }).click();
  const table = page.getByTestId('archive-table');
  await expect(table.getByRole('link', { name: 'RE-9001' })).toBeVisible();
  await expect(table.getByRole('link', { name: 'RE-9002' })).toBeVisible();
  await capture('97-invoice-archive');
  await page.setViewportSize({ width: 360, height: 740 });
  await capture('97a-invoice-archive-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  // A search on another tab says that the archive has it too.
  await page.goto('/invoices?q=RE-9001');
  await page.getByRole('link', { name: '1 Treffer im Archiv der abgeschlossenen Jahre' }).click();
  await expect(table.getByRole('link')).toHaveCount(1);
  await table.getByRole('link', { name: 'RE-9001' }).click();
  await expect(page.getByRole('heading', { name: 'RE-9001', level: 1 })).toBeVisible();
  await expect(page.getByTestId('download-pdf')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
  await capture('97b-invoice-archive-page');
  await page.setViewportSize({ width: 360, height: 740 });
  await capture('97c-invoice-archive-page-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  // The payment's entry links back to the invoice.
  await page.getByTestId('archive-entries').getByRole('link').click();
  await expect(page.getByTestId('entry-archive-link')).toHaveText('RE-9001');
  await capture('97d-invoice-archive-entry');
});

test('the run step offers to add invoices that are missing from the archive', async () => {
  // Every planned invoice is in the archive after the run; the answer is changed here so that one is missing, as after a run of before the archive.
  await page.route('**/api/commands/import_draft.get', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { invoiceArchive: { planned: number; archived: number; available: boolean } };
    await route.fulfill({ response, json: { ...body, invoiceArchive: { ...body.invoiceArchive, archived: body.invoiceArchive.planned - 1 } } });
  });
  await page.goto('/settings/import?step=run');
  const offer = page.getByTestId('import-archive-offer');
  await expect(offer).toContainText('Rechnungen abgeschlossener Jahre nachholen');
  await offer.scrollIntoViewIfNeeded();
  await capture('98-import-archive-offer');
  await page.setViewportSize({ width: 360, height: 740 });
  await captureScreen(page, '98a-import-archive-offer-phone', { settle: () => offer.scrollIntoViewIfNeeded() });
  await page.setViewportSize({ width: 1280, height: 800 });
  await offer.getByTestId('import-archive-start').click();
  await capture('98b-import-archive-confirm');
  await page.getByTestId('import-archive-confirm').click();
  await expect(page.getByTestId('import-archive-result')).toBeVisible({ timeout: 60_000 });
  await capture('98c-import-archive-done');
  await page.unroute('**/api/commands/import_draft.get');
});
