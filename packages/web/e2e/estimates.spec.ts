/**
 * Estimates (Angebote) in a real browser against the real server: a draft for a customer, a line, issuing with the number the
 * dialog announces, accepting, and converting into an invoice draft that points back to the estimate. Its own server and database.
 * The company data and the customer are set up through commands: the invoice specs cover those screens.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};

const YEAR = new Date().getFullYear();

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Kundin Moser GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  ids['moser'] = customer.contact.id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('a draft for a customer, one line, and the server computes the total; the number is announced in the dialog and the estimate gets exactly that', async () => {
  await page.goto('/estimates');
  await expect(page.getByText('Keine offenen Angebote')).toBeVisible();
  await page.getByTestId('new-estimate').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Angebot bearbeiten' })).toBeVisible();
  ids['draft'] = page.url().split('/').pop() as string;
  await expect(page.locator('#estimate-validUntil')).not.toHaveValue('');
  await page.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(page.locator('#line-0-name')).toBeFocused();
  await page.locator('#line-0-name').fill('Beratung Projektphase 1');
  await page.locator('#line-0-price').fill('100,00');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await expect(page.getByTestId('total-gross')).toContainText(/120,00\s€/u);
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  const announced = (await dialog.getByTestId('issue-number').textContent()) as string;
  expect(announced).toBe(`AN-${YEAR}-0001`);
  await expect(dialog).toContainText('Kundin Moser GmbH');
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: announced })).toBeVisible();
  await expect(page.getByTestId('issued-gross')).toContainText(/120,00\s€/u);
  await expect(page.locator('canvas').first()).toBeVisible();
});

test('accepted: the list moves it to its tab, and it is converted into an invoice draft that leads back to the estimate', async () => {
  await page.getByTestId('mark-accepted').click();
  await expect(page.getByTestId('mark-issued')).toBeVisible();
  await page.goto('/estimates?tab=accepted');
  await expect(page.getByTestId('estimate-table')).toContainText(`AN-${YEAR}-0001`);
  await page.getByRole('link', { name: `AN-${YEAR}-0001` }).click();
  await page.getByTestId('convert-estimate').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  const fromEstimate = page.getByTestId('from-estimate');
  await expect(fromEstimate).toContainText(`Aus Angebot AN-${YEAR}-0001`);
  await fromEstimate.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: `AN-${YEAR}-0001` })).toBeVisible();
  await expect(page.getByTestId('estimate-invoices').getByRole('link')).toHaveCount(1);
});

test('a discount on the whole estimate: typed as a percentage, the server takes it off the net and the tax follows; it shows on the issued estimate', async () => {
  await page.goto('/estimates');
  await page.getByTestId('new-estimate').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Angebot bearbeiten' })).toBeVisible();
  await page.getByTestId('add-line').click();
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(page.locator('#line-0-name')).toBeFocused();
  await page.locator('#line-0-name').fill('Workshop');
  await page.locator('#line-0-price').fill('100,00');
  await page.locator('#estimate-discount-value').fill('10');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await expect(page.getByTestId('total-gross')).toContainText(/108,00\s€/u);
  await expect(page.getByTestId('totals-doc-discount')).toContainText(/-10,00\s€/u);
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('issue-discount')).toContainText(/10,00\s€/u);
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByTestId('issued-gross')).toContainText(/108,00\s€/u);
  await expect(page.getByTestId('totals-doc-discount')).toBeVisible();
});

test('the list of estimates sorted by a column', async () => {
  const contact = await owner.command<{ contact: { id: string } }>('contact.create', { name: 'Amsel Werkstatt', addressLine1: 'Dorfplatz 2', postalCode: '5020', city: 'Salzburg', country: 'AT', isCustomer: true });
  const draft = await owner.command<{ id: string }>('estimate.draft.create', { contactId: contact.contact.id, lines: [{ name: 'Beratung', quantity: '1', unit: 'day', unitPrice: 500_00 }] });
  await owner.command('estimate.issue', { id: draft.id });
  await page.goto('/estimates');
  const table = page.getByTestId('estimate-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  const customer = table.getByRole('columnheader', { name: 'Kunde' });
  await customer.getByRole('button').click();
  await expect(customer).toHaveAttribute('aria-sort', 'ascending');
  await expect(table.locator('tbody tr').first()).toContainText('Amsel Werkstatt');
  await captureScreen(page, '90-estimate-list-sorted');
  await page.setViewportSize({ width: 360, height: 740 });
  await captureScreen(page, 'phone-90-estimate-list-sorted');
  await page.setViewportSize({ width: 1280, height: 800 });
});
