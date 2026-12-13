/**
 * The filters of ADR-0053 on the bank list and the journal in a real browser: the bank list narrowed by direction and an
 * amount span (address, chips, the way out of an empty result), the journal by "Dieses Jahr", both with the accessibility check.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const OWN_IBAN = 'AT611904300234573201';
const THIS_YEAR = new Date().getFullYear();

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let expenseId = '';
let counter = 0;

const entry = (reference: string, amount: string, credit: boolean, date: string, name: string): string =>
  `<Ntry><AcctSvcrRef>${reference}</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-${reference}</EndToEndId></Refs><RltdPties><${credit ? 'Dbtr' : 'Cdtr'}><Nm>${name}</Nm></${credit ? 'Dbtr' : 'Cdtr'}><${credit ? 'Dbtr' : 'Cdtr'}Acct><Id><IBAN>XX00FAKE0000000000${reference.length}</IBAN></Id></${credit ? 'Dbtr' : 'Cdtr'}Acct></RltdPties><RmtInf><Ustrd>Text ${reference}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;

function camt(): Buffer {
  const balance = (code: string, amount: string, date: string): string => `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  // 1000,00 in, 49,90 out, 450,00 out, 12,00 out: the closing balance is 488,10.
  const entries = [entry('B1', '1000.00', true, '2026-03-05', 'Kunde Eins'), entry('B22', '49.90', false, '2026-03-06', 'Papier Hofer'), entry('B333', '450.00', false, '2026-03-07', 'Miete Lager'), entry('B4444', '12.00', false, '2026-03-08', 'Porto Post')].join('');
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>2026-03-31T00:00:00</CreDtTm></GrpHdr>` +
      `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
      `${balance('OPBD', '0.00', '2026-03-01')}${balance('CLBD', '488.10', '2026-03-31')}${entries}</Stmt></BkToCstmrStmt></Document>`,
  );
}

async function bookReceipt(name: string, paymentDate: string): Promise<void> {
  counter += 1;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${name}.pdf`, contentBase64: makePdf([name, `Rechnung ${counter}`]).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: name, documentNumber: String(counter), issueDate: paymentDate, currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000,
    lines: [{ description: name, accountId: expenseId, taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2000 }],
  });
  await owner.command('receipt.mark_ready', { id });
  const booked = await owner.command<{ entry: { id: string } }>('receipt.book', { id, paymentDate, paymentAccount: 'bank' });
  await owner.command('journal.post', { id: booked.entry.id });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const created = await owner.command<{ bankAccount: { id: string } }>('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const uploaded = await owner.command<{ statement: { id: string } }>('bank_statement.upload', { fileName: 'auszug.xml', contentBase64: camt().toString('base64'), bankAccountId: created.bankAccount.id });
  await owner.command('bank_statement.import', { id: uploaded.statement.id });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the bank list narrows by direction and an amount span, shows chips, and the filtered empty state leads out', async () => {
  await page.goto('/bank?state=all');
  const rows = page.locator('[data-bank-row]');
  await expect(rows).toHaveCount(4);

  await page.getByLabel('Richtung').selectOption('out');
  await expect(page).toHaveURL(/dir=out/u);
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Kunde Eins' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Weitere Filter' }).click();
  await page.getByLabel('Betrag von').fill('40');
  await page.getByLabel('Betrag bis').fill('500');
  await page.getByLabel('Betrag bis').press('Enter');
  await expect(page).toHaveURL(/min=4000/u);
  await expect(page).toHaveURL(/max=50000/u);
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Papier Hofer' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Miete Lager' })).toHaveCount(1);
  const chips = page.getByTestId('list-filter-chips');
  await expect(chips).toContainText('Ausgang');
  await expect(chips).toContainText('40,00');
  await expectAccessible(page, 'bank list with filters');

  // An exact amount that nothing has: the list says it is the filters, and one button takes them all away.
  await page.getByLabel('Betrag von').fill('7');
  await page.getByLabel('Betrag bis').fill('7');
  await page.getByLabel('Betrag bis').press('Enter');
  await expect(page.getByTestId('filtered-empty')).toBeVisible();
  await expect(page.getByTestId('bank-tx-empty')).toHaveCount(0);
  await expectAccessible(page, 'bank list, filtered empty');
  await page.getByTestId('filtered-empty').getByRole('button', { name: 'Alle Filter entfernen' }).click();
  await expect(rows).toHaveCount(4);
  await expect(page).not.toHaveURL(/dir=|min=|max=/u);
  await expect(page).toHaveURL(/state=all/u);
});

test('the journal: "Dieses Jahr" keeps this year\'s entries; the address holds the period', async () => {
  await bookReceipt('Bürobedarf Hofer', `${THIS_YEAR}-01-15`);
  await bookReceipt('Bürobedarf Alt', `${THIS_YEAR - 1}-06-10`);
  await page.goto('/journal');
  const rows = page.locator('main table tbody tr');
  await expect(rows.filter({ hasText: 'Bürobedarf Hofer' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Bürobedarf Alt' })).toHaveCount(1);

  await page.getByLabel('Zeitraum').selectOption('thisYear');
  await expect(page).toHaveURL(/period=this-year/u);
  await expect(rows.filter({ hasText: 'Bürobedarf Hofer' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Bürobedarf Alt' })).toHaveCount(0);
  await expect(page.getByTestId('list-filter-chips')).toContainText('Dieses Jahr');
  await expectAccessible(page, 'journal with a period');

  await page.getByRole('button', { name: 'Filter entfernen: Dieses Jahr' }).click();
  await expect(rows.filter({ hasText: 'Bürobedarf Alt' })).toHaveCount(1);
  await expect(page).not.toHaveURL(/period=/u);
});
