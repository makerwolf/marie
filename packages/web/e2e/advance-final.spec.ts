/**
 * Advance invoices and final invoices (ADR-0023) in a real browser against the real server: the kind chosen in the draft, the
 * expected time of supply, an advance invoice issued and paid, a final invoice that names it with the deduction and the amount due
 * on screen, the rest paid, the advance invoice shown as settled with the link to the final invoice and no action the server
 * refuses, the list with the kind and the filters, a keyboard-only pass and a phone. The PDF of the new kinds is provisional and
 * is not asserted here. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, openFilterPanel, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};
const numbers: Record<string, string> = {};

const YEAR = new Date().getFullYear();
const TODAY = new Date().toISOString().slice(0, 10);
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
    seen.push(name.slice(0, 40));
    if (matches(name)) return;
  }
  throw new Error(`The keyboard never reached the element. It visited: ${seen.join(' | ')}`);
};

async function saved(target: Page): Promise<void> {
  await expect(target.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
}

async function addLine(target: Page, index: number, description: string, price: string): Promise<void> {
  await target.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(target.locator(`#line-${index}-name`)).toBeFocused();
  await target.locator(`#line-${index}-name`).fill(description);
  await target.locator(`#line-${index}-price`).fill(price);
}

/** An invoice draft for the customer through the commands, any kind, with one position. */
async function draft(kind: 'advance' | 'final', description: string, unitPrice: number, extra: Record<string, unknown> = {}): Promise<string> {
  const created = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['moser'], kind, lines: [{ name: description, unitPrice }], ...extra });
  return created.id;
}

/** Issues a draft through the commands and returns its number. */
async function issueDraft(id: string): Promise<string> {
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id });
  const result = await owner.command<{ number: string }>('invoice.issue', { id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  return result.number;
}

/** A payment through the commands, posted. */
async function pay(id: string, amount: number): Promise<void> {
  const recorded = await owner.command<{ entry: { id: string } }>('invoice.record_payment', { id, paymentDate: TODAY, amount, account: 'bank' });
  await owner.command('journal.post', { id: recorded.entry.id });
}

/** The payment dialog of the issued invoice, to the end: the amount, the preview, posted. */
async function payInBrowser(target: Page, expectedAmount: string): Promise<void> {
  await target.getByTestId('record-payment').click();
  const dialog = target.getByRole('dialog');
  await expect(dialog.getByLabel('Betrag')).toHaveValue(expectedAmount);
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await dialog.getByTestId('post-payment').click();
  await expect(dialog.getByRole('heading', { name: 'Zahlung gebucht' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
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
  const moser = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', isBusiness: true, name: 'Kundin Moser GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  ids['moser'] = moser.contact.id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('an advance invoice: the kind is chosen in the draft, the expected time of supply is required, then it is issued and paid', async () => {
  await page.goto('/invoices');
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['advance'] = page.url().split('/').pop() as string;

  // The kind is the first thing on the sheet; an ordinary invoice has a date of supply.
  const kinds = page.getByRole('group', { name: 'Art des Dokuments' });
  await expect(kinds.getByRole('radio', { name: 'Rechnung', exact: true })).toBeChecked();
  await expect(page.getByLabel(/^Leistungsdatum/u)).toBeVisible();
  await kinds.getByRole('radio', { name: 'Anzahlungsrechnung' }).check();
  const supply = page.getByTestId('advance-supply');
  await expect(supply.getByText('Voraussichtlicher Leistungszeitraum')).toBeVisible();
  await expect(supply.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u)).toHaveValue('');
  await expect(supply.getByRole('checkbox', { name: 'Kein Leistungszeitpunkt vereinbart' })).not.toBeChecked();
  await addLine(page, 0, 'Anzahlung Projekt Frühling', '1.000,00');
  await saved(page);

  // Neither a date nor "none agreed": the server's check names it, and issuing stays closed.
  const panel = page.getByTestId('validation-panel');
  await expect(panel.locator('[data-severity="error"]')).toContainText('Leistungszeitpunkt');
  await expect(page.getByTestId('open-issue')).toBeDisabled();
  await panel.locator('[data-severity="error"]').getByRole('button', { name: 'Zur Stelle' }).click();
  await expect(supply.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u)).toBeFocused();

  await supply.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u).fill('15.12.2026');
  await saved(page);
  await expect(panel.locator('[data-severity="error"]')).toHaveCount(0);
  for (const box of await panel.locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await expect(page.getByTestId('total-gross')).toContainText(/1\.200,00\s€/u);
  await page.setViewportSize({ width: 1280, height: 1500 });
  await captureScreen(page, '120-advance-editor');
  await page.setViewportSize({ width: 1280, height: 800 });

  await expect(page.getByTestId('open-issue')).toBeEnabled();
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('issue-kind')).toContainText('Anzahlungsrechnung');
  await expect(dialog).toContainText('voraussichtliche Leistung 15.12.2026');
  numbers['advance'] = (await dialog.getByTestId('issue-number').textContent()) as string;
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: numbers['advance'] as string })).toBeVisible();

  // The issued advance invoice: its kind as a tag, the expected time of supply, paid like any invoice.
  await expect(page.getByTestId('advance-tag')).toHaveText('Anzahlungsrechnung');
  await expect(page.getByTestId('expected-supply')).toContainText('15.12.2026');
  await expect(page.getByTestId('issued-open')).toContainText(/1\.200,00\s€/u);
  await payInBrowser(page, '1200,00');
  await expect(page.getByText('Bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-paid')).toContainText(/1\.200,00\s€/u);
  await expect(page.getByTestId('settled-note')).toHaveCount(0);
  await captureScreen(page, '121-advance-issued-paid');
});

