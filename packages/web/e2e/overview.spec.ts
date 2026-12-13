/**
 * The overview in a real browser against the real server: the empty first page, then a book with an overdue invoice, a paid
 * one, a receipt in the inbox and a journal draft; the figures, the links to the areas, the shortcut and the keyboard path.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

const YEAR = new Date().getFullYear();

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('an empty book: the overview is the first page, nothing is open, nothing is owed', async () => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/u);
  await expect(page.getByRole('heading', { name: 'Übersicht', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Übersicht' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Was zu tun ist', level: 2 })).toBeVisible();
  await expect(page.getByText('Nichts offen.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Umsatzsteuer', level: 2 })).toBeVisible();
  await expect(page.getByText('Dem Finanzamt geschuldet')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Offene Rechnungen', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Jahr bisher', level: 2 })).toBeVisible();
  await expect(page.getByText('Vor den Korrekturen der Steuererklärung, ohne Umsatzsteuer.')).toBeVisible();
  await captureScreen(page, '120-overview-empty');
});

test('a book with work: figures, counts and the links to the lists', async () => {
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Beispiel Kunde GmbH', addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  const issue = async (description: string, unitPrice: number, issueDate: string): Promise<string> => {
    const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, issueDate, serviceFrom: issueDate, dueDate: `${YEAR}-01-24`, lines: [{ name: description, unitPrice }] });
    const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
    await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((entry) => entry.severity === 'warning').map((entry) => entry.id) });
    return draft.id;
  };
  // 1000 net unpaid and long overdue; 500 net paid in full (100 VAT owed).
  await issue('Beratung', 100_000, `${YEAR}-01-10`);
  const paid = await issue('Workshop', 50_000, `${YEAR}-01-10`);
  const payment = await owner.command<{ entry: { id: string } }>('invoice.record_payment', { id: paid, paymentDate: `${YEAR}-01-20`, amount: 60_000, account: 'bank' });
  await owner.command('journal.post', { id: payment.entry.id });
  // A receipt that was uploaded and not looked at yet; an entry that was started and not posted.
  await owner.command('receipt.capture', { fileName: 'scan.pdf', contentBase64: makePdf(['Scan', 'Beleg']).toString('base64') });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expense = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const bank = (accounts.accounts as { id: string; systemRole?: string | null }[]).find((account) => account.systemRole === 'bank') as { id: string };
  await owner.command('journal.draft.create', { entryDate: `${YEAR}-01-25`, description: 'Entwurf', lines: [{ accountId: expense, amount: 1_000, currency: 'EUR' }, { accountId: bank.id, amount: -1_000, currency: 'EUR' }] });

  await page.goto('/');
  const todo = page.getByRole('table', { name: 'Was auf Sie wartet' });
  await expect(todo.getByRole('row', { name: /Belege zu prüfen/u })).toContainText('1');
  await expect(todo.getByRole('row', { name: /Buchungsentwürfe im Journal/u })).toContainText('1');
  await expect(todo.getByRole('row', { name: /Belege zu buchen/u })).toContainText('0');

  await expect(page.getByText('Dem Finanzamt geschuldet')).toBeVisible();
  await expect(page.getByRole('main').getByText(/100,00\s€/u).first()).toBeVisible();

  const invoices = page.getByRole('table', { name: 'Ausgestellte Rechnungen, die noch nicht bezahlt sind' });
  await expect(invoices.getByRole('row', { name: /Offene Rechnungen/u })).toContainText(/1\s*1\.200,00\s€/u);
  await expect(invoices.getByRole('row', { name: /Überfällige Rechnungen/u })).toContainText(/1\s*1\.200,00\s€/u);

  const year = page.getByRole('table', { name: 'Einnahmen und Ausgaben des Jahres bis heute' });
  await expect(year.getByRole('row', { name: /Einnahmen/u })).toContainText(/500,00\s€/u);
  await expect(year.getByRole('row', { name: /Ergebnis/u })).toContainText(/500,00\s€/u);
  await captureScreen(page, '121-overview-work');

  // The links lead to the lists they count.
  await todo.getByRole('link', { name: 'Belege zu prüfen' }).click();
  await expect(page).toHaveURL(/\/receipts/u);
  await page.goto('/');
  await invoices.getByRole('link', { name: 'Überfällige Rechnungen' }).click();
  await expect(page).toHaveURL(/\/invoices\?tab=overdue/u);
  await page.goto('/');
  await todo.getByRole('link', { name: 'Buchungsentwürfe im Journal' }).click();
  await expect(page).toHaveURL(/\/journal\?status=draft/u);
  await expect(page.getByLabel('Anzeigen')).toHaveValue('draft');
  await page.goto('/');
  await page.getByRole('link', { name: 'Umsatzsteuer öffnen' }).click();
  await expect(page).toHaveURL(/\/vat/u);
});

test('keyboard: the shortcut g u and the palette lead here, and the page has no sideways scroll on a phone', async () => {
  await page.goto('/journal');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('g');
  await page.keyboard.press('u');
  await expect(page).toHaveURL(/\/$/u);
  await expect(page.getByRole('heading', { name: 'Übersicht', level: 1 })).toBeVisible();

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Suchen oder Befehl eingeben' }).fill('übersicht');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/$/u);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Jahr bisher', level: 2 })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
  await captureScreen(page, '122-overview-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});
