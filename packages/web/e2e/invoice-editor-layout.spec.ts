/**
 * The invoice editor at 1280, 1440 and 1920 px in a real browser: the positions are a table where the form pane allows it,
 * nothing clips, the preview fits its box, the divider moves by keyboard, the row menu, and a row that cannot be saved yet
 * comes back. Its own server and database. (Part of invoices.spec.ts until 2026-12-04.)
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, openCalendar, painted, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
const ids: Record<string, string> = {};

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
  const moser = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', name: 'Kundin Moser GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  ids['moser'] = moser.contact.id;
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

test('the editor uses the whole work area: the positions are a table where the form pane allows it, nothing clips, the preview fits, the divider moves by keyboard', async () => {
  const long = await owner.command<{ id: string }>('invoice.draft.create', {
    contactId: ids['moser'],
    lines: [
      { name: 'Beratung Projektphase 1', description: 'Mit einer längeren Beschreibung, die umbrechen darf', quantity: '12,5', unit: 'hour', unitPrice: 12_345_678, discountBp: 1000 },
      { name: 'Fahrt', quantity: '120', unit: 'km', unitPrice: 85 },
      { name: 'Pauschale', unit: 'flat', unitPrice: 123_456_789 },
      { name: 'Fachbuch', unit: 'piece', unitPrice: 5000, taxCodeKey: 'AT:vat.reduced_10' },
      { name: 'Parkett', quantity: '24,5', unit: 'm2', unitPrice: 4500 },
      { name: 'Ferienwohnung', quantity: '3', unit: 'own', unitName: 'Nacht', unitPrice: 8000 },
    ],
  });
  ids['long'] = long.id;
  // The same positions with everyday amounts: the description keeps its share of the table, the amount fits on two lines everywhere.
  const typical = await owner.command<{ id: string }>('invoice.draft.create', {
    contactId: ids['moser'],
    lines: [
      { name: 'Beratung Projektphase 1', description: 'Mit einer längeren Beschreibung, die umbrechen darf', quantity: '12,5', unit: 'hour', unitPrice: 12_000, discountBp: 1000 },
      { name: 'Fahrt', quantity: '120', unit: 'km', unitPrice: 85 },
      { name: 'Pauschale', unit: 'flat', unitPrice: 1_000_000 },
      { name: 'Fachbuch', unit: 'piece', unitPrice: 5000, taxCodeKey: 'AT:vat.reduced_10' },
      { name: 'Parkett', quantity: '24,5', unit: 'm2', unitPrice: 4500 },
      { name: 'Ferienwohnung', quantity: '3', unit: 'own', unitName: 'Nacht', unitPrice: 8000 },
    ],
  });
  ids['typical'] = typical.id;
  const modes: Record<string, Measured> = {};
  const open = async (width: number, height: number, preview: 'on' | 'off', draft = 'long'): Promise<void> => {
    await page.setViewportSize({ width, height });
    // The choice of the preview is read when the editor opens: stored first (on any page of the app), one load per window.
    if (!page.url().startsWith(harness.origin)) await page.goto('/invoices');
    await page.evaluate((value) => localStorage.setItem('marie.invoice.preview', value), preview);
    await page.goto(`/invoices/${ids[draft]}`);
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
        await painted(page);
        // The widths are about the layout: both themes, in German only (the other screens cover English).
        await captureScreen(page, `92-invoice-editor-${width}-preview-${preview}`, { fullPage: false, locales: ['de-AT'] });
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

  // The calendar of a date hangs at its field (the form pane is a container, which must not move it), and a day is saved like a typed one.
  const due = page.locator('#invoice-dueDate');
  const dueLabel = (await page.locator('label[for="invoice-dueDate"]').innerText()).trim();
  const calendar = await openCalendar(page, due, dueLabel);
  await captureScreen(page, '37b-invoice-editor-calendar', { fullPage: false, locales: ['de-AT'] });
  await calendar.getByRole('button', { name: 'Nächstes Jahr' }).click();
  const day = await calendar.locator('[tabindex="0"][data-day]').getAttribute('data-day');
  await calendar.locator(`[data-day="${day}"]`).click();
  await expect(calendar).toHaveCount(0);
  await expect(due).toHaveValue((day ?? '').split('-').reverse().join('.'));
  await saved(page);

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
  // The editor moves the focus to the new line a moment after the click; text filled in before that can land in the name.
  await expect(page.locator(`#line-${index - 1}-name`)).toBeFocused();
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
