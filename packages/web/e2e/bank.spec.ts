/**
 * Bank in a real browser: a bank account, a camt.053 statement and a CSV one (synthetic, built here: invented names, fake
 * counterparty IBANs), the preview, the import and its result, the open transactions, matching to an issued invoice through
 * a suggestion, posting, the invoice paid, the CSV mapping that is kept for the second file, a fee booked without a
 * document, setting aside and taking back, discarding a statement, the main path with the keyboard only, and a phone.
 * Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const OWN_IBAN = 'AT611904300234573201';
const FAKE_IBAN_CUSTOMER = 'XX00FAKE00000000001';
const FAKE_IBAN_BANK = 'XX00FAKE00000000002';
const FAKE_IBAN_SHOP = 'XX00FAKE00000000003';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const dialogs: string[] = [];
const ids: Record<string, string> = {};
let invoiceNumber = '';
let secondInvoiceNumber = '';

const escapeXml = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

interface CamtEntry {
  readonly amount: string;
  readonly credit: boolean;
  readonly date: string;
  readonly name: string;
  readonly iban: string;
  readonly text: string;
  readonly reference: string;
  readonly pending?: boolean;
}

/** A small camt.053.001.02 for the account: the entries, with opening and closing balance that add up. */
function camt(options: { from: string; to: string; opening: string; closing: string; entries: readonly CamtEntry[] }): Buffer {
  const entries = options.entries
    .map(
      (entry) =>
        `<Ntry><AcctSvcrRef>${entry.reference}</AcctSvcrRef><Amt Ccy="EUR">${entry.amount}</Amt><CdtDbtInd>${entry.credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>${entry.pending === true ? 'PDNG' : 'BOOK'}</Sts><BookgDt><Dt>${entry.date}</Dt></BookgDt><ValDt><Dt>${entry.date}</Dt></ValDt>` +
        `<NtryDtls><TxDtls><Refs><EndToEndId>E2E-${entry.reference}</EndToEndId></Refs><RltdPties><${entry.credit ? 'Dbtr' : 'Cdtr'}><Nm>${escapeXml(entry.name)}</Nm></${entry.credit ? 'Dbtr' : 'Cdtr'}><${entry.credit ? 'Dbtr' : 'Cdtr'}Acct><Id><IBAN>${entry.iban}</IBAN></Id></${entry.credit ? 'Dbtr' : 'Cdtr'}Acct></RltdPties><RmtInf><Ustrd>${escapeXml(entry.text)}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
    )
    .join('');
  const balance = (code: string, amount: string, date: string): string => `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-${options.from}</MsgId><CreDtTm>${options.to}T00:00:00</CreDtTm></GrpHdr>` +
      `<Stmt><Id>S-${options.from}</Id><FrToDt><FrDtTm>${options.from}T00:00:00</FrDtTm><ToDtTm>${options.to}T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
      `${balance('OPBD', options.opening, options.from)}${balance('CLBD', options.closing, options.to)}${entries}</Stmt></BkToCstmrStmt></Document>`,
  );
}

const HOSTILE_NAME = 'Kaffee & Co <b>fett</b>';
const HOSTILE_TEXT = '<img src=x onerror=alert(1)> https://evil.example/zahlen <a href="https://evil.example">hier</a>';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  // Two issued invoices to be paid by the statements.
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: OWN_IBAN, bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Beispiel Kunde GmbH', addressLine1: 'Musterweg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  const issue = async (description: string, unitPrice: number, issueDate: string): Promise<{ id: string; number: string }> => {
    const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, issueDate, serviceFrom: issueDate, dueDate: '2026-04-30', lines: [{ name: description, unitPrice }] });
    const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
    await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
    const stored = await owner.command<{ document: { number: string } }>('invoice.get', { id: draft.id });
    return { id: draft.id, number: stored.document.number };
  };
  const first = await issue('Beratung', 10_000, '2026-03-01');
  const second = await issue('Workshop', 5_000, '2026-03-02');
  ids['invoice'] = first.id;
  ids['invoice2'] = second.id;
  invoiceNumber = first.number;
  secondInvoiceNumber = second.number;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  expect(dialogs, 'a script of a statement ran').toEqual([]);
  await context.close();
  await harness.stop();
});

const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 150): Promise<void> => {
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      const labelled = element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '';
      return labelled.replace(/\s+/gu, ' ').trim();
    });
    if (matches(name)) return;
  }
  throw new Error('The keyboard never reached the element.');
};

const noSideways = async (target: Page): Promise<void> => {
  const overflow = await target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
};

/** Opens "Weitere Möglichkeiten" of the transaction panel as a person would; a proposal inside has opened it already. */
async function openMore(target: Page): Promise<void> {
  const more = target.getByTestId('bank-more');
  await expect(more).toBeVisible();
  if ((await more.getAttribute('open')) === null) await more.locator(':scope > summary').click();
}