test('an advance invoice with no time of supply agreed says so on the sheet, in the dialog and on the issued page', async () => {
  const id = await draft('advance', 'Anzahlung ohne Termin', 50_000, { noSupplyTimeAgreed: true });
  ids['advanceNone'] = id;
  await page.goto(`/invoices/${id}`);
  const supply = page.getByTestId('advance-supply');
  await expect(supply.getByRole('checkbox', { name: 'Kein Leistungszeitpunkt vereinbart' })).toBeChecked();
  await expect(supply.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u)).toHaveCount(0);
  await expect(supply).toContainText('sagt dann, dass kein Leistungszeitpunkt vereinbart ist');
  await saved(page);
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.getByTestId('open-issue').click();
  await expect(page.getByRole('dialog')).toContainText('kein Leistungszeitpunkt vereinbart');
  await page.getByRole('dialog').getByTestId('confirm-issue').click();
  await expect(page.getByTestId('expected-supply')).toContainText('Kein Leistungszeitpunkt vereinbart');
  numbers['advanceNone'] = (await page.getByRole('heading', { level: 1 }).textContent()) as string;
});

test('a final invoice names the advance invoices of the customer: what was received, hints, the deduction and the amount due, issued, the rest paid', async () => {
  // A second advance invoice on which nothing was received, so that the hint shows; the first one was paid in full above.
  await page.goto('/invoices');
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['final'] = page.url().split('/').pop() as string;
  await page.getByRole('group', { name: 'Art des Dokuments' }).getByRole('radio', { name: 'Schlussrechnung' }).check();
  await expect(page.getByTestId('kind-hint')).toContainText('ziehen ab, was auf Anzahlungsrechnungen eingegangen ist');
  await addLine(page, 0, 'Projekt Frühling komplett', '3.000,00');
  await saved(page);

  const section = page.getByTestId('advance-section');
  await expect(section.getByRole('listitem')).toHaveCount(2);
  const paidItem = section.locator(`[data-advance-id="${await advanceId(numbers['advance'] as string)}"]`);
  await expect(paidItem).toContainText('Betrag 1.200,00 € · eingegangen 1.200,00 €');
  const unpaidItem = section.locator(`[data-advance-id="${await advanceId(numbers['advanceNone'] as string)}"]`);
  await expect(unpaidItem.getByTestId('advance-hint-none')).toContainText('Darauf ist nichts eingegangen');
  // Nothing is chosen yet: the issue says so.
  await expect(page.getByTestId('validation-panel').locator('[data-severity="error"]').first()).toBeVisible();
  await expect(page.getByTestId('open-issue')).toBeDisabled();

  await paidItem.getByRole('checkbox').check();
  await saved(page);
  const plan = section.getByTestId('deduction-plan');
  await expect(plan.getByTestId('deduction-row')).toContainText(`Anzahlungsrechnung ${numbers['advance']}, 20 %`);
  await expect(plan.getByTestId('deduction-row')).toContainText(/Netto 1\.000,00\s€, Steuer 200,00\s€/u);
  await expect(plan.getByTestId('deducted-amount')).toContainText(/1\.200,00\s€/u);
  // The supply is 3 000,00 net, 3 600,00 gross: 2 400,00 is still due.
  await expect(plan.getByTestId('amount-due')).toContainText(/2\.400,00\s€/u);
  await expect(page.getByTestId('total-gross')).toContainText(/3\.600,00\s€/u);
  await expect(page.getByTestId('validation-panel').locator('[data-severity="error"]')).toHaveCount(0);
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.setViewportSize({ width: 1280, height: 2000 });
  await captureScreen(page, '122-final-editor');
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('issue-kind')).toContainText('Schlussrechnung');
  await expect(dialog.getByTestId('issue-deductions').getByTestId('amount-due')).toContainText(/2\.400,00\s€/u);
  await captureScreen(page, '123-final-issue-dialog', { fullPage: false });
  numbers['final'] = (await dialog.getByTestId('issue-number').textContent()) as string;
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: numbers['final'] as string })).toBeVisible();

  // The issued final invoice: the deduction block, the amount due, the payment against the amount due.
  await expect(page.getByTestId('final-tag')).toHaveText('Schlussrechnung');
  const block = page.getByTestId('deductions');
  await expect(block.getByRole('link', { name: numbers['advance'] as string })).toBeVisible();
  await expect(block.getByTestId('deduction-row')).toContainText(/Netto 1\.000,00\s€, Steuer 200,00\s€/u);
  await expect(page.getByTestId('issued-gross')).toContainText(/3\.600,00\s€/u);
  await expect(page.getByTestId('issued-deducted')).toContainText(/1\.200,00\s€/u);
  await expect(page.getByTestId('issued-amount-due')).toContainText(/2\.400,00\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/2\.400,00\s€/u);
  await captureScreen(page, '124-final-issued');
  await payInBrowser(page, '2400,00');
  await expect(page.getByText('Bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-paid')).toContainText(/2\.400,00\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/0,00\s€/u);
  const stored = await owner.command<{ document: { status: string; amountDue: number; deductedAmount: number } }>('invoice.get', { id: ids['final'] });
  expect(stored.document).toMatchObject({ status: 'paid', amountDue: 240_000, deductedAmount: 120_000 });
});

