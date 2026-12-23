/**
 * A settlement on the bank page (ADR-0025) in a real browser: one bank transaction explained by several parts and booked as one entry.
 * Eight cases (the seventh: "Beleg buchen" on the movement; the eighth: a receipt booked early is linked by the card "Schon gebucht"; the fifth: the proposal of two invoices named in the remittance; the sixth: the card of a collective payment of two receipts): (1) three invoices paid in one sum, one amount changed, with the keyboard only; (2) an invoice in full plus an expense receipt,
 * the transaction being the difference, on a phone; (3) an invoice plus a bank fee without a document, then reversed whole; (4) a pay-out with 20
 * invoices less the receipt of the platform's fee. Each draft is posted; the state of the transaction, the list of all documents on the bank
 * page, the journal entry and the invoice page, and the reversal dialog are looked at. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 300_000 });

const OWN_IBAN = 'AT611904300234573201';
const FAKE_IBAN_CUSTOMER = 'XX00FAKE00000000001';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseId = '';
let counter = 0;
const state: { sum: string[]; difference: { invoice: string; receipt: string; number: string }; fee: { invoice: string; number: string }; payout: { invoices: string[] } } = {
  sum: [],
  difference: { invoice: '', receipt: '', number: '' },
  fee: { invoice: '', number: '' },
  payout: { invoices: [] },
};
const numbers: Record<string, string> = {};

interface Entry {
  readonly amount: string;
  readonly date: string;
  readonly name: string;
  readonly text: string;
  readonly reference: string;
  /** Money paid out: the counterparty is the creditor. */
  readonly debit?: boolean;
}

function camt(entries: readonly Entry[]): Buffer {
  const balance = (code: string, amount: string, date: string): string => {
    const negative = amount.startsWith('-');
    return `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${negative ? amount.slice(1) : amount}</Amt><CdtDbtInd>${negative ? 'DBIT' : 'CRDT'}</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  };
  const body = entries
    .map(
      (entry) =>
        `<Ntry><AcctSvcrRef>${entry.reference}</AcctSvcrRef><Amt Ccy="EUR">${entry.amount}</Amt><CdtDbtInd>${entry.debit === true ? 'DBIT' : 'CRDT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${entry.date}</Dt></BookgDt><ValDt><Dt>${entry.date}</Dt></ValDt>` +
        `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-${entry.reference}</EndToEndId></Refs><RltdPties>${entry.debit === true ? `<Cdtr><Nm>${entry.name}</Nm></Cdtr><CdtrAcct><Id><IBAN>${FAKE_IBAN_CUSTOMER}</IBAN></Id></CdtrAcct>` : `<Dbtr><Nm>${entry.name}</Nm></Dbtr><DbtrAcct><Id><IBAN>${FAKE_IBAN_CUSTOMER}</IBAN></Id></DbtrAcct>`}</RltdPties><RmtInf><Ustrd>${entry.text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
    )
    .join('');
  const total = (entries.reduce((sum, entry) => sum + (entry.debit === true ? -1 : 1) * Math.round(Number(entry.amount) * 100), 0) / 100).toFixed(2);
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>2026-03-20T00:00:00</CreDtTm></GrpHdr>` +
      `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
      `${balance('OPBD', '0.00', '2026-03-01')}${balance('CLBD', total, '2026-03-31')}${body}</Stmt></BkToCstmrStmt></Document>`,
  );
}

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 200): Promise<void> => {
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      return (element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
    });
    if (matches(name)) return;
  }
  throw new Error('The keyboard never reached the element.');
};

const noSideways = async (target: Page): Promise<void> => {
  const overflow = await target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
};

async function issueInvoice(contactId: string, description: string, unitPrice: number, issueDate = '2026-03-01'): Promise<{ id: string; number: string }> {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId, issueDate, serviceFrom: issueDate, dueDate: '2026-04-30', lines: [{ name: description, unitPrice }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  const stored = await owner.command<{ document: { number: string } }>('invoice.get', { id: draft.id });
  return { id: draft.id, number: stored.document.number };
}

async function readyExpenseReceipt(supplier: string, documentNumber: string, net: number, tax: number): Promise<string> {
  counter += 1;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `beleg-${counter}.pdf`, contentBase64: makePdf([supplier, `Rechnung ${documentNumber}`, `Summe ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: supplier, documentNumber, issueDate: '2026-03-03', currency: 'EUR', netTotal: net, taxTotal: tax, grossTotal: net + tax,
    lines: [{ description: supplier, accountId: expenseId, taxCodeKey: 'AT:vat.standard', net, tax }],
  });
  await owner.command('receipt.mark_ready', { id });
  return id;
}

