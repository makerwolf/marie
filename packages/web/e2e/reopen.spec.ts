/**
 * Reopening issued invoices (ADR-0019) in a real browser against the real server: view versus download in the access log, the
 * download hint, reopening under the three policies (with the reason, the warning and the replacement note in the PDF text),
 * restoring a revision, payments that block it, the revision history with both PDFs, the protocol of an invoice and the access
 * log page with its filters, an agent's held reopen and policy change, the policy setting itself, a keyboard-only pass and a
 * phone. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAgent, type Agent } from './agent.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let agent: Agent | undefined;
const ids: Record<string, string> = {};

const YEAR = new Date().getFullYear();
const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

interface Doc {
  id: string;
  number: string | null;
  status: string;
  reopened: boolean;
  revision: number;
}
interface Detail {
  document: Doc;
  revisions: { revision: number; isCurrent: boolean; pdfFileId: string; leftMarie: { left: boolean; kind: string | null } }[];
  reopen: { allowed: boolean; reasonCode: string; requiresReason: boolean };
  policy: string;
}
const detail = (id: string): Promise<Detail> => owner.command<Detail>('invoice.get', { id });
const accesses = async (documentId: string): Promise<string[]> => (await owner.command<{ entries: { kind: string }[] }>('file_access.list', { documentId, limit: 100 })).entries.map((entry) => entry.kind);

/** A draft with one position, validated and issued through the commands. */
async function issue(description: string, unitPrice: number, contactId = ids['moser'] as string): Promise<string> {
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId, lines: [{ name: description, unitPrice }] });
  const result = await owner.command<{ id: string; number: string }>('invoice.issue', { id: draft.id, acknowledgedWarnings: [] });
  expect(result.number).toMatch(/^\d{4}-\d{4}$/u);
  return draft.id;
}

/** The text of a PDF, as pdf.js reads it. */
async function pdfText(id: string, revision?: number): Promise<string> {
  const file = await owner.command<{ contentBase64: string }>('invoice.get_file', { id, ...(revision !== undefined && { revision }) });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loaded = await pdfjs.getDocument({ data: new Uint8Array(Buffer.from(file.contentBase64, 'base64')), useSystemFonts: true }).promise;
  let text = '';
  for (let number = 1; number <= loaded.numPages; number += 1) {
    const content = await (await loaded.getPage(number)).getTextContent();
    text += content.items.map((item) => ('str' in item ? item.str : '')).join(' ') + '\n';
  }
  return text.replace(/\s+/gu, ' ');
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH',
    addressLine1: 'Hauptstraße 12',
    postalCode: '1010',
    city: 'Wien',
    country: 'AT',
    vatId: 'ATU12345678',
    taxNumber: '12 345/6789',
    bankAccountHolder: 'Muster Beratung GmbH',
    iban: 'AT611904300234573201',
    bic: 'BKAUATWW',
    email: 'office@muster.example',
    defaultPaymentDays: 14,
  });
  const moser = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', isBusiness: true, name: 'Kundin Moser GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999' });
  ids['moser'] = moser.contact.id;
});

