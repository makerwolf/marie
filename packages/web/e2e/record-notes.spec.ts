/**
 * Notes beside a receipt, a booking and a bank movement (ADR-0075) in a real browser: a note on a receipt, booked, seen on the booking page, a note
 * there, found again through the journal search, a note on a bank movement, on invoices and on estimates; the sign beside the title that leads to the note. Invented data.
 * Its own server and database.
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
let plainEntryId = '';
let bankLedgerId = '';
let expenseAccountId = '';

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
  const account = await owner.command<{ bankAccount: { id: string; ledgerAccountId: string } }>('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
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
  bankLedgerId = account.bankAccount.ledgerAccountId;
  expenseAccountId = expenseId;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

/** The note stands right above the inquiries: below what a person works on. */
const expectAboveInquiries = async (note: string): Promise<void> => {
  const [noteBox, inquiries] = [await page.getByTestId(note).boundingBox(), await page.getByTestId('inquiry-panel').boundingBox()];
  expect((noteBox?.y ?? 0) + (noteBox?.height ?? 0)).toBeLessThanOrEqual(inquiries?.y ?? 0);
};

/** The pane of the fields scrolls and cuts what stands out of it: every control in it has room for the focus ring (5 px) at its sides. */
const expectRoomForFocusRing = async (): Promise<void> => {
  const cut = await page.getByTestId('record-note').evaluate((note) => {
    let pane = note.parentElement;
    while (pane !== null && getComputedStyle(pane).overflowY !== 'auto') pane = pane.parentElement;
    if (pane === null) return ['no scrolling pane'];
    const box = pane.getBoundingClientRect();
    const left = box.left + pane.clientLeft;
    const controls = [...pane.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href]')].filter((control) => control.checkVisibility() && control.getBoundingClientRect().width > 3);
    if (controls.length < 10) return [`only ${controls.length} controls`];
    return controls
      .map((control) => ({ control, rect: control.getBoundingClientRect() }))
      .filter(({ rect }) => rect.left - left < 5 || left + pane.clientWidth - rect.right < 5)
      .map(({ control }) => control.outerHTML.slice(0, 120));
  });
  expect(cut, 'the focus ring of these controls is cut').toEqual([]);
};

/** The sign leads to the heading of the note: focused, and with nothing lying over it. */
const followSign = async (heading: string): Promise<void> => {
  await page.getByTestId('note-jump').click();
  const target = page.getByRole('heading', { name: heading, exact: true });
  await expect(target).toBeFocused();
  await expect
    .poll(async () =>
      target.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
        return box.top >= 0 && box.bottom <= window.innerHeight && element.contains(at);
      }),
    )
    .toBe(true);
};

const noSideways = async (): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'the page scrolls sideways').toBeLessThanOrEqual(0);
};