const row = (name: string) => page.locator('[data-bank-row]').filter({ hasText: name });
const detail = () => page.getByTestId('transaction-detail');
const editor = () => page.getByTestId('settle-editor');

async function customer(name: string): Promise<string> {
  const created = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name, addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  return created.contact.id;
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: OWN_IBAN, bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;

  // (1) three invoices of one customer: 120,00 + 240,00 + 60,00; the person pays 220,00 of the second
  const sammel = await customer('Sammelkunde GmbH');
  for (const [description, price] of [['Beratung', 10_000], ['Workshop', 20_000], ['Skizze', 5_000]] as const) state.sum.push((await issueInvoice(sammel, description, price)).id);
  // (2) an invoice of 300,00 and the receipt of the payer's claim of 12,00
  const abzug = await customer('Abzug Kunde GmbH');
  const difference = await issueInvoice(abzug, 'Gutachten', 25_000);
  state.difference = { invoice: difference.id, number: difference.number, receipt: await readyExpenseReceipt('Papier Abzug', 'ER-ABZ-1', 1_000, 200) };
  // (3) an invoice of 120,00 less a fee of 6,00
  const gebuehr = await customer('Gebühr Kunde GmbH');
  const fee = await issueInvoice(gebuehr, 'Beratung', 10_000);
  state.fee = { invoice: fee.id, number: fee.number };
  // (4) a pay-out: twenty invoices of 60,00 each less the receipt of the platform's fee of 12,00
  const auszahlung = await customer('Auszahlung Kunde GmbH');
  for (let index = 0; index < 20; index += 1) state.payout.invoices.push((await issueInvoice(auszahlung, `Bestellung ${index + 1}`, 5_000, '2026-03-02')).id);
  await readyExpenseReceipt('Auszahlung Plattform', 'ER-PLATTFORM-1', 1_000, 200);

  for (const [key, id] of Object.entries({ sum0: state.sum[0], sum1: state.sum[1], sum2: state.sum[2], diff: state.difference.invoice, fee: state.fee.invoice })) {
    numbers[key] = (await owner.command<{ document: { number: string } }>('invoice.get', { id: id as string })).document.number;
  }
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the statement with four credits is read', async () => {
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({
    name: 'Auszug.xml',
    mimeType: 'application/xml',
    buffer: camt([
      { amount: '400.00', date: '2026-03-10', name: 'Sammelzahler GmbH', text: 'Sammelzahlung', reference: 'S1' },
      { amount: '288.00', date: '2026-03-11', name: 'Abzug Kunde GmbH', text: 'Zahlung abzueglich Gutschrift', reference: 'S2' },
      { amount: '114.00', date: '2026-03-12', name: 'Gebühr Kunde GmbH', text: 'Zahlung abzueglich Gebuehr', reference: 'S3' },
      { amount: '1188.00', date: '2026-03-13', name: 'Auszahlung Plattform', text: 'Auszahlung 13.03.', reference: 'S4' },
    ]),
  });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await expect(page.locator('[data-bank-row]')).toHaveCount(4);
});

/** Opens "Weitere Möglichkeiten" of the transaction panel as a person would; a proposal inside has opened it already. */
async function openMore(target: Page): Promise<void> {
  const more = target.getByTestId('bank-more');
  await expect(more).toBeVisible();
  if ((await more.getAttribute('open')) === null) await more.locator(':scope > summary').click();
}

