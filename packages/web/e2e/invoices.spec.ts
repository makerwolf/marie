/**
 * Outgoing invoices in a real browser against the real server: Meine Firma and the number series, contacts (with the business
 * flag), a draft with several rates and a discount, the validation panel (an error fixed, a warning acknowledged), the live
 * preview, issuing with the number announced, the PDF (a download that is a PDF and is in the access log), a partial and a rest
 * payment with posted entries, the VAT period with its drill-down to the invoice, an EU business customer, a customer without
 * a verified rule, cancellation (of an unpaid invoice, refused for a paid one), copying, an agent's held `invoice.issue`, a
 * keyboard-only pass and a phone. Its own server and database.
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

const now = new Date();
const YEAR = now.getFullYear();
const MONTH = now.getMonth() + 1;

const noOverflow = (target: Page): Promise<boolean> => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const tabsTo = async (target: Page, matches: (name: string) => boolean, limit = 80): Promise<void> => {
  const seen: string[] = [];
  for (let step = 0; step < limit; step += 1) {
    await target.keyboard.press('Tab');
    const name = await target.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return '';
      return (element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
    });
    seen.push(name.slice(0, 30));
    if (matches(name)) return;
  }
  throw new Error(`The keyboard never reached the element. It visited: ${seen.join(' | ')}`);
};

interface Measured {
  display: string;
  rowDisplay: string;
  clippedInputs: string[];
  clippedSelects: string[];
  amountLines: number;
  clippedAmounts: string[];
  descShare: number;
  pageOverflow: boolean;
  columns: Record<string, number>;
}

/** What the positions look like right now: which layout, whether any input or select clips its current value, how many lines an amount takes. */
async function measureLines(target: Page): Promise<Measured> {
  return target.evaluate(() => {
    const table = document.querySelector('[data-testid="invoice-lines"]') as HTMLElement;
    const row = table.querySelector('tbody tr[data-line-index]') as HTMLElement;
    const canvas = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    const clippedInputs: string[] = [];
    const clippedSelects: string[] = [];
    for (const input of Array.from(table.querySelectorAll<HTMLInputElement>('input.input'))) {
      if (input.offsetParent === null) continue;
      // The text against the room inside the box (Chromium reports an input's scrollWidth and clientWidth against different boxes).
      const style = getComputedStyle(input);
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = input.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      const width = canvas.measureText(input.value).width;
      if (width > room + 0.5) clippedInputs.push(`${input.id}: "${input.value}" ${Math.round(width)} > ${Math.round(room)}`);
    }
    for (const select of Array.from(table.querySelectorAll<HTMLSelectElement>('select'))) {
      if (select.offsetParent === null) continue;
      const style = getComputedStyle(select);
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const text = select.selectedOptions[0]?.text ?? '';
      const width = canvas.measureText(text).width;
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (width > room + 0.5) clippedSelects.push(`${select.id}: "${text}" ${Math.round(width)} > ${Math.round(room)}`);
    }
    const clippedAmounts: string[] = [];
    let amountLines = 0;
    for (const cell of Array.from(table.querySelectorAll<HTMLElement>('[data-testid^="line-result-"]'))) {
      // The lines of the text that is shown: every text node outside the visually hidden words, by the top of its boxes.
      const tops = new Set<number>();
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.parentElement?.closest('.visually-hidden') || (node.textContent ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of Array.from(range.getClientRects())) if (rect.width > 0 && rect.height >= 8) tops.add(Math.round(rect.top / 3));
      }
      amountLines = Math.max(amountLines, tops.size);
      const cellBox = cell.closest('td') as HTMLElement;
      for (const child of Array.from(cell.children)) if ((child as HTMLElement).scrollWidth > cellBox.clientWidth - parseFloat(getComputedStyle(cellBox).paddingLeft) - parseFloat(getComputedStyle(cellBox).paddingRight) + 0.5) clippedAmounts.push(`${child.textContent} ${(child as HTMLElement).scrollWidth} > ${cellBox.clientWidth}`);
    }
    const columns: Record<string, number> = {};
    const headers = Array.from(table.querySelectorAll<HTMLElement>('thead th'));
    if (getComputedStyle(table).display === 'table') headers.forEach((th, index) => (columns[th.textContent?.trim() || `col${index}`] = Math.round(th.getBoundingClientRect().width)));
    const desc = row.querySelector('td:nth-child(2)') as HTMLElement;
    return {
      display: getComputedStyle(table).display,
      rowDisplay: getComputedStyle(row).display,
      clippedInputs,
      clippedSelects,
      amountLines,
      clippedAmounts,
      descShare: Math.round((desc.getBoundingClientRect().width / table.getBoundingClientRect().width) * 100) / 100,
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
      columns,
    };
  });
}

/** The page canvas of the preview is never wider than the box it is drawn in, and nothing between them scrolls sideways. */
async function previewFits(target: Page): Promise<{ canvas: number; box: number }> {
  return target.evaluate(() => {
    const canvas = document.querySelector('#invoice-pane-preview canvas') as HTMLCanvasElement | null;
    const pane = document.querySelector('#invoice-pane-preview') as HTMLElement | null;
    if (canvas === null || pane === null) throw new Error('no preview canvas');
    let box = pane.clientWidth;
    for (let element: HTMLElement | null = canvas.parentElement; element !== null && element !== pane.parentElement; element = element.parentElement) {
      if (element.scrollWidth > element.clientWidth + 1) throw new Error(`${element.className} scrolls sideways: ${element.scrollWidth} > ${element.clientWidth}`);
      box = Math.min(box, element.clientWidth);
    }
    return { canvas: canvas.getBoundingClientRect().width, box };
  });
}

