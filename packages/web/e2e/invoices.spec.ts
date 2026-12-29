/**
 * Outgoing invoices in a real browser against the real server: a draft with several rates and a discount, the validation panel (an error fixed, a warning acknowledged), the live
 * preview, issuing with the number announced, the PDF (a download that is a PDF and is in the access log), a partial and a rest
 * payment with posted entries, the VAT period with its drill-down to the invoice, an EU business customer, a customer without
 * a verified rule, cancellation (of an unpaid invoice, refused for a paid one), copying, an agent's held `invoice.issue`, a
 * keyboard-only pass and a phone. Its own server and database. Meine Firma and the contacts are in company-contacts.spec.ts,
 * the editor at several widths in invoice-editor-layout.spec.ts; here both come through the API.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAgent, type Agent } from './agent.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openFilterPanel, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let agent: Agent | undefined;
const ids: Record<string, string> = {};

const now = new Date();
const YEAR = now.getFullYear();
const MONTH = now.getMonth() + 1;

const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 80): Promise<void> => {
  const seen: string[] = [];
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      return (element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
    });
    seen.push(name.slice(0, 30));
    if (matches(name)) return;
  }
  throw new Error(`The keyboard never reached the element. It visited: ${seen.join(' | ')}`);
};

/** Waits until the editor says "Gespeichert" and the totals are the server's. */
async function saved(target: Page): Promise<void> {
  await expect(target.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
}

async function addLine(target: Page, index: number, line: { description: string; quantity?: string; unit?: string; price: string; discount?: string; taxCode?: string }): Promise<void> {
  await target.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(target.locator(`#line-${index}-name`)).toBeFocused();
  await target.locator(`#line-${index}-name`).fill(line.description);
  if (line.quantity !== undefined) await target.locator(`#line-${index}-quantity`).fill(line.quantity);
  if (line.unit !== undefined) await target.locator(`#line-${index}-unit`).selectOption(line.unit);
  await target.locator(`#line-${index}-price`).fill(line.price);
  if (line.discount !== undefined) {
    await target.locator(`#line-${index}-discountMode`).selectOption('percent');
    await target.locator(`#line-${index}-discount`).fill(line.discount);
  }
  if (line.taxCode !== undefined) await target.locator(`#line-${index}-taxCode`).selectOption(line.taxCode);
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: harness.origin });
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH',
    addressLine1: 'Hauptstraße 12',
    postalCode: '1010',
    city: 'Wien',
    country: 'AT',
    vatId: 'ATU12345678',
    taxNumber: '12 345/6789',
    bankAccountHolder: 'Muster Beratung GmbH',
    iban: 'AT611904300234573201',
    bic: 'BKAUATWW',
    email: 'office@muster.example',
    defaultPaymentDays: 14,
  });
  // Moser has no address yet: the first draft shows that as an error and the test fixes it in the contact form.
  const create = async (input: Record<string, unknown>): Promise<string> => (await owner.command<{ contact: { id: string } }>('contact.create', input)).contact.id;
  ids['moser'] = await create({ kind: 'company', name: 'Kundin Moser GmbH', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  ids['huber'] = await create({ kind: 'person', isBusiness: true, name: 'Huber Einzelunternehmen', addressLine1: 'Dorfplatz 1', postalCode: '5020', city: 'Salzburg', country: 'AT', isCustomer: true });
  ids['berlin'] = await create({ kind: 'company', name: 'Berliner Beratung GmbH', addressLine1: 'Unter den Linden 1', postalCode: '10117', city: 'Berlin', country: 'DE', vatId: 'DE123456789', isCustomer: true, defaultLanguage: 'en' });
  ids['zurich'] = await create({ kind: 'company', name: 'Zürcher AG', addressLine1: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH', isCustomer: true });
});

test.afterAll(async () => {
  await agent?.close();
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('a draft: several rates and a discount, the server computes, the validation shows an error that is fixed and a warning that is acknowledged, the preview is live', async () => {
  await page.goto('/invoices');
  await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['draft'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('tax-suggestion')).toContainText('Normalsteuersatz');

  await addLine(page, 0, { description: 'Beratung Projektphase 1', quantity: '1,5', unit: 'hour', price: '120,00', discount: '10' });
  await saved(page);
  await expect(page.getByTestId('line-result-0')).toContainText(/Netto 162,00\s€/u);
  await addLine(page, 1, { description: 'Reisekosten', quantity: '3', price: '33,33' });
  await addLine(page, 2, { description: 'Fachbuch', price: '50,00', taxCode: 'AT:vat.reduced_10' });
  await addLine(page, 3, { description: 'Projektpauschale', unit: 'flat', price: '10.000,00' });
  await saved(page);
  // Net 10 311,99; 20 % group 10 261,99 with 2 052,40 tax; 10 % group 50,00 with 5,00 tax; gross 12 369,39.
  await expect(page.getByTestId('total-gross')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Netto 10\.261,99\s€, Steuer 2\.052,40\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Netto 50,00\s€, Steuer 5,00\s€/u);
  await expect(page.getByTestId('line-result-1')).toContainText(/Netto 99,99\s€/u);
  // The title of the invoice (ADR-0068): a field of its own, saved with the draft.
  await page.getByRole('textbox', { name: 'Titel' }).fill('Website Relaunch');
  await expect(page.getByTestId('save-state')).toHaveText('Gespeichert', { timeout: 15_000 });

  // The preview is the server's PDF, drawn by the viewer; at 1280 px it is hidden until it is asked for.
  await expect(page.locator('#invoice-pane-preview')).toHaveCount(0);
  await page.getByTestId('toggle-preview').click();
  const preview = page.locator('#invoice-pane-preview');
  await expect(preview.locator('canvas').first()).toBeVisible();
  await page.getByTestId('toggle-preview').click();
  await expect(preview).toHaveCount(0);

  // An error: the customer has no address.
  const panel = page.getByTestId('validation-panel');
  await expect(panel.locator('[data-severity="error"]').first()).toContainText(/Anschrift/u);
  await expect(page.getByTestId('open-issue')).toBeDisabled();
  await expect(page.getByTestId('issue-reason')).toContainText('verhindert');
  await panel.locator('[data-severity="error"]').first().getByText('Rechtsgrundlage').click();
  await expect(panel.locator('[data-severity="error"]').first()).toContainText('§ 11');
  await captureScreen(page, '74-invoice-editor-errors');
  await panel.locator('[data-severity="error"]').first().getByRole('link', { name: 'Zum Kontakt' }).click();
  const contact = page.getByTestId('contact-form');
  await contact.getByLabel('Straße und Hausnummer').fill('Ringstraße 5');
  await contact.getByLabel('Postleitzahl').fill('4020');
  await contact.getByLabel('Ort', { exact: true }).fill('Linz');
  await contact.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.').first()).toBeVisible();
  await page.goto(`/invoices/${ids['draft']}`);
  await expect(page.getByTestId('validation-panel').locator('[data-severity="error"]')).toHaveCount(0);

  // A warning: the supply is long ago. It must be acknowledged before issuing.
  await page.locator('#invoice-serviceFrom').fill('1.1.2026');
  await saved(page);
  const warning = page.getByTestId('validation-panel').locator('[data-severity="warning"]').first();
  await expect(warning).toContainText(/sechs Monaten|Monate/u);
  await expect(page.getByTestId('open-issue')).toBeDisabled();
  await expect(page.getByTestId('issue-reason')).toContainText('Kenntnisnahme');
  await warning.getByRole('checkbox', { name: 'Zur Kenntnis genommen' }).check();
  await expect(page.getByTestId('open-issue')).toBeEnabled();
  // The positions scroll under the sticky page header and the sticky bar; a half-covered row fails the
  // target-size check. Put the middle of the table into the middle of the window (the rows are taller since the name and the description are two fields, and the description has a toolbar), clear of both.
  await captureScreen(page, '75-invoice-editor', {
    settle: () => page.locator('tr[data-line-index="1"]').evaluate((element) => element.scrollIntoView({ block: 'center' })),
  });
});

test('issue: the dialog shows the number the server announces, and the invoice gets exactly that; the PDF is a PDF and its download is in the access log', async () => {
  await page.goto(`/invoices/${ids['draft']}`);
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
  await page.getByTestId('validation-panel').locator('[data-severity="warning"]').first().getByRole('checkbox').check();
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  const announced = (await dialog.getByTestId('issue-number').textContent()) as string;
  expect(announced).toBe(`${YEAR}-0001`);
  await expect(dialog).toContainText('Kundin Moser GmbH');
  await expect(dialog).toContainText('Ringstraße 5');
  await expect(dialog).toContainText(/12\.369,39\s€/u);
  await expect(dialog.getByTestId('issue-acknowledged')).toBeVisible();
  await expect(dialog).toContainText('Danach lässt sich nichts mehr ändern');
  await captureScreen(page, '76-issue-dialog', { fullPage: false });
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: announced })).toBeVisible();
  ids['invoice'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('issued-gross')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByText('Diese Angaben sind eingefroren')).toBeVisible();
  await expect(page.getByTestId('open-issue')).toHaveCount(0);

  const logged = async (): Promise<number> => (await owner.command<{ entries: { documentId?: string | null }[] }>('file_access.list', {})).entries.filter((entry) => entry.documentId === ids['invoice']).length;
  const before = await logged();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-pdf').click()]);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(download.suggestedFilename()).toBe(`${announced}.pdf`);
  expect(await logged()).toBeGreaterThan(before);
  await expect(page.locator('canvas').first()).toBeVisible();
  await captureScreen(page, '77-invoice-issued');
});

test('payments: a partial payment and the rest are booked and posted, an over-payment is refused, the status follows, the journal and the VAT period lead back to the invoice', async () => {
  await page.goto(`/invoices/${ids['invoice']}`);
  await page.getByTestId('record-payment').click();
  let dialog = page.getByRole('dialog');
  // Pre-filled with what is open.
  await expect(dialog.getByLabel('Betrag')).toHaveValue('12369,39');
  await dialog.getByLabel('Betrag').fill('5.000,00');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await expect(dialog.getByRole('heading', { name: 'Die Buchung der Zahlung' })).toBeVisible();
  await expect(dialog).toContainText(/5\.000,00\s€/u);
  await captureScreen(page, '78-payment-preview', { fullPage: false });
  await dialog.getByTestId('post-payment').click();
  await expect(dialog.getByRole('heading', { name: 'Zahlung gebucht' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.getByText('Teilweise bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-paid')).toContainText(/5\.000,00\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/7\.369,39\s€/u);

  // More than is open is refused, with the draft nowhere.
  await page.getByTestId('record-payment').click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Betrag')).toHaveValue('7369,39');
  await dialog.getByLabel('Betrag').fill('8.000,00');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await expect(dialog.getByRole('alert')).toContainText('mehr, als auf dieser Rechnung noch offen ist');
  await dialog.getByLabel('Betrag').fill('7.369,39');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await dialog.getByTestId('post-payment').click();
  await expect(dialog.getByRole('heading', { name: 'Zahlung gebucht' })).toBeVisible();
  await dialog.getByRole('link', { name: 'Buchung im Journal ansehen' }).click();

  // The entry leads back to the invoice.
  await expect(page.getByTestId('entry-invoice-link')).toBeVisible();
  await captureScreen(page, '79-entry-of-invoice');
  await page.getByTestId('entry-invoice-link').click();
  await expect(page.getByText('Bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-open')).toContainText(/0,00\s€/u);
  const rows = page.getByTestId('payments').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Gebucht');
  await captureScreen(page, '80-invoice-paid');

  // The VAT period of the payments shows the base of the sales, with the way back to the invoice.
  await page.goto(`/vat/month/${YEAR}/${MONTH}`);
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="022"]')).toContainText(/10\.261,99\s€/u);
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="029"]')).toContainText(/50,00\s€/u);
  await page.getByTestId('vat-lines').locator('tr[data-line="022"]').getByRole('button', { name: /Buchungen ansehen|Buchung ansehen/u }).click();
  await expect(page.getByTestId('drill-invoice-link').first()).toBeVisible();
  await captureScreen(page, '81-vat-drill-invoice');
  await page.getByTestId('drill-invoice-link').first().click();
  await expect(page.getByRole('heading', { level: 1, name: `${YEAR}-0001` })).toBeVisible();
});

test('an EU business customer: the resolver says why, no Austrian VAT, the note is shown as it will print, and the issued invoice is cancelled', async ({ browser }) => {
  void browser;
  await page.goto(`/contacts/${ids['berlin']}`);
  await page.getByRole('link', { name: 'Neue Rechnung' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['eu'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('tax-suggestion')).toContainText(/anderen EU-Mitgliedstaat/u);
  await expect(page.getByLabel('Sprache der Rechnung')).toHaveValue('en');
  await addLine(page, 0, { description: 'Consulting services', quantity: '10', unit: 'hour', price: '100,00' });
  await saved(page);
  await expect(page.getByTestId('total-gross')).toContainText(/1\.000,00\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Steuer 0,00\s€/u);
  await expect(page.getByTestId('line-result-0')).toContainText(/USt 0,00\s€/u);
  const notes = page.getByTestId('invoice-notes');
  await expect(notes).toContainText('Reverse charge');
  await expect(notes).toContainText('Textvorschlag von MARIE, steuerlich nicht geprüft.');
  await captureScreen(page, '82-invoice-eu');
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.getByTestId('open-issue').click();
  await page.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: `${YEAR}-0002` })).toBeVisible();
  ids['euInvoice'] = page.url().split('/').pop() as string;

  // Cancelling an unpaid invoice: its own document with its own number, linked both ways.
  await page.getByTestId('cancel-invoice').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Stornobeleg');
  await captureScreen(page, '83-cancel-dialog', { fullPage: false });
  await dialog.getByLabel('Grund (optional)').fill('Auftrag entfallen');
  await dialog.getByTestId('confirm-cancel').click();
  await expect(page.getByRole('heading', { level: 1, name: `ST-${YEAR}-0001` })).toBeVisible();
  await expect(page.getByText('Das ist ein Stornobeleg')).toBeVisible();
  await expect(page.getByTestId('invoice-link')).toContainText(`${YEAR}-0002`);
  await page.getByTestId('invoice-link').getByRole('link').click();
  await expect(page.getByText('Diese Rechnung ist storniert')).toBeVisible();
  await expect(page.getByTestId('invoice-link')).toContainText(`ST-${YEAR}-0001`);
  await expect(page.getByTestId('cancel-invoice')).toHaveCount(0);
  await captureScreen(page, '84-invoice-cancelled');
});