test('case 1, keyboard only: three invoices in one sum, the amount of one changed; the editor, the draft, "Buchen"', async () => {
  await page.goto('/bank');
  await expect(page.locator('[data-bank-row]').first()).toBeVisible();
  await tabsTo(page, (name) => name === 'Suche');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('filter-button')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('bank-state')).toBeFocused();
  // the three sort buttons stand above the rows
  for (let step = 0; step < 4; step += 1) await page.keyboard.press('Tab');
  await expect(page.locator('[data-bank-row]:focus')).toHaveCount(1);
  for (let step = 0; step < 6; step += 1) {
    if ((await page.locator('[data-bank-row]:focus').textContent())?.includes('Sammelzahler') === true) break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(page.locator('[data-bank-row]:focus')).toContainText('Sammelzahler');
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('tx-panel');
  await expect(panel).toBeFocused();

  // the rare ways are folded away: open them, with the keyboard too
  await expect(panel.getByTestId('bank-more')).not.toHaveAttribute('open', '');
  await tabsTo(page, (name) => name === 'Weitere Möglichkeiten');
  await page.keyboard.press('Enter');
  await tabsTo(page, (name) => name === 'Teile festlegen');
  await page.keyboard.press('Enter');
  await expect(editor()).toBeVisible();
  // the keyboard is on the heading of the editor
  await expect(editor().getByRole('heading', { name: 'Mit mehreren Teilen erklären' })).toBeFocused();
  await expect(editor().getByTestId('settle-status')).toHaveText('Fügen Sie mindestens zwei Teile hinzu.');

  await tabsTo(page, (name) => name === 'Suchen');
  await page.keyboard.type('Sammelkunde');
  await expect(editor().getByTestId('settle-hit')).toHaveCount(3);
  await tabsTo(page, (name) => /^Alle 3 angezeigten Treffer/u.test(name));
  await page.keyboard.press('Space');
  await tabsTo(page, (name) => name === 'Ausgewählte hinzufügen (3)');
  await page.keyboard.press('Enter');
  await expect(editor().getByTestId('settle-part')).toHaveCount(3);
  // after adding, the keyboard is on the amount of the first new part
  await expect(editor().getByRole('textbox', { name: new RegExp(`^Betrag für ${numbers['sum0']}`, 'u') })).toBeFocused();
  // 120 + 240 + 60 is 420: 20 more than the transaction holds
  await expect(editor().getByTestId('settle-status')).toHaveText('Die Teile erklären mehr, als offen ist.');
  await expect(editor().getByTestId('settle-book')).toBeDisabled();

  await tabsTo(page, (name) => name.startsWith('Betrag für') && name.includes(numbers['sum1'] as string));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('220');
  await expect(editor().getByTestId('settle-status')).toHaveText('Bereit: Die Teile erklären die Bankbewegung vollständig.');
  await expect(editor().getByTestId('settle-explained')).toContainText('400,00');
  await captureScreen(page, '130-settle-sum-editor', { fullPage: false });

  await tabsTo(page, (name) => name === 'Als Entwurf buchen');
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('post-entry')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detail()).toHaveAttribute('data-state', 'matched');

  const stored = await owner.command<{ document: { status: string; openAmount: number } }>('invoice.get', { id: state.sum[1] as string });
  expect(stored.document).toMatchObject({ status: 'partly_paid', openAmount: 2_000 });
  for (const id of [state.sum[0], state.sum[2]]) expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: id as string })).document.status).toBe('paid');

  // the transaction lists every document, each with a link to its page
  const documents = detail().getByTestId('tx-link-documents');
  await expect(documents).toContainText('Verrechnung.');
  await expect(documents.getByTestId('tx-link-document')).toHaveCount(3);
  for (const key of ['sum0', 'sum1', 'sum2']) await expect(documents.getByRole('link', { name: `Rechnung ${numbers[key]}` })).toBeVisible();
  await captureScreen(page, '131-settle-sum-documents', { fullPage: false });
});

test('case 1, the entry page, the invoice page and the reversal dialog name all parts', async () => {
  await detail().getByRole('link', { name: 'Buchung öffnen' }).click();
  const block = page.getByTestId('settlement-block');
  await expect(block).toBeVisible();
  await expect(block.getByTestId('settle-doc-invoice')).toHaveCount(3);
  await expect(page.getByTestId('payment-movement')).toContainText('400,00');
  await expect(block.getByTestId('settle-doc-invoice').nth(1)).toContainText('Zahlung 220,00');
  await captureScreen(page, '132-settle-sum-entry', { fullPage: false });

  await page.getByRole('button', { name: 'Stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buchung stornieren?' });
  const note = dialog.getByTestId('reverse-settlement');
  await expect(note).toContainText('nur ganz storniert werden, alle Teile gemeinsam');
  for (const key of ['sum0', 'sum1', 'sum2']) await expect(note).toContainText(`Rechnung ${numbers[key]}`);
  await expect(note).toContainText('Die Bankbewegung wird danach wieder offen.');
  await captureScreen(page, '133-settle-sum-reverse', { fullPage: false });
  await dialog.getByTestId('close-reverse').click();

  await page.goto(`/invoices/${state.sum[1]}`);
  const invoiceNote = page.getByTestId('settlement-note');
  await expect(invoiceNote).toContainText('Diese Zahlung gehört zu einer Verrechnung');
  await expect(invoiceNote.getByRole('link', { name: `Rechnung ${numbers['sum0']}` })).toBeVisible();
  await expect(invoiceNote.getByRole('link', { name: `Rechnung ${numbers['sum2']}` })).toBeVisible();
  await expect(invoiceNote.getByRole('link', { name: `Rechnung ${numbers['sum1']}` })).toHaveCount(0);
});

