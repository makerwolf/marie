/**
 * A customer paid more than the invoice (ADR-0047, section 4) in a real browser: an invoice of 120,00, a statement transaction of 170,00 matched
 * to it (rest 50,00 open), "Guthaben des Kunden" makes the draft of an advance invoice over 50,00 for the same customer, it is issued, the rest of
 * the transaction is matched to it, and the advance invoice shows 50,00 left. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

const OWN_IBAN = 'AT611904300234573201';
const FAKE_IBAN_CUSTOMER = 'XX00FAKE00000000001';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};
const numbers: Record<string, string> = {};

function camt(entry: { amount: string; date: string; name: string; text: string; reference: string }): Buffer {
  const balance = (code: string, amount: string, date: string): string => `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  const body =
    `<Ntry><AcctSvcrRef>${entry.reference}</AcctSvcrRef><Amt Ccy="EUR">${entry.amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${entry.date}</Dt></BookgDt><ValDt><Dt>${entry.date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-${entry.reference}</EndToEndId></Refs><RltdPties><Dbtr><Nm>${entry.name}</Nm></Dbtr><DbtrAcct><Id><IBAN>${FAKE_IBAN_CUSTOMER}</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>${entry.text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>${entry.date}T00:00:00</CreDtTm></GrpHdr>` +
      `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
      `${balance('OPBD', '0.00', '2026-03-01')}${balance('CLBD', entry.amount, '2026-03-31')}${body}</Stmt></BkToCstmrStmt></Document>`,
  );
}

async function saved(target: Page): Promise<void> {
  await expect(target.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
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
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Beispiel Kunde GmbH', addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  ids['customer'] = customer.contact.id;
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, issueDate: '2026-03-01', serviceFrom: '2026-03-01', dueDate: '2026-04-30', lines: [{ name: 'Beratung', unitPrice: 10_000 }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  ids['invoice'] = draft.id;
  numbers['invoice'] = (await owner.command<{ document: { number: string } }>('invoice.get', { id: draft.id })).document.number;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

/** Opens "Weitere Möglichkeiten" of the transaction panel as a person would; a proposal inside has opened it already. */
async function openMore(target: Page): Promise<void> {
  const more = target.getByTestId('bank-more');
  await expect(more).toBeVisible();
  if ((await more.getAttribute('open')) === null) await more.locator(':scope > summary').click();
}

test('170,00 arrive for an invoice of 120,00: matched to it, 50,00 stay open', async () => {
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug.xml', mimeType: 'application/xml', buffer: camt({ amount: '170.00', date: '2026-03-05', name: 'Beispiel Kunde GmbH', text: `Rechnung ${numbers['invoice']} Beratung`, reference: 'C1' }) });
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await page.locator('[data-bank-row]').filter({ hasText: 'Beispiel Kunde GmbH' }).click();
  const panel = page.getByTestId('tx-panel');
  await panel.getByTestId('suggestion').first().getByRole('button', { name: /zuordnen/u }).click();
  await panel.getByTestId('post-entry').click();
  const detail = page.getByTestId('transaction-detail');
  await expect(detail.getByTestId('tx-links')).toContainText('Gebucht');
  await expect(detail).toContainText('50,00');
  ids['tx'] = (await page.locator('[data-bank-row]').filter({ hasText: 'Beispiel Kunde GmbH' }).getAttribute('data-tx-id')) as string;
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['invoice'] as string })).document.status).toBe('paid');
});

test('"Guthaben des Kunden": the draft of an advance invoice over 50,00 for the same customer opens in the editor', async () => {
  await openMore(page);
  const section = page.getByTestId('customer-credit');
  await section.scrollIntoViewIfNeeded();
  await captureScreen(page, '127-bank-credit-offer', { fullPage: false, accessibility: false });
  await section.getByTestId('customer-credit-open').click();
  const dialog = page.getByTestId('customer-credit-dialog');
  await expect(dialog).toContainText('Sie stellen eine Anzahlungsrechnung über 50,00');
  await expect(dialog.getByRole('combobox', { name: 'Kunde' })).toHaveValue('Beispiel Kunde GmbH');
  await expect(dialog.getByLabel('Steuercode')).toHaveValue('AT:vat.standard');
  await captureScreen(page, '128-bank-credit-dialog', { fullPage: false, accessibility: false });
  await dialog.getByTestId('customer-credit-confirm').click();

  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['advance'] = new URL(page.url()).pathname.split('/').pop() as string;
  await expect(page.getByTestId('credit-from-bank-note')).toContainText('50,00');
  await expect(page.getByRole('radio', { name: 'Anzahlungsrechnung' })).toBeChecked();
  await expect(page.locator('#line-0-name')).toHaveValue('Guthaben aus Überzahlung');
  await saved(page);
  const stored = await owner.command<{ document: { kind: string; contactId: string; status: string; totals: { gross: number }; expectedSupply: string | null } }>('invoice.get', { id: ids['advance'] as string });
  expect(stored.document).toMatchObject({ kind: 'advance', contactId: ids['customer'], status: 'draft', expectedSupply: 'none_agreed' });
  expect(stored.document.totals.gross).toBe(5000);
});

test('the advance invoice is issued; the rest of the transaction is matched to it; 50,00 are left on it', async () => {
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  numbers['advance'] = (await dialog.getByTestId('issue-number').textContent()) as string;
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: numbers['advance'] })).toBeVisible();
  await expect(page.getByTestId('credit-from-bank-note')).toContainText('Ordnen Sie jetzt den Rest der Banktransaktion');
  await captureScreen(page, '129-bank-credit-issued', { fullPage: false, accessibility: false });

  await page.getByTestId('credit-from-bank-link').click();
  const detail = page.getByTestId('transaction-detail');
  await expect(detail).toBeVisible();
  const find = detail.locator('#bank-find');
  await find.fill(numbers['advance']);
  const hit = detail.getByTestId('find-results').getByRole('listitem').first();
  await expect(hit).toContainText('50,00');
  await hit.getByRole('button', { name: /zuordnen/u }).click();
  await detail.getByTestId('post-entry').click();
  await expect(detail).toHaveAttribute('data-state', 'matched');

  await page.goto(`/invoices/${ids['advance']}`);
  await expect(page.getByTestId('issued-paid')).toContainText(/50,00\s€/u);
  await expect(page.getByTestId('credit-left').or(page.getByTestId('credit-left-only')).first()).toContainText(/50,00\s€/u);
});