test.afterAll(async () => {
  await agent?.close();
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('viewing is not downloading: the viewer only views, the button downloads, and before a download the screen says what it ends', async () => {
  ids['a'] = await issue('Beratung Projektphase 1', 10_000);
  await page.goto(`/invoices/${ids['a']}`);
  await expect(page.getByTestId('issued-gross')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
  // The viewer showed the PDF: that is a view, and it does not make the invoice released.
  await expect.poll(async () => (await accesses(ids['a'] as string)).length).toBeGreaterThan(0);
  expect(await accesses(ids['a'] as string)).toEqual(expect.arrayContaining(['view']));
  expect((await accesses(ids['a'] as string)).filter((kind) => kind !== 'view')).toEqual([]);
  expect((await detail(ids['a'] as string)).reopen.allowed).toBe(true);
  // One calm sentence beside the button, not a dialog.
  await expect(page.getByTestId('download-hint')).toHaveText('Nach dem Herunterladen gilt die Rechnung als herausgegeben und lässt sich nicht mehr öffnen.');
  await expect(page.getByTestId('reopen-invoice')).toBeEnabled();
  await captureScreen(page, '100-invoice-issued-reopen');
});

test('reopen under the default policy: the dialog says what happens, the editor says what is replaced, issuing again keeps the number and both PDFs are in the history', async () => {
  const id = ids['a'] as string;
  const number = (await detail(id)).document.number as string;
  await page.goto(`/invoices/${id}`);
  await page.getByTestId('reopen-invoice').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Rechnung ${number} wieder öffnen`);
  await expect(dialog).toContainText(`Die Rechnung behält ihre Nummer ${number}.`);
  await expect(dialog).toContainText('Fassung 1 bleibt gespeichert');
  await expect(dialog.getByTestId('reopen-policy')).toContainText('Bis zur Herausgabe');
  await expect(dialog.getByTestId('reopen-warning')).toHaveCount(0);
  await expect(dialog.getByLabel('Begründung (freiwillig)')).toBeVisible();
  await captureScreen(page, '101-reopen-dialog', { fullPage: false });
  await dialog.getByTestId('confirm-reopen').click();

  // The editor on the document, with the banner and the two ways forward; there is no discard.
  const banner = page.getByTestId('reopen-banner');
  await expect(page.getByText(`Wieder geöffnet – Fassung 1 wird ersetzt. Nummer bleibt ${number}.`)).toBeVisible();
  await expect(banner).toContainText('Das Ausstellen erzeugt Fassung 2');
  await expect(banner.getByRole('button', { name: 'Änderungen verwerfen und Fassung 1 wiederherstellen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Entwurf verwerfen' })).toHaveCount(0);
  await expect(page.getByTestId('open-issue')).toContainText('Als Fassung 2 ausstellen');
  await expect(page.getByTestId('number-to-be')).toHaveValue(number);
  await page.setViewportSize({ width: 1280, height: 1500 });
  await captureScreen(page, '102-reopened-editor', { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  const list = await owner.command<{ documents: { id: string; reopened: boolean; status: string }[] }>('invoice.list', { status: 'issued', type: 'invoice' });
  expect(list.documents.find((entry) => entry.id === id)).toMatchObject({ reopened: true, status: 'issued' });

  // Correct it: another price and description, saved by itself.
  await page.locator('#line-0-name').fill('Beratung Projektphase 1 (korrigiert)');
  await page.locator('#line-0-price').fill('110,00');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await expect(page.getByTestId('open-issue')).toBeEnabled();
  await page.getByTestId('open-issue').click();
  const issueDialog = page.getByRole('dialog');
  await expect(issueDialog.getByTestId('reissue-note')).toContainText(`Das ist Fassung 2 der Rechnung ${number}; die Nummer bleibt.`);
  await expect(issueDialog.getByTestId('issue-number')).toContainText(number);
  await issueDialog.getByTestId('confirm-issue').click();

  // Back on the issued invoice: the same number, revision 2, and both revisions with their PDFs.
  await expect(page.getByRole('heading', { level: 1, name: number })).toBeVisible();
  await expect(page.getByTestId('issued-gross')).toContainText(/132,00\s€/u);
  const revisions = page.getByTestId('revisions');
  await expect(revisions.locator('tbody tr')).toHaveCount(2);
  await expect(revisions.locator('tr[data-revision="2"]')).toContainText('aktuell');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('Fassung 2');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('Bis zur Herausgabe');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('Nein, nur angesehen');
  expect((await detail(id)).document).toMatchObject({ number, revision: 2, reopened: false });
  expect(await pdfText(id, 1)).toContain('100,00');
  const second = await pdfText(id, 2);
  expect(second).toContain('korrigiert');
  expect(second).toContain('110,00');
  // Nothing had left MARIE, so there is no replacement note on the new revision.
  expect(second).not.toContain('Ersetzt die Fassung');
  for (const revision of [1, 2]) {
    await revisions.getByTestId(`view-revision-${revision}`).click();
    await expect(page.getByRole('dialog').locator('canvas').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText(`Fassung ${revision} von ${number}`);
    if (revision === 1) await captureScreen(page, '103-revision-view', { fullPage: false });
    await page.getByRole('dialog').getByRole('button', { name: 'Ansicht schließen' }).click();
  }
  await page.setViewportSize({ width: 1280, height: 2300 });
  await captureScreen(page, '104-invoice-revisions', { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 800 });

  // The list marks an invoice with more than one revision.
  await page.goto('/invoices');
  await expect(page.locator(`tr[data-invoice-id="${id}"]`).getByTestId('revision-marker')).toContainText('Fassung 2');
});

test('the protocol of the invoice merges what was changed and what was read: created, issued, reopened, issued again, and the views', async () => {
  await page.goto(`/invoices/${ids['a']}`);
  const protocol = page.getByTestId('protocol');
  await expect(protocol).toContainText('Wieder geöffnet (Fassung 1 wird ersetzt)');
  await expect(protocol).toContainText('Erneut ausgestellt als Fassung 2');
  await expect(protocol).toContainText('Ausgestellt');
  await expect(protocol).toContainText('Entwurf angelegt');
  await expect(protocol).toContainText('Bearbeitet (wieder geöffnet)');
  await expect(protocol.locator('tr[data-kind="access"]').first()).toContainText('PDF von Fassung');
  await expect(protocol.locator('tr[data-kind="access"]').first()).toContainText('angesehen');
  await expect(protocol).toContainText('Sie');
  await page.setViewportSize({ width: 1280, height: 2600 });
  await captureScreen(page, '105-invoice-protocol', { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('after a download the invoice has left MARIE: reopening is shown disabled with the reason, and the download is in the access log as one', async () => {
  ids['b'] = await issue('Lieferung', 20_000);
  await page.goto(`/invoices/${ids['b']}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-pdf').click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/u);
  await expect.poll(async () => (await accesses(ids['b'] as string)).filter((kind) => kind === 'download').length).toBe(1);
  expect((await accesses(ids['b'] as string)).filter((kind) => kind === 'view').length).toBeGreaterThan(0);
  expect((await detail(ids['b'] as string)).reopen).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
  await page.reload();
  await expect(page.getByTestId('reopen-invoice')).toBeDisabled();
  await expect(page.getByTestId('reopen-why')).toContainText('hat MARIE verlassen');
  await expect(page.getByTestId('reopen-why')).toContainText('heruntergeladen');
  await expect(page.getByTestId('reopen-why')).toContainText('Bis zur Herausgabe');
  await expect(page.getByTestId('download-hint')).toHaveCount(0);
  await captureScreen(page, '106-reopen-disabled');
  // The revision's own download button asks for a download as well.
  await page.getByTestId('download-revision-1').click();
  await expect.poll(async () => (await accesses(ids['b'] as string)).filter((kind) => kind === 'download').length).toBe(2);
});

test('the setting: three policies with what each allows, the default marked, a confirming dialog, and the history of changes', async () => {
  await page.goto('/settings/company');
  const section = page.getByTestId('invoice-policy');
  await expect(section.getByRole('heading', { level: 2, name: 'Rechnungen nach dem Ausstellen ändern' })).toBeVisible();
  await expect(section.getByTestId('policy-until_released')).toContainText('Standard');
  await expect(section.getByTestId('policy-until_released')).toContainText('Gilt jetzt');
  await expect(section.getByTestId('policy-strict')).toContainText('Stornorechnung');
  await expect(section.getByTestId('policy-with_warning')).toContainText('Warnung');
  await expect(section.getByTestId('policy-always-logged')).toHaveText('Unabhängig von der Stufe protokolliert MARIE jede Änderung und jeden Download.');
  await expect(section.getByTestId('policy-advice')).toContainText('keine Steuerberatung');
  await expect(section.getByTestId('policy-history')).toHaveCount(0);
  await expect(section.getByTestId('policy-save')).toBeDisabled();
  await captureScreen(page, '107-policy-setting');

  await section.getByTestId('policy-strict').getByRole('radio').check();
  await section.getByTestId('policy-save').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Die neue Stufe „Streng“ ersetzt „Bis zur Herausgabe“');
  await captureScreen(page, '108-policy-confirm', { fullPage: false });
  await dialog.getByTestId('policy-confirm').click();
  await expect(section.getByTestId('policy-saved')).toBeVisible();
  await expect(section.getByTestId('policy-strict')).toContainText('Gilt jetzt');
  await expect(section.getByTestId('policy-history')).toContainText('von „Bis zur Herausgabe“ zu „Streng“');
  await expect(section.getByTestId('policy-history')).toContainText('Sie');

  // Under "Streng" an invoice that nothing has left is still not reopened, and the page says why.
  ids['c'] = await issue('Wartung', 5000);
  await page.goto(`/invoices/${ids['c']}`);
  await expect(page.getByTestId('reopen-invoice')).toBeDisabled();
  await expect(page.getByTestId('reopen-why')).toContainText('„Streng“');
  await expect(page.getByTestId('download-hint')).toHaveCount(0);

  await page.goto('/settings/company');
  await section.getByTestId('policy-with_warning').getByRole('radio').check();
  await section.getByTestId('policy-save').click();
  await page.getByRole('dialog').getByTestId('policy-confirm').click();
  await expect(section.getByTestId('policy-with_warning')).toContainText('Gilt jetzt');
  await expect(section.getByTestId('policy-history').locator('li')).toHaveCount(2);
});

test('with the warning policy a released invoice is reopened after a warning and with a reason; the new revision says that it replaces the earlier one', async () => {
  const id = ids['b'] as string;
  const number = (await detail(id)).document.number as string;
  await page.goto(`/invoices/${id}`);
  await expect(page.getByTestId('reopen-invoice')).toBeEnabled();
  await expect(page.getByTestId('download-hint')).toHaveCount(0);
  await page.getByTestId('reopen-invoice').click();
  const dialog = page.getByRole('dialog');
  const warning = dialog.getByTestId('reopen-warning');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('heruntergeladen');
  await expect(warning).toContainText('Aufgabe');
  await expect(dialog.getByLabel('Begründung (Pflicht)')).toBeVisible();
  await expect(dialog.getByTestId('confirm-reopen')).toBeDisabled();
  await captureScreen(page, '109-reopen-dialog-warning', { fullPage: false });
  await dialog.getByLabel('Begründung (Pflicht)').fill('Falsche Menge geliefert');
  await dialog.getByTestId('confirm-reopen').click();
  await expect(page.getByTestId('reopen-banner')).toContainText('Die bisherige Fassung hat MARIE verlassen');
  await page.locator('#line-0-price').fill('250,00');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await page.getByTestId('open-issue').click();
  await page.getByRole('dialog').getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: number })).toBeVisible();
  const revisions = page.getByTestId('revisions');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('Falsche Menge geliefert');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('Mit Warnung');
  await expect(revisions.locator('tr[data-revision="1"]')).toContainText('heruntergeladen');
  const first = await pdfText(id, 1);
  const second = await pdfText(id, 2);
  expect(second).toMatch(/Berichtigte Rechnung\. Ersetzt die Fassung vom \d{2} ?\.\d{2} ?\.\d{4}\./u);
  expect(first).not.toContain('Berichtigte Rechnung');
  expect(second).toContain('250,00');
  expect(second).toContain(number);
  // The protocol has the reason and the policy in force.
  await expect(page.getByTestId('protocol')).toContainText('Grund: Falsche Menge geliefert');
  await expect(page.getByTestId('protocol')).toContainText('Stufe: Mit Warnung');
});