test('case 2, on a phone: an invoice in full and an expense receipt, the transaction is the difference', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/bank');
  await row('Abzug Kunde').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bankbewegung' })).toBeVisible();
  await openMore(page);
  await page.getByTestId('settle-open-editor').click();
  await expect(editor()).toBeVisible();
  await noSideways(page);
  await editor().getByRole('searchbox', { name: 'Suchen' }).fill('Abzug');
  await expect(editor().getByTestId('settle-hit')).toHaveCount(2);
  await editor().getByTestId('settle-select-all').check();
  await editor().getByTestId('settle-add').click();
  await expect(editor().getByTestId('settle-part')).toHaveCount(2);
  const receiptPart = editor().getByTestId('settle-part').filter({ hasText: 'ER-ABZ-1' });
  await expect(receiptPart).toContainText('Wird ganz gebucht: 12,00');
  await expect(receiptPart.getByTestId('settle-effect')).toContainText('Abgang vom Bankkonto: 12,00');
  await expect(editor().getByTestId('settle-part').filter({ hasText: numbers['diff'] as string }).getByTestId('settle-effect')).toContainText('Zugang auf dem Bankkonto: 300,00');
  await expect(editor().getByTestId('settle-status')).toHaveText('Bereit: Die Teile erklären die Bankbewegung vollständig.');
  await noSideways(page);
  await editor().getByTestId('settle-book').scrollIntoViewIfNeeded();
  await captureScreen(page, 'phone-134-settle-difference', {
    settle: async () => {
      await editor().getByRole('heading', { name: /^Zusammenfassung$|^Summary$/u }).scrollIntoViewIfNeeded();
    },
  });
  await editor().getByTestId('settle-book').click();
  await detail().getByTestId('post-entry').click();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  await expect(detail().getByTestId('tx-link-document')).toHaveCount(2);
  await noSideways(page);
  expect((await owner.command<{ status: string }>('receipt.get', { id: state.difference.receipt })).status).toBe('booked');
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: state.difference.invoice })).document.status).toBe('paid');
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('case 3: an invoice and a bank fee without a document; booked, posted, then reversed whole', async () => {
  const code = { key: 'AT:vat.standard' };
  const accounts = await owner.command<{ accounts: { id: string; kind: string; name: string }[] }>('account.list', { activeOnly: true });
  const category = accounts.accounts.find((account) => account.kind === 'expense' && /bank|spesen|gebühr|geb[uü]hr/iu.test(account.name)) ?? (accounts.accounts.find((account) => account.kind === 'expense') as { id: string; name: string });

  await page.goto('/bank');
  await row('Gebühr Kunde').click();
  const panel = page.getByTestId('tx-panel');
  await openMore(page);
  await panel.getByTestId('settle-open-editor').click();
  await editor().getByRole('searchbox', { name: 'Suchen' }).fill('Gebühr Kunde');
  await expect(editor().getByTestId('settle-hit')).toHaveCount(1);
  await editor().getByRole('checkbox', { name: new RegExp(`Rechnung ${numbers['fee']}`, 'u') }).check();
  await editor().getByTestId('settle-add').click();
  await editor().getByTestId('settle-add-movement').click();
  const fee = editor().getByTestId('settle-part').filter({ has: page.locator('[data-kind="movement"]') }).or(editor().locator('[data-testid="settle-part"][data-kind="movement"]')).first();
  await expect(fee).toBeVisible();
  await expect(fee.getByLabel('Kategorie')).toBeFocused();
  await expect(fee.getByTestId('settle-part-problem')).toContainText('Wählen Sie eine Kategorie.');
  await fee.getByLabel('Kategorie').selectOption({ label: category.name });
  await fee.getByLabel('Steuercode').selectOption(code.key);
  await fee.getByRole('textbox', { name: /^Betrag für Gebühr ohne Beleg 1/u }).fill('6,00');
  await expect(fee.getByTestId('settle-effect')).toContainText('Abgang vom Bankkonto: 6,00');
  await expect(editor().getByTestId('settle-status')).toHaveText('Bereit: Die Teile erklären die Bankbewegung vollständig.');
  await expect(editor().getByTestId('settle-explained')).toContainText('114,00');
  await captureScreen(page, '135-settle-fee-editor', { fullPage: false });
  await editor().getByTestId('settle-book').click();
  await panel.getByTestId('post-entry').click();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  // one document and a fee: still a settlement
  await expect(detail().getByTestId('tx-link-settlement')).toContainText('Verrechnung.');

  await detail().getByRole('link', { name: 'Buchung öffnen' }).click();
  const block = page.getByTestId('settlement-block');
  await expect(block.getByTestId('settle-doc-invoice')).toHaveCount(1);
  await expect(block.getByTestId('settle-doc-movement').first()).toContainText('Soll 5,00');

  // reversed whole: the transaction and the invoice are open again
  await page.getByRole('button', { name: 'Stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buchung stornieren?' });
  await expect(dialog.getByTestId('reverse-settlement')).toContainText(`Rechnung ${numbers['fee']}`);
  await dialog.getByTestId('confirm-reverse').click();
  await expect(dialog.getByTestId('reverse-result')).toContainText('Die Buchung ist storniert.');
  await dialog.getByTestId('close-reverse').click();
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: state.fee.invoice })).document.status).toBe('issued');
});

