/**
 * "Grenzen im Blick" on the overview (ADR-0051 slice 4) in a real browser against the real server: a small business with issued invoices
 * near the limit, then just over it (inside the tolerance). Its own server and database.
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
let customerId = '';

const YEAR = new Date().getFullYear();

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: null, taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: null, invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  // The small-business scheme from the first of January of this year on.
  const options = await owner.command<{ schemes: { key: string; defaults: Record<string, unknown> }[] }>('tax_profile.options', {});
  const small = options.schemes.find((scheme) => scheme.key === 'AT:small_business') as { key: string; defaults: Record<string, unknown> };
  await owner.command('tax_profile.set', { validFrom: `${YEAR}-01-01`, vatScheme: small.key, ...small.defaults });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Beispiel Kunde GmbH', addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', isCustomer: true });
  customerId = customer.contact.id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

async function issue(description: string, euro: number, supplyDate: string): Promise<void> {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customerId, issueDate: supplyDate, serviceFrom: supplyDate, dueDate: supplyDate, lines: [{ name: description, unitPrice: euro * 100 }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((entry) => entry.severity === 'warning').map((entry) => entry.id) });
}

test('a small business near the limit: the monitor shows its figure, the distance and what it does not know', async () => {
  await issue('Beratung Frühjahr', 23_000, `${YEAR}-02-10`);
  await issue('Beratung Sommer', 23_000, `${YEAR}-06-10`);
  await page.goto('/');
  const section = page.getByRole('region', { name: 'Grenzen im Blick' });
  await expect(section).toBeVisible();
  const card = section.getByTestId('monitor-AT:small_business_turnover');
  await expect(card.getByRole('heading', { name: 'Kleinunternehmergrenze', level: 3 })).toBeVisible();
  await expect(card.getByText('Nahe an der Grenze')).toBeVisible();
  await expect(card.getByText(/Stand 46\.000,00\s€ von 55\.000,00\s€/u)).toBeVisible();
  await expect(card.getByText(/noch 9\.000,00\s€ bis zur Grenze/u)).toBeVisible();
  await expect(card.getByRole('meter')).toHaveAttribute('aria-valuenow', '84');
  const unknowns = card.locator('details');
  await expect(unknowns).not.toHaveAttribute('open', '');
  await unknowns.getByText('Was diese Zahl nicht weiß und woher die Grenze kommt').click();
  await expect(card.getByText(/Umsätze aus anderen Tätigkeiten/u)).toBeVisible();
  await expect(section.getByText(/keine Feststellung/u)).toBeVisible();
  await unknowns.getByText('Was diese Zahl nicht weiß und woher die Grenze kommt').click();
  await captureScreen(page, '130-monitors-near');
});

test('just over the limit, inside the tolerance: the state, the consequence and its date', async () => {
  await issue('Beratung Herbst', 10_000, `${YEAR}-09-10`);
  await page.goto('/');
  const card = page.getByTestId('monitor-AT:small_business_turnover');
  await expect(card.getByText('Über der Grenze, in der Toleranz')).toBeVisible();
  await expect(card.getByText(/Stand 56\.000,00\s€ von 55\.000,00\s€/u)).toBeVisible();
  await expect(card.getByText(/1\.000,00\s€ über der Grenze/u)).toBeVisible();
  await expect(card.getByRole('meter')).toHaveAttribute('aria-valuenow', '100');
  await expect(card.getByText(/überschritten im September \d{4}/u)).toBeVisible();
  const consequence = card.getByTestId('monitor-consequence');
  await expect(consequence.getByText('Was das bedeutet')).toBeVisible();
  await expect(consequence.getByText(new RegExp(`Ab 1\\. J[aä]nner ${YEAR + 1} sind Ihre Umsätze umsatzsteuerpflichtig`, 'u'))).toBeVisible();
  await expect(page.getByText(/Wo Ihr Steuerprofil steht/u)).toBeVisible();
  // The card with a figure over its limit comes first.
  const first = page.getByTestId('overview-monitors').getByRole('heading', { level: 3 }).first();
  await expect(first).toHaveText('Kleinunternehmergrenze');
  await captureScreen(page, '131-monitors-tolerance');
});

test('on a phone the cards stack without sideways scrolling, and the keyboard opens the unknowns', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const card = page.getByTestId('monitor-AT:small_business_turnover');
  await expect(card).toBeVisible();
  const summary = card.getByText('Was diese Zahl nicht weiß und woher die Grenze kommt');
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(card.getByText(/Umsätze aus anderen Tätigkeiten/u)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
  await captureScreen(page, '132-monitors-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});
