/**
 * Transfers between own bank accounts (ADR-0076) in a real browser: a business account and a savings account without statements, a camt.053
 * statement with a transfer to the savings account, the proposal in the list and in the panel, one click books it, the switch under the settings,
 * and a second statement whose transfer is booked by itself. Desktop and phone width. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial' });

const OWN_IBAN = 'AT611904300234573201';
const SAVINGS_IBAN = 'AT483200000012345864';
const desktop = { width: 1280, height: 800 };
const phone = { width: 360, height: 780 };

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];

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

const statement = (from: string, to: string, opening: string, closing: string, amount: string, reference: string): Buffer =>
  camt({ from, to, opening, closing, entries: [{ amount, credit: false, date: from.slice(0, 8) + '15', name: 'Muster Beratung GmbH', iban: SAVINGS_IBAN, text: 'Ruecklage Steuern', reference }] });

async function importStatement(name: string, buffer: Buffer): Promise<void> {
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name, mimeType: 'application/xml', buffer });
  await page.getByTestId('import-run').click();
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  await owner.command('bank_account.create', { name: 'Sparkonto', iban: SAVINGS_IBAN, startDate: '2026-01-01' });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

/** The open movement in the list and in the panel, on the desktop and on a phone. */
test('a transfer to the savings account is proposed in the list and the panel and booked with one click', async () => {
  await importStatement('Auszug 2026-03.xml', statement('2026-03-01', '2026-03-31', '900.00', '400.00', '500.00', 'T1'));
  await page.getByTestId('import-result').getByTestId('show-open').click();
  await expect(page.getByTestId('bank-transfer-proposal')).toHaveText('Umbuchung auf „Sparkonto“');
  await expect(page.getByRole('button', { name: 'Eindeutige Umbuchungen buchen (1)' })).toBeVisible();
  await captureScreen(page, '190-own-transfer-list');
  await page.setViewportSize(phone);
  await captureScreen(page, '191-own-transfer-list-phone');
  await page.setViewportSize(desktop);

  await page.locator('[data-bank-row]').click();
  const button = page.getByRole('button', { name: 'Als Umbuchung auf „Sparkonto“ buchen' });
  await expect(button).toBeVisible();
  await expect(page.getByTestId('transfer-hint')).toContainText('ist nicht da');
  await captureScreen(page, '192-own-transfer-panel');
  await page.setViewportSize(phone);
  await captureScreen(page, '193-own-transfer-panel-phone');
  await page.setViewportSize(desktop);

  await button.click();
  await expect(page.getByTestId('created-message')).toContainText('Als Buchung Nr.');
  await expect(page.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
  await expect(page.getByRole('heading', { name: 'Verknüpfte Buchungen' })).toBeFocused();
});

test('with the switch on, the next transfer is booked by itself and marked', async () => {
  await page.goto('/settings/bank-accounts');
  const toggle = page.getByTestId('auto-transfer-switch');
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByTestId('auto-book-switch')).not.toBeChecked();
  await captureScreen(page, '194-own-transfer-setting');
  await page.setViewportSize(phone);
  await captureScreen(page, '195-own-transfer-setting-phone');
  await page.setViewportSize(desktop);

  await importStatement('Auszug 2026-04.xml', statement('2026-04-01', '2026-04-30', '400.00', '100.00', '300.00', 'T2'));
  await expect(page.getByTestId('count-auto-transfers')).toHaveText('1 Umbuchung automatisch gebucht');
  await captureScreen(page, '196-own-transfer-import-result');
  await page.goto('/bank?state=all');
  const booked = page.locator('[data-bank-row]').filter({ hasText: '15.04.2026' });
  await expect(booked.getByTestId('bank-automatic-mark')).toBeVisible();
  await captureScreen(page, '197-own-transfer-automatic');
});