/** Waits until the editor says "Gespeichert" and the totals are the server's. */
async function saved(target: Page): Promise<void> {
  await expect(target.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
}

async function addLine(target: Page, index: number, line: { description: string; quantity?: string; unit?: string; price: string; discount?: string; taxCode?: string }): Promise<void> {
  await target.getByTestId('add-line').click();
  await target.locator(`#line-${index}-description`).fill(line.description);
  if (line.quantity !== undefined) await target.locator(`#line-${index}-quantity`).fill(line.quantity);
  if (line.unit !== undefined) await target.locator(`#line-${index}-unit`).selectOption(line.unit);
  await target.locator(`#line-${index}-price`).fill(line.price);
  if (line.discount !== undefined) {
    await target.locator(`#line-${index}-discountMode`).selectOption('percent');
    await target.locator(`#line-${index}-discount`).fill(line.discount);
  }
  if (line.taxCode !== undefined) await target.locator(`#line-${index}-taxCode`).selectOption(line.taxCode);
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: harness.origin });
});

test.afterAll(async () => {
  await agent?.close();
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('navigation: twelve areas in three groups, and "Meine Firma" under Einstellungen', async () => {
  await page.goto('/journal');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(nav.getByRole('link')).toHaveCount(12);
  const names = await nav.getByRole('link').allTextContents();
  expect(names.map((name) => name.trim())).toEqual(['Übersicht', 'Belege', 'Bank', 'Rechnungen', 'Angebote', 'Freigaben', 'Journal', 'Anlagen', 'Umsatzsteuer', 'Kontakte', 'Agenten', 'Einstellungen']);
  await nav.getByRole('link', { name: 'Einstellungen' }).click();
  await page.getByTestId('company-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Meine Firma' })).toBeVisible();
});

test('Meine Firma: the data printed on invoices, format hints that never say "valid", and the number series with the server warning', async () => {
  await page.goto('/settings/company');
  const form = page.getByTestId('company-form');
  await expect(form.getByText('Diese Daten stehen auf Ihren Rechnungen')).toBeVisible();
  await expect(form).toContainText('eingefroren');
  await expect(form).toContainText('Es sind noch keine Firmendaten erfasst');
  await form.getByLabel('Name laut Firmenbuch oder Gewerbe').fill('Muster Beratung GmbH');
  await form.getByLabel('Straße und Hausnummer').fill('Hauptstraße 12');
  await form.getByLabel('Postleitzahl').fill('1010');
  await form.getByLabel('Ort', { exact: true }).fill('Wien');
  await form.getByLabel('UID-Nummer').fill('ATU1234');
  await expect(form.getByTestId('identifier-hint').first()).toContainText('Format nicht erkannt');
  await form.getByLabel('UID-Nummer').fill('ATU12345678');
  await expect(form.getByTestId('identifier-hint').first()).toContainText('Format geprüft.');
  await expect(form).not.toContainText(/\bgültig\b/u);
  await form.getByLabel('Steuernummer').fill('12 345/6789');
  await form.getByLabel('Kontoinhaber').fill('Muster Beratung GmbH');
  await form.getByLabel('IBAN').fill('AT611904300234573201');
  await form.getByLabel('BIC').fill('BKAUATWW');
  await form.getByLabel('E-Mail-Adresse').fill('office@muster.example');
  await form.getByLabel('Firmenbuchnummer').fill('FN 123456 a');
  await form.getByLabel('Zahlungsziel in Tagen').fill('14');
  await form.getByLabel('Fußzeile der Rechnung').fill('Vielen Dank für Ihren Auftrag.');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByText('Gespeichert.')).toBeVisible();

  const sequences = page.getByTestId('sequences');
  await expect(sequences.locator('[data-scope="invoice"]')).toContainText('{YYYY}-{seq:4}');
  await expect(sequences.locator('[data-scope="cancellation"]')).toContainText('ST-{YYYY}-{seq:4}');
  await captureScreen(page, '70-company');

  await sequences.locator('[data-scope="invoice"]').getByRole('button', { name: 'Ändern' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('sequence-warning')).toContainText('lückenlos');
  await dialog.getByLabel('Muster').fill('RE-{YYYY}-{seq:5}');
  await expect(dialog.getByTestId('sequence-example')).toContainText(`RE-${YEAR}-00001`);
  await dialog.getByLabel('Muster').fill('{seq:4}');
  await expect(dialog.getByTestId('sequence-example')).toContainText('jährlichem Neubeginn');
  await dialog.getByLabel('Muster').fill('{YYYY}-{seq:4}');
  await expect(dialog.getByTestId('sequence-example')).toContainText(`${YEAR}-0001`);
  await captureScreen(page, '71-sequence-dialog', { fullPage: false });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
});

