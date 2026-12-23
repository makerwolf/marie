/**
 * An ordinary invoice deducts an advance invoice in parts (ADR-0047, slice 2) in a real browser against the real server: an advance invoice
 * paid in full, a first ordinary invoice that deducts a part of it (the plan, the issued page, the rest paid), a second one that deducts all
 * that is left, and the advance invoice that lists both and what is left. The PDF is not asserted here. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};
const numbers: Record<string, string> = {};

const TODAY = new Date().toISOString().slice(0, 10);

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

/** A new ordinary invoice for the customer through the screens, with one position; returns its id. */
async function newInvoice(description: string, price: string): Promise<string> {
  await page.goto('/invoices');
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  const id = page.url().split('/').pop() as string;
  await addLine(page, 0, description, price);
  await saved(page);
  return id;
}

/** The issue dialog to the end; returns the number. */
async function issueInBrowser(target: Page): Promise<string> {
  for (const box of await target.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await target.getByTestId('open-issue').click();
  const dialog = target.getByRole('dialog');
  const number = (await dialog.getByTestId('issue-number').textContent()) as string;
  await dialog.getByTestId('confirm-issue').click();
  await expect(target.getByRole('heading', { level: 1, name: number })).toBeVisible();
  return number;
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

test('an advance invoice of 1.200,00 is issued and paid in full; an ordinary invoice of a customer without advance invoices has no section', async () => {
  const created = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['moser'], kind: 'advance', noSupplyTimeAgreed: true, lines: [{ name: 'Anzahlung Projekt', unitPrice: 100_000 }] });
  ids['advance'] = created.id;
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: created.id });
  const issued = await owner.command<{ number: string }>('invoice.issue', { id: created.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  numbers['advance'] = issued.number;
  const recorded = await owner.command<{ entry: { id: string } }>('invoice.record_payment', { id: created.id, paymentDate: TODAY, amount: 120_000, account: 'bank' });
  await owner.command('journal.post', { id: recorded.entry.id });
  // Another customer has no advance invoice: no section.
  const other = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', isBusiness: true, name: 'Kunde Ohne Anzahlung GmbH', addressLine1: 'Gasse 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU11111111', isCustomer: true });
  const draftOther = await owner.command<{ id: string }>('invoice.draft.create', { contactId: other.contact.id, lines: [{ name: 'Leistung', unitPrice: 10_000 }] });
  await page.goto(`/invoices/${draftOther.id}`);
  await expect(page.getByRole('group', { name: 'Art des Dokuments' })).toBeVisible();
  await saved(page);
  await expect(page.getByTestId('part-deduction-section')).toHaveCount(0);
});

test('an ordinary invoice deducts 300,00 of the advance invoice: the plan, the issue, the issued page and the rest paid', async () => {
  ids['first'] = await newInvoice('Leistung Teil 1', '600,00');
  const section = page.getByTestId('part-deduction-section');
  await expect(section.getByRole('heading', { name: 'Anzahlung abziehen' })).toBeVisible();
  await expect(section.getByTestId('part-left')).toContainText(/Noch übrig 1\.200,00\s€ · eingegangen 1\.200,00\s€/u);
  await section.getByRole('checkbox', { name: new RegExp(`Anzahlungsrechnung ${numbers['advance']} abziehen`, 'u') }).check();
  const amount = section.getByLabel(/^Abzuziehender Betrag aus Anzahlungsrechnung/u);
  await expect(amount).toBeVisible();
  await amount.fill('300,00');
  await saved(page);
  const plan = section.getByTestId('deduction-plan');
  await expect(plan.getByTestId('deducted-amount')).toContainText(/300,00\s€/u);
  // 600,00 net is 720,00 gross; 300,00 are deducted.
  await expect(plan.getByTestId('amount-due')).toContainText(/420,00\s€/u);
  await expect(page.getByTestId('validation-panel').locator('[data-severity="error"]')).toHaveCount(0);
  // Taller than the form: a page that scrolls puts a field half under the sticky header (target-size).
  await page.setViewportSize({ width: 1280, height: 2300 });
  await captureScreen(page, '125-part-deduction-editor');
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('issue-deductions').getByTestId('amount-due')).toContainText(/420,00\s€/u);
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  numbers['first'] = await issueInBrowser(page);

  await expect(page.getByTestId('final-tag')).toHaveCount(0);
  const block = page.getByTestId('deductions');
  await expect(block.getByRole('link', { name: numbers['advance'] as string })).toBeVisible();
  await expect(page.getByTestId('issued-gross')).toContainText(/720,00\s€/u);
  await expect(page.getByTestId('issued-deducted')).toContainText(/300,00\s€/u);
  await expect(page.getByTestId('issued-amount-due')).toContainText(/420,00\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/420,00\s€/u);
  await captureScreen(page, '126-part-deduction-issued');
  await payInBrowser(page, '420,00');
  await expect(page.getByText('Bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-open')).toContainText(/0,00\s€/u);
});

test('a second ordinary invoice deducts what is left (900,00) when the amount is left empty', async () => {
  ids['second'] = await newInvoice('Leistung Teil 2', '1.000,00');
  const section = page.getByTestId('part-deduction-section');
  await expect(section.getByTestId('part-left')).toContainText(/Noch übrig 900,00\s€/u);
  await section.getByRole('checkbox', { name: new RegExp(`Anzahlungsrechnung ${numbers['advance']} abziehen`, 'u') }).check();
  await expect(section.getByLabel(/^Abzuziehender Betrag aus Anzahlungsrechnung/u)).toHaveValue('');
  await saved(page);
  const plan = section.getByTestId('deduction-plan');
  await expect(plan.getByTestId('deducted-amount')).toContainText(/900,00\s€/u);
  // 1 000,00 net is 1 200,00 gross.
  await expect(plan.getByTestId('amount-due')).toContainText(/300,00\s€/u);
  numbers['second'] = await issueInBrowser(page);
  await expect(page.getByTestId('issued-deducted')).toContainText(/900,00\s€/u);
  await expect(page.getByTestId('issued-amount-due')).toContainText(/300,00\s€/u);
});

test('the advance invoice lists both invoices that deducted and has nothing left; a third invoice is not offered it', async () => {
  await page.goto(`/invoices/${ids['advance']}`);
  const block = page.getByTestId('deducted-by');
  await expect(block.getByRole('heading', { name: 'Davon abgezogen' })).toBeVisible();
  const rows = block.getByTestId('deducted-by-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(`Rechnung ${numbers['first']}`);
  await expect(rows.nth(0)).toContainText(/300,00\s€/u);
  await expect(rows.nth(1)).toContainText(`Rechnung ${numbers['second']}`);
  await expect(rows.nth(1)).toContainText(/900,00\s€/u);
  await expect(block.getByTestId('credit-left')).toContainText(/0,00\s€/u);
  await expect(block.getByRole('link', { name: `Rechnung ${numbers['first']}` })).toHaveAttribute('href', `/invoices/${ids['first']}`);
  // The advance invoice itself is still "paid", not settled: only a final invoice settles.
  await expect(page.getByTestId('settled-note')).toHaveCount(0);
  await captureScreen(page, '127-advance-deducted-by');

  await newInvoice('Leistung Teil 3', '100,00');
  await expect(page.getByTestId('part-deduction-section')).toHaveCount(0);
});