/** The id of an invoice by its number, through the list. */
async function advanceId(number: string): Promise<string> {
  const list = await owner.command<{ documents: { id: string; number: string | null }[] }>('invoice.list', { kind: 'advance', limit: 100 });
  const found = list.documents.find((document) => document.number === number);
  if (found === undefined) throw new Error(`No advance invoice ${number}.`);
  return found.id;
}

test('the settled advance invoice shows the link to its final invoice and offers nothing the server refuses', async () => {
  const id = await advanceId(numbers['advance'] as string);
  await page.goto(`/invoices/${id}`);
  await expect(page.getByText('Abgerechnet', { exact: true }).first()).toBeVisible();
  const note = page.getByTestId('settled-note');
  await expect(note).toContainText(`mit der Schlussrechnung ${numbers['final']} abgerechnet`);
  for (const testId of ['record-payment', 'record-refund', 'cancel-invoice', 'reopen-invoice', 'reopen-why']) await expect(page.getByTestId(testId)).toHaveCount(0);
  // The server agrees with the screen.
  const refused = await owner.attempt('invoice.record_refund', { id, refundDate: TODAY, amount: 100, account: 'bank' });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  await captureScreen(page, '125-advance-settled');
  await note.getByRole('link', { name: `Schlussrechnung ${numbers['final']} öffnen` }).click();
  await expect(page.getByRole('heading', { level: 1, name: numbers['final'] as string })).toBeVisible();
  await expect(page.getByTestId('final-tag')).toBeVisible();

  // The advance invoice on which nothing was received is not settled: it can still be paid.
  const open = await advanceId(numbers['advanceNone'] as string);
  await page.goto(`/invoices/${open}`);
  await expect(page.getByTestId('record-payment')).toBeVisible();
  await expect(page.getByTestId('settled-note')).toHaveCount(0);
});

