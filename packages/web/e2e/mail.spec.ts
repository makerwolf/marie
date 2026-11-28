/**
 * Sending an invoice by e-mail in a real browser against the real server: the mail server settings are saved in the screen,
 * an invoice is issued through commands and sent from the dialog. The server writes the mail as an .eml file (MARIE_MAIL_CAPTURE_DIR
 * behaviour: nothing connects anywhere), which the test reads.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let captureDirectory: string;
let invoiceId = '';
let invoiceNumber = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  captureDirectory = await mkdtemp(join(tmpdir(), 'marie-mail-'));
  harness = await startHarness({ mailCaptureDirectory: captureDirectory });
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Kundin Moser GmbH', email: 'moser@kunde.example', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, lines: [{ description: 'Beratung', unitPrice: 10_000 }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  invoiceId = draft.id;
  invoiceNumber = (await owner.command<{ document: { number: string } }>('invoice.get', { id: draft.id })).document.number;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await rm(captureDirectory, { recursive: true, force: true });
});

test('without settings the dialog points to the settings; saving them in the screen makes sending possible', async () => {
  await page.goto(`/invoices/${invoiceId}`);
  await expect(page.getByTestId('deliveries-none')).toBeVisible();
  await page.getByTestId('send-document').click();
  await expect(page.getByTestId('send-setup-link')).toBeVisible();
  await page.getByTestId('send-setup-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'E-Mail-Versand' })).toBeVisible();
  await page.getByLabel('Server', { exact: true }).fill('127.0.0.1');
  await page.getByLabel('Port').fill('2525');
  await page.getByLabel('Verschlüsselung').selectOption('none');
  await page.getByLabel('Absendername').fill('Muster Beratung');
  await page.getByLabel('Absenderadresse', { exact: true }).fill('office@muster.example');
  await page.getByTestId('mail-save').click();
  await expect(page.getByText('Die Einstellungen sind gespeichert.')).toBeVisible();
});

test('the invoice is sent from the dialog: one .eml with the recipient and the PDF, and the delivery shows on the page', async () => {
  await page.goto(`/invoices/${invoiceId}`);
  await page.getByTestId('send-document').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('send-to')).toHaveValue('moser@kunde.example');
  await expect(dialog.getByTestId('send-attachment')).toContainText(`${invoiceNumber}.pdf`);
  for (const box of await dialog.getByTestId('send-warnings').getByRole('checkbox').all()) await box.check();
  await dialog.getByTestId('confirm-send').click();
  await expect(dialog).toBeHidden();
  const table = page.getByTestId('deliveries');
  await expect(table).toContainText('moser@kunde.example');
  await expect(table).toContainText('Sie');

  const files = (await readdir(captureDirectory)).filter((name) => name.endsWith('.eml'));
  expect(files).toHaveLength(1);
  const eml = await readFile(join(captureDirectory, files[0] as string), 'latin1');
  expect(eml).toContain('moser@kunde.example');
  expect(eml).toMatch(/application\/pdf/u);
  expect(eml).toContain(`${invoiceNumber}.pdf`);
});