test('restore instead of issuing again: the changes are dropped, nothing new is issued, and the reopening stays in the protocol', async () => {
  ids['d'] = await issue('Schulung', 30_000);
  const id = ids['d'] as string;
  const before = await detail(id);
  // Not released yet: the warning policy lets it be reopened without a warning, and a reason stays optional.
  await page.goto(`/invoices/${id}`);
  await page.getByTestId('reopen-invoice').click();
  await expect(page.getByRole('dialog').getByTestId('reopen-warning')).toHaveCount(0);
  await page.getByRole('dialog').getByTestId('confirm-reopen').click();
  await page.locator('#line-0-price').fill('999,00');
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await page.getByTestId('restore-revision').click();
  await expect(page.getByRole('dialog')).toContainText('Ihre Änderungen seit dem Wiederöffnen gehen verloren');
  await page.getByTestId('confirm-restore').click();
  await expect(page.getByTestId('reopen-invoice')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: before.document.number as string })).toBeVisible();
  const after = await detail(id);
  expect(after.document).toMatchObject({ revision: 1, reopened: false, status: 'issued' });
  expect(after.revisions).toHaveLength(1);
  await expect(page.getByTestId('issued-gross')).toContainText(/360,00\s€/u);
  await expect(page.getByTestId('protocol')).toContainText('Fassung 1 wiederhergestellt, Änderungen verworfen');
  await expect(page.getByTestId('protocol')).toContainText('Wieder geöffnet (Fassung 1 wird ersetzt)');
});