test('the list: the kind in the row, the filter by kind, the tab for settled advance invoices', async () => {
  await page.goto('/invoices?tab=paid');
  const table = page.getByTestId('invoice-table');
  const rowOf = (number: string) => table.getByRole('row').filter({ hasText: number });
  await expect(rowOf(numbers['final'] as string).getByTestId('kind-marker')).toHaveText('Schlussrechnung');
  await captureScreen(page, '126-invoice-list-kinds');

  await openFilterPanel(page);
  await page.getByRole('combobox', { name: 'Art' }).selectOption('final');
  await expect(page).toHaveURL(/kind=final/u);
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText(numbers['final'] as string);

  await page.getByRole('tab', { name: 'Abgerechnet' }).click();
  await expect(page.getByText('Keine abgerechneten Anzahlungsrechnungen')).toBeVisible();
  await openFilterPanel(page);
  await page.getByRole('combobox', { name: 'Art' }).selectOption('advance');
  await expect(rowOf(numbers['advance'] as string).getByTestId('kind-marker')).toHaveText('Anzahlungsrechnung');
  await expect(table.getByRole('row')).toHaveCount(2);
  await captureScreen(page, '127-invoice-list-settled');

  // Open: the advance invoice with nothing received is still open, with its kind; the settled ones are not in this tab.
  await page.getByRole('tab', { name: 'Offen' }).click();
  await expect(page.getByTestId('invoice-table')).toContainText(numbers['advanceNone'] as string);
  await expect(page.getByTestId('invoice-table')).not.toContainText(numbers['advance'] as string);
  await openFilterPanel(page);
  await page.getByRole('combobox', { name: 'Art' }).selectOption('');
  await expect(page).not.toHaveURL(/kind=/u);
});