test('a note on a receipt: added with the keyboard, shown, in the list, kept while the receipt is booked', async () => {
  await page.goto(`/receipts/${receiptId}`);
  await expect(page.getByTestId('inquiry-panel')).toBeVisible();
  await expect(page.getByTestId('note-jump')).toHaveCount(0);
  await expectAboveInquiries('record-note');
  await expectRoomForFocusRing();
  await captureScreen(page, '212-receipt-without-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await expectRoomForFocusRing();
  await captureScreen(page, '213-receipt-without-note-phone');
  await page.setViewportSize(DESKTOP);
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
  await expectAboveInquiries('record-note');
  await captureScreen(page, '201-receipt-note');
  // Loaded anew the fields start at the top: the sign stands beside the title and leads down.
  await page.reload();
  await expect(page.getByTestId('note-jump')).toHaveAttribute('title', /^Notiz: Ordner/u);
  await captureScreen(page, '214-receipt-sign');
  await followSign('Notiz');
  await captureScreen(page, '202-receipt-note-followed', { accessibility: false, fullPage: false });
  await page.setViewportSize(PHONE);
  await noSideways();
  await page.getByRole('tab', { name: 'Dokument' }).click();
  await captureScreen(page, '215-receipt-sign-phone');
  await followSign('Notiz');
  await expect(page.getByRole('tab', { name: 'Felder' })).toHaveAttribute('aria-selected', 'true');
  await captureScreen(page, '216-receipt-note-phone', { fullPage: false });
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
  await expectAboveInquiries('receipt-note');
  await captureScreen(page, '204-entry-notes');
  await followSign('Notiz');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '205-entry-notes-phone');
  await page.setViewportSize(DESKTOP);

  // A booking with nothing noted: no sign, and the two sections stand clear of the lines.
  const draft = await owner.command<{ id: string }>('journal.draft.create', {
    entryDate: '2026-03-21', description: 'Kontogebühr', lines: [{ accountId: expenseAccountId, amount: 500, currency: 'EUR' }, { accountId: bankLedgerId, amount: -500, currency: 'EUR' }],
  });
  plainEntryId = draft.id;
  await page.goto(`/journal/${plainEntryId}`);
  await expect(page.getByTestId('inquiry-panel')).toBeVisible();
  await expect(page.getByTestId('note-jump')).toHaveCount(0);
  await expectAboveInquiries('record-note');
  await captureScreen(page, '217-entry-without-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '218-entry-without-note-phone');
  await page.setViewportSize(DESKTOP);
  await owner.command('journal.draft.discard', { id: plainEntryId });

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
  await expectAboveInquiries('record-note');
  await followSign('Notiz');
  await captureScreen(page, '208-bank-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await followSign('Notiz');
  await captureScreen(page, '209-bank-note-phone');
  await page.getByTestId('note-change').click();
  await captureScreen(page, '210-bank-note-editing-phone');
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.goto('/bank?state=all');
  await expect(page.getByTestId('note-mark')).toBeVisible();
  await captureScreen(page, '211-bank-list-mark-phone');
  await page.setViewportSize(DESKTOP);
});

test('notes on invoices: a draft keeps its note through issuing, the archive takes one, the lists mark them', async () => {
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung', addressLine1: 'Hauptstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', iban: OWN_IBAN, email: 'office@muster.example', defaultPaymentDays: 14,
  });
  const contact = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Kundin Beispiel GmbH', addressLine1: 'Dorfplatz 1', postalCode: '5020', city: 'Salzburg', country: 'AT', isCustomer: true });
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: contact.contact.id, lines: [{ name: 'Beratung', unitPrice: 10_000 }] });

  await page.goto(`/invoices/${draft.id}`);
  await expect(page.getByTestId('open-issue')).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByTestId('note-jump')).toHaveCount(0);
  await captureScreen(page, '219-invoice-draft-without-note');
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Zahlungsziel mündlich auf vier Wochen verlängert.');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-jump')).toBeVisible();
  await followSign('Notiz');
  await captureScreen(page, '220-invoice-draft-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await followSign('Notiz');
  await captureScreen(page, '221-invoice-draft-note-phone', { fullPage: false });
  await page.setViewportSize(DESKTOP);

  // Text still open when the invoice is issued: saved first, and on the issued invoice.
  await page.getByTestId('note-change').click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Zahlungsziel mündlich auf vier Wochen verlängert. Ansprechen beim nächsten Termin.');
  await page.getByTestId('open-issue').click();
  await page.getByTestId('confirm-issue').click();
  await expect(page.getByTestId('download-pdf')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('note-text')).toContainText('beim nächsten Termin');
  await expectAboveInquiries('record-note');
  await expect(page.getByTestId('note-jump')).toBeVisible();
  await captureScreen(page, '222-invoice-issued-note');
  await followSign('Notiz');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '223-invoice-issued-note-phone');
  await page.setViewportSize(DESKTOP);

  await page.goto('/invoices');
  await expect(page.getByTestId('note-mark')).toHaveAttribute('title', /^Notiz: Zahlungsziel/u);
  await captureScreen(page, '224-invoice-list-mark');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '225-invoice-list-mark-phone');
  await page.setViewportSize(DESKTOP);

  await owner.command('archived_invoice.import', {
    sourceSystem: 'sevdesk', sourceId: 'x1', number: 'RE-9', sourceType: 'RE', contactId: null, customerName: 'Amsel KG', buyerAddress: null, issueDate: '2019-05-02', serviceFrom: null, serviceTo: null, dueDate: null,
    currency: 'EUR', netTotal: 12_000, taxTotal: 0, grossTotal: 12_000, headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: '2019-05-02',
  });
  await page.goto('/invoices?tab=archive');
  await page.getByRole('link', { name: 'RE-9' }).click();
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Papierbeleg im Ordner 2019.');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-jump')).toBeVisible();
  await captureScreen(page, '226-archive-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await followSign('Notiz');
  await captureScreen(page, '227-archive-note-phone');
  await page.setViewportSize(DESKTOP);
  await page.goto('/invoices?tab=archive');
  await expect(page.getByTestId('note-mark')).toHaveCount(1);
});

test('notes on estimates: a draft keeps its note through issuing, the list marks it', async () => {
  const contact = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Muster Messebau GmbH', addressLine1: 'Musterstraße 3', postalCode: '4020', city: 'Linz', country: 'AT', isCustomer: true });
  const draft = await owner.command<{ id: string }>('estimate.draft.create', { contactId: contact.contact.id, lines: [{ name: 'Standplanung', unitPrice: 45_000 }] });

  await page.goto(`/estimates/${draft.id}`);
  await expect(page.getByTestId('open-issue')).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByTestId('note-jump')).toHaveCount(0);
  await captureScreen(page, '228-estimate-draft-without-note');
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Hallenplan noch nicht da.');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-jump')).toBeVisible();
  await followSign('Notiz');
  await captureScreen(page, '229-estimate-draft-note');
  await page.setViewportSize(PHONE);
  await noSideways();
  await followSign('Notiz');
  await captureScreen(page, '230-estimate-draft-note-phone', { fullPage: false });
  await page.setViewportSize(DESKTOP);

  // Text still open when the estimate is issued: saved first, and on the issued estimate.
  await page.getByTestId('note-change').click();
  await page.getByRole('textbox', { name: 'Notiz' }).fill('Hallenplan noch nicht da. Nächste Woche nachfragen.');
  await page.getByTestId('open-issue').click();
  await page.getByTestId('confirm-issue').click();
  await expect(page.getByTestId('download-pdf')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('note-text')).toContainText('Nächste Woche');
  await expectAboveInquiries('record-note');
  await expect(page.getByTestId('note-jump')).toBeVisible();
  await captureScreen(page, '231-estimate-issued-note');
  await followSign('Notiz');
  await page.setViewportSize(PHONE);
  await noSideways();
  await followSign('Notiz');
  await captureScreen(page, '232-estimate-issued-note-phone');
  await page.setViewportSize(DESKTOP);

  await page.goto('/estimates');
  await expect(page.getByTestId('note-mark')).toHaveAttribute('title', /^Notiz: Hallenplan/u);
  await captureScreen(page, '233-estimate-list-mark');
  await page.setViewportSize(PHONE);
  await noSideways();
  await captureScreen(page, '234-estimate-list-mark-phone');
  await page.setViewportSize(DESKTOP);
});