test('payments block reopening under every policy, and say so', async () => {
  ids['e'] = await issue('Abo', 12_000);
  const id = ids['e'] as string;
  await owner.command('invoice.record_payment', { id, paymentDate: new Date().toISOString().slice(0, 10), amount: 14_400, account: 'bank' });
  await page.goto(`/invoices/${id}`);
  await expect(page.getByTestId('reopen-invoice')).toBeDisabled();
  await expect(page.getByTestId('reopen-why')).toContainText('Auf dieser Rechnung liegen Zahlungen');
  expect((await detail(id)).reopen.reasonCode).toBe('has_payments');
});

test('the access log page: every access with who, what, how and by which channel, and filters that the server applies', async () => {
  await page.goto('/settings');
  await page.getByTestId('access-log-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Zugriffsprotokoll' })).toBeVisible();
  const table = page.getByTestId('access-table');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const all = await table.locator('tbody tr').count();
  expect(all).toBeGreaterThan(4);
  await expect(table.locator('tr[data-kind="download"]').first()).toContainText('heruntergeladen');
  await expect(table.locator('tr[data-kind="download"]').first()).toContainText('Rechnung');
  await expect(table.locator('tbody tr').first()).toContainText('Sie');
  await expect(table.locator('tbody tr').first()).toContainText('in der App');
  await captureScreen(page, '110-access-log');

  // Kind: only downloads.
  await page.getByLabel('Art des Zugriffs').selectOption('download');
  await page.getByTestId('access-apply').click();
  await expect.poll(async () => table.locator('tbody tr').count()).toBeLessThan(all);
  expect(await table.locator('tbody tr:not([data-kind="download"])').count()).toBe(0);
  // Receipts: there are none.
  await page.getByLabel('Art des Zugriffs').selectOption('');
  await page.getByLabel('Worauf').selectOption('receipt');
  await page.getByTestId('access-apply').click();
  await expect(page.getByTestId('access-empty')).toBeVisible();
  await page.getByLabel('Worauf').selectOption('document');
  await page.getByTestId('access-apply').click();
  await expect(table.locator('tbody tr').first()).toBeVisible();
  // Person: me; a period in the future: nothing; from today on: the rows are back.
  await page.getByLabel('Wer', { exact: true }).selectOption('me');
  await page.getByTestId('access-apply').click();
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const dotted = (iso: string): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  const inTwoDays = new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10);
  await page.getByLabel('Zeitraum', { exact: true }).selectOption('custom');
  await page.getByLabel('Zeitraum von').fill(dotted(inTwoDays));
  await page.getByLabel('Zeitraum von').press('Enter');
  await expect(page).toHaveURL(/period=custom/u);
  await expect(page.getByTestId('filtered-empty')).toBeVisible();
  await page.getByLabel('Zeitraum von').fill(dotted(new Date().toISOString().slice(0, 10)));
  await page.getByLabel('Zeitraum von').press('Enter');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  // The agent that will be connected later reads nothing yet: its filter value cannot match.
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(table.locator('tbody tr').first()).toBeVisible();
  await expect(page).not.toHaveURL(/period=/u);
  await expect(page.getByTestId('access-more')).toHaveCount(0);
});