test('case 4: a pay-out with 20 invoices less a fee receipt: one search, select all shown, one entry', async () => {
  await page.goto('/bank');
  await row('Auszahlung Plattform').click();
  const panel = page.getByTestId('tx-panel');
  await openMore(page);
  await panel.getByTestId('settle-open-editor').click();
  const before = requests.length;
  await editor().getByRole('searchbox', { name: 'Suchen' }).fill('Auszahlung');
  await expect(editor().getByTestId('settle-hit')).toHaveCount(21);
  await editor().getByTestId('settle-select-all').check();
  await expect(editor().getByTestId('settle-add')).toHaveText('Ausgewählte hinzufügen (21)');
  await editor().getByTestId('settle-add').click();
  await expect(editor().getByTestId('settle-part')).toHaveCount(21);
  await expect(editor().getByTestId('settle-status')).toHaveText('Bereit: Die Teile erklären die Bankbewegung vollständig.');
  await expect(editor().getByTestId('settle-explained')).toContainText('1.188,00');
  // no request per row: neither an invoice nor a receipt is read one by one
  const rowRequests = requests.slice(before).filter((url) => /\/api\/commands\/(invoice\.get|receipt\.get|bank_transaction\.suggest)$/u.test(url));
  expect(rowRequests).toEqual([]);
  await editor().getByTestId('settle-book').scrollIntoViewIfNeeded();
  await captureScreen(page, '136-settle-payout-editor', {
    fullPage: false,
    settle: async () => {
      await editor().getByTestId('settle-book').scrollIntoViewIfNeeded();
    },
  });
  await editor().getByTestId('settle-book').click();
  await panel.getByTestId('post-entry').click();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  await expect(detail().getByTestId('tx-link-document')).toHaveCount(21);

  await detail().getByRole('link', { name: 'Buchung öffnen' }).click();
  const block = page.getByTestId('settlement-block');
  await expect(block.getByTestId('settle-doc-invoice')).toHaveCount(20);
  await expect(block.getByTestId('settle-doc-receipt')).toHaveCount(1);
  for (const id of state.payout.invoices.slice(0, 3)) expect((await owner.command<{ document: { status: string } }>('invoice.get', { id })).document.status).toBe('paid');
});

