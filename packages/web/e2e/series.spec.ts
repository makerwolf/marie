/**
 * Recurring receipts made in MARIE (ADR-0044, slice 1) in a real browser: the overview that is always reachable, a new series from
 * scratch with its first period in the past (the receipts of the due periods appear, by the server's job or by hand), the receipt with
 * its series line, a document for all periods with the confirmation, a new version, ending a series, a series made from a receipt, and a
 * phone, and the bank that proposes the receipt of a due period for a payment with its IBAN (slice 2). Its own server and database; the tests build on each other.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseName = '';
let rentSeriesUrl = '';
let contractSeriesUrl = '';

const pad = (value: number): string => String(value).padStart(2, '0');
/** The first day of the month `back` months before this one, as typed in the app (15.3.2026 style) and as the server writes it. */
function firstOfMonth(back: number): { typed: string; iso: string } {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth() - back, 1);
  return { typed: `01.${pad(date.getMonth() + 1)}.${date.getFullYear()}`, iso: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-01` };
}
const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { kind: string; name: string }[] }>('account.list', { activeOnly: true });
  expenseName = (accounts.accounts.find((account) => account.kind === 'expense') as { name: string }).name;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

/** Makes the receipt of every due period that the server's job has not made: the button of the periods table. */
async function makeDueReceipts(target: Page): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    const open = target.locator('[data-state="open"]');
    const before = await open.count();
    if (before === 0) return;
    const made = await target
      .getByTestId('period-create')
      .first()
      .click({ timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    // The job may have been faster than the click: the page then shows the receipt after a reload.
    if (made) await expect(open).toHaveCount(before - 1, { timeout: 15_000 });
    else await target.reload();
  }
}

/** Fills the template line of the open form: category, tax code 20 %, the amount as printed. */
async function fillLine(target: Page, gross: string): Promise<void> {
  const line = target.getByTestId('amount-line').first();
  const category = line.getByRole('combobox', { name: 'Kategorie' });
  await category.fill(expenseName.slice(0, 4));
  await expect(target.getByRole('listbox', { name: 'Kategorie' }).getByRole('option').first()).toBeVisible();
  await target.keyboard.press('ArrowDown');
  await target.keyboard.press('Enter');
  await expect(category).toHaveValue(expenseName);
  await line.getByLabel('Steuercode').selectOption('AT:vat.standard');
  await line.getByLabel('Betrag laut Beleg').fill(gross);
  await expect(line.getByTestId('line-result')).toContainText(/Steuer/u);
}

test('the overview is reachable without any series and offers a new one', async () => {
  await page.goto('/receipts');
  await page.getByTestId('series-link').click();
  await expect(page).toHaveURL(/\/receipts\/series$/u);
  await expect(page.getByTestId('series-empty')).toContainText('Es gibt noch keine wiederkehrenden Belege');
  await expect(page.getByRole('link', { name: 'Neue Serie' })).toBeVisible();
  await captureScreen(page, '90-series-empty');
});

test('a new series: refused while it is incomplete, then made with its first period in the past', async () => {
  await page.goto('/receipts/series');
  await page.getByRole('link', { name: 'Neue Serie' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Neue Serie' })).toBeFocused();

  // Nothing filled in: the form says what is missing, field by field, and nothing is sent.
  await page.getByTestId('series-create').click();
  await expect(page.getByText('Bitte prüfen Sie die markierten Felder.')).toBeVisible();
  await expect(page.getByText('Bitte wählen Sie, wie die Dokumente kommen.')).toBeVisible();
  await expect(page.getByLabel('Name der Serie')).toHaveAttribute('aria-invalid', 'true');

  await page.getByLabel('Name der Serie').fill('Büromiete');
  await page.getByRole('radio', { name: /Jede Periode hat ein eigenes Dokument/u }).check();
  await page.getByLabel('Erste Periode').fill(firstOfMonth(1).typed);
  await page.getByLabel('Lieferant', { exact: true }).fill('Hausverwaltung Berger');
  await page.getByLabel('UID-Nummer des Lieferanten').fill('ATU12345678');
  await page.getByLabel('IBAN des Lieferanten').fill('AT611904300234573201');
  await page.getByLabel('Zahlungsziel in Tagen').fill('14');
  await fillLine(page, '1.200,00');
  await expect(page.getByTestId('total-gross')).toContainText(/1\.200,00\s€/u);
  await captureScreen(page, '91-series-new');

  await page.getByTestId('series-create').click();
  await expect(page).toHaveURL(/\/receipts\/series\/[0-9a-f-]{36}$/u);
  rentSeriesUrl = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { level: 1, name: 'Büromiete' })).toBeVisible();
  await expect(page.getByTestId('series-state')).toContainText('läuft');
  await expect(page.getByTestId('series-kind')).toContainText('Ein Dokument je Periode');
  await expect(page.getByTestId('series-versions').getByTestId('series-version')).toHaveCount(1);
});

test('the periods due by now have their receipts: made by the server, or by hand for one it left out', async () => {
  await page.goto(rentSeriesUrl);
  const table = page.getByTestId('series-periods');
  await expect(table).toBeVisible();
  // The first of last month is due; the job may have made its receipt already, else the button does.
  await makeDueReceipts(page);
  await expect(page.locator('[data-state="open"]')).toHaveCount(0);
  const done = page.locator('[data-state="receipt"]');
  expect(await done.count()).toBeGreaterThanOrEqual(2);
  // The newest period is on top.
  const periods = await page.getByTestId('series-period').locator('th').allInnerTexts();
  const dates = periods.map((text) => text.split('.').reverse().join('-'));
  expect([...dates].sort().reverse()).toEqual(dates);
  await expect(done.first()).toContainText('Zu prüfen');
  await captureScreen(page, '92-series-periods');
});

test('a receipt of the series shows its series line and the template values; the list marks it', async () => {
  await page.goto(rentSeriesUrl);
  await page.locator('[data-state="receipt"]').first().getByRole('link', { name: 'Beleg ansehen' }).click();
  await expect(page).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/u);
  await expect(page.getByTestId('receipt-series')).toContainText('Büromiete');
  await expect(page.getByTestId('receipt-series')).toContainText('monatlich');
  await expect(page.getByTestId('review-form').getByLabel('Lieferant', { exact: true })).toHaveValue('Hausverwaltung Berger');
  await expect(page.getByTestId('total-gross')).toContainText(/1\.200,00\s€/u);
  // It is part of a series already: no offer to make it recurring.
  await expect(page.getByTestId('make-recurring')).toHaveCount(0);
  await page.goto('/receipts?status=needs_review');
  await expect(page.getByTestId('series-marker').first()).toBeVisible();
});

test('a document for all periods: the note, the document, the confirmation', async () => {
  await page.goto('/receipts/series/new');
  await page.getByLabel('Name der Serie').fill('Mietvertrag Lager');
  await page.getByRole('radio', { name: /Ein Dokument gilt für alle Perioden/u }).check();
  const block = page.getByTestId('standing-document');
  await expect(block).toContainText('Es darf nicht selbst sagen, dass es keine Rechnung ist. MARIE prüft das nicht.');
  await expect(block).toContainText('Rz 1557');
  await expect(block).toContainText('Rz 1524a');
  await page.getByLabel('Erste Periode').fill(firstOfMonth(0).typed);
  await page.getByLabel('Lieferant', { exact: true }).fill('Lager GmbH');
  await fillLine(page, '600,00');

  // Without the document and the confirmation nothing is made.
  await page.getByTestId('series-create').click();
  await expect(page.getByText('Bitte laden Sie das Dokument hoch.')).toBeVisible();
  await expect(page.getByText('Bitte bestätigen Sie, dass das Dokument die Umsatzsteuer ausweist')).toBeVisible();
  await captureScreen(page, '93-series-standing-errors');

  await page.getByTestId('template-file').setInputFiles({ name: 'mietvertrag.pdf', mimeType: 'application/pdf', buffer: makePdf(['Mietvertrag Lager', 'Miete 500,00 EUR netto', '20 % USt 100,00 EUR']) });
  await expect(page.getByTestId('template-file-name')).toContainText('mietvertrag.pdf');
  await page.getByTestId('standing-confirm').check();
  await page.getByTestId('series-create').click();
  await expect(page).toHaveURL(/\/receipts\/series\/[0-9a-f-]{36}$/u);
  contractSeriesUrl = new URL(page.url()).pathname;
  await expect(page.getByTestId('series-periods')).toBeVisible();
  await makeDueReceipts(page);
  await expect(page.getByTestId('series-kind')).toContainText('Ein Dokument für alle Perioden');
  // The document of the version is read only when asked for.
  await page.getByTestId('version-document').click();
  await expect(page.getByRole('region', { name: /Dokument mietvertrag\.pdf/u })).toBeVisible();
});

test('a new version: prefilled from the newest, the hint without a new document, saved anyway; an unused version can go', async () => {
  await page.goto(contractSeriesUrl);
  await page.getByTestId('version-new').click();
  const panel = page.getByTestId('template-panel');
  await expect(panel.getByRole('heading', { name: 'Neue Version der Vorlage' })).toBeFocused();
  // Prefilled from the newest version.
  await expect(panel.getByLabel('Lieferant', { exact: true })).toHaveValue('Lager GmbH');
  await expect(panel.getByTestId('total-gross')).toContainText(/600,00\s€/u);
  const future = firstOfMonth(-1);
  await panel.getByLabel('Gültig ab').fill(future.typed);
  await panel.getByTestId('amount-line').first().getByLabel('Betrag laut Beleg').fill('660,00');
  await expect(panel.getByTestId('total-gross')).toContainText(/660,00\s€/u);
  await expect(panel.getByTestId('version-document-hint')).toContainText('Die Version wird trotzdem gespeichert');
  await captureScreen(page, '94-series-new-version');
  await panel.getByTestId('template-save').click();
  await expect(page.getByTestId('series-version')).toHaveCount(2);
  await expect(page.getByTestId('series-version').first()).toContainText(/660,00\s€/u);

  // The newest version has no receipt yet: it can be removed again, after a question; the first one is in use.
  const versions = page.getByTestId('series-version');
  await expect(versions.last().getByTestId('version-remove')).toHaveCount(0);
  await versions.first().getByTestId('version-remove').click();
  await expect(page.getByRole('dialog')).toContainText('Die Version ab');
  await page.getByTestId('version-remove-confirm').click();
  await expect(page.getByTestId('series-version')).toHaveCount(1);
});

test('the same on a series with one document per period: a version, then the series is ended after a question', async () => {
  await page.goto(rentSeriesUrl);
  await page.getByTestId('version-new').click();
  const panel = page.getByTestId('template-panel');
  await panel.getByLabel('Gültig ab').fill(firstOfMonth(-1).typed);
  await panel.getByTestId('amount-line').first().getByLabel('Betrag laut Beleg').fill('1.260,00');
  await expect(panel.getByTestId('version-document-hint')).toHaveCount(0);
  await panel.getByTestId('template-save').click();
  await expect(page.getByTestId('series-version')).toHaveCount(2);
  // A later period waits as "next receipt on" (the version starts next month; the grid has its next day anyway).
  await expect(page.locator('[data-state="upcoming"]').first()).toContainText('nächster Beleg am');

  await page.getByTestId('series-end-open').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Danach legt MARIE keine Belege mehr an.');
  await captureScreen(page, '95-series-end-dialog', { fullPage: false, accessibility: false });
  await dialog.getByTestId('series-end-confirm').click();
  await expect(page.getByTestId('series-state')).toContainText('beendet');
  await expect(page.getByTestId('series-end-open')).toHaveCount(0);
  await page.goto('/receipts/series');
  const row = page.getByTestId('series-row').filter({ hasText: 'Büromiete' });
  await expect(row.getByTestId('series-row-state')).toContainText('beendet');
  await expect(page.getByTestId('series-row').filter({ hasText: 'Mietvertrag Lager' }).getByTestId('series-row-state')).toContainText('läuft');
  await captureScreen(page, '96-series-list');
});

test('from a receipt: "Als wiederkehrend anlegen" opens the form filled in, the first period one interval later', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const issued = firstOfMonth(1);
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'abo.pdf',
    contentBase64: makePdf(['Cloud Tools GmbH', 'Rechnung C-1', 'Abo 24,00 EUR inkl. 20 % USt']).toString('base64'),
  });
  await owner.command('receipt.update', {
    id: captured.receipt.id,
    kind: 'invoice',
    supplierName: 'Cloud Tools GmbH',
    documentNumber: 'C-1',
    issueDate: issued.iso,
    dueDate: issued.iso,
    currency: 'EUR',
    paymentHints: { iban: 'AT483200000012345864' },
    netTotal: 20_00,
    taxTotal: 4_00,
    grossTotal: 24_00,
    lines: [{ description: 'Abo', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 20_00, tax: 4_00 }],
  });
  await page.goto(`/receipts/${captured.receipt.id}`);
  await page.getByTestId('make-recurring').click();
  await expect(page).toHaveURL(/\/receipts\/series\/new\?fromReceipt=/u);
  await expect(page.getByTestId('series-from-receipt')).toContainText('Cloud Tools GmbH');
  await expect(page.getByLabel('Lieferant', { exact: true })).toHaveValue('Cloud Tools GmbH');
  await expect(page.getByLabel('IBAN des Lieferanten')).toHaveValue('AT483200000012345864');
  await expect(page.getByLabel('Name der Serie')).toHaveValue('Cloud Tools GmbH');
  // One month after the issue date: the first of this month.
  await expect(page.getByLabel('Erste Periode')).toHaveValue(firstOfMonth(0).typed);
  await expect(page.getByTestId('total-gross')).toContainText(/24,00\s€/u);
  await captureScreen(page, '97-series-from-receipt');
  await page.getByTestId('series-create').click();
  await expect(page).toHaveURL(/\/receipts\/series\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Cloud Tools GmbH' })).toBeVisible();

  // The receipt is the first of the series now.
  await page.goto(`/receipts/${captured.receipt.id}`);
  await expect(page.getByTestId('receipt-series')).toContainText('Cloud Tools GmbH');
  await expect(page.getByTestId('make-recurring')).toHaveCount(0);
});

test('phone: the series page, the periods and the form fit at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(rentSeriesUrl);
  await expect(page.getByTestId('series-periods')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-90-series', { locales: ['de-AT'] });
  await page.goto('/receipts/series/new');
  await expect(page.getByTestId('series-form')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.getByRole('radio', { name: /Ein Dokument gilt für alle Perioden/u }).check();
  expect(await noOverflow(page)).toBe(true);
  await expectAccessible(page, 'new series on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the bank proposes the receipt of a series: a payment with its IBAN is booked from the bank page, the receipt follows', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const OWN_IBAN = 'AT611904300234573201';
  const LANDLORD_IBAN = 'DE89370400440532013000';
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const bankAccounts = await owner.command<{ bankAccounts: { id: string }[] }>('bank_account.list', {});
  const bankAccountId = (bankAccounts.bankAccounts[0] as { id: string }).id;

  // A series with one document for all periods (the receipt needs no file of its own) and a receipt of each due period.
  const periods = [firstOfMonth(1).iso, firstOfMonth(0).iso];
  const made = await owner.command<{ id: string }>('receipt_series.create', {
    name: 'Lagermiete',
    kind: 'standing',
    intervalMonths: 1,
    firstPeriod: periods[0],
    template: { currency: 'EUR', dueDays: 0, supplierName: 'Lager Vermietung GmbH', paymentHints: { iban: LANDLORD_IBAN }, lines: [{ description: 'Miete Lager', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 500_00, tax: 100_00 }] },
  });
  for (const period of periods) {
    // The job of the server may have made it already.
    await owner.command('receipt_series.create_receipt', { seriesId: made.id, period }).catch(() => undefined);
  }

  // One payment of 600,00 to the landlord's IBAN, as a camt.053 statement of the bank account.
  const date = firstOfMonth(0).iso;
  const balance = (code: string, amount: string): string => `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-LAGER</MsgId><CreDtTm>${date}T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S-LAGER</Id><FrToDt><FrDtTm>${date}T00:00:00</FrDtTm><ToDtTm>${date}T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>${balance('OPBD', '1000.00')}${balance('CLBD', '400.00')}` +
    `<Ntry><AcctSvcrRef>LAGER1</AcctSvcrRef><Amt Ccy="EUR">600.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-LAGER1</EndToEndId></Refs><RltdPties><Cdtr><Nm>Lager Vermietung GmbH</Nm></Cdtr><CdtrAcct><Id><IBAN>${LANDLORD_IBAN}</IBAN></Id></CdtrAcct></RltdPties><RmtInf><Ustrd>Miete Lager</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;
  const uploaded = await owner.command<{ statement: { id: string } }>('bank_statement.upload', { fileName: 'lager.xml', contentBase64: Buffer.from(xml).toString('base64'), bankAccountId });
  await owner.command('bank_statement.import', { id: uploaded.statement.id });

  await page.goto('/bank');
  const block = page.getByTestId('bank-series');
  await expect(block).toContainText('Wiederkehrende Belege: 1 Vorschlag');
  const row = block.getByTestId('bank-series-proposal');
  await expect(row).toContainText('Lager Vermietung GmbH');
  await expect(row).toContainText('Lagermiete');
  await expect(row).toContainText('Der Betrag passt.');
  await captureScreen(page, '98-bank-series-proposal');
  await expectAccessible(page, 'bank with a series proposal');

  await row.getByTestId('bank-series-book').click();
  await expect(block.getByTestId('bank-series-results')).toContainText('als Entwurf gebucht');
  await expect(block.getByTestId('bank-series-proposal')).toHaveCount(0);

  // The oldest period took the payment: its receipt has the draft entry that the bank transaction carries; posting it settles both.
  const series = await owner.command<{ receipts: { id: string; seriesPeriod: string | null }[] }>('receipt_series.get', { id: made.id });
  const first = series.receipts.find((receipt) => receipt.seriesPeriod === periods[0]) as { id: string };
  const receipt = await owner.command<{ status: string; journalEntryId: string | null }>('receipt.get', { id: first.id });
  expect(receipt.journalEntryId).not.toBeNull();
  await owner.command('journal.post', { id: receipt.journalEntryId });
  expect((await owner.command<{ status: string }>('receipt.get', { id: first.id })).status).toBe('booked');
  const listed = await owner.command<{ transactions: { counterpartyName: string; state: string }[] }>('bank_transaction.list', { bankAccountId, limit: 10 });
  expect(listed.transactions.find((transaction) => transaction.counterpartyName === 'Lager Vermietung GmbH')?.state).toBe('matched');
});

