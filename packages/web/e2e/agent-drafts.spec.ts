/**
 * Drafts an agent leaves without asking to post them (ADR-0074), in a real browser against the real server: the agent may not post, matches one
 * receipt with a bank movement and books another. Both stand in the tab "Entwurf" and under "Freigaben"; the person declines one with a word
 * and approves the other. Its own server and database; invented data.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAgent, type Agent } from './agent.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const OWN_IBAN = 'AT611904300234573201';
const STATEMENT = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>2026-03-31T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-03-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">120.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-03-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>B1</AcctSvcrRef><Amt Ccy="EUR">120.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-12</Dt></BookgDt><ValDt><Dt>2026-03-12</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Papier Muster GmbH</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Rechnung PM-2026-17</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`,
);

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let agent: Agent;
let paperId = '';
let toolId = '';
let movementId = '';

async function readyReceipt(supplierName: string, documentNumber: string, accountId: string, net: number, tax: number): Promise<string> {
  const { receipt } = await owner.command<{ receipt: { id: string } }>('receipt.capture', { fileName: `${documentNumber}.pdf`, contentBase64: makePdf([supplierName, documentNumber]).toString('base64') });
  await owner.command('receipt.update', {
    id: receipt.id, kind: 'invoice', supplierName, documentNumber, issueDate: '2026-03-10', currency: 'EUR', netTotal: net, taxTotal: tax, grossTotal: net + tax,
    lines: [{ description: 'Büromaterial', accountId, taxCodeKey: 'AT:vat.standard', net, tax }],
  });
  await owner.command('receipt.mark_ready', { id: receipt.id });
  return receipt.id;
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const { accounts } = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  const office = (accounts.find((account) => account.templateKey === 'AT:ea.office_supplies') as { id: string }).id;
  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug.xml', mimeType: 'application/xml', buffer: STATEMENT });
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-result')).toBeVisible();
  movementId = (await owner.command<{ transactions: { id: string }[] }>('bank_transaction.list', {})).transactions[0]?.id as string;
  paperId = await readyReceipt('Papier Muster GmbH', 'PM-2026-17', office, 100_00, 20_00);
  toolId = await readyReceipt('Werkzeug Beispiel KG', 'WB-88', office, 50_00, 10_00);
  await readyReceipt('Stift Muster OG', 'SM-3', office, 10_00, 2_00);
  // No ledger:post: this agent cannot even ask.
  agent = await connectAgent(browser, harness, owner, ['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'receipts:read', 'receipts:write']);
  await agent.call('bank_transaction.match', { id: movementId, target: { receiptId: paperId } });
  await agent.call('receipt.book', { id: toolId, paymentDate: '2026-03-11', paymentAccount: 'private' });
});

test.afterAll(async () => {
  await agent?.close();
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('receipts with a draft have a tab of their own and are marked under "Alle"', async () => {
  const rows = page.locator('[data-receipt-row]');
  await page.goto('/receipts?status=ready');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Stift Muster OG');
  await page.getByRole('tab', { name: 'Entwurf' }).click();
  await expect(rows).toHaveCount(2);
  await captureScreen(page, '71-receipts-drafted');
  await page.getByRole('tab', { name: 'Alle' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Papier Muster GmbH' }).getByTestId('status-marker')).toHaveText('Entwurf');
  await expect(rows.filter({ hasText: 'Stift Muster OG' }).getByTestId('status-marker')).toHaveText('Bereit zum Buchen');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await captureScreen(page, 'phone-71-receipts-all', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('both drafts wait under "Freigaben": one is declined with a word, the other approved', async () => {
  await page.goto('/approvals');
  const cards = page.locator('[data-pending-id]');
  await expect(cards).toHaveCount(2);
  const paper = cards.filter({ hasText: 'PM-2026-17' });
  const tool = cards.filter({ hasText: 'WB-88' });
  await expect(paper.getByRole('heading', { name: 'Vorbereitete Buchung festschreiben' })).toBeVisible();
  await expect(paper).toContainText('aber nicht darum gebeten, sie festzuschreiben');
  await expect(paper.getByTestId('basis-movement')).toContainText('Papier Muster GmbH');
  await captureScreen(page, '72-approval-drafts');

  await paper.getByRole('button', { name: 'Ablehnen: Vorbereitete Buchung festschreiben' }).click();
  await expect(paper).toContainText('wird der Entwurf der Buchung verworfen');
  await paper.getByRole('textbox').fill('Bitte die Zahlung vom April nehmen.');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await captureScreen(page, 'phone-72-approval-draft-decline', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });
  await paper.getByRole('button', { name: 'Ablehnen: Vorbereitete Buchung festschreiben' }).click();
  await expect(cards).toHaveCount(1);
  // Receipt and movement are open again, and the agent reads why although it never asked.
  expect(await owner.command('receipt.get', { id: paperId })).toMatchObject({ status: 'ready', journalEntryId: null });
  expect((await owner.command<{ transaction: { state: string } }>('bank_transaction.get', { id: movementId })).transaction.state).toBe('open');
  expect((await agent.call('approval.status', {}))['actions']).toMatchObject([{ command: 'journal.post', origin: 'draft', status: 'rejected', declineNote: 'Bitte die Zahlung vom April nehmen.' }]);

  await tool.getByRole('button', { name: 'Freigeben: Vorbereitete Buchung festschreiben' }).click();
  await expect(page.getByText('Freigegeben und ausgeführt: Vorbereitete Buchung festschreiben.')).toBeVisible();
  await expect(cards).toHaveCount(0);
  expect(await owner.command('receipt.get', { id: toolId })).toMatchObject({ status: 'booked' });
});