test('case 5: the remittance names two invoices and 2,00 is missing: the proposal, "Vorschlag übernehmen", a fee, booked and posted', async () => {
  const kunde = await customer('Vorschlag Kunde GmbH');
  const first = await issueInvoice(kunde, 'Beratung A', 10_000, '2026-03-14');
  const second = await issueInvoice(kunde, 'Beratung B', 10_000, '2026-03-14');
  const accounts = await owner.command<{ accounts: { id: string; kind: string; name: string }[] }>('account.list', { activeOnly: true });
  const category = accounts.accounts.find((account) => account.kind === 'expense' && /bank|spesen|gebühr|geb[uü]hr/iu.test(account.name)) ?? (accounts.accounts.find((account) => account.kind === 'expense') as { id: string; name: string });

  // a further statement, as the first test does it: one credit of 238,00 for two invoices of 120,00
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({
    name: 'Auszug-2.xml',
    mimeType: 'application/xml',
    buffer: camt([{ amount: '238.00', date: '2026-03-20', name: 'Vorschlag Zahler AG', text: `Rechnungen ${first.number} und ${second.number}`, reference: 'S5' }]),
  });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();

  await row('Vorschlag Zahler').click();
  const panel = page.getByTestId('tx-panel');
  const proposal = panel.getByTestId('settle-proposal');
  await expect(proposal).toHaveCount(1);
  await expect(proposal).toContainText('Der Verwendungszweck nennt diese Dokumente.');
  await expect(proposal).toContainText(first.number);
  await expect(proposal).toContainText(second.number);
  await expect(proposal.getByTestId('settle-proposal-sum')).toContainText('240,00');
  await expect(proposal.getByTestId('settle-proposal-difference')).toContainText('2,00');
  await expect(proposal.getByTestId('settle-proposal-difference')).toContainText('weniger eingegangen');
  await captureScreen(page, '137-settle-proposal', { fullPage: false });

  // nothing is booked by taking the proposal over
  await proposal.getByRole('button', { name: /^Vorschlag übernehmen/u }).click();
  await expect(editor()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mit mehreren Teilen erklären' })).toBeFocused();
  await expect(editor().locator('[data-testid="settle-part"][data-kind="invoice"]')).toHaveCount(2);
  await expect(editor().getByTestId('settle-rest')).toContainText('2,00');

  await editor().getByTestId('settle-add-movement').click();
  const fee = editor().locator('[data-testid="settle-part"][data-kind="movement"]').first();
  await expect(fee.getByLabel('Kategorie')).toBeFocused();
  await fee.getByLabel('Kategorie').selectOption({ label: category.name });
  await fee.getByLabel('Steuercode').selectOption('AT:vat.standard');
  await fee.getByRole('textbox', { name: /^Betrag für Gebühr ohne Beleg 1/u }).fill('2,00');
  await expect(editor().getByTestId('settle-status')).toHaveText('Bereit: Die Teile erklären die Bankbewegung vollständig.');
  await expect(editor().getByTestId('settle-explained')).toContainText('238,00');
  await captureScreen(page, '138-settle-proposal-editor', { fullPage: false });
  await editor().getByTestId('settle-book').click();
  await panel.getByTestId('post-entry').click();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  await expect(detail().getByTestId('tx-link-document')).toHaveCount(2);
  for (const id of [first.id, second.id]) expect((await owner.command<{ document: { status: string } }>('invoice.get', { id })).document.status).toBe('paid');
});

test('case 6: a debit whose remittance names two ready receipts: the card of a collective payment, "Alle zuordnen", "Buchen"', async () => {
  const first = await readyExpenseReceipt('Papier Sammel AG', 'ER-SAM-1', 10_000, 2_000);
  const second = await readyExpenseReceipt('Papier Sammel AG', 'ER-SAM-2', 20_000, 4_000);
  // a single receipt of the same supplier that happens to equal the amount: not the answer, because the numbers name the two others
  const decoy = await readyExpenseReceipt('Papier Sammel AG', 'ER-SAM-9', 30_000, 6_000);

  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({
    name: 'Auszug-3.xml',
    mimeType: 'application/xml',
    buffer: camt([{ amount: '360.00', date: '2026-03-25', name: 'Papier Sammel AG', text: 'Zahlung ER-SAM-1 und ER-SAM-2', reference: 'S6', debit: true }]),
  });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();

  await row('Papier Sammel').click();
  const panel = page.getByTestId('tx-panel');
  const card = panel.getByTestId('strong-settlement');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Sammelzahlung: passt sehr wahrscheinlich' })).toBeVisible();
  await expect(card.getByTestId('strong-settlement-sum')).toContainText('360,00');
  await expect(card).toContainText('2 Dokumente');
  await expect(card.getByTestId('strong-settlement-document')).toHaveCount(2);
  await expect(card.getByRole('link', { name: 'ER-SAM-1' })).toHaveAttribute('href', `/receipts/${first}`);
  await expect(card.getByRole('link', { name: 'ER-SAM-2' })).toHaveAttribute('href', `/receipts/${second}`);
  await expect(card).toContainText('Alle Nummern stehen im Verwendungszweck, und die Summe stimmt genau.');
  // no card of a single match beside it; the receipt that equals the amount is a suggestion in the list, the two of the group are not
  await expect(panel.getByTestId('strong-match')).toHaveCount(0);
  const list = panel.getByTestId('suggestions');
  await expect(list).toBeVisible();
  await expect(list.getByTestId('suggestion')).toHaveCount(1);
  await expect(list).toContainText('ER-SAM-9');
  await captureScreen(page, '139-settle-strong-card', { fullPage: false });

  await card.getByRole('button', { name: 'Alle zuordnen: ER-SAM-1, ER-SAM-2' }).click();
  await expect(panel.getByTestId('post-entry')).toBeFocused();
  await expect(panel.getByTestId('tx-link-document')).toHaveCount(2);
  await panel.getByTestId('post-entry').click();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  for (const id of [first, second]) expect((await owner.command<{ status: string }>('receipt.get', { id })).status).toBe('booked');
  expect((await owner.command<{ status: string }>('receipt.get', { id: decoy })).status).toBe('ready');
});

test('case 7: "Beleg buchen" finds the bank movement of the receipt, preselects it and books on it; posted, the movement is matched', async () => {
  const receiptId = await readyExpenseReceipt('Papier Dialog GmbH', 'ER-DLG-1', 7_500, 1_500);
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({
    name: 'Auszug-4.xml',
    mimeType: 'application/xml',
    buffer: camt([{ amount: '90.00', date: '2026-03-27', name: 'Papier Dialog GmbH', text: 'Rechnung ER-DLG-1', reference: 'S7', debit: true }]),
  });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await expect(row('Papier Dialog')).toBeVisible();

  await page.goto(`/receipts/${receiptId}`);
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // The movement is clear, so the draft is made by itself and the dialog opens at the preview; "Zahlung ändern" goes back to the form.
  await expect(dialog.getByTestId('payment-movement')).toContainText('27.03.2026');
  await expect(dialog.getByTestId('payment-movement')).toContainText('90,00');
  await dialog.getByTestId('change-payment').click();
  const movements = dialog.getByRole('group', { name: 'Passende Kontobewegungen' });
  const movement = movements.getByRole('radio', { name: /Passt sehr wahrscheinlich/u });
  await expect(movement).toBeChecked();
  await expect(movements).toContainText('Papier Dialog GmbH');
  await expect(movements).toContainText('90,00');
  await expect(movements).toContainText('Girokonto');
  // the real bank account is listed by its name, the date is the movement's
  await expect(dialog.getByRole('group', { name: 'Ohne Kontobewegung' }).getByRole('radio', { name: /Girokonto/u })).toBeVisible();
  await expect(dialog.getByTestId('book-movement-date')).toContainText('27.03.2026');
  await captureScreen(page, '140-book-movement', { fullPage: false });
  // A phone, with the search open: nothing scrolls sideways.
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog.getByRole('radio', { name: /Andere Kontobewegung suchen/u }).check();
  await expect(dialog.getByTestId('book-search-results').getByRole('radio').first()).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await captureScreen(page, 'phone-141-book-search', { fullPage: false });
  await page.setViewportSize(size);
  await movement.check();

  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  await expect(dialog.getByTestId('payment-movement')).toContainText('27.03.2026');
  await expect(dialog.getByTestId('payment-movement')).toContainText('90,00');
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  expect((await owner.command<{ status: string }>('receipt.get', { id: receiptId })).status).toBe('booked');
  const transactions = await owner.command<{ transactions: { state: string; counterpartyName: string }[] }>('bank_transaction.list', { text: 'Papier Dialog', limit: 10 });
  expect(transactions.transactions.map((transaction) => transaction.state)).toEqual(['matched']);
});

test('case 8: a receipt booked on the bank account before its statement came: the card "Schon gebucht" links the movement, no second entry', async () => {
  const receiptId = await readyExpenseReceipt('Papier Früh GmbH', 'ER-FRUEH-1', 5_000, 1_000);

  // booked through the dialog on the real bank account: no movement is imported for the day yet
  await page.goto(`/receipts/${receiptId}`);
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: /Girokonto/u }).check();
  await dialog.getByLabel('Bezahlt am').fill('29.03.2026');
  await expect(dialog.getByTestId('book-account-hint')).toContainText('verknüpfen Sie nach dem Import auf der Bankseite');
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByRole('heading', { name: 'Vorschau der Buchung' })).toBeVisible();
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  const booked = await owner.command<{ status: string; journalEntryId: string }>('receipt.get', { id: receiptId });
  expect(booked.status).toBe('booked');
  const entriesBefore = (await owner.command<{ entries: { description: string }[] }>('journal.list', { limit: 200 })).entries.filter((entry) => entry.description.includes('Früh')).length;
  expect(entriesBefore).toBe(1);

  // the statement arrives: the movement is open, and the booking is offered
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({
    name: 'Auszug-5.xml',
    mimeType: 'application/xml',
    buffer: camt([{ amount: '60.00', date: '2026-03-29', name: 'Papier Früh GmbH', text: 'Rechnung ER-FRUEH-1', reference: 'S8', debit: true }]),
  });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await row('Papier Früh').click();
  const panel = page.getByTestId('tx-panel');
  const card = panel.getByTestId('strong-entry');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Schon gebucht: passt sehr wahrscheinlich' })).toBeVisible();
  await expect(card).toContainText('60,00');
  await expect(card.getByRole('link', { name: /Beleg ER-FRUEH-1/u })).toHaveAttribute('href', `/receipts/${receiptId}`);
  await expect(card).toContainText('Die Nummer ER-FRUEH-1 steht im Verwendungszweck.');
  await expect(card).toContainText('Es wird keine neue Buchung gemacht');
  await expect(panel.getByTestId('strong-match')).toHaveCount(0);
  await captureScreen(page, '142-link-entry-card', { fullPage: false });
  // A phone: the card and its button fit, nothing scrolls sideways.
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(card.getByTestId('strong-entry-link')).toBeVisible();
  await noSideways(page);
  // From the top: a quick button half under the sticky header counts as too small a target.
  await captureScreen(page, 'phone-143-link-entry-card', {
    fullPage: false,
    settle: async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  });
  await page.setViewportSize(size);

  await card.getByTestId('strong-entry-link').click();
  await expect(panel.getByTestId('linked-message')).toContainText('verknüpft. Es wurde nichts neu gebucht.');
  await expect(panel.getByText('Entwurf angelegt')).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Verknüpfte Buchungen' })).toBeFocused();
  await expect(detail()).toHaveAttribute('data-state', 'matched');
  await expect(panel.getByTestId('strong-entry')).toHaveCount(0);

  // the movement is linked to the entry of the receipt, and no second entry was made
  const transactions = await owner.command<{ transactions: { state: string; links: { entryId: string; entryStatus: string }[] }[] }>('bank_transaction.list', { text: 'Papier Früh', limit: 10 });
  expect(transactions.transactions.map((transaction) => [transaction.state, transaction.links.map((link) => [link.entryId, link.entryStatus])])).toEqual([['matched', [[booked.journalEntryId, 'posted']]]]);
  const entriesAfter = (await owner.command<{ entries: { description: string }[] }>('journal.list', { limit: 200 })).entries.filter((entry) => entry.description.includes('Früh')).length;
  expect(entriesAfter).toBe(1);
});