test('contacts: a company without an address, a sole proprietor (a person who is a business), search and filters, archive', async () => {
  await page.goto('/contacts');
  await expect(page.getByText('Keine Kontakte gefunden')).toBeVisible();
  await page.getByRole('link', { name: 'Neuer Kontakt' }).first().click();
  const form = page.getByTestId('contact-form');
  await form.getByLabel('Name', { exact: true }).fill('Kundin Moser GmbH');
  await form.getByLabel('UID-Nummer').fill('ATU99999999');
  await expect(form.getByTestId('identifier-hint')).toContainText('Format geprüft.');
  await captureScreen(page, '72-contact-form');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kundin Moser GmbH' })).toBeVisible();
  ids['moser'] = page.url().split('/').pop() as string;

  // A sole proprietor: a person, and a business.
  await page.goto('/contacts/new');
  const person = page.getByTestId('contact-form');
  await person.getByRole('radio', { name: 'Person' }).check();
  await expect(person.getByRole('checkbox', { name: /Handelt als Unternehmer/u })).not.toBeChecked();
  await person.getByRole('checkbox', { name: /Handelt als Unternehmer/u }).check();
  await person.getByLabel('Name', { exact: true }).fill('Huber Einzelunternehmen');
  await person.getByLabel('Straße und Hausnummer').fill('Dorfplatz 1');
  await person.getByLabel('Postleitzahl').fill('5020');
  await person.getByLabel('Ort', { exact: true }).fill('Salzburg');
  await person.getByRole('checkbox', { name: /Einverständnis zu elektronischen Rechnungen/u }).check();
  await person.getByLabel('Einverständnis seit').fill('1.11.2026');
  await person.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Huber Einzelunternehmen' })).toBeVisible();
  await page.reload();
  const reloaded = page.getByTestId('contact-form');
  await expect(reloaded.getByRole('radio', { name: 'Person' })).toBeChecked();
  await expect(reloaded.getByRole('checkbox', { name: /Handelt als Unternehmer/u })).toBeChecked();
  await expect(reloaded.getByLabel('Einverständnis seit')).toHaveValue('01.11.2026');
  ids['huber'] = page.url().split('/').pop() as string;
  const stored = await owner.command<{ contact: { isBusiness: boolean; kind: string } }>('contact.get', { id: ids['huber'] });
  expect(stored.contact).toMatchObject({ kind: 'person', isBusiness: true });

  // Customers in other countries, through the API (the form is covered above).
  const berlin = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Berliner Beratung GmbH', addressLine1: 'Unter den Linden 1', postalCode: '10117', city: 'Berlin', country: 'DE', vatId: 'DE123456789', isCustomer: true, defaultLanguage: 'en' });
  const zurich = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Zürcher AG', addressLine1: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH', isCustomer: true });
  await owner.command('contact.create', { kind: 'company', name: 'Lieferant Wolf OG', city: 'Graz', country: 'AT', isCustomer: false, isSupplier: true });
  ids['berlin'] = berlin.contact.id;
  ids['zurich'] = zurich.contact.id;

  await page.goto('/contacts');
  const table = page.getByTestId('contact-table');
  await expect(table.getByRole('row')).toHaveCount(6);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('ATU9999');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText('Kundin Moser GmbH');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');
  await page.getByRole('radio', { name: 'Lieferanten' }).check();
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('radio', { name: 'Alle' }).check();
  await captureScreen(page, '73-contacts');
  await table.getByRole('button', { name: 'Lieferant Wolf OG archivieren' }).click();
  await expect(table.getByRole('row')).toHaveCount(5);
  await page.getByLabel('Archivierte anzeigen').check();
  await expect(table).toContainText('archiviert');
});

test('a draft: several rates and a discount, the server computes, the validation shows an error that is fixed and a warning that is acknowledged, the preview is live', async () => {
  await page.goto('/invoices');
  await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
  await page.getByTestId('new-invoice').click();
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['draft'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('tax-suggestion')).toContainText('Normalsteuersatz');

  await addLine(page, 0, { description: 'Beratung Projektphase 1', quantity: '1,5', unit: 'hour', price: '120,00', discount: '10' });
  await saved(page);
  await expect(page.getByTestId('line-result-0')).toContainText(/Netto 162,00\s€/u);
  await addLine(page, 1, { description: 'Reisekosten', quantity: '3', price: '33,33' });
  await addLine(page, 2, { description: 'Fachbuch', price: '50,00', taxCode: 'AT:vat.reduced_10' });
  await addLine(page, 3, { description: 'Projektpauschale', unit: 'flat', price: '10.000,00' });
  await saved(page);
  // Net 10 311,99; 20 % group 10 261,99 with 2 052,40 tax; 10 % group 50,00 with 5,00 tax; gross 12 369,39.
  await expect(page.getByTestId('total-gross')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Netto 10\.261,99\s€, Steuer 2\.052,40\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Netto 50,00\s€, Steuer 5,00\s€/u);
  await expect(page.getByTestId('line-result-1')).toContainText(/Netto 99,99\s€/u);

  // The preview is the server's PDF, drawn by the viewer; at 1280 px it is hidden until it is asked for.
  await expect(page.locator('#invoice-pane-preview')).toHaveCount(0);
  await page.getByTestId('toggle-preview').click();
  const preview = page.locator('#invoice-pane-preview');
  await expect(preview.locator('canvas').first()).toBeVisible();
  await page.getByTestId('toggle-preview').click();
  await expect(preview).toHaveCount(0);

  // An error: the customer has no address.
  const panel = page.getByTestId('validation-panel');
  await expect(panel.locator('[data-severity="error"]').first()).toContainText(/Anschrift/u);
  await expect(page.getByTestId('open-issue')).toBeDisabled();
  await expect(page.getByTestId('issue-reason')).toContainText('verhindert');
  await panel.locator('[data-severity="error"]').first().getByText('Rechtsgrundlage').click();
  await expect(panel.locator('[data-severity="error"]').first()).toContainText('§ 11');
  await captureScreen(page, '74-invoice-editor-errors');
  await panel.locator('[data-severity="error"]').first().getByRole('link', { name: 'Zum Kontakt' }).click();
  const contact = page.getByTestId('contact-form');
  await contact.getByLabel('Straße und Hausnummer').fill('Ringstraße 5');
  await contact.getByLabel('Postleitzahl').fill('4020');
  await contact.getByLabel('Ort', { exact: true }).fill('Linz');
  await contact.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.').first()).toBeVisible();
  await page.goto(`/invoices/${ids['draft']}`);
  await expect(page.getByTestId('validation-panel').locator('[data-severity="error"]')).toHaveCount(0);

  // A warning: the supply is long ago. It must be acknowledged before issuing.
  await page.locator('#invoice-serviceFrom').fill('1.1.2026');
  await saved(page);
  const warning = page.getByTestId('validation-panel').locator('[data-severity="warning"]').first();
  await expect(warning).toContainText(/sechs Monaten|Monate/u);
  await expect(page.getByTestId('open-issue')).toBeDisabled();
  await expect(page.getByTestId('issue-reason')).toContainText('Kenntnisnahme');
  await warning.getByRole('checkbox', { name: 'Zur Kenntnis genommen' }).check();
  await expect(page.getByTestId('open-issue')).toBeEnabled();
  // The positions scroll under the sticky page header and the sticky bar; a half-covered row fails the
  // target-size check. Put the end of the table into the middle of the window, clear of both.
  await captureScreen(page, '75-invoice-editor', {
    settle: () => page.getByTestId('add-line').evaluate((element) => element.scrollIntoView({ block: 'center' })),
  });
});