test('an agent: reopening and a change of the policy wait for a person, the previews say what would happen, and the activity links to the invoice', async ({ browser }) => {
  // The policy back to the default first, so that an invoice nothing has left can be reopened.
  await owner.command('invoice_policy.set', { policy: 'until_released' });
  ids['f'] = await issue('Agentenrechnung', 15_000);
  agent = await connectAgent(browser, harness, owner, ['invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read']);
  const held = await agent.call('invoice.reopen', { id: ids['f'], reason: 'Tippfehler im Text' });
  expect(held['status']).toBe('confirmation_required');
  expect((await detail(ids['f'] as string)).document.reopened).toBe(false);
  const policyHeld = await agent.call('invoice_policy.set', { policy: 'with_warning' });
  expect(policyHeld['status']).toBe('confirmation_required');

  await page.goto('/approvals');
  const reopenCard = page.locator('[data-pending-id]').filter({ hasText: 'Rechnung wieder öffnen' });
  await expect(reopenCard.getByRole('heading', { level: 2, name: 'Rechnung wieder öffnen' })).toBeVisible();
  const preview = reopenCard.getByTestId('invoice-reopen-preview');
  await expect(preview).toContainText(`${YEAR}-`);
  await expect(reopenCard.getByRole('region', { name: 'Begründung des Agenten' })).toContainText('Tippfehler im Text');
  await expect(preview).toContainText('Bis zur Herausgabe');
  await expect(preview).toContainText(/180,00\s€/u);
  const policyCard = page.locator('[data-pending-id]').filter({ hasText: 'Einstellung zum Ändern von Rechnungen ändern' });
  await expect(policyCard.getByTestId('policy-preview')).toContainText('Mit Warnung');
  await expect(policyCard.getByTestId('policy-preview')).toContainText('Bis zur Herausgabe');
  await captureScreen(page, '111-approval-reopen');
  await reopenCard.getByRole('button', { name: 'Freigeben: Rechnung wieder öffnen' }).click();
  await expect(page.getByText('Freigegeben und ausgeführt: Rechnung wieder öffnen.')).toBeVisible();
  expect((await detail(ids['f'] as string)).document.reopened).toBe(true);
  // The policy stays as it is until a person releases it; here it is released as well.
  await policyCard.getByRole('button', { name: /Freigeben: / }).click();
  await expect(page.getByText(/Freigegeben und ausgeführt: /u).first()).toBeVisible();
  expect((await detail(ids['f'] as string)).policy).toBe('with_warning');

  await page.goto('/agents');
  await page.locator('[data-grant-id] h2 button').first().click();
  await page.getByRole('button', { name: 'Aktivität anzeigen' }).click();
  await expect(page.getByRole('link', { name: 'Rechnung ansehen' }).first()).toHaveAttribute('href', new RegExp(`/invoices/${ids['f']}$`, 'u'));
  // The agent cannot restore without a person either; the person puts the invoice back.
  const restoreHeld = await agent.call('invoice.reopen.cancel', { id: ids['f'] });
  expect(restoreHeld['status']).toBe('confirmation_required');
});