test('case 9: a payment abroad is debited with the bank\'s charges: "Beleg buchen" books both, and the entry names account and text', async () => {
  const receiptId = await readyExpenseReceipt('Example Voice', 'ER-EXV-1', 11_500, 2_300);
  const text = 'E-COMM 138,00 US K2 20.03. 12:00 EXAMPLE VOICE SPRINGFIELD 00000 840 SPESEN: 2,30';
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug-9.xml', mimeType: 'application/xml', buffer: camt([{ amount: '140.30', date: '2026-03-20', name: 'Example Voice', text, reference: 'S9', debit: true }]) });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await expect(row('EXAMPLE VOICE SPRINGFIELD')).toBeVisible();

  await page.goto(`/receipts/${receiptId}`);
  await expect(page.getByTestId('payment-card')).toContainText('davon 2,30');
  await page.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  const payment = dialog.getByTestId('entry-payment');
  await expect(payment.getByTestId('payment-document')).toContainText('138,00');
  await expect(payment.getByTestId('payment-part')).toContainText('2,30');
  await expect(payment.getByTestId('payment-text')).toContainText('SPESEN: 2,30');
  await expect(payment.getByRole('link', { name: 'Girokonto' })).toBeVisible();
  await expect(dialog.getByRole('alert').filter({ hasText: 'Kontobewegung' })).toHaveCount(0);
  await captureScreen(page, '144-book-charges', { fullPage: false });
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: 360, height: 780 });
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await captureScreen(page, 'phone-145-book-charges', { fullPage: false });

  // The form: the checkbox, and without it the rest that stays open.
  await dialog.getByTestId('change-payment').click();
  const box = dialog.getByRole('checkbox', { name: /Spesen der Bank mitbuchen/u });
  await expect(box).toBeChecked();
  await box.scrollIntoViewIfNeeded();
  await captureScreen(page, 'phone-146-book-charges-form', { fullPage: false });
  await box.uncheck();
  await expect(dialog.getByTestId('book-rest')).toContainText('2,30');
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(payment.getByTestId('payment-rest')).toBeVisible();
  await captureScreen(page, 'phone-147-book-charges-rest', { fullPage: false });
  await page.setViewportSize(size);
  await dialog.getByRole('button', { name: 'Entwurf verwerfen' }).click();

  // Without a movement: the warning, and the way back to the search.
  // The movement is on offer again and chosen beforehand (its option names the account too): the account itself is chosen by its own option.
  await expect(dialog.locator('input[type="radio"][value^="mov:"]')).toBeChecked();
  await dialog.locator('input[type="radio"][value^="acct:"]').check();
  await dialog.getByLabel('Bezahlt am').fill('10.03.2026');
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Ohne Kontobewegung');
  await captureScreen(page, '148-book-no-movement', { fullPage: false });
  await dialog.getByTestId('payment-search').click();
  await expect(dialog.getByLabel('Suche nach Name, Verwendungszweck, IBAN oder Betrag')).toBeFocused();
  await dialog.getByTestId('book-search-results').getByRole('radio', { name: /Example Voice/u }).check();
  await dialog.getByRole('button', { name: 'Entwurf erstellen und ansehen' }).click();
  await expect(payment.getByTestId('payment-part')).toContainText('2,30');
  await dialog.getByTestId('post-only').or(dialog.getByTestId('post-entry')).last().click();
  await expect(dialog.getByText(/Gebucht als Buchung \d+/u)).toBeVisible();
  await expect(payment.getByTestId('payment-movement')).toContainText('140,30');

  await dialog.getByRole('link', { name: 'Buchung im Journal ansehen' }).click();
  await expect(page.getByTestId('payment-text')).toContainText(text);
  await expect(page.getByTestId('payment-movement')).toContainText('140,30');
  await expect(page.getByRole('link', { name: 'Girokonto' })).toBeVisible();
  await captureScreen(page, '149-charges-entry');
  await page.setViewportSize({ width: 360, height: 780 });
  await noSideways(page);
  await captureScreen(page, 'phone-150-charges-entry');
  await page.setViewportSize(size);
});