test('a cancellation is refused while payments exist, and says which steps to take in which order; a paid invoice can be copied into a new draft', async () => {
  await page.goto(`/invoices/${ids['invoice']}`);
  await page.getByTestId('cancel-invoice').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('confirm-cancel').click();
  await expect(dialog.getByTestId('cancel-has-payments')).toContainText('Reihenfolge');
  await captureScreen(page, '85-cancel-refused', { fullPage: false });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();

  await page.getByTestId('copy-invoice').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  expect(page.url().split('/').pop()).not.toBe(ids['invoice']);
  await expect(page.locator('[data-line-index]')).toHaveCount(4);
  await expect(page.locator('#line-3-name')).toHaveValue('Projektpauschale');
  await saved(page);
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('a customer outside the EU: no verified rule, so the screen asks for the tax and says to ask the tax advisor; the choice is never made silently', async () => {
  await page.goto(`/contacts/${ids['zurich']}`);
  await page.getByRole('link', { name: 'Neue Rechnung' }).click();
  const note = page.getByTestId('tax-none');
  await expect(note).toBeVisible();
  await expect(note).toContainText('Steuerberat');
  await page.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(page.locator('#line-0-name')).toBeFocused();
  await page.locator('#line-0-name').fill('Beratung');
  await page.locator('#line-0-price').fill('100,00');
  await expect(page.locator('#line-0-taxCode')).toHaveValue('');
  await expect(page.getByText(/Wählen Sie die Steuer für diese Position/u)).toBeVisible();
  await captureScreen(page, '86-invoice-no-rule');
  await page.locator('#line-0-taxCode').selectOption('AT:vat.standard');
  await saved(page);
  await expect(page.getByTestId('validation-panel')).toContainText(/keine verifizierte Regel/u);
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('the list: tabs by state, "Überfällig" from the due date, search, per row the open amount and the sum of what is open, the keyboard moves between rows', async () => {
  // An invoice that is already past its due date, through the API.
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['moser'], issueDate: '2026-01-10', serviceFrom: '2026-01-10', dueDate: '2026-01-24', lines: [{ name: 'Altauftrag', unitPrice: 10_000 }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  ids['overdue'] = draft.id;
  const second = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['huber'], dueDate: `${YEAR + 1}-12-31`, title: 'Laufende Betreuung der Website samt Donaudampfschifffahrtsgesellschaftskapitänsfotografie', lines: [{ name: 'Zweitauftrag', unitPrice: 20_000 }] });
  await owner.command('invoice.issue', { id: second.id, acknowledgedWarnings: [] });

  await page.goto('/invoices');
  const table = page.getByTestId('invoice-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table).toContainText(`${YEAR}-0003`);
  await expect(page.getByTestId('open-total')).toContainText(/360,00\s€/u);
  await expect(page.getByTestId('open-total')).not.toContainText('12.369');
  await captureScreen(page, '87-invoice-list');

  // Sorted by the gross amount, the largest first, then turned; back to the default, the newest first.
  const gross = table.getByRole('columnheader', { name: 'Brutto' });
  await gross.getByRole('button').click();
  await expect(gross).toHaveAttribute('aria-sort', 'descending');
  await expect(table.locator('tbody tr').first()).toContainText(/240,00\s€/u);
  await expect(gross.getByRole('button')).toBeFocused();
  await captureScreen(page, '87d-invoice-list-sorted');
  await gross.getByRole('button').click();
  await expect(table.locator('tbody tr').first()).toContainText(/120,00\s€/u);
  await expect(page).toHaveURL(/sort=amount&order=asc/u);
  await table.getByRole('columnheader', { name: 'Datum' }).getByRole('button').click();
  await expect(page).not.toHaveURL(/sort=/u);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill(`${YEAR}-0003`);
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('moser');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  // The title stands below the customer and is searched; on the page of the issued invoice it is changed, the PDF keeps the old one.
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');
  await expect(table.getByTestId('row-title')).toContainText('Laufende Betreuung');
  await page.getByRole('tab', { name: 'Alle' }).click();
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('Relaunch');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.getByTestId('row-title')).toHaveText('Website Relaunch');
  await table.getByRole('link', { name: `${YEAR}-0001` }).click();
  await expect(page.getByTestId('document-title-text')).toHaveText('Website Relaunch');
  await page.getByRole('button', { name: 'Titel ändern' }).click();
  await expect(page.getByRole('textbox', { name: 'Titel' })).toBeFocused();
  await page.getByRole('textbox', { name: 'Titel' }).fill('Neue Website');
  await captureScreen(page, '87b-invoice-title-form', { fullPage: false });
  await page.getByRole('textbox', { name: 'Titel' }).press('Enter');
  await expect(page.getByTestId('document-title-text')).toHaveText('Neue Website');
  await expect(page.getByTestId('title-not-printed')).toContainText('„Website Relaunch“');
  await captureScreen(page, '87c-invoice-title-changed', { fullPage: false });
  await page.goto('/invoices?tab=all&q=Neue%20Website');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.goto('/invoices');

  await page.getByRole('tab', { name: 'Überfällig' }).click();
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0003`);
  await page.getByRole('tab', { name: 'Bezahlt', exact: true }).click();
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0001`);
  await page.getByRole('tab', { name: 'Storniert' }).click();
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0002`);
  await page.getByRole('tab', { name: 'Teilweise bezahlt' }).click();
  await expect(page.getByText('Keine teilweise bezahlten Rechnungen')).toBeVisible();
  await page.getByRole('tab', { name: 'Entwürfe' }).click();
  await expect(page.getByText('Keine Entwürfe')).toBeVisible();

  // Keyboard: tabs by arrows, rows by arrows.
  await page.getByRole('tab', { name: 'Entwürfe' }).focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Entwürfe' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Offen' })).toBeFocused();
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(2);
  await page.getByTestId('invoice-table').locator('a[data-invoice-link]').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('invoice-table').locator('a[data-invoice-link]').nth(1)).toBeFocused();
});

test('an agent issues an invoice: the action waits, the preview shows number, recipient and total, the approval issues it, the activity links to the invoice', async ({ browser }) => {
  agent = await connectAgent(browser, harness, owner, ['invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read']);
  const draft = await agent.call('invoice.draft.create', { contactId: ids['huber'], lines: [{ name: 'Agentenarbeit', unitPrice: 20_000 }] });
  const held = await agent.call('invoice.issue', { id: draft['id'], acknowledgedWarnings: [] });
  expect(held['status']).toBe('confirmation_required');
  ids['agentInvoice'] = draft['id'] as string;
  // Nothing is issued yet.
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['agentInvoice'] })).document.status).toBe('draft');

  await page.goto('/journal');
  await expect(page.getByTestId('approvals-badge')).toContainText('1');
  await page.goto('/approvals');
  const card = page.locator('[data-pending-id]').first();
  await expect(card.getByRole('heading', { level: 2, name: 'Rechnung ausstellen' })).toBeVisible();
  const preview = card.getByTestId('invoice-issue-preview');
  await expect(preview).toContainText(`${YEAR}-0005`);
  await expect(preview).toContainText('Huber Einzelunternehmen');
  await expect(preview).toContainText(/240,00\s€/u);
  await expect(preview).toContainText('Die Prüfung findet keinen Fehler.');
  await captureScreen(page, '88-approval-invoice');
  await card.getByRole('button', { name: 'Freigeben: Rechnung ausstellen' }).click();
  await expect(page.getByText('Freigegeben und ausgeführt: Rechnung ausstellen.')).toBeVisible();
  const issued = await owner.command<{ document: { status: string; number: string } }>('invoice.get', { id: ids['agentInvoice'] });
  expect(issued.document).toMatchObject({ status: 'issued', number: `${YEAR}-0005` });

  await page.goto('/agents');
  await page.locator('[data-grant-id] h2 button').first().click();
  await page.getByRole('button', { name: 'Aktivität anzeigen' }).click();
  await expect(page.getByRole('link', { name: 'Rechnung ansehen' }).first()).toHaveAttribute('href', new RegExp(`/invoices/${ids['agentInvoice']}$`, 'u'));
  // The same words as the consent page: the level most commands have, and how many wait for a person.
  await expect(page.locator('[data-grant-id]').first()).toContainText('Aktionen, die auf Ihre Freigabe warten');
  await captureScreen(page, '89-agents-invoices');
});

test('keyboard only: from the navigation to a new invoice, a line, a move of the line, a save and the help', async () => {
  await page.goto('/journal');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('g');
  await page.keyboard.press('i');
  await expect(page).toHaveURL(/\/invoices/u);
  await tabsTo(page, (name) => name === 'Neue Rechnung');
  await page.keyboard.press('Enter');
  const combo = page.getByRole('combobox', { name: 'Kunde' });
  await expect(combo).toBeVisible();
  await tabsTo(page, (name) => name.startsWith('Kunde'));
  await page.keyboard.type('Huber');
  // Enter chooses only an option that is shown: on a busy machine the customers arrive after the typing.
  await expect(page.getByRole('option', { name: /^Huber Einzelunternehmen/u })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();

  await tabsTo(page, (name) => name === 'Position hinzufügen');
  await page.keyboard.press('Enter');
  await expect(page.locator('#line-0-name')).toBeFocused();
  await page.keyboard.type('Erste Position');
  await tabsTo(page, (name) => name === 'Einzelpreis netto');
  await page.keyboard.type('12,50');
  await tabsTo(page, (name) => name === 'Position hinzufügen');
  await page.keyboard.press('Enter');
  await expect(page.locator('#line-1-name')).toBeFocused();
  await page.keyboard.type('Zweite Position');
  // Alt+arrow in a field of the line moves it; the focus stays with it.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('#line-0-name')).toHaveValue('Zweite Position');
  await expect(page.locator('#line-0-name')).toBeFocused();
  await page.keyboard.press('Control+s');
  await saved(page);
  await expect(page.locator('#line-1-price')).toHaveValue('12,50');
  ids['keyboard'] = page.url().split('/').pop() as string;

  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('?');
  const help = page.getByRole('dialog');
  await expect(help).toContainText('In der Rechnung');
  await expect(help).toContainText('Position nach oben oder unten schieben');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('phone: the list, the editor with its two tabs, and the issued invoice fit at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/invoices');
  await expect(page.getByTestId('invoice-table')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-87-invoice-list');
  await page.getByTestId('invoice-table').getByRole('columnheader', { name: 'Kunde' }).getByRole('button').click();
  await expect(page.getByTestId('invoice-table').getByRole('columnheader', { name: 'Kunde' })).toHaveAttribute('aria-sort', 'ascending');
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-87d-invoice-list-sorted');
  await page.goto('/invoices');
  await openFilterPanel(page);
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-87-invoice-list-filters');

  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['huber'], lines: [{ name: 'Telefon', unitPrice: 5000 }] });
  await page.goto(`/invoices/${draft.id}`);
  await expect(page.getByRole('tab', { name: 'Vorschau' })).toBeVisible();
  await expect(page.locator('#invoice-pane-preview')).toBeHidden();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-75-invoice-editor');
  await page.getByRole('tab', { name: 'Vorschau' }).click();
  await expect(page.locator('#invoice-pane-preview canvas').first()).toBeVisible();
  await expect(page.locator('#invoice-pane-form')).toBeHidden();
  await captureScreen(page, 'phone-75b-invoice-preview');
  await owner.command('invoice.draft.discard', { id: draft.id });

  await page.goto(`/invoices/${ids['invoice']}`);
  await expect(page.getByTestId('issued-gross')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  // The label of a tax rate and its amounts never lie over each other: they stand side by side or one below the other.
  const rate = page.getByTestId('issued-gross').locator('xpath=ancestor::dl/div[dt[starts-with(normalize-space(), "Steuersatz")]]').first();
  const overlap = await rate.evaluate((row) => {
    const textBox = (element: Element): DOMRect => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const label = textBox(row.querySelector('dt') as Element);
    const amounts = textBox(row.querySelector('dd') as Element);
    return label.right > amounts.left && label.bottom > amounts.top && amounts.bottom > label.top;
  });
  expect(overlap).toBe(false);
  await captureScreen(page, 'phone-77-invoice-issued');
  await page.goto('/settings/company');
  expect(await noOverflow(page)).toBe(true);
  await page.goto('/contacts');
  expect(await noOverflow(page)).toBe(true);
  await expectAccessible(page, 'contacts on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('a discount on the whole invoice: shown in the field, changed to an amount and removed, the totals follow; it fits at 360 px', async () => {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['huber'], lines: [{ name: 'Workshop', unitPrice: 100_00 }, { name: 'Buch', unitPrice: 50_00, taxCodeKey: 'AT:vat.reduced_10' }], discount: { percentBp: 1000 } });
  await page.goto(`/invoices/${draft.id}`);
  await expect(page.locator('#invoice-discount-value')).toHaveValue('10');
  // 150,00 net less 10 % = 135,00; tax 18,00 + 4,50; gross 157,50
  await expect(page.getByTestId('total-gross')).toContainText(/157,50\s€/u);
  await expect(page.getByTestId('totals-doc-discount')).toContainText(/-15,00\s€/u);
  await page.locator('#invoice-discount-mode').selectOption('amount');
  await page.locator('#invoice-discount-value').fill('30,00');
  await saved(page);
  await expect(page.getByTestId('total-gross')).toContainText(/140,00\s€/u);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  await expect(page.locator('#invoice-discount-value')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('#invoice-discount-value').fill('');
  await saved(page);
  await expect(page.getByTestId('totals-doc-discount')).toHaveCount(0);
  await expect(page.getByTestId('total-gross')).toContainText(/175,00\s€/u);
  await owner.command('invoice.draft.discard', { id: draft.id });
});

test('a contact person and the reference of the customer: chosen or added in the editor, on the preview and on the issued invoice (ADR-0071)', async () => {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', {
    contactId: ids['huber'],
    serviceFrom: `${YEAR}-${String(MONTH).padStart(2, '0')}-01`,
    lines: [{ name: 'Beratung', quantity: '1', unit: 'hour', unitPrice: 12_000, taxCodeKey: 'AT:vat.standard' }],
  });
  await page.goto(`/invoices/${draft.id}`);
  await page.getByRole('button', { name: 'Neue Ansprechperson' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Erika Huber');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByTestId('contact-person-choice').locator('option:checked')).toHaveText('Erika Huber');
  await page.getByLabel('Ihre Referenz').fill('KST 4711');
  await saved(page);
  await captureScreen(page, '87-invoice-contact-person');
  await page.getByTestId('toggle-preview').click();
  await expect(page.locator('#invoice-pane-preview canvas').first()).toBeVisible();
  await captureScreen(page, '87-invoice-contact-person-preview', { fullPage: false });
  await page.getByTestId('toggle-preview').click();
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.getByTestId('open-issue').click();
  await page.getByTestId('confirm-issue').click();
  await expect(page.getByTestId('issued-contact-person')).toHaveText('z. Hd. Erika Huber');
  await expect(page.getByTestId('issued-buyer-reference')).toContainText('KST 4711');
  await captureScreen(page, '87-invoice-contact-person-issued');
});

test('the archive of closed years: sorted by its columns', async () => {
  for (const [sourceId, number, customerName, issueDate, grossTotal] of [['x1', 'RE-9', 'Zacher OG', '2019-05-02', 12_000], ['x2', 'RE-10', 'Amsel KG', '2019-03-01', 30_000]] as const) {
    await owner.command('archived_invoice.import', {
      sourceSystem: 'sevdesk', sourceId, number, sourceType: 'RE', contactId: null, customerName, buyerAddress: null, issueDate, serviceFrom: null, serviceTo: null, dueDate: null,
      currency: 'EUR', netTotal: grossTotal, taxTotal: 0, grossTotal, headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: issueDate,
    });
  }
  await page.goto('/invoices?tab=archive');
  const table = page.getByTestId('archive-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  const number = table.getByRole('columnheader', { name: 'Nummer' });
  await number.getByRole('button').click();
  // naturally: RE-9 before RE-10
  await expect(number).toHaveAttribute('aria-sort', 'ascending');
  await expect(table.locator('tbody tr').first()).toContainText('RE-9');
  await captureScreen(page, '87e-invoice-archive-sorted');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-87e-invoice-archive-sorted');
  await page.setViewportSize({ width: 1280, height: 800 });
});