test('the editor uses the whole work area: the positions are a table where the form pane allows it, nothing clips, the preview fits, the divider moves by keyboard', async () => {
  const long = await owner.command<{ id: string }>('invoice.draft.create', {
    contactId: ids['moser'],
    lines: [
      { description: 'Beratung Projektphase 1 mit einer längeren Beschreibung, die umbrechen darf', quantity: '12,5', unit: 'hour', unitPrice: 12_345_678, discountBp: 1000 },
      { description: 'Fahrt', quantity: '120', unit: 'km', unitPrice: 85 },
      { description: 'Pauschale', unit: 'flat', unitPrice: 123_456_789 },
      { description: 'Fachbuch', unit: 'piece', unitPrice: 5000, taxCodeKey: 'AT:vat.reduced_10' },
    ],
  });
  ids['long'] = long.id;
  // The same positions with everyday amounts: the description keeps its share of the table, the amount fits on two lines everywhere.
  const typical = await owner.command<{ id: string }>('invoice.draft.create', {
    contactId: ids['moser'],
    lines: [
      { description: 'Beratung Projektphase 1 mit einer längeren Beschreibung, die umbrechen darf', quantity: '12,5', unit: 'hour', unitPrice: 12_000, discountBp: 1000 },
      { description: 'Fahrt', quantity: '120', unit: 'km', unitPrice: 85 },
      { description: 'Pauschale', unit: 'flat', unitPrice: 1_000_000 },
      { description: 'Fachbuch', unit: 'piece', unitPrice: 5000, taxCodeKey: 'AT:vat.reduced_10' },
    ],
  });
  ids['typical'] = typical.id;
  const modes: Record<string, Measured> = {};
  const open = async (width: number, height: number, preview: 'on' | 'off', draft = 'long'): Promise<void> => {
    await page.setViewportSize({ width, height });
    await page.goto(`/invoices/${ids[draft]}`);
    await page.evaluate((value) => localStorage.setItem('marie.invoice.preview', value), preview);
    await page.reload();
    await expect(page.getByTestId('invoice-lines')).toBeVisible();
    await expect(page.getByTestId('line-result-0')).toContainText(/\d/u, { timeout: 15_000 });
    await saved(page);
  };
  for (const width of [1280, 1440, 1920]) {
    for (const preview of ['off', 'on'] as const) {
      await open(width, 900, preview);
      const mode = await page.locator('[data-mode]').first().getAttribute('data-mode');
      if (mode === 'tabs') await page.getByRole('tab', { name: 'Rechnung' }).click();
      const measured = await measureLines(page);
      modes[`${width}-${preview}-${mode}`] = measured;
      const label = `${width} px, preview ${preview} (${mode})`;
      expect(measured.clippedInputs, `inputs clip at ${label} ${JSON.stringify(measured.columns)}`).toEqual([]);
      expect(measured.clippedSelects, `selects clip at ${label}`).toEqual([]);
      if (measured.display === 'table') expect(measured.clippedAmounts, `amount text clips at ${label}`).toEqual([]);
      expect(measured.pageOverflow, `page scrolls sideways at ${label}`).toBe(false);
      // The editor has the whole work area: no centred, width-capped column (the form is wider than 72 rem when the window allows).
      const sheet = (await page.locator('[data-testid="invoice-bar"]').boundingBox())?.width ?? 0;
      if (width >= 1920 && preview === 'off') expect(sheet, 'the bar spans the work area').toBeGreaterThan(1500);
      // A table wherever the form pane is at least 56 rem; two lines per position below that; never a card at these widths.
      if (width === 1920 || preview === 'off') expect(measured.display, `table at ${label}`).toBe('table');
      expect(measured.rowDisplay === 'table-row' || measured.rowDisplay === 'grid', `no card layout at ${label}`).toBe(true);
      if (measured.display === 'table') expect(measured.descShare, `description share at ${label}`).toBeGreaterThanOrEqual(0.17);
      if (measured.display === 'table') expect(measured.amountLines, `amount lines at ${label}`).toBeLessThanOrEqual(2);
      // Everyday amounts: more room for the description and two lines for an amount in every layout.
      await open(width, 900, preview, 'typical');
      if ((await page.locator('[data-mode]').first().getAttribute('data-mode')) === 'tabs') await page.getByRole('tab', { name: 'Rechnung' }).click();
      const everyday = await measureLines(page);
      modes[`${width}-${preview}-${mode}-typical`] = everyday;
      expect(everyday.clippedInputs, `typical: inputs clip at ${label}`).toEqual([]);
      expect(everyday.clippedSelects, `typical: selects clip at ${label}`).toEqual([]);
      expect(everyday.clippedAmounts, `typical: amount text clips at ${label}`).toEqual([]);
      expect(everyday.amountLines, `typical: amount lines at ${label}`).toBeLessThanOrEqual(2);
      if (everyday.display === 'table') expect(everyday.descShare, `typical: description share at ${label}`).toBeGreaterThanOrEqual(width === 1280 ? 0.22 : 0.28);
      await open(width, 900, preview, 'long');
      if (mode === 'tabs') await page.getByRole('tab', { name: 'Rechnung' }).click();
      if (mode === 'split') {
        const pane = await page.locator('#invoice-pane-form').boundingBox();
        expect(pane?.width ?? 0, `form pane at ${label}`).toBeGreaterThanOrEqual(738);
      }
      if (preview === 'on') {
        if (mode === 'tabs') await page.getByRole('tab', { name: 'Vorschau' }).click();
        await expect(page.locator('#invoice-pane-preview canvas').first()).toBeVisible();
        await page.waitForTimeout(600);
        const fit = await previewFits(page);
        expect(fit.canvas, `preview canvas at ${label}`).toBeLessThanOrEqual(fit.box + 1);
        if (mode === 'tabs') await page.getByRole('tab', { name: 'Rechnung' }).click();
      }
      // Full-height screenshots with the bar at the real bottom of the page: the window is made as tall as the page.
      {
        const tall = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width, height: Math.min(tall + 40, 3000) });
        await page.waitForTimeout(300);
        await captureScreen(page, `92-invoice-editor-${width}-preview-${preview}`, { fullPage: false });
      }
    }
  }
  console.log('EDITOR-MEASUREMENTS', JSON.stringify(modes));

  // At 1920 px with the preview: a table beside the preview, the divider moves by keyboard within its limits, and the place is remembered.
  await open(1920, 1000, 'on');
  expect(await page.locator('[data-mode]').first().getAttribute('data-mode')).toBe('split');
  const divider = page.getByTestId('split-divider');
  await divider.focus();
  const before = Number(await divider.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const after = Number(await divider.getAttribute('aria-valuenow'));
  expect(after).toBeLessThan(before);
  await page.keyboard.press('Home');
  const lowest = Number(await divider.getAttribute('aria-valuenow'));
  expect(lowest).toBeGreaterThanOrEqual(Number(await divider.getAttribute('aria-valuemin')));
  // The form never drops below the width at which the positions stay a table or two lines.
  expect((await page.locator('#invoice-pane-form').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(738);
  await page.keyboard.press('End');
  // The page is fitted again once the pane has its new width.
  await page.waitForTimeout(800);
  const preview = await previewFits(page);
  expect(preview.canvas).toBeLessThanOrEqual(preview.box + 1);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  const stored = Number(await divider.getAttribute('aria-valuenow'));
  await page.reload();
  expect(Number(await page.getByTestId('split-divider').getAttribute('aria-valuenow'))).toBe(stored);
  await page.evaluate(() => localStorage.removeItem('marie.invoice.split'));

  // The key `p` and the button hide and show the preview; the choice is remembered.
  await open(1920, 1000, 'on');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('p');
  await expect(page.locator('#invoice-pane-preview')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#invoice-pane-preview')).toHaveCount(0);
  await page.getByTestId('toggle-preview').click();
  await expect(page.locator('#invoice-pane-preview canvas').first()).toBeVisible();

  // Row actions: the "…" menu is a menu button that the keyboard opens; remove and duplicate are in it, and the shortcuts work.
  await open(1280, 900, 'off');
  const count = await page.locator('tr[data-line-index]').count();
  await page.getByRole('button', { name: 'Weitere Aktionen für Position 2' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Position 2 duplizieren' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('tr[data-line-index]')).toHaveCount(count + 1);
  await page.getByRole('button', { name: 'Weitere Aktionen für Position 3' }).click();
  await page.getByRole('menuitem', { name: 'Position 3 entfernen' }).click();
  await expect(page.locator('tr[data-line-index]')).toHaveCount(count);
  await page.getByRole('button', { name: 'Weitere Aktionen für Position 1' }).click();
  await page.getByRole('menuitem', { name: 'Einzelheiten' }).click();
  await expect(page.locator('#line-0-account')).toBeVisible();
  await saved(page);

  // A row that cannot be saved yet (no description) comes back after leaving the page, with a note.
  await page.getByTestId('add-line').click();
  const index = await page.locator('[data-line-index]').count();
  await page.locator(`#line-${index - 1}-price`).fill('25,00');
  await page.goto('/invoices');
  await page.goto(`/invoices/${ids['long']}`);
  await expect(page.getByTestId('restored-rows')).toBeVisible();
  await expect(page.locator(`#line-${index - 1}-price`)).toHaveValue('25,00');
  await page.getByRole('button', { name: `Weitere Aktionen für Position ${index}` }).click();
  await page.getByRole('menuitem', { name: `Position ${index} entfernen` }).click();
  await saved(page);
  await page.goto('/invoices');
  await page.goto(`/invoices/${ids['long']}`);
  await expect(page.getByTestId('restored-rows')).toHaveCount(0);
  await owner.command('invoice.draft.discard', { id: ids['long'] });
  await owner.command('invoice.draft.discard', { id: ids['typical'] });
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('issue: the dialog shows the number the server announces, and the invoice gets exactly that; the PDF is a PDF and its download is in the access log', async () => {
  await page.goto(`/invoices/${ids['draft']}`);
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
  await page.getByTestId('validation-panel').locator('[data-severity="warning"]').first().getByRole('checkbox').check();
  await page.getByTestId('open-issue').click();
  const dialog = page.getByRole('dialog');
  const announced = (await dialog.getByTestId('issue-number').textContent()) as string;
  expect(announced).toBe(`${YEAR}-0001`);
  await expect(dialog).toContainText('Kundin Moser GmbH');
  await expect(dialog).toContainText('Ringstraße 5');
  await expect(dialog).toContainText(/12\.369,39\s€/u);
  await expect(dialog.getByTestId('issue-acknowledged')).toBeVisible();
  await expect(dialog).toContainText('Danach lässt sich nichts mehr ändern');
  await captureScreen(page, '76-issue-dialog', { fullPage: false });
  await dialog.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: announced })).toBeVisible();
  ids['invoice'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('issued-gross')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/12\.369,39\s€/u);
  await expect(page.getByText('Diese Angaben sind eingefroren')).toBeVisible();
  await expect(page.getByTestId('open-issue')).toHaveCount(0);

  const logged = async (): Promise<number> => (await owner.command<{ entries: { documentId?: string | null }[] }>('file_access.list', {})).entries.filter((entry) => entry.documentId === ids['invoice']).length;
  const before = await logged();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-pdf').click()]);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(download.suggestedFilename()).toBe(`${announced}.pdf`);
  expect(await logged()).toBeGreaterThan(before);
  await expect(page.locator('canvas').first()).toBeVisible();
  await captureScreen(page, '77-invoice-issued');
});

test('payments: a partial payment and the rest are booked and posted, an over-payment is refused, the status follows, the journal and the VAT period lead back to the invoice', async () => {
  await page.goto(`/invoices/${ids['invoice']}`);
  await page.getByTestId('record-payment').click();
  let dialog = page.getByRole('dialog');
  // Pre-filled with what is open.
  await expect(dialog.getByLabel('Betrag')).toHaveValue('12369,39');
  await dialog.getByLabel('Betrag').fill('5.000,00');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await expect(dialog.getByRole('heading', { name: 'Die Buchung der Zahlung' })).toBeVisible();
  await expect(dialog).toContainText(/5\.000,00\s€/u);
  await captureScreen(page, '78-payment-preview', { fullPage: false });
  await dialog.getByTestId('post-payment').click();
  await expect(dialog.getByRole('heading', { name: 'Zahlung gebucht' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.getByText('Teilweise bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-paid')).toContainText(/5\.000,00\s€/u);
  await expect(page.getByTestId('issued-open')).toContainText(/7\.369,39\s€/u);

  // More than is open is refused, with the draft nowhere.
  await page.getByTestId('record-payment').click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Betrag')).toHaveValue('7369,39');
  await dialog.getByLabel('Betrag').fill('8.000,00');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await expect(dialog.getByRole('alert')).toContainText('mehr, als auf dieser Rechnung noch offen ist');
  await dialog.getByLabel('Betrag').fill('7.369,39');
  await dialog.getByRole('button', { name: 'Weiter zur Vorschau' }).click();
  await dialog.getByTestId('post-payment').click();
  await expect(dialog.getByRole('heading', { name: 'Zahlung gebucht' })).toBeVisible();
  await dialog.getByRole('link', { name: 'Buchung im Journal ansehen' }).click();

  // The entry leads back to the invoice.
  await expect(page.getByTestId('entry-invoice-link')).toBeVisible();
  await captureScreen(page, '79-entry-of-invoice');
  await page.getByTestId('entry-invoice-link').click();
  await expect(page.getByText('Bezahlt').first()).toBeVisible();
  await expect(page.getByTestId('issued-open')).toContainText(/0,00\s€/u);
  const rows = page.getByTestId('payments').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Gebucht');
  await captureScreen(page, '80-invoice-paid');

  // The VAT period of the payments shows the base of the sales, with the way back to the invoice.
  await page.goto(`/vat/month/${YEAR}/${MONTH}`);
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="022"]')).toContainText(/10\.261,99\s€/u);
  await expect(page.getByTestId('vat-lines').locator('tr[data-line="029"]')).toContainText(/50,00\s€/u);
  await page.getByTestId('vat-lines').locator('tr[data-line="022"]').getByRole('button', { name: /Buchungen ansehen|Buchung ansehen/u }).click();
  await expect(page.getByTestId('drill-invoice-link').first()).toBeVisible();
  await captureScreen(page, '81-vat-drill-invoice');
  await page.getByTestId('drill-invoice-link').first().click();
  await expect(page.getByRole('heading', { level: 1, name: `${YEAR}-0001` })).toBeVisible();
});

test('an EU business customer: the resolver says why, no Austrian VAT, the note is shown as it will print, and the issued invoice is cancelled', async ({ browser }) => {
  void browser;
  await page.goto(`/contacts/${ids['berlin']}`);
  await page.getByRole('link', { name: 'Neue Rechnung' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  ids['eu'] = page.url().split('/').pop() as string;
  await expect(page.getByTestId('tax-suggestion')).toContainText(/anderen EU-Mitgliedstaat/u);
  await expect(page.getByLabel('Sprache der Rechnung')).toHaveValue('en');
  await addLine(page, 0, { description: 'Consulting services', quantity: '10', unit: 'hour', price: '100,00' });
  await saved(page);
  await expect(page.getByTestId('total-gross')).toContainText(/1\.000,00\s€/u);
  await expect(page.getByTestId('invoice-totals')).toContainText(/Steuer 0,00\s€/u);
  await expect(page.getByTestId('line-result-0')).toContainText(/USt 0,00\s€/u);
  const notes = page.getByTestId('invoice-notes');
  await expect(notes).toContainText('Reverse charge');
  await expect(notes).toContainText('Textvorschlag von MARIE, steuerlich nicht geprüft.');
  await captureScreen(page, '82-invoice-eu');
  for (const box of await page.getByTestId('validation-panel').locator('[data-severity="warning"]').getByRole('checkbox').all()) await box.check();
  await page.getByTestId('open-issue').click();
  await page.getByTestId('confirm-issue').click();
  await expect(page.getByRole('heading', { level: 1, name: `${YEAR}-0002` })).toBeVisible();
  ids['euInvoice'] = page.url().split('/').pop() as string;

  // Cancelling an unpaid invoice: its own document with its own number, linked both ways.
  await page.getByTestId('cancel-invoice').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Stornobeleg');
  await captureScreen(page, '83-cancel-dialog', { fullPage: false });
  await dialog.getByLabel('Grund (optional)').fill('Auftrag entfallen');
  await dialog.getByTestId('confirm-cancel').click();
  await expect(page.getByRole('heading', { level: 1, name: `ST-${YEAR}-0001` })).toBeVisible();
  await expect(page.getByText('Das ist ein Stornobeleg')).toBeVisible();
  await expect(page.getByTestId('invoice-link')).toContainText(`${YEAR}-0002`);
  await page.getByTestId('invoice-link').getByRole('link').click();
  await expect(page.getByText('Diese Rechnung ist storniert')).toBeVisible();
  await expect(page.getByTestId('invoice-link')).toContainText(`ST-${YEAR}-0001`);
  await expect(page.getByTestId('cancel-invoice')).toHaveCount(0);
  await captureScreen(page, '84-invoice-cancelled');
});

test('a cancellation is refused while payments exist, and says which steps to take in which order; a paid invoice can be copied into a new draft', async () => {
  await page.goto(`/invoices/${ids['invoice']}`);
  await page.getByTestId('cancel-invoice').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('confirm-cancel').click();
  await expect(dialog.getByTestId('cancel-has-payments')).toContainText('Reihenfolge');
  await captureScreen(page, '85-cancel-refused', { fullPage: false });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();

  await page.getByTestId('copy-invoice').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();
  expect(page.url().split('/').pop()).not.toBe(ids['invoice']);
  await expect(page.locator('[data-line-index]')).toHaveCount(4);
  await expect(page.locator('#line-3-description')).toHaveValue('Projektpauschale');
  await saved(page);
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('a customer outside the EU: no verified rule, so the screen asks for the tax and says to ask the tax advisor; the choice is never made silently', async () => {
  await page.goto(`/contacts/${ids['zurich']}`);
  await page.getByRole('link', { name: 'Neue Rechnung' }).click();
  const note = page.getByTestId('tax-none');
  await expect(note).toBeVisible();
  await expect(note).toContainText('Steuerberat');
  await page.getByTestId('add-line').click();
  await page.locator('#line-0-description').fill('Beratung');
  await page.locator('#line-0-price').fill('100,00');
  await expect(page.locator('#line-0-taxCode')).toHaveValue('');
  await expect(page.getByText(/Wählen Sie die Steuer für diese Position/u)).toBeVisible();
  await captureScreen(page, '86-invoice-no-rule');
  await page.locator('#line-0-taxCode').selectOption('AT:vat.standard');
  await saved(page);
  await expect(page.getByTestId('validation-panel')).toContainText(/keine verifizierte Regel/u);
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('the list: tabs by state, "Überfällig" from the due date, search, per row the open amount and the sum of what is open, the keyboard moves between rows', async () => {
  // An invoice that is already past its due date, through the API.
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['moser'], issueDate: '2026-01-10', serviceFrom: '2026-01-10', dueDate: '2026-01-24', lines: [{ description: 'Altauftrag', unitPrice: 10_000 }] });
  const check = await owner.command<{ issues: { id: string; severity: string }[] }>('invoice.validate', { id: draft.id });
  await owner.command('invoice.issue', { id: draft.id, acknowledgedWarnings: check.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
  ids['overdue'] = draft.id;
  const second = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['huber'], dueDate: `${YEAR + 1}-12-31`, lines: [{ description: 'Zweitauftrag', unitPrice: 20_000 }] });
  await owner.command('invoice.issue', { id: second.id, acknowledgedWarnings: [] });

  await page.goto('/invoices');
  const table = page.getByTestId('invoice-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table).toContainText(`${YEAR}-0003`);
  await expect(page.getByTestId('open-total')).toContainText(/360,00\s€/u);
  await expect(page.getByTestId('open-total')).not.toContainText('12.369');
  await captureScreen(page, '87-invoice-list');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill(`${YEAR}-0003`);
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('moser');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('');

  await page.getByRole('tab', { name: 'Überfällig' }).click();
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0003`);
  await page.getByRole('tab', { name: 'Bezahlt', exact: true }).click();
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0001`);
  await page.getByRole('tab', { name: 'Storniert' }).click();
  await expect(page.getByTestId('invoice-table')).toContainText(`${YEAR}-0002`);
  await page.getByRole('tab', { name: 'Teilweise bezahlt' }).click();
  await expect(page.getByText('Keine teilweise bezahlten Rechnungen')).toBeVisible();
  await page.getByRole('tab', { name: 'Entwürfe' }).click();
  await expect(page.getByText('Keine Entwürfe')).toBeVisible();

  // Keyboard: tabs by arrows, rows by arrows.
  await page.getByRole('tab', { name: 'Entwürfe' }).focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Entwürfe' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Offen' })).toBeFocused();
  await expect(page.getByTestId('invoice-table').locator('tbody tr')).toHaveCount(2);
  await page.getByTestId('invoice-table').locator('a[data-invoice-link]').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('invoice-table').locator('a[data-invoice-link]').nth(1)).toBeFocused();
});

test('an agent issues an invoice: the action waits, the preview shows number, recipient and total, the approval issues it, the activity links to the invoice', async ({ browser }) => {
  agent = await connectAgent(browser, harness, owner, ['invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read']);
  const draft = await agent.call('invoice.draft.create', { contactId: ids['huber'], lines: [{ description: 'Agentenarbeit', unitPrice: 20_000 }] });
  const held = await agent.call('invoice.issue', { id: draft['id'], acknowledgedWarnings: [] });
  expect(held['status']).toBe('confirmation_required');
  ids['agentInvoice'] = draft['id'] as string;
  // Nothing is issued yet.
  expect((await owner.command<{ document: { status: string } }>('invoice.get', { id: ids['agentInvoice'] })).document.status).toBe('draft');

  await page.goto('/journal');
  await expect(page.getByTestId('approvals-badge')).toContainText('1');
  await page.goto('/approvals');
  const card = page.locator('[data-pending-id]').first();
  await expect(card.getByRole('heading', { level: 2, name: 'Rechnung ausstellen' })).toBeVisible();
  const preview = card.getByTestId('invoice-issue-preview');
  await expect(preview).toContainText(`${YEAR}-0005`);
  await expect(preview).toContainText('Huber Einzelunternehmen');
  await expect(preview).toContainText(/240,00\s€/u);
  await expect(preview).toContainText('Die Prüfung findet keinen Fehler.');
  await captureScreen(page, '88-approval-invoice');
  await card.getByRole('button', { name: 'Freigeben: Rechnung ausstellen' }).click();
  await expect(page.getByText('Freigegeben und ausgeführt: Rechnung ausstellen.')).toBeVisible();
  const issued = await owner.command<{ document: { status: string; number: string } }>('invoice.get', { id: ids['agentInvoice'] });
  expect(issued.document).toMatchObject({ status: 'issued', number: `${YEAR}-0005` });

  await page.goto('/agents');
  await page.getByRole('button', { name: 'Aktivität anzeigen' }).click();
  await expect(page.getByRole('link', { name: 'Rechnung ansehen' }).first()).toHaveAttribute('href', new RegExp(`/invoices/${ids['agentInvoice']}$`, 'u'));
  // The same words as the consent page: the level most commands have, and how many wait for a person.
  await expect(page.locator('[data-grant-id]').first()).toContainText('Aktionen, die auf Ihre Freigabe warten');
  await captureScreen(page, '89-agents-invoices');
});

test('keyboard only: from the navigation to a new invoice, a line, a move of the line, a save and the help', async () => {
  await page.goto('/journal');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('g');
  await page.keyboard.press('i');
  await expect(page).toHaveURL(/\/invoices/u);
  await tabsTo(page, (name) => name === 'Neue Rechnung');
  await page.keyboard.press('Enter');
  const combo = page.getByRole('combobox', { name: 'Kunde' });
  await expect(combo).toBeVisible();
  await tabsTo(page, (name) => name.startsWith('Kunde'));
  await page.keyboard.type('Huber');
  // Enter chooses only an option that is shown: on a busy machine the customers arrive after the typing.
  await expect(page.getByRole('option', { name: /^Huber Einzelunternehmen/u })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Rechnung bearbeiten' })).toBeVisible();

  await tabsTo(page, (name) => name === 'Position hinzufügen');
  await page.keyboard.press('Enter');
  await expect(page.locator('#line-0-description')).toBeFocused();
  await page.keyboard.type('Erste Position');
  await tabsTo(page, (name) => name === 'Einzelpreis netto');
  await page.keyboard.type('12,50');
  await tabsTo(page, (name) => name === 'Position hinzufügen');
  await page.keyboard.press('Enter');
  await expect(page.locator('#line-1-description')).toBeFocused();
  await page.keyboard.type('Zweite Position');
  // Alt+arrow in a field of the line moves it; the focus stays with it.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('#line-0-description')).toHaveValue('Zweite Position');
  await expect(page.locator('#line-0-description')).toBeFocused();
  await page.keyboard.press('Control+s');
  await saved(page);
  await expect(page.locator('#line-1-price')).toHaveValue('12,50');
  ids['keyboard'] = page.url().split('/').pop() as string;

  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('?');
  const help = page.getByRole('dialog');
  await expect(help).toContainText('In der Rechnung');
  await expect(help).toContainText('Position nach oben oder unten schieben');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Entwurf verwerfen' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen' }).click();
  await expect(page).toHaveURL(/\/invoices$/u);
});

test('phone: the list, the editor with its two tabs, and the issued invoice fit at 360 px', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/invoices');
  await expect(page.getByTestId('invoice-table')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-87-invoice-list');

  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: ids['huber'], lines: [{ description: 'Telefon', unitPrice: 5000 }] });
  await page.goto(`/invoices/${draft.id}`);
  await expect(page.getByRole('tab', { name: 'Vorschau' })).toBeVisible();
  await expect(page.locator('#invoice-pane-preview')).toBeHidden();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-75-invoice-editor');
  await page.getByRole('tab', { name: 'Vorschau' }).click();
  await expect(page.locator('#invoice-pane-preview canvas').first()).toBeVisible();
  await expect(page.locator('#invoice-pane-form')).toBeHidden();
  await captureScreen(page, 'phone-75b-invoice-preview');
  await owner.command('invoice.draft.discard', { id: draft.id });

  await page.goto(`/invoices/${ids['invoice']}`);
  await expect(page.getByTestId('issued-gross')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await captureScreen(page, 'phone-77-invoice-issued');
  await page.goto('/settings/company');
  expect(await noOverflow(page)).toBe(true);
  await page.goto('/contacts');
  expect(await noOverflow(page)).toBe(true);
  await expectAccessible(page, 'contacts on a phone');
  await page.setViewportSize({ width: 1280, height: 800 });
});
