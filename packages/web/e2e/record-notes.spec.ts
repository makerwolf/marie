/**
 * Notes beside a receipt, a booking and a bank movement (ADR-0075) in a real browser: a note on a receipt, booked, seen on the booking page, a note
 * there, found again through the journal search, a note on a bank movement. Invented data. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const OWN_IBAN = 'AT611904300234573201';
const PHONE = { width: 360, height: 740 };
const DESKTOP = { width: 1280, height: 800 };

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let receiptId = '';
let entryUrl = '';

/** A small camt.053.001.02 with one card payment. */
const statement = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>2026-03-31T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-03-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">85.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-03-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>R-1</AcctSvcrRef><Amt Ccy="EUR">15.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-12</Dt></BookgDt><ValDt><Dt>2026-03-12</Dt></ValDt>` +
    `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-1</EndToEndId></Refs><RmtInf><Ustrd>Kartenzahlung Kiosk am Bahnhof</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`,
);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const account = await owner.command<{ bankAccount: { id: string } }>('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const uploaded = await owner.command<{ statement: { id: string } }>('bank_statement.upload', { bankAccountId: account.bankAccount.id, fileName: 'maerz.xml', contentBase64: statement.toString('base64') });
  await owner.command('bank_statement.import', { id: uploaded.statement.id });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((entry) => entry.kind === 'expense') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'buerobedarf.pdf', contentBase64: makePdf(['Buerobedarf Muster', 'Rechnung 7']).toString('base64') });
  receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId, kind: 'invoice', supplierName: 'Bürobedarf Muster GmbH', documentNumber: '2026-7', issueDate: '2026-03-10', currency: 'EUR',
    netTotal: 2000, taxTotal: 400, grossTotal: 2400, lines: [{ description: 'Ordner', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 2000, tax: 400 }],
  });
  await owner.command('receipt.mark_ready', { id: receiptId });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

const noSideways = async (): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'the page scrolls sideways').toBeLessThanOrEqual(0);
};

test('a note on a receipt: added with the keyboard, shown, in the list, kept while the receipt is booked', async () => {
  await page.goto(`/receipts/${receiptId}`);
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  const field = page.getByRole('textbox', { name: 'Notiz' });
  await expect(field).toBeFocused();
  await field.fill('Ordner für die Unterlagen 2026.\nRechnung kam per Post.');
  await captureScreen(page, '200-receipt-note-editing');
  // Ctrl+Enter saves the note; the same keys book the receipt where the note does not take them.
  await field.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('note-text')).toContainText('Rechnung kam per Post.');
  await expect(page.getByRole('button', { name: 'Ändern', exact: true })).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await captureScreen(page, '201-receipt-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '202-receipt-note-phone');
  await page.setViewportSize(DESKTOP);

  await page.goto('/receipts?status=ready');
  await expect(page.getByTestId('note-mark')).toHaveAttribute('title', /^Notiz: Ordner für die Unterlagen/u);
  await captureScreen(page, '203-receipt-list-mark');

  await page.goto(`/receipts/${receiptId}`);
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  // The form of the payment, or the preview at once when the movement is clear.
  await dialog.getByLabel('Bezahlt am').fill('20.3.2026');
  await dialog.getByRole('radio', { name: /Girokonto/u }).check();
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await dialog.getByRole('link', { name: 'Buchung im Journal ansehen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Buchung \d+/u })).toBeVisible();
  entryUrl = page.url();
});

test('the booking shows the note of its receipt and takes one of its own, and the journal finds it', async () => {
  const block = page.getByTestId('receipt-note');
  await expect(block).toContainText('Notiz zum Beleg');
  await expect(block).toContainText('Rechnung kam per Post.');
  await expect(block.getByRole('link', { name: 'Im Beleg ändern' })).toBeVisible();
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Mit der Steuerberatung besprechen: Kostenstelle Projekt Nordlicht.');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('note-text')).toContainText('Projekt Nordlicht');
  await captureScreen(page, '204-entry-notes');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '205-entry-notes-phone');
  await page.setViewportSize(DESKTOP);

  await page.goto('/journal');
  await expect(page.getByTestId('note-mark')).toHaveCount(1);
  const search = page.getByRole('searchbox', { name: 'Buchungen suchen' });
  await search.fill('gibt es nicht');
  await expect(page.getByTestId('filtered-empty')).toBeVisible();
  await search.fill('Nordlicht');
  await expect(page).toHaveURL(/q=Nordlicht/u);
  await expect(page.getByRole('row', { name: /Bürobedarf Muster/u })).toBeVisible();
  await captureScreen(page, '206-journal-search');
  // The note of the receipt is searched too, and the address brings the search back.
  await search.fill('per Post');
  await expect(page).toHaveURL(/q=per\+Post|q=per%20Post/u);
  await expect(page.getByRole('row', { name: /Bürobedarf Muster/u })).toBeVisible();
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '207-journal-search-phone');
  await page.setViewportSize(DESKTOP);
  await page.getByRole('link', { name: /Bürobedarf Muster/u }).click();
  await expect(page).toHaveURL(entryUrl);
});

test('a note on a bank movement, asked about before it is lost, marked in the list', async () => {
  await page.goto('/bank?state=all');
  await page.locator('[data-bank-row]').first().click();
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  const field = page.getByRole('textbox', { name: 'Notiz' });
  await field.fill('Fahrschein, Beleg liegt im Auto.');
  await page.getByRole('button', { name: 'Schließen' }).click();
  const leave = page.getByRole('dialog', { name: 'Nicht gespeicherte Änderungen' });
  await leave.getByRole('button', { name: 'Hierbleiben' }).click();
  await expect(field).toHaveValue('Fahrschein, Beleg liegt im Auto.');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByTestId('note-text')).toContainText('Fahrschein');
  await expect(page.locator('[data-bank-row]').getByTestId('note-mark')).toHaveAttribute('title', 'Notiz: Fahrschein, Beleg liegt im Auto.');
  await captureScreen(page, '208-bank-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '209-bank-note-phone');
  await page.getByTestId('note-change').click();
  await captureScreen(page, '210-bank-note-editing-phone');
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.goto('/bank?state=all');
  await expect(page.getByTestId('note-mark')).toBeVisible();
  await captureScreen(page, '211-bank-list-mark-phone');
  await page.setViewportSize(DESKTOP);
});
