/**
 * The overview in a real browser against the real server: the empty first page, then a book with an overdue invoice, a paid
 * one, a receipt in the inbox and a journal draft; the figures, the links to the areas, the shortcut and the keyboard path.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, saveScreenshot, test } from './fixtures.ts';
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

test('money in and out: the figures of a year, into a month by its column, back to the year, and the filters', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string; systemRole: string | null }[] }>('account.list', { activeOnly: true });
  const role = (name: string): string => (accounts.accounts.find((account) => account.systemRole === name) as { id: string }).id;
  const kind = (name: string): string => (accounts.accounts.find((account) => account.kind === name && account.systemRole === null) as { id: string }).id;
  const post = async (entryDate: string, lines: [string, number][]): Promise<void> => {
    const draft = await owner.command<{ id: string }>('journal.draft.create', { entryDate, description: 'Buchung', lines: lines.map(([accountId, amount]) => ({ accountId, amount, currency: 'EUR' })) });
    await owner.command('journal.post', { id: draft.id });
  };
  // Last year, so that the test does not depend on the day it runs: every month something came in and went out, in August more went out.
  const [bank, cash, income, expense, privately] = [role('bank'), role('cash'), kind('income'), kind('expense'), role('private')];
  const months: [number, number][] = [[3200, 1450], [2800, 1900], [4650, 2100], [3900, 1250], [5200, 2700], [4100, 1650], [2300, 1800], [900, 2950], [4800, 2050], [6100, 2400], [5500, 1700], [7250, 3300]];
  for (const [index, [came, went]] of months.entries()) {
    const month = `${YEAR - 1}-${String(index + 1).padStart(2, '0')}`;
    await post(`${month}-12`, [[bank, came * 100], [income, -came * 100]]);
    await post(`${month}-20`, [[bank, -went * 100], [expense, went * 100]]);
  }
  await post(`${YEAR - 1}-03-25`, [[bank, -50_000], [privately, 50_000]]);
  await post(`${YEAR - 1}-03-26`, [[cash, 20_000], [bank, -20_000]]);
  await post(`${YEAR - 2}-06-10`, [[bank, 4_000_000], [income, -4_000_000]]);

  await page.goto('/');
  await expect(page.getByTestId('tile-invoices')).toContainText(/1\.200,00\s€/u);
  await expect(page.getByTestId('tile-review')).toContainText('1');
  await page.getByLabel('Zeitraum', { exact: true }).selectOption('lastYear');
  await expect(page).toHaveURL(/period=last-year/u);
  await expect(page.getByRole('link', { name: 'Übersicht' })).toHaveAttribute('aria-current', 'page');
  // 50 700 came in; 25 250 and the 500 withdrawn went out; the 200 put into the cash box are neither.
  await expect(page.getByTestId('tile-in')).toContainText(/50\.700,00\s€/u);
  await expect(page.getByTestId('tile-in')).toContainText(/Vorjahr: 40\.000,00\s€ \(\+27\s%\)/u);
  await expect(page.getByTestId('tile-out')).toContainText(/25\.750,00\s€/u);
  await captureScreen(page, '123-overview-money-year');

  const columns = page.getByRole('group', { name: /Abschnitte des Zeitraums/u });
  await columns.getByRole('link', { name: /^August/u }).hover();
  await expect(page.getByTestId('money-tip')).toContainText(/-2\.050,00\s€/u);
  await saveScreenshot(page, 'de-AT-light', '125-overview-money-hover', false);
  // By keyboard: one tab stop, the arrows walk, Enter opens the month.
  await columns.getByRole('link', { name: /^Jänner/u }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(columns.getByRole('link', { name: /^März/u })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`period=${YEAR - 1}-03`, 'u'));
  await expect(page.getByTestId('tile-out')).toContainText(/2\.600,00\s€/u);
  await expect(columns.getByRole('link')).toHaveCount(31);
  await captureScreen(page, '126-overview-money-month');
  await page.getByLabel('Ohne Privates').check();
  await expect(page.getByTestId('tile-out')).toContainText(/2\.100,00\s€/u);
  await page.getByLabel('Konto', { exact: true }).selectOption({ label: 'Kassa' });
  await expect(page.getByTestId('tile-in')).toContainText(/200,00\s€/u);
  await page.reload();
  await expect(page.getByTestId('tile-in')).toContainText(/200,00\s€/u);
  await page.getByRole('link', { name: `Ganzes Jahr ${YEAR - 1}` }).click();
  await expect(columns.getByRole('link')).toHaveCount(12);

  await page.goto('/?period=last-year');
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(page.getByTestId('tile-in')).toContainText(/50\.700,00\s€/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'the page scrolls sideways').toBeLessThanOrEqual(0);
  await captureScreen(page, '124-overview-money-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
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