test('keyboard only: from the invoice to "Wieder öffnen", the dialog, the revision menu and the policy radios', async () => {
  // The reopened agent invoice is an editor: put it back first, then take a plain issued invoice.
  await owner.command('invoice.reopen.cancel', { id: ids['f'] });
  const id = await issue('Tastatur', 7000);
  await page.goto(`/invoices/${id}`);
  await expect(page.getByTestId('reopen-invoice')).toBeEnabled();
  await page.getByTestId('reopen-invoice').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('reopen-invoice')).toBeFocused();
  await page.getByTestId('view-revision-1').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').locator('canvas').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto('/settings/company');
  await page.getByTestId('policy-with_warning').getByRole('radio').focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('policy-until_released').getByRole('radio')).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('policy-save')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('Einstellung ändern?');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await owner.command('invoice_policy.set', { policy: 'until_released' }).catch(() => undefined);
});

test('phone: the issued invoice with its revisions and protocol, the policy and the access log fit at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/invoices/${ids['a']}`);
  await expect(page.getByTestId('revisions')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-112-invoice-revisions');
  await page.goto(`/invoices/${ids['d']}`);
  await page.getByTestId('reopen-invoice').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-113-reopen-dialog', { fullPage: false });
  await page.getByRole('dialog').getByTestId('confirm-reopen').click();
  await expect(page.getByTestId('reopen-banner')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-114-reopened-editor');
  await page.goto('/settings/company');
  await expect(page.getByTestId('invoice-policy')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.goto('/settings/access-log');
  await expect(page.getByTestId('access-table')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await expectAccessible(page, 'access log on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});
