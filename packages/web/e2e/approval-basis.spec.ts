/**
 * Checking an agent's booking on the approval card itself, in a real browser against the real server: an agent books the charges of the bank
 * without a receipt and pays a receipt from the bank, says why, and asks to post both. The card shows the movement with the bank's text, the
 * receipt with its lines and its file, and what is missing. The person declines one with a word, the agent reads it, corrects and asks again.
 * Its own server and database; invented data.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAgent, type Agent } from './agent.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { makePdf } from './files.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const OWN_IBAN = 'AT611904300234573201';
const FEE_TEXT = 'Entgelt Kontofuehrung 1. Quartal inkl. Buchungszeilen und Kartengebuehr, Abschluss per 31.03.2026';

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let agent: Agent;
let feesId = '';
let otherId = '';
const transactions: Record<'fee' | 'paper', string> = { fee: '', paper: '' };

const entry = (amount: string, date: string, name: string, text: string, reference: string): string =>
  `<Ntry><AcctSvcrRef>${reference}</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties><RmtInf><Ustrd>${text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
const STATEMENT = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId><CreDtTm>2026-03-31T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S-1</Id><FrToDt><FrDtTm>2026-03-01T00:00:00</FrDtTm><ToDtTm>2026-03-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-03-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">166.40</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-03-31</Dt></Dt></Bal>` +
    `${entry('46.40', '2026-03-31', 'Musterbank AG', FEE_TEXT, 'B1')}${entry('120.00', '2026-03-12', 'Papier Muster GmbH', 'Rechnung PM-2026-17', 'B2')}</Stmt></BkToCstmrStmt></Document>`,
);

/** The agent books the charges on an account and asks to post them. */
async function askForFees(accountId: string, approvalReason: string): Promise<{ entryId: string; pendingId: string }> {
  const booked = await agent.call('bank_transaction.book', {
    id: transactions.fee,
    booking: { kind: 'category', description: 'Kontoführung 1. Quartal', lines: [{ accountId, taxCodeKey: 'AT:vat.input.none', net: 46_40, tax: 0 }] },
  });
  const entryId = booked['entry'].id as string;
  const held = await agent.call('journal.post', { id: entryId, approvalReason });
  expect(held['status']).toBe('confirmation_required');
  return { entryId, pendingId: held['pendingActionId'] as string };
}
const card = (pendingId: string) => page.locator(`[data-pending-id="${pendingId}"]`);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('bank_account.create', { name: 'Girokonto', iban: OWN_IBAN, startDate: '2026-01-01' });
  const { accounts } = await owner.command<{ accounts: { id: string; templateKey: string | null }[] }>('account.list', { activeOnly: true });
  feesId = (accounts.find((account) => account.templateKey === 'AT:ea.bank_fees') as { id: string }).id;
  otherId = (accounts.find((account) => account.templateKey === 'AT:ea.office_supplies') as { id: string }).id;

  await page.goto('/bank');
  await page.getByTestId('statement-input').setInputFiles({ name: 'Auszug.xml', mimeType: 'application/xml', buffer: STATEMENT });
  await page.getByTestId('import-run').click();
  await expect(page.getByTestId('import-result')).toBeVisible();
  const listed = await owner.command<{ transactions: { id: string; amount: number }[] }>('bank_transaction.list', {});
  transactions.fee = (listed.transactions.find((transaction) => transaction.amount === -46_40) as { id: string }).id;
  transactions.paper = (listed.transactions.find((transaction) => transaction.amount === -120_00) as { id: string }).id;
  agent = await connectAgent(browser, harness, owner, ['ledger:read', 'ledger:write', 'ledger:post', 'bank:read', 'bank:write', 'receipts:read', 'receipts:write']);
});