let expenseId = '';

/** A series made by command with receipts for the periods that are due, as a person finds it after the server made them. */
async function makeSeries(name: string, firstBack: number, intervalMonths: number, periods: readonly number[]): Promise<string> {
  if (expenseId === '') {
    const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
    expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  }
  const made = await owner.command<{ id: string }>('receipt_series.create', {
    name,
    kind: 'per_period',
    intervalMonths,
    firstPeriod: firstOfMonth(firstBack).iso,
    template: { currency: 'EUR', dueDays: 0, supplierName: `${name} GmbH`, paymentHints: { iban: 'AT483200000012345864' }, lines: [{ description: name, accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] },
  });
  // The job of the server may have made some already.
  for (const back of periods) await owner.command('receipt_series.create_receipt', { seriesId: made.id, period: firstOfMonth(back).iso }).catch(() => undefined);
  return made.id;
}

test('a receipt of a series that waits for its document: the series page marks it, the upload sits in its row, and the receipt shows the document', async () => {
  const seriesId = await makeSeries('Hosting', 2, 1, [2, 1]);
  await page.goto(`/receipts/series/${seriesId}`);
  const rows = page.getByTestId('series-period').filter({ has: page.locator('[data-testid="period-waits"]') });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('wartet auf das Dokument');
  await captureScreen(page, '99-series-waiting-document');
  const target = page.getByTestId('series-period').filter({ hasText: firstOfMonth(2).typed });
  await target.getByTestId('period-upload-input').setInputFiles({ name: 'hosting-alt.pdf', mimeType: 'application/pdf', buffer: makePdf(['Hosting GmbH', 'Rechnung', `Periode ${firstOfMonth(2).iso}`, String(Date.now())]) });
  await expect(page.getByTestId('period-waits')).toHaveCount(1);
  await expect(target.getByTestId('period-upload')).toHaveCount(0);

  // The receipt shows the document like any other; there is no second one to add.
  await target.getByRole('link', { name: 'Beleg ansehen' }).click();
  await expect(page.getByRole('region', { name: /Dokument hosting-alt\.pdf/u })).toBeVisible();
  await expect(page.getByTestId('attach-document')).toHaveCount(0);
  await expect(page.getByTestId('receipt-series')).toContainText('Hosting');

  // The other receipt has no document: its review page offers to add one.
  await page.goto(`/receipts/series/${seriesId}`);
  await page.getByTestId('series-period').filter({ hasText: firstOfMonth(1).typed }).getByRole('link', { name: 'Beleg ansehen' }).click();
  await expect(page.getByTestId('attach-document')).toHaveText('Dokument hinzufügen');
  await captureScreen(page, 'series-40-no-document', { locales: ['de-AT'] });
  await page.getByTestId('attach-document-input').setInputFiles({ name: 'hosting-neu.pdf', mimeType: 'application/pdf', buffer: makePdf(['Hosting GmbH', 'Rechnung', `Periode ${firstOfMonth(1).iso}`, String(Date.now() + 1)]) });
  await expect(page.getByRole('region', { name: /Dokument hosting-neu\.pdf/u })).toBeVisible();
  await expect(page.getByTestId('attach-document')).toHaveCount(0);
  await page.goto(`/receipts/series/${seriesId}`);
  await expect(page.getByTestId('period-waits')).toHaveCount(0);
});

test('a captured receipt takes a period: the empty receipt of the series is rejected, the page says so beforehand and afterwards', async () => {
  const seriesId = await makeSeries('Strom', 1, 1, [1]);
  const period = firstOfMonth(1);
  const before = await owner.command<{ periods: { period: string; receipt?: { id: string } }[] }>('receipt_series.get', { id: seriesId });
  const emptyId = (before.periods.find((entry) => entry.period === period.iso)?.receipt as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'strom.pdf', contentBase64: makePdf(['Strom AG', 'Rechnung S-1', `Periode ${period.iso}`, String(Date.now() + 2)]).toString('base64') });
  await page.goto(`/receipts/${captured.receipt.id}`);
  await page.getByTestId('assign-series-open').click();
  const dialog = page.getByTestId('assign-series');
  await dialog.getByTestId('assign-series-select').selectOption({ label: 'Strom' });
  const choice = dialog.getByTestId('assign-periods').locator('label').filter({ hasText: period.typed });
  await expect(choice).toContainText('leerer Beleg der Serie');
  await choice.getByRole('radio').check();
  await expect(dialog.getByTestId('assign-effect')).toContainText('Er wird abgelehnt und bleibt als abgelehnter Beleg erhalten');
  await captureScreen(page, '9a-series-assign', { fullPage: false });
  await dialog.getByTestId('assign-series-confirm').click();
  await expect(page.getByTestId('receipt-series')).toContainText('Strom');
  await expect(page.getByTestId('assign-series-open')).toHaveCount(0);
  await expect(page.getByTestId('make-recurring')).toHaveCount(0);
  // The template filled what the captured receipt did not have.
  await expect(page.getByTestId('review-form').getByLabel('Lieferant', { exact: true })).toHaveValue('Strom GmbH');
  await expect(page.getByTestId('total-gross')).toContainText(/120,00\s€/u);

  // The series page: the period holds the captured receipt; the empty one is rejected with its own sentence.
  await page.goto(`/receipts/series/${seriesId}`);
  await expect(page.getByTestId('series-period').filter({ hasText: period.typed }).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', `/receipts/${captured.receipt.id}`);
  expect((await owner.command<{ status: string; rejectedReason: string }>('receipt.get', { id: emptyId })).status).toBe('rejected');
  await page.goto(`/receipts/${emptyId}`);
  await expect(page.getByText('Ersetzt durch ein hochgeladenes Dokument')).toBeVisible();
  // The job has nothing to make for the period: it has a receipt; asking again returns it.
  const again = await owner.command<{ created: boolean; receipt: { id: string } }>('receipt_series.create_receipt', { seriesId, period: period.iso });
  expect(again).toMatchObject({ created: false, receipt: { id: captured.receipt.id } });
});

test('hints: the overview card, the three lists of the series overview, and a series that piles up unpaid receipts is ended from there', async () => {
  // Every second month from seven months ago: four receipts, all long overdue, none with a document.
  const seriesId = await makeSeries('Altlast', 7, 2, [7, 5, 3, 1]);
  await page.goto('/');
  const card = page.getByTestId('overview-series-hints');
  await expect(card).toContainText('überfällig');
  await expect(card.getByTestId('overview-series-stalled')).toContainText('häuft unbezahlte Belege an');
  await expect(card.getByTestId('overview-series-waiting')).toContainText('warten auf ihr Dokument');
  await captureScreen(page, '9b-overview-series-hints');
  await card.getByTestId('overview-series-overdue').getByRole('link').click();
  await expect(page).toHaveURL(/\/receipts\/series$/u);
  const stalled = page.getByTestId('hints-stalled');
  await expect(page.getByTestId('hints-overdue')).toBeVisible();
  await expect(page.getByTestId('hints-waitingForDocument')).toBeVisible();
  await expect(stalled.getByTestId('hint-row').filter({ hasText: 'Altlast' })).toHaveCount(1);
  // The hints come before the table of the series.
  const hintsBox = await page.getByTestId('series-hints').boundingBox();
  const tableBox = await page.getByTestId('series-table').boundingBox();
  expect((hintsBox?.y ?? 0) < (tableBox?.y ?? 0)).toBe(true);
  await captureScreen(page, '9c-series-hints');
  await expectAccessible(page, 'series overview with hints');

  // "Serie beenden" opens the dialog of the series page; once it is ended the series is no longer named as stalled.
  await stalled.getByTestId('hint-row').filter({ hasText: 'Altlast' }).getByTestId('hint-end').click();
  await expect(page).toHaveURL(new RegExp(`/receipts/series/${seriesId}\\?end=true$`, 'u'));
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Danach legt MARIE keine Belege mehr an.');
  await dialog.getByTestId('series-end-confirm').click();
  await expect(page.getByTestId('series-state')).toContainText('beendet');
  await page.goto('/receipts/series');
  await expect(page.getByTestId('hints-stalled').getByTestId('hint-row').filter({ hasText: 'Altlast' })).toHaveCount(0);
  await expect(page.getByTestId('hints-overdue').getByTestId('hint-row').filter({ hasText: 'Altlast' }).first()).toBeVisible();
});