test('without a bank account: the Bank screen leads to the settings, where the account is made (name, IBAN, start date)', async () => {
  await page.goto('/bank');
  const empty = page.getByTestId('bank-empty');
  await expect(empty).toContainText('Noch kein Bankkonto');
  await captureScreen(page, '100-bank-empty');
  await empty.getByRole('link', { name: 'Bankkonto anlegen' }).click();
  await expect(page).toHaveURL(/\/settings\/bank-accounts$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Bankkonten' })).toBeVisible();

  await page.getByTestId('new-bank-account').click();
  const form = page.getByTestId('bank-account-form');
  await form.getByLabel('Name').fill('Girokonto');
  await form.getByLabel('IBAN').fill('AT61 1904 3002 3457 3201');
  await form.getByLabel('Startdatum').fill('1.1.2026');
  await captureScreen(page, '101-bank-account-form', { fullPage: false });
  await form.getByRole('button', { name: 'Speichern' }).click();
  const row = page.getByTestId('bank-account-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('AT61 1904 3002 3457 3201');
  await expect(row).toContainText('01.01.2026');
  await expect(row).toContainText('Noch nicht gespeichert');
  await captureScreen(page, '102-bank-accounts');
  const accounts = await owner.command<{ bankAccounts: { id: string }[] }>('bank_account.list', {});
  ids['account'] = (accounts.bankAccounts[0] as { id: string }).id;

  // The settings page points to it.
  await page.goto('/settings');
  await expect(page.getByTestId('bank-accounts-link')).toBeVisible();
});

test('a camt.053 statement: preview, import and its result; the same file again is known; text of the bank stays text', async () => {
  const march = camt({
    from: '2026-03-01',
    to: '2026-03-31',
    opening: '0.00',
    closing: '95.50',
    entries: [
      { amount: '120.00', credit: true, date: '2026-03-05', name: 'Beispiel Kunde GmbH', iban: FAKE_IBAN_CUSTOMER, text: `Rechnung ${invoiceNumber} Beratung`, reference: 'A1' },
      { amount: '4.50', credit: false, date: '2026-03-06', name: 'Muster Bank AG', iban: FAKE_IBAN_BANK, text: 'Kontofuehrung Maerz', reference: 'A2' },
      { amount: '20.00', credit: false, date: '2026-03-07', name: HOSTILE_NAME, iban: FAKE_IBAN_SHOP, text: HOSTILE_TEXT, reference: 'A3' },
      { amount: '9.99', credit: false, date: '2026-03-31', name: 'Noch Nicht Gebucht', iban: FAKE_IBAN_SHOP, text: 'vorgemerkt', reference: 'A4', pending: true },
    ],
  });
  await page.goto('/bank');
  await expect(page.getByTestId('bank-strip')).toContainText('Noch kein Kontoauszug eingelesen');
  await expect(page.getByTestId('bank-tx-empty')).toContainText('Nichts offen');
  await captureScreen(page, '103-bank-no-statement');

  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug 2026-03.xml', mimeType: 'application/xml', buffer: march });
  const preview = page.getByTestId('camt-preview');
  await expect(preview).toContainText(OWN_IBAN);
  await expect(preview).toContainText('Anfangssaldo plus Buchungen ergibt den Schlusssaldo');
  await expect(preview).toContainText('1 Eintrag wird übersprungen');
  await expect(preview).toContainText('95,50');
  await captureScreen(page, '104-bank-camt-preview');

  await page.getByTestId('import-run').click();
  const result = page.getByTestId('import-result');
  await expect(result.getByTestId('count-added')).toHaveText('3');
  await expect(result.getByTestId('count-duplicates')).toHaveText('0');
  await expect(result.getByTestId('count-skipped')).toHaveText('1');
  await captureScreen(page, '105-bank-import-result');
  await result.getByTestId('show-open').click();
  await expect(page.getByTestId('statement-import')).toBeHidden();

  // The list: open ones, credit and debit told apart by arrow, sign and words.
  const rows = page.locator('[data-bank-row]');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Beispiel Kunde GmbH' })).toContainText('Eingang');
  await expect(rows.filter({ hasText: 'Beispiel Kunde GmbH' })).toContainText('+120,00');
  await expect(rows.filter({ hasText: 'Muster Bank AG' })).toContainText('Ausgang');
  await expect(rows.filter({ hasText: 'Muster Bank AG' })).toContainText('-4,50');
  await expect(page.getByTestId('strip-open')).toContainText('1 Bewegung · 120,00');
  await expect(page.getByTestId('strip-open')).toContainText('2 Bewegungen');
  await expect(page.getByTestId('strip-covered')).toContainText('01.03.2026');
  await captureScreen(page, '106-bank-open-list', {
    settle: async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  });

  // Sorted by amount, largest first; back to the default, the newest first.
  const sort = page.getByTestId('bank-sort');
  await sort.getByRole('button', { name: 'Betrag' }).click();
  await expect(rows.first()).toContainText('+120,00');
  await expect(rows.nth(1)).toContainText('-4,50');
  await expect(rows.nth(2)).toContainText('-20,00');
  await expect(page).toHaveURL(/sort=amount/u);
  await expect(sort.getByRole('button', { name: /Betrag\s*: absteigend/u })).toBeFocused();
  await captureScreen(page, '106b-bank-sorted-amount');
  await page.setViewportSize({ width: 360, height: 740 });
  await noSideways(page);
  await captureScreen(page, '106c-bank-sorted-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
  await sort.getByRole('button', { name: 'Datum' }).click();
  await expect(rows.first()).toContainText('-20,00');
  await expect(page).not.toHaveURL(/sort=/u);

  // The same bytes again: known, nothing to do.
  await page.getByTestId('statement-input').setInputFiles({ name: 'nochmal.xml', mimeType: 'application/xml', buffer: march });
  await expect(page.getByTestId('import-known')).toContainText('schon eingelesen');
  await page.getByTestId('import-known').getByRole('button', { name: 'Schließen' }).click();

  // Text from the bank is shown as text: no markup, no link, no script.
  await rows.filter({ hasText: 'Kaffee' }).click();
  const detail = page.getByTestId('transaction-detail');
  await expect(detail.getByTestId('tx-remittance')).toContainText('https://evil.example/zahlen');
  await expect(detail.getByTestId('tx-remittance')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('main img')).toHaveCount(0);
  await expect(page.locator('main a[href*="evil.example"]')).toHaveCount(0);
  await expect(page.locator('main b')).toHaveCount(0);
  await expect(detail).toContainText('Kaffee & Co <b>fett</b>');
  ids['hostile'] = (await rows.filter({ hasText: 'Kaffee' }).getAttribute('data-tx-id')) as string;
});

test('matching: the suggestion names its reasons; "Zuordnen" makes a draft; "Buchen" posts it; the transaction is matched and the invoice paid', async () => {
  await page.goto('/bank');
  await page.locator('[data-bank-row]').filter({ hasText: 'Beispiel Kunde GmbH' }).click();
  const panel = page.getByTestId('tx-panel');
  // The one very likely match stands at the top of the panel and is not repeated in the list below it.
  const strong = panel.getByTestId('strong-match');
  await expect(strong).toContainText('Passt sehr wahrscheinlich');
  await expect(strong).toContainText(invoiceNumber);
  await expect(strong).toContainText(`Die Nummer ${invoiceNumber} steht im Verwendungszweck.`);
  await expect(strong).toContainText('Der Betrag stimmt überein');
  await expect(panel.getByTestId('suggestion')).toHaveCount(0);
  await expect(panel.getByTestId('no-suggestions')).toContainText('Keine weiteren Vorschläge.');
  await expect(panel.getByTestId('bank-part-details')).not.toHaveAttribute('open', '');
  await captureScreen(page, '107-bank-strong-match', { fullPage: false });

  await strong.getByRole('button', { name: /zuordnen/u }).click();
  const draft = panel.getByTestId('draft-entry');
  await expect(draft).toBeVisible();
  await expect(draft).toContainText('Soll');
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'drafted');
  // The list knows it too: no longer open, now prepared.
  await expect(page.getByTestId('strip-drafted')).toContainText('1 Bewegung');
  await captureScreen(page, '108-bank-draft', { fullPage: false });

  // Posting: the invoice is paid only now.
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['invoice'] as string })).document.status).not.toBe('paid');
  await draft.getByTestId('post-entry').click();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
  await expect(page.getByTestId('draft-entry')).toHaveCount(0);
  await expect(page.getByTestId('tx-links')).toContainText('Gebucht');
  await expect(page.getByTestId('tx-links').getByRole('link', { name: `Rechnung ${invoiceNumber}` })).toBeVisible();
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['invoice'] as string })).document.status).toBe('paid');
  await captureScreen(page, '109-bank-matched', { fullPage: false });

  // The invoice list shows it as paid; the matched transaction has left the open list.
  await page.getByTestId('tx-links').getByRole('link', { name: `Rechnung ${invoiceNumber}` }).click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${ids['invoice']}$`, 'u'));
  await page.goto('/bank');
  await expect(page.locator('[data-bank-row]')).toHaveCount(2);
  await page.getByTestId('bank-state').selectOption('matched');
  await expect(page.locator('[data-bank-row]')).toHaveCount(1);
  await expect(page.locator('[data-bank-row]').first()).toContainText('Zugeordnet');
});

test('a CSV statement: the columns are chosen once, the mapping is saved, the next file is prefilled; drag and drop; a gap between camt statements is a warning', async () => {
  const csv = (rows: readonly string[]): Buffer => Buffer.from(['Buchungsdatum;Betrag;Name;Verwendungszweck', ...rows].join('\n') + '\n', 'utf-8');
  const first = csv([`05.05.2026;60,00;Beispiel Kunde GmbH;Rechnung ${secondInvoiceNumber} Workshop`, '06.05.2026;-3,00;Muster Bank AG;Entgelt Kontofuehrung']);
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'umsaetze-mai.csv', mimeType: 'text/csv', buffer: first });
  const table = page.getByTestId('csv-preview');
  await expect(table).toContainText('Beispiel Kunde GmbH');
  // The suggestion reads the header row; the person can change every column.
  await expect(table.getByTestId('csv-role-0')).toHaveValue('bookingDate');
  await expect(table.getByTestId('csv-role-1')).toHaveValue('amount');
  await expect(table.getByTestId('csv-role-2')).toHaveValue('counterpartyName');
  await expect(table.getByTestId('csv-role-3')).toHaveValue('remittance');
  await table.getByTestId('csv-role-1').selectOption('ignore');
  await expect(page.getByTestId('csv-problems')).toContainText('Es fehlt der Betrag');
  await expect(page.getByTestId('import-run')).toBeDisabled();
  await table.getByTestId('csv-role-1').selectOption('amount');
  await expect(page.getByTestId('import-run')).toBeEnabled();
  await captureScreen(page, '110-bank-csv-preview');
  await page.getByTestId('import-run').click();
  const result = page.getByTestId('import-result');
  await expect(result.getByTestId('count-added')).toHaveText('2');
  await expect(result.getByTestId('mapping-saved')).toContainText('Girokonto');
  await result.getByRole('button', { name: 'Schließen' }).click();

  // The mapping is on the bank account now.
  await page.goto('/settings/bank-accounts');
  await expect(page.getByTestId('bank-account-row')).toContainText('Gespeichert');

  // A second file by drag and drop: the preview is already filled in, the same transaction is not made twice.
  const second = csv(['06.05.2026;-3,00;Muster Bank AG;Entgelt Kontofuehrung', '08.05.2026;-12,00;Parkhaus Mitte;Parkgebuehr privat']).toString('base64');
  await page.goto('/bank');
  await expect(page.getByTestId('bank-strip')).toBeVisible();
  const drag = (type: string): Promise<void> =>
    page.evaluate(
      async ([base64, eventType]) => {
        const bytes = Uint8Array.from(atob(base64 as string), (char) => char.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], 'umsaetze-mai-2.csv', { type: 'text/csv' }));
        document.body.dispatchEvent(new DragEvent(eventType as string, { dataTransfer: data, bubbles: true, cancelable: true }));
      },
      [second, type],
    );
  await drag('dragenter');
  await expect(page.getByTestId('drop-overlay')).toBeVisible();
  await captureScreen(page, '111-bank-drop-overlay', { fullPage: false });
  await drag('drop');
  await expect(page.getByTestId('drop-overlay')).toBeHidden();
  const preview = page.getByTestId('csv-preview');
  await expect(preview).toContainText('Vorbelegt mit der Zuordnung');
  await expect(preview.getByTestId('csv-role-1')).toHaveValue('amount');
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-result').getByTestId('count-added')).toHaveText('1');
  await expect(page.getByTestId('import-result').getByTestId('count-duplicates')).toHaveText('1');
  await expect(page.getByTestId('import-result').getByTestId('mapping-saved')).toBeVisible();
  await page.getByTestId('import-result').getByRole('button', { name: 'Schließen' }).click();

  // A camt statement that does not continue the one before: imported, with a warning in words.
  const april = camt({ from: '2026-04-01', to: '2026-04-30', opening: '100.00', closing: '97.00', entries: [{ amount: '3.00', credit: false, date: '2026-04-02', name: 'Muster Bank AG', iban: FAKE_IBAN_BANK, text: 'Entgelt Kontofuehrung April', reference: 'B1' }] });
  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug 2026-04.xml', mimeType: 'application/xml', buffer: april });
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-warnings')).toContainText('fehlt ein Zeitraum');
  await page.getByTestId('show-open').click();
  await expect(page.getByTestId('strip-warnings')).toContainText('fehlt ein Zeitraum');
  await captureScreen(page, '112-bank-gap-warning');
});

test('the main path with the keyboard only: to the transaction, to "Zuordnen", to "Buchen"', async () => {
  await page.goto('/bank');
  await expect(page.locator('[data-bank-row]').first()).toBeVisible();
  // Into the list, down to the credit of the CSV file, open it.
  await tabsTo(page, (name) => name === 'Suche');
  // the period, the button "Filter" and the state choice stand between the search and the list
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('filter-button')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('bank-state')).toBeFocused();
  // the very likely matches of the list have their button for all above the list
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('bank-strong-bulk-open')).toBeFocused();
  // the number of the invoice stands in the text: a clear proposal, so the line below names the setting that would book it by itself;
  // between the two stand the links and buttons of the matches in the block
  const note = page.getByTestId('auto-book-note').getByRole('link');
  for (let step = 0; step < 16; step += 1) {
    await page.keyboard.press('Tab');
    if (await note.evaluate((element) => element === document.activeElement)) break;
  }
  await expect(note).toBeFocused();
  // the sort buttons stand above the rows
  for (const key of ['date', 'name', 'amount']) {
    await page.keyboard.press('Tab');
    await expect(page.locator(`[data-testid="bank-sort"] [data-sort="${key}"]`)).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-bank-row]:focus')).toHaveCount(1);
  for (let step = 0; step < 6; step += 1) {
    if ((await page.locator('[data-bank-row]:focus').textContent())?.includes('Beispiel Kunde GmbH') === true) break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(page.locator('[data-bank-row]:focus')).toContainText('Beispiel Kunde GmbH');
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('tx-panel');
  await expect(panel.getByTestId('strong-match')).toBeVisible();
  await expect(panel).toBeFocused();
  await tabsTo(page, (name) => /^Rechnung .* zuordnen$/u.test(name));
  await page.keyboard.press('Enter');
  // The keyboard lands on "Buchen".
  await expect(panel.getByTestId('post-entry')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['invoice2'] as string })).document.status).toBe('paid');
  // Escape closes the panel and gives the row its focus back.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tx-panel')).toHaveCount(0);
  await expect(page.locator('[data-bank-row]:focus')).toHaveCount(1);
});

test('a fee without a document: category, tax code and the split like a receipt; draft, post', async () => {
  const accountList = await owner.command<{ accounts: { id: string; kind: string; name: string }[] }>('account.list', { activeOnly: true });
  const expense = accountList.accounts.find((account) => account.kind === 'expense' && /bank|spesen|gebühr|geb[uü]hr/iu.test(account.name)) ?? (accountList.accounts.find((account) => account.kind === 'expense') as { name: string });
  const codes = await owner.command<{ codes: { key: string; direction: string; rateBp: number; labels: Record<string, string> }[] }>('tax_code.list', { on: '2026-03-06' });
  const code = codes.codes.find((candidate) => (candidate.direction === 'input' || candidate.direction === 'both') && candidate.rateBp === 0) ?? (codes.codes.find((candidate) => candidate.key === 'AT:vat.standard') as { key: string });

  await page.goto('/bank');
  await page.locator('[data-bank-row]').filter({ hasText: 'Muster Bank AG' }).filter({ hasText: '-4,50' }).click();
  const panel = page.getByTestId('tx-panel');
  await panel.getByTestId('book-without-toggle').click();
  const form = panel.getByTestId('book-without-form');
  await expect(form).toContainText('Ausgabe oder Einnahme in einer Kategorie');
  await form.getByRole('combobox', { name: 'Kategorie' }).fill(expense.name.slice(0, 6));
  await page.getByRole('listbox', { name: 'Kategorie' }).getByRole('option').first().click();
  await form.getByRole('combobox', { name: 'Steuercode' }).selectOption(code.key);
  await expect(form.getByTestId('total-gross')).toContainText('4,50');
  await captureScreen(page, '113-bank-book-without', { fullPage: false });
  await form.getByTestId('book-submit').click();
  const draft = panel.getByTestId('draft-entry');
  await expect(draft).toBeVisible();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'drafted');
  await draft.getByTestId('post-entry').click();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
  await expect(page.getByTestId('tx-links')).toContainText('Ohne Beleg gebucht');
});

test('setting aside needs a reason, can be taken back; removing a link says what it does and does not undo', async () => {
  await page.goto('/bank');
  await page.locator('[data-bank-row]').filter({ hasText: 'Parkhaus Mitte' }).click();
  const panel = page.getByTestId('tx-panel');
  await openMore(page);
  await panel.getByTestId('ignore').click();
  const dialog = page.getByTestId('ignore-dialog');
  await dialog.getByTestId('ignore-confirm').click();
  await expect(dialog).toContainText('Bitte füllen Sie dieses Feld aus.');
  await dialog.getByLabel('Begründung').fill('Privat, schon erledigt');
  await dialog.getByTestId('ignore-confirm').click();
  await expect(page.getByTestId('ignored-reason')).toHaveText('Privat, schon erledigt');
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'ignored');
  await captureScreen(page, '114-bank-ignored', { fullPage: false });
  await page.getByTestId('unignore').click();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'open');

  // A link of a posted booking: the explanation first, nothing is changed by looking at it.
  await page.getByRole('button', { name: 'Schließen' }).first().click();
  await page.getByTestId('bank-state').selectOption('matched');
  await page.locator('[data-bank-row]').filter({ hasText: 'Muster Bank AG' }).first().click();
  await page.getByTestId('unmatch').click();
  const unmatch = page.getByTestId('unmatch-dialog');
  await expect(unmatch).toContainText('löst nur die Verbindung');
  await expect(unmatch).toContainText('Die Buchung selbst bleibt');
  await captureScreen(page, '115-bank-unmatch', { fullPage: false, accessibility: false });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('unmatch-dialog')).toBeHidden();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
});

test('discarding a statement: refused while a transaction is linked, done after a confirmation when none is', async () => {
  await page.goto('/bank?view=statements');
  const rows = page.getByTestId('statement-row');
  await expect(rows).toHaveCount(4);
  await captureScreen(page, '116-bank-statements');

  // The March statement has a posted match: the server refuses and the screen says so.
  await page.getByRole('button', { name: 'Auszug 2026-03.xml verwerfen' }).click();
  const dialog = page.getByTestId('discard-dialog');
  await dialog.getByTestId('discard-confirm').click();
  await expect(dialog.getByRole('alert')).toContainText(/verknüpft|beiseitegelegt/u);
  await page.keyboard.press('Escape');

  // The second CSV statement: its transaction is open again after taking it back, so it can go.
  await page.getByRole('button', { name: 'umsaetze-mai-2.csv verwerfen' }).click();
  await page.getByTestId('discard-dialog').getByTestId('discard-confirm').click();
  await expect(page.getByTestId('discard-done')).toContainText('1 Bewegung wurde entfernt');
  await page.getByTestId('discard-dialog').getByRole('button', { name: 'Schließen' }).click();
  await expect(rows.filter({ hasText: 'umsaetze-mai-2.csv' })).toContainText('Verworfen');
  await expect(rows.filter({ hasText: 'umsaetze-mai-2.csv' }).getByRole('button')).toHaveCount(0);
});

test('on a phone: the list, a transaction as a page of its own, the import, no sideways scrolling', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/bank');
  await expect(page.locator('[data-bank-row]').first()).toBeVisible();
  await noSideways(page);
  await captureScreen(page, '117-bank-phone-list');

  await page.getByTestId('bank-state').selectOption('all');
  await page.locator('[data-bank-row]').filter({ hasText: 'Kaffee' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bankbewegung' })).toBeVisible();
  await expect(page.getByTestId('transaction-detail')).toContainText('https://evil.example/zahlen');
  await noSideways(page);
  await captureScreen(page, '118-bank-phone-transaction');
  await page.getByTestId('tx-back').click();
  await expect(page.getByTestId('bank-tx-list')).toBeVisible();

  await page.getByTestId('statement-input').setInputFiles({ name: 'telefon.csv', mimeType: 'text/csv', buffer: Buffer.from('Buchungsdatum;Betrag;Name;Verwendungszweck\n10.05.2026;-1,00;Telefon Test;Probe\n') });
  await expect(page.getByTestId('csv-preview')).toBeVisible();
  await noSideways(page);
  await captureScreen(page, '119-bank-phone-import');
  await page.getByRole('button', { name: 'Verwerfen' }).first().click();
  await expect(page.getByTestId('statement-import')).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the command palette reaches the bank, and the accessibility check passes on the bank accounts and statements screens', async () => {
  await page.goto('/journal');
  await expect(page.getByRole('heading', { level: 1, name: 'Journal' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('combobox', { name: 'Suchen oder Befehl eingeben' });
  await expect(palette).toBeFocused();
  await palette.fill('kontoauszug');
  await page.getByRole('option', { name: /Kontoauszug hochladen/u }).click();
  await expect(page).toHaveURL(/\/bank/u);
  await expect(page.getByTestId('statement-upload')).toBeFocused();
  await expectAccessible(page, 'bank (palette)');
  await page.getByRole('link', { name: 'Bank', exact: true }).first().click();
  await expect(page).toHaveURL(/\/bank$/u);
});

test('several camt files of consecutive days, dropped out of order: imported oldest first without a gap warning; the same files again are imported already', async () => {
  const day = (date: string, opening: string, closing: string, credit: boolean, amount: string, reference: string): Buffer =>
    camt({ from: date, to: date, opening, closing, entries: [{ amount, credit, date, name: 'Beispiel Kunde GmbH', iban: FAKE_IBAN_CUSTOMER, text: `Tagesauszug ${date}`, reference }] });
  const files = [
    { name: 'Tag 2026-07-03.xml', mimeType: 'application/xml', buffer: day('2026-07-03', '95.00', '102.00', true, '7.00', 'C3') },
    { name: 'Tag 2026-07-01.xml', mimeType: 'application/xml', buffer: day('2026-07-01', '97.00', '100.00', true, '3.00', 'C1') },
    { name: 'Tag 2026-07-02.xml', mimeType: 'application/xml', buffer: day('2026-07-02', '100.00', '95.00', false, '5.00', 'C2') },
  ];
  await page.goto('/bank');
  await expect(page.getByTestId('bank-strip')).toBeVisible();
  await page.getByTestId('statement-input').setInputFiles(files);

  const table = page.getByTestId('batch-table');
  const rows = table.getByTestId('batch-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByRole('rowheader')).toHaveText('Tag 2026-07-01.xml');
  await expect(rows.nth(1).getByRole('rowheader')).toHaveText('Tag 2026-07-02.xml');
  await expect(rows.nth(2).getByRole('rowheader')).toHaveText('Tag 2026-07-03.xml');
  await expect(rows.nth(0).getByTestId('batch-state')).toHaveText('Neu');
  await expect(page.getByRole('heading', { name: 'Mehrere Kontoauszüge einlesen' })).toBeFocused();
  await expectAccessible(page, 'bank (batch table)');
  await captureScreen(page, '120-bank-batch-table');
  await page.getByTestId('batch-run').click();

  const result = page.getByTestId('batch-result');
  await expect(result.getByTestId('batch-result-row')).toHaveCount(3);
  await expect(result.getByTestId('batch-total')).toContainText('3 Dateien eingelesen: 3 neue Bewegungen');
  await expect(result).not.toContainText('fehlt ein Zeitraum');
  await captureScreen(page, '121-bank-batch-result');
  await result.getByRole('button', { name: 'Schließen' }).click();

  // The same files again: every one is imported already, nothing is left to do.
  await page.getByTestId('statement-input').setInputFiles(files);
  await expect(rows).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) await expect(rows.nth(index).getByTestId('batch-state')).toHaveText('Schon eingelesen');
  await expect(page.getByTestId('batch-run')).toBeDisabled();
  await page.getByTestId('statement-batch').getByRole('button', { name: 'Schließen' }).click();
  await expect(page.getByTestId('statement-batch')).toBeHidden();
});

test('a credit is matched to a ready income receipt: the suggestion carries the mark "Einnahme", the receipt is booked with the posting', async () => {
  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const incomeId = (accounts.accounts.find((account) => account.kind === 'income') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'gutschrift-plattform.pdf',
    contentBase64: makePdf(['Plattform Ltd', 'Gutschrift GS-2026-9', 'Summe 3,00 EUR']).toString('base64'),
    direction: 'income',
    kind: 'self_billing',
  });
  const receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId, supplierName: 'Beispiel Kunde GmbH', documentNumber: 'GS-2026-9', issueDate: '2026-06-30', currency: 'EUR', netTotal: 250, taxTotal: 50, grossTotal: 300,
    lines: [{ description: 'Gutschrift', accountId: incomeId, taxCodeKey: 'AT:vat.standard', net: 250, tax: 50 }],
  });
  await owner.command('receipt.mark_ready', { id: receiptId });

  await page.goto('/bank');
  await page.locator('[data-bank-row]').filter({ hasText: 'Tagesauszug 2026-07-01' }).click();
  const panel = page.getByTestId('tx-panel');
  // name equal, date close, no other candidate: it is the very likely match at the top (not in the list)
  const suggestion = panel.getByTestId('strong-match').filter({ hasText: 'GS-2026-9' });
  await expect(suggestion).toHaveCount(1);
  await expect(suggestion.getByTestId('income-mark')).toHaveText('Einnahme');
  await suggestion.scrollIntoViewIfNeeded();
  await captureScreen(page, '122-bank-income-suggestion', { fullPage: false });
  // The same proposal stands in the row of the list: one click there assigns and posts (ADR-0020, 2026-12-20).
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tx-panel')).toHaveCount(0);
  const item = page.getByTestId('bank-tx-list').getByRole('listitem').filter({ hasText: 'Tagesauszug 2026-07-01' });
  const proposal = item.getByTestId('bank-strong-proposal');
  await expect(proposal).toContainText('GS-2026-9');
  await proposal.scrollIntoViewIfNeeded();
  await captureScreen(page, '123-bank-list-proposal', { fullPage: false });
  // The block above the list and the dialog that shows every match whole (ADR-0020, 2026-12-24), on a desktop and a phone.
  const block = page.getByTestId('bank-strong-block');
  await expect(block.getByTestId('bank-strong-quick').filter({ hasText: 'GS-2026-9' })).toHaveCount(1);
  const overflow = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const desktop = page.viewportSize() as { width: number; height: number };
  for (const [size, viewport] of [['desktop', desktop], ['phone', { width: 360, height: 780 }]] as const) {
    await page.setViewportSize(viewport);
    await block.scrollIntoViewIfNeeded();
    expect(await overflow(), `block, ${size}`).toBeLessThanOrEqual(0);
    await captureScreen(page, `125-bank-strong-block-${size}`, { fullPage: false });
    await block.getByTestId('bank-strong-bulk-open').click();
    const dialog = page.getByRole('dialog');
    const card = dialog.getByTestId('bank-strong-card').filter({ hasText: 'GS-2026-9' });
    await expect(card.getByTestId('bank-strong-lines')).toContainText('Gutschrift');
    const sideways = await card.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(sideways, `card, ${size}`).toBeLessThanOrEqual(0);
    await captureScreen(page, `126-bank-strong-dialog-${size}`, { fullPage: false });
    await card.getByRole('button', { name: 'Beleg hier anzeigen' }).click();
    await expect(card.getByTestId('bank-strong-preview').locator('canvas')).toBeVisible();
    await card.getByTestId('bank-strong-preview').scrollIntoViewIfNeeded();
    await captureScreen(page, `127-bank-strong-preview-${size}`, { fullPage: false, locales: ['de-AT'] });
    // Escape closes the dialog from inside the viewer too.
    await card.getByTestId('bank-strong-preview').getByRole('region').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bank-strong-dialog')).toHaveCount(0);
  }
  await page.setViewportSize(desktop);
  await proposal.getByTestId('bank-strong-assign').click();
  await expect(item).toHaveCount(0);
  expect((await owner.command<{ status: string }>('receipt.get', { id: receiptId })).status).toBe('booked');
});

test('a card payment in US dollars: "Beleg buchen" takes the movement that names the amount, with the charges of the bank', async () => {
  const card = 'E-COMM 50,00 USD K1 04.07. 14:20 EXAMPLE SHOP PALO ALTO 94303 840 SPESEN: 1,39 KURS: 1,25000 VOM:03.07.2026';
  const bankAccounts = await owner.command<{ bankAccounts: { id: string }[] }>('bank_account.list', {});
  const statement = await owner.command<{ statement: { id: string } }>('bank_statement.upload', {
    fileName: 'Karte 2026-07-06.xml',
    contentBase64: camt({ from: '2026-07-06', to: '2026-07-06', opening: '102.00', closing: '60.61', entries: [{ amount: '41.39', credit: false, date: '2026-07-06', name: 'Kartenzahlung', iban: FAKE_IBAN_SHOP, text: card, reference: 'K1' }] }).toString('base64'),
    bankAccountId: (bankAccounts.bankAccounts[0] as { id: string }).id,
  });
  await owner.command('bank_statement.import', { id: statement.statement.id });

  const accounts = await owner.command<{ accounts: { id: string; kind: string }[] }>('account.list', { activeOnly: true });
  const expenseId = (accounts.accounts.find((account) => account.kind === 'expense') as { id: string }).id;
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: 'usd-shop.pdf', contentBase64: makePdf(['Example Shop', 'Invoice EX-5001', 'Total 50.00 USD']).toString('base64') });
  const id = captured.receipt.id;
  await owner.command('receipt.update', {
    id, kind: 'invoice', supplierName: 'Example Shop', documentNumber: 'EX-5001', issueDate: '2026-07-04', currency: 'USD', netTotal: 50_00, taxTotal: 0, grossTotal: 50_00,
    lines: [{ description: 'Software', accountId: expenseId, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 50_00, tax: 0 }],
  });
  await owner.command('fx_rate.set', { currency: 'USD', date: '2026-07-04', rate: '1.25' });
  await owner.command('receipt.mark_ready', { id });

  await page.goto(`/receipts/${id}`);
  const paymentCard = page.getByTestId('payment-card');
  await expect(paymentCard).toContainText('50,00 $ stehen im Buchungstext der Bank');
  await paymentCard.getByTestId('book').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('payment-document')).toContainText(/40,00\s€/u);
  await expect(dialog.getByTestId('payment-part')).toContainText(/1,39\s€/u);
  await expectAccessible(page, 'booking a card payment in a foreign currency');
  await captureScreen(page, '124-book-foreign-card', { fullPage: false });
});

test('the page takes the whole width of the window and shows the text of the bank whole', async () => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto('/bank?state=all');
  const text = page.getByTestId('tx-row-text').filter({ hasText: 'EXAMPLE SHOP' });
  await expect(text).toBeVisible();
  const free = await page.evaluate(() => {
    const main = document.getElementById('main') as HTMLElement;
    return window.innerWidth - main.getBoundingClientRect().right;
  });
  expect(free, 'no empty margin beside the page').toBeLessThanOrEqual(20);
  const cut = (): Promise<boolean> => text.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(await cut()).toBe(false);
  // Narrower than the text, it goes on in a second line.
  await page.setViewportSize({ width: 1160, height: 800 });
  expect(await cut()).toBe(false);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the page keeps its place: opening, choosing another, closing a transaction and going back on a phone move no row', async () => {
  const rowTop = async (row: ReturnType<Page['locator']>): Promise<number> => ((await row.boundingBox()) as { y: number }).y;
  const scrolled = (): Promise<number> => page.evaluate(() => window.scrollY);
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto('/bank?state=all');
  const rows = page.locator('[data-bank-row]');
  await expect(rows.nth(3)).toBeVisible();
  const last = 3;
  const row = rows.nth(last);
  await row.scrollIntoViewIfNeeded();
  await page.evaluate((y) => window.scrollBy(0, y - 150), await rowTop(row));
  const before = await rowTop(row);
  expect(await scrolled(), 'the page scrolls').toBeGreaterThan(0);
  const near = (actual: number, expected: number): void => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);

  await row.click();
  await expect(page.getByTestId('tx-panel')).toBeVisible();
  near(await rowTop(row), before);
  expect(await scrolled()).toBeGreaterThan(0);

  const other = rows.nth(last - 1);
  await other.scrollIntoViewIfNeeded();
  const otherTop = await rowTop(other);
  await other.click();
  await expect(page).toHaveURL(new RegExp(`tx=${(await other.getAttribute('data-tx-id')) as string}`, 'u'));
  await expect(page.getByTestId('tx-panel')).toBeVisible();
  near(await rowTop(other), otherTop);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tx-panel')).toBeHidden();
  near(await rowTop(other), otherTop);
  expect(await scrolled()).toBeGreaterThan(0);

  await page.setViewportSize({ width: 600, height: 400 });
  await page.goto('/bank?state=all');
  const narrowRow = rows.nth(last);
  await narrowRow.scrollIntoViewIfNeeded();
  await page.evaluate((y) => window.scrollBy(0, y - 150), await rowTop(narrowRow));
  const narrowBefore = await rowTop(narrowRow);
  await narrowRow.click();
  await expect(page.getByTestId('tx-back')).toBeVisible();
  await page.getByTestId('tx-back').click();
  await expect(rows.nth(last)).toBeVisible();
  near(await rowTop(rows.nth(last)), narrowBefore);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('money that comes back without a document: an expense category on a credit, the amount typed without a minus; posted', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'erstattung.csv', mimeType: 'text/csv', buffer: Buffer.from('Buchungsdatum;Betrag;Name;Verwendungszweck\n12.05.2026;3,00;Muster Bank AG;Rueckzahlung Entgelt\n') });
  await expect(page.getByTestId('csv-preview')).toBeVisible();
  await page.getByTestId('import-run').click();
  await page.getByTestId('import-result').getByRole('button', { name: 'Schließen' }).click();
  await page.locator('[data-bank-row]').filter({ hasText: 'Rueckzahlung Entgelt' }).click();
  const panel = page.getByTestId('tx-panel');
  await panel.getByTestId('book-without-toggle').click();
  const form = panel.getByTestId('book-without-form');
  await form.getByRole('radio', { name: /Eine Ausgabe kommt zurück/u }).check();
  await form.getByRole('combobox', { name: 'Kategorie' }).fill('Bank');
  await page.getByRole('listbox', { name: 'Kategorie' }).getByRole('option').first().click();
  await form.getByRole('combobox', { name: 'Steuercode' }).selectOption('AT:vat.input.none');
  await expect(form.getByTestId('total-gross')).toContainText('3,00');
  await captureScreen(page, '120-bank-refund', { fullPage: false });
  await form.getByTestId('book-submit').click();
  await panel.getByTestId('draft-entry').getByTestId('post-entry').click();
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
});