test.afterAll(async () => {
  await agent?.close();
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('charges of the bank without a receipt: the card shows the movement, says that no receipt exists, and takes a word when declining', async () => {
  const { entryId, pendingId } = await askForFees(otherId, 'Quartalsspesen laut Text der Bank. Einen Beleg gibt es dazu nicht.');
  await page.goto('/approvals');
  const fees = card(pendingId);
  await expect(fees.getByRole('region', { name: 'Begründung des Agenten' })).toContainText('Quartalsspesen laut Text der Bank.');
  await expect(fees.getByText('Kein Beleg. Die Buchung stützt sich nur auf die Kontobewegung.')).toBeVisible();
  const movement = fees.getByTestId('basis-movement');
  await expect(movement).toContainText('Musterbank AG');
  await expect(movement.getByText(FEE_TEXT)).toBeHidden();
  await movement.getByRole('button', { name: 'Kontobewegung' }).click();
  await expect(movement.getByText(FEE_TEXT)).toBeVisible();
  await expect(movement.getByText('Girokonto')).toBeVisible();
  await expect(movement.getByText('B1', { exact: true })).toBeVisible();

  // The link opens the bank list in a new tab with this movement marked and in view, although the list shows the open ones by default and this one is prepared.
  const [tab] = await Promise.all([context.waitForEvent('page'), movement.getByRole('link', { name: 'In der Bankliste öffnen (neuer Tab)' }).click()]);
  await tab.setViewportSize({ width: 1400, height: 800 });
  await expect(tab.getByTestId('tx-remittance')).toHaveText(FEE_TEXT);
  const listed = tab.locator(`[data-bank-row][data-tx-id="${transactions.fee}"]`);
  await expect(listed).toHaveAttribute('aria-current');
  // Marked for the eye too: an open row without a mark has no shadow.
  expect(await listed.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
  await expect(listed).toContainText(FEE_TEXT);
  await expect(listed).toBeInViewport({ ratio: 1 });
  await captureScreen(tab, '70-approval-bank-list', { locales: ['de-AT'] });
  await tab.close();
  await expect(fees.getByTestId('basis-document')).toHaveCount(0);

  await fees.focus();
  await page.keyboard.press('d');
  const note = fees.getByRole('textbox', { name: 'Was soll der Agent anders machen? (freiwillig)' });
  await expect(note).toBeFocused();
  await page.keyboard.type('Das ist keine Büroausgabe, bitte auf Bankspesen buchen.');
  await captureScreen(page, '67-approval-decline-note');
  await expect(note).toHaveValue('Das ist keine Büroausgabe, bitte auf Bankspesen buchen.');
  await fees.getByRole('button', { name: 'Ablehnen: Buchung festschreiben' }).click();
  await expect(page.getByText('Abgelehnt: Buchung festschreiben. Der Entwurf der Buchung ist verworfen; ein verknüpfter Beleg und die Kontobewegung sind wieder offen.')).toBeVisible();

  // The agent reads the word and books anew: its draft went with the decline.
  const status = await agent.call('approval.status', { pendingActionIds: [pendingId] });
  expect(status['actions']).toMatchObject([{ pendingActionId: pendingId, command: 'journal.post', targetId: entryId, status: 'rejected', declineNote: 'Das ist keine Büroausgabe, bitte auf Bankspesen buchen.' }]);
  const again = await askForFees(feesId, 'Korrigiert: jetzt auf Bankspesen.');
  await page.reload();
  await expect(card(again.pendingId)).toContainText('Korrigiert: jetzt auf Bankspesen.');
  await expect(card(again.pendingId).getByRole('table')).toContainText('Bankspesen');

  await page.getByRole('tab', { name: 'Entschieden' }).click();
  const row = page.getByRole('table', { name: 'Entschiedene Freigaben' }).getByRole('row').nth(1);
  await row.getByText('Buchung festschreiben').click();
  await expect(row.getByRole('region', { name: 'Ihre Begründung' })).toContainText('bitte auf Bankspesen buchen');
});

test('a receipt paid from the bank: the movement behind its button above the receipt, the file on request, on a phone too', async () => {
  const captured = await owner.command<{ receipt: { id: string } }>('receipt.capture', {
    fileName: 'papier.pdf',
    contentBase64: makePdf(['Papier Muster GmbH', 'Rechnung PM-2026-17', 'Summe 120,00']).toString('base64'),
  });
  const receiptId = captured.receipt.id;
  await owner.command('receipt.update', {
    id: receiptId, kind: 'invoice', supplierName: 'Papier Muster GmbH', documentNumber: 'PM-2026-17', issueDate: '2026-03-10', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00,
    lines: [{ description: 'Kopierpapier', accountId: otherId, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
  });
  await owner.command('receipt.mark_ready', { id: receiptId });
  const matched = await agent.call('bank_transaction.match', { id: transactions.paper, target: { receiptId } });
  const entryId = matched['entry'].id as string;
  // No reason this time: the card says so and does not hide it.
  const held = await agent.call('journal.post', { id: entryId });
  await page.goto('/approvals');
  const paper = card(held['pendingActionId'] as string);
  await expect(paper.getByText('Der Agent hat keine Begründung mitgeschickt.')).toBeVisible();
  // The second card stands below the first; its documents are read once it comes near the visible area.
  await paper.scrollIntoViewIfNeeded();
  await expect(paper.getByTestId('basis-movement')).toContainText('Rechnung PM-2026-17');
  const document = paper.getByTestId('basis-document');
  await expect(document).toContainText('Papier Muster GmbH');
  await expect(document).toContainText('Kopierpapier');
  await expect(paper.getByText(/^Kein Beleg/u)).toHaveCount(0);
  await expect(paper.getByText('Die Beträge passen nicht zusammen')).toHaveCount(0);
  await paper.getByRole('button', { name: 'Kontobewegung' }).click();
  await expect(paper.getByTestId('basis-movement').getByText('Rechnung PM-2026-17')).toBeVisible();
  await captureScreen(page, '68-approval-basis');

  const files: string[] = [];
  page.on('request', (request) => request.url().includes('/api/files/') && files.push(request.url()));
  expect(files).toEqual([]);
  await document.getByRole('button', { name: 'Beleg hier anzeigen' }).click();
  // The page is really drawn: some of its pixels are dark (an empty canvas is visible too).
  const drawn = paper.getByTestId('bank-strong-preview').locator('canvas');
  await expect
    .poll(() =>
      drawn.evaluate((element) => {
        const canvas = element as HTMLCanvasElement;
        const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? new Uint8ClampedArray();
        for (let index = 0; index < pixels.length; index += 4) if ((pixels[index + 3] as number) > 200 && (pixels[index] as number) < 80) return true;
        return false;
      }),
    )
    .toBe(true);
  await expect.poll(() => files.length).toBeGreaterThan(0);
  await captureScreen(page, '69-approval-file', { locales: ['de-AT'] });

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await captureScreen(page, 'phone-68-approval-basis', { locales: ['de-AT'] });
  await page.setViewportSize({ width: 1280, height: 800 });

  await paper.getByRole('button', { name: 'Freigeben: Buchung festschreiben' }).click();
  await expect(page.getByText('Freigegeben und ausgeführt: Buchung festschreiben.')).toBeVisible();
  expect((await owner.command<{ status: string }>('journal.get', { id: entryId })).status).toBe('posted');
});

test('the search finds a waiting request by the text of the bank and a decided one by its receipt, which neither stores', async () => {
  const other = await agent.call('journal.draft.create', {
    entryDate: '2026-03-20', description: 'Umbuchung', lines: [{ accountId: feesId, amount: 5_00, currency: 'EUR' }, { accountId: otherId, amount: -5_00, currency: 'EUR' }],
  });
  await page.goto('/approvals');
  await expect(card(other['id'] as string)).toBeVisible();
  const field = page.getByRole('searchbox', { name: 'Freigaben suchen' });
  await field.fill('nirgends');
  await expect(page.getByText('Keine offene Freigabe passt zur Suche.')).toBeVisible();
  await field.fill('musterbank kartengebuehr 46,40');
  await expect(page.locator('[data-pending-id]')).toHaveCount(1);
  await expect(page.locator('[data-pending-id]')).toContainText('Korrigiert: jetzt auf Bankspesen.');
  await expect(page).toHaveURL(/q=musterbank/u);
  await captureScreen(page, '68-approval-search');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole('tab', { name: 'Entschieden' }).click();
  await expect(page.getByText('Keine entschiedene Freigabe passt zur Suche.')).toBeVisible();
  await field.fill('papier muster pm-2026-17');
  await expect(page.locator('[data-history-id]')).toHaveCount(1);
  await page.reload();
  await expect(field).toHaveValue('papier muster pm-2026-17');
  await expect(page.locator('[data-history-id]')).toHaveCount(1);
});