test('keyboard only: the kind by arrow keys, the expected time of supply, choosing an advance invoice with the space bar', async () => {
  // An advance invoice that is paid and not yet settled, for the final invoice to name.
  const advanceDraft = await draft('advance', 'Anzahlung Tastatur', 20_000, { noSupplyTimeAgreed: true });
  numbers['advanceKeys'] = await issueDraft(advanceDraft);
  await pay(advanceDraft, 24_000);
  ids['advanceKeys'] = advanceDraft;
  const target = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['moser'], lines: [{ name: 'Tastatur komplett', unitPrice: 100_000 }] });
  ids['keys'] = target.id;
  await page.goto(`/invoices/${target.id}`);
  const kinds = page.getByRole('group', { name: 'Art des Dokuments' });
  await kinds.getByRole('radio', { name: 'Rechnung', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(kinds.getByRole('radio', { name: 'Anzahlungsrechnung' })).toBeChecked();
  await expect(kinds.getByRole('radio', { name: 'Anzahlungsrechnung' })).toBeFocused();
  // A person tabs on once the supply group is on screen; tabbing earlier walks past it.
  await expect(page.getByTestId('advance-supply')).toBeVisible();
  await expect(page.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u)).toBeVisible();
  // On to the supply group: the checkbox "no time agreed" is reached by Tab and set with the space bar; the date field goes.
  await tabsTo(page, (name) => name.includes('Voraussichtlicher Leistungszeitpunkt'));
  await page.keyboard.type('1.12.2026');
  await tabsTo(page, (name) => name === 'Zeitraum');
  await tabsTo(page, (name) => name === 'Kein Leistungszeitpunkt vereinbart');
  await page.keyboard.press('Space');
  await expect(page.getByLabel(/^Voraussichtlicher Leistungszeitpunkt/u)).toHaveCount(0);
  await saved(page);
  // Back to the kinds, to the final invoice.
  await kinds.getByRole('radio', { name: 'Anzahlungsrechnung' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(kinds.getByRole('radio', { name: 'Schlussrechnung' })).toBeChecked();
  await expect(page.getByTestId('advance-section')).toBeVisible();
  // The advance invoices of the customer are fetched after the section appears ("Wird geladen ..."); a person tabs once the list is there.
  await expect(page.getByTestId('advance-candidates').getByRole('checkbox', { name: new RegExp(`Anzahlungsrechnung ${numbers['advanceKeys']} abrechnen`, 'u') })).toBeVisible();
  await tabsTo(page, (name) => name.includes(`Anzahlungsrechnung ${numbers['advanceKeys']} abrechnen`));
  await page.keyboard.press('Space');
  await saved(page);
  await expect(page.getByTestId('advance-section').getByTestId('deducted-amount')).toContainText(/240,00\s€/u);
  await expect(page.getByTestId('advance-section').getByTestId('amount-due')).toContainText(/960,00\s€/u);
  // The link to the advance invoice is a link, reached by the keyboard too.
  await tabsTo(page, (name) => name === `Anzahlungsrechnung ${numbers['advanceKeys']} öffnen`);
  await expect(page.locator(':focus')).toHaveAttribute('href', `/invoices/${ids['advanceKeys']}`);
  const stored = await owner.command<{ document: { kind: string; advanceInvoiceIds: string[]; expectedSupply: string | null } }>('invoice.get', { id: target.id });
  expect(stored.document).toMatchObject({ kind: 'final', advanceInvoiceIds: [advanceDraft], expectedSupply: null });
});

test('phone: the kind, the supply, the choice of advance invoices, the deduction, the issued pages and the list fit at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  // The final invoice from the keyboard test: kind control wraps, the advance section is a list of cards.
  await page.goto(`/invoices/${ids['keys']}`);
  await expect(page.getByTestId('advance-section')).toBeVisible();
  await expect(page.getByTestId('deduction-plan').getByTestId('amount-due')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-128-final-editor');
  // An advance invoice draft: the supply group.
  const advance = await draft('advance', 'Anzahlung Handy', 10_000);
  await page.goto(`/invoices/${advance}`);
  await expect(page.getByTestId('advance-supply')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-129-advance-editor');
  // The issued pages.
  await page.goto(`/invoices/${ids['final']}`);
  await expect(page.getByTestId('deductions')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-130-final-issued');
  await page.goto(`/invoices/${await advanceId(numbers['advance'] as string)}`);
  await expect(page.getByTestId('settled-note')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-131-advance-settled');
  await page.goto('/invoices?tab=settled');
  await expect(page.getByTestId('invoice-table')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await expectAccessible(page, 'the list of settled advance invoices on a phone');
  await page.getByRole('tab', { name: 'Abgerechnet' }).focus();
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(YEAR).toBeGreaterThan(2025);
});
