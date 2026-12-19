/**
 * Layouts (ADR-0050, slice 2) in a real browser against the real server: the list, a new layout as a copy, the editor with its real
 * preview (the PDF the server draws), a refused accent colour, applying a version and making the layout the standard; on a desktop and
 * on a phone. Its own server and database.
 */
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let layoutUrl = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('organization_profile.set', {
    legalName: 'Muster Beratung GmbH', addressLine1: 'Hauptstraße 12', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', email: 'office@muster.example', phone: null, web: null,
    bankAccountHolder: 'Muster Beratung GmbH', iban: 'AT611904300234573201', bic: 'BKAUATWW', companyRegisterNumber: 'FN 123456 a', invoiceFooterText: null, defaultPaymentDays: 14, defaultIncomeAccountId: null,
  });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
});

/** Whether an answer of the preview command carries a page: the PDF, or in the fast preview the draw list. */
const hasPage = (answer: { contentBase64: string | null; drawing?: unknown }): boolean => answer.contentBase64 !== null || (answer.drawing !== undefined && answer.drawing !== null);
/** The next answer of the preview command that carries a page. */
const nextPreview = (): Promise<unknown> => page.waitForResponse(async (response) => response.url().endsWith('/api/commands/layout.preview') && response.ok() && hasPage((await response.json()) as { contentBase64: string | null; drawing?: unknown }));


/** Opens a section of the panel (a button in its heading); at most one is open, so this closes the one before. A further element is `extra:<id>`. */
async function openSection(section: string): Promise<void> {
  const heading = page.locator(section.startsWith('extra:') ? `#layout-extra-${section.slice(6)}` : `#layout-g-${section}`);
  if ((await heading.getAttribute('aria-expanded')) !== 'true') await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
}

/** A small PNG in the proportions of A4 with a pale band along the top and the bottom, made here (no image file in the repository). */
function letterPaperPng(width = 210, height = 297): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width * 3 }, (_, i) => (y < height * 0.1 || y > height * 0.92 ? [0xd0, 0xe0, 0xf4][i % 3]! : 0xff)))]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('the list shows MARIE Standard as the standard; a new layout is a copy and opens in the editor with a real preview', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings');
  await page.getByTestId('layouts-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Layouts' })).toBeVisible();
  const table = page.getByTestId('layouts-table');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.locator('[data-layout="marie_standard"] .status-posted')).toHaveText('Standard');
  await captureScreen(page, '80-layouts-list');

  await page.getByTestId('layout-new').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Briefkopf Blau');
  const first = nextPreview();
  await dialog.getByRole('button', { name: 'Layout anlegen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Layout Briefkopf Blau' })).toBeVisible();
  layoutUrl = page.url();
  await first;
  await expect(page.getByTestId('layout-preview').locator('canvas')).toBeVisible();
});

test('a change draws the preview again; a pale accent colour is refused and the last page stays; "Übernehmen" makes version 2', async () => {
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  const panel = page.getByTestId('layout-panel');

  // Every section of the panel is closed at first; the heading is a button.
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(0);
  await openSection('type');
  const drawn = nextPreview();
  await panel.getByLabel('Grundschrift').selectOption('lora');
  await drawn;

  // Too pale: no page, the problem in words, nothing to apply; the old page stays on the screen.
  await panel.getByLabel('Akzentfarbe als Farbwert (#rrggbb)').fill('#eeeeee');
  await expect(page.getByTestId('layout-problems')).toContainText('zu wenig Kontrast');
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  await expect(page.getByTestId('layout-preview').locator('canvas')).toBeVisible();

  const ok = nextPreview();
  await panel.getByLabel('Akzentfarbe als Farbwert (#rrggbb)').fill('#1a4d8f');
  await ok;
  await expect(page.getByTestId('layout-problems')).toHaveCount(0);
  await expect(page.getByTestId('layout-state')).toContainText('Nicht übernommene Änderungen');

  // No footer address, no return address line and no contact block: the address of the business would be nowhere on the page.
  await openSection('footer');
  await page.getByTestId('footer-column-1').getByRole('button', { name: 'Eintrag 2 der Spalte 1 entfernen' }).click();
  await openSection('address');
  await panel.getByLabel('Absenderzeile über der Anschrift zeigen').uncheck();
  await openSection('contact');
  await panel.getByLabel('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen').uncheck();
  await expect(page.getByTestId('layout-problems')).toContainText('Die Anschrift des Unternehmens muss auf dem Beleg stehen (Pflichtangabe)', { timeout: 15_000 });
  // The list of problems leads to the section: its heading takes the focus.
  await page.getByTestId('layout-problems').getByRole('button').first().click();
  await expect(page.locator('[data-section][data-open="true"] > h3 > button:focus')).toHaveCount(1);
  await openSection('address');
  await panel.getByLabel('Absenderzeile über der Anschrift zeigen').check();
  await openSection('contact');
  await panel.getByLabel('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen').check();
  await expect(page.getByTestId('layout-problems')).toHaveCount(0, { timeout: 15_000 });

  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await captureScreen(page, '81-layout-editor', { settle: async () => { await expect(page.getByTestId('layout-state')).toBeVisible(); } });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 2 gespeichert.');
  await openSection('versions');
  await expect(page.getByTestId('layout-versions').getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  await page.reload();
  await openSection('type');
  await expect(page.getByLabel('Grundschrift')).toHaveValue('lora');
  await expect(page.getByLabel('Akzentfarbe als Farbwert (#rrggbb)')).toHaveValue('#1a4d8f');
});

test('nothing moves while the preview is drawn again', async () => {
  const state = page.getByTestId('layout-preview-state');
  const tops = async (): Promise<(number | undefined)[]> =>
    Promise.all([page.getByTestId('layout-toolbar'), page.getByTestId('layout-preview'), page.getByTestId('layout-panel'), page.getByTestId('layout-apply')].map(async (part) => (await part.boundingBox())?.y));
  for (const width of [1280, 960, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(state).toHaveText('', { timeout: 15_000 });
    // The answer is held back until the places were read.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/commands/layout.preview', async (route) => { await held; await route.continue(); });
    // After a change of the window the preview is fitted once more a moment later (the apply bar lay 8 px lower in
    // some full runs, 2026-12-19): the places count once two readings agree.
    let before = await tops();
    await expect
      .poll(async () => {
        const next = await tops();
        const same = JSON.stringify(next) === JSON.stringify(before);
        before = next;
        return same;
      })
      .toBe(true);
    await page.getByTestId('layout-sample').selectOption(width === 960 ? 'short' : 'several_pages');
    await expect(state).toHaveText('Die Vorschau wird neu gezeichnet …');
    expect(await tops(), `at ${width} px`).toEqual(before);
    if (width === 1280) await captureScreen(page, '93-layout-preview-updating');
    release();
    await expect(state).toHaveText('', { timeout: 15_000 });
    expect(await tops(), `at ${width} px, drawn`).toEqual(before);
    await page.unroute('**/api/commands/layout.preview');
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByTestId('layout-sample').selectOption('short');
  await expect(state).toHaveText('', { timeout: 15_000 });
});

test('the keyboard moves a table column and the sample document can be chosen', async () => {
  await openSection('table');
  const columns = page.getByTestId('table-columns');
  const names = async (): Promise<string[]> => (await columns.locator('li').evaluateAll((items) => items.map((item) => item.getAttribute('data-column') ?? '')));
  expect((await names()).slice(0, 3)).toEqual(['position', 'description', 'quantityUnit']);
  const button = columns.getByRole('button', { name: 'Spalte Menge nach vorn' });
  await button.focus();
  await page.keyboard.press('Enter');
  expect((await names()).slice(0, 3)).toEqual(['position', 'quantityUnit', 'description']);
  const drawn = nextPreview();
  await page.getByTestId('layout-sample').selectOption('several_pages');
  await drawn;
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  expect((await names()).slice(0, 3)).toEqual(['position', 'description', 'quantityUnit']);
});

test('frames over the page: a click jumps to the settings, Escape cancels a drag, dragging the logo to the right sets its place and draws the page again', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const preview = page.getByTestId('layout-preview');
  const panel = page.getByTestId('layout-panel');
  await expect(preview.getByTestId('layout-frames')).toBeVisible();
  const logo = preview.getByTestId('frame-logo');
  await expect(logo).toBeVisible();
  await expect(preview.getByTestId('frame-addressField')).toBeVisible();
  await expect(preview.getByTestId('frame-lock').first()).toBeVisible();

  // A click selects the frame, opens only its section in the panel and focuses its heading (the page of the last test is drawn again first).
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await preview.getByTestId('frame-contact').click();
  await expect(page.locator('#layout-g-contact')).toBeFocused();
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(1);
  await expect(preview.getByTestId('frame-contact')).toHaveAttribute('aria-current', 'true');

  // Logo and contact block may not share a place (the server says so): the contact block goes to the middle first, by the field.
  const moved = nextPreview();
  await panel.getByLabel('Platz des Kontaktblocks').selectOption('center');
  await moved;
  await openSection('logo');
  const place = panel.getByLabel('Platz des Logos');
  await expect(place).toHaveValue('left');
  await expect(preview.getByTestId('layout-frames')).toBeVisible();
  const canvas = (await preview.locator('canvas').boundingBox())!;
  const box = (await logo.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const to = { x: canvas.x + canvas.width * (1 - 50 / 210), y: from.y };

  // Escape: the outline is there while dragging, nothing changes after it.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(preview.getByTestId('layout-ghost')).toBeVisible();
  await expect(preview.getByTestId('layout-zone')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(preview.getByTestId('layout-ghost')).toHaveCount(0);
  await expect(place).toHaveValue('left');

  // The drag itself.
  const requested = page.waitForRequest((request) => request.url().endsWith('/api/commands/layout.preview') && (request.postData() ?? '').includes('"logo":{"place":"right"'));
  const drawn = nextPreview();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(preview.locator('[data-testid=layout-zone][data-active=true]')).toHaveCount(1);
  await page.mouse.up();
  await requested;
  await drawn;
  await expect(place).toHaveValue('right');
  await expect(page.getByTestId('layout-state')).toContainText('Nicht übernommene Änderungen');
  await captureScreen(page, '85-layout-frames');

  // Escape clears the selection and closes the section; so does a click on a free spot of the page.
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(0);
  await logo.click();
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(1);
  await preview.locator('canvas').click({ position: { x: 5, y: 5 }, force: true });
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(0);
  await openSection('logo');

  // "Rahmen zeigen" off: the bare page.
  await page.getByLabel('Rahmen zeigen').uncheck();
  await expect(preview.getByTestId('layout-frames')).toHaveCount(0);
  await page.getByLabel('Rahmen zeigen').check();
  await expect(preview.getByTestId('layout-frames')).toBeVisible();

  // One change: "Verwerfen" takes it back.
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(place).toHaveValue('left');
});

test('free position: the logo switched to it from where it stands, set by the fields, dragged, applied and still there after a reload', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const preview = page.getByTestId('layout-preview');
  const panel = page.getByTestId('layout-panel');
  await openSection('logo');
  const position = panel.getByTestId('position-Logo');
  const x = panel.getByLabel('Logo: Abstand vom Seitenrand (mm)');
  const y = panel.getByLabel('Logo: Abstand von oben (mm)');
  await expect(preview.getByTestId('frame-logo')).toBeVisible();
  // The page of the discarded drag has been drawn again: the logo stands at the left (the frames are those of the last preview).
  await expect(page.getByTestId('layout-preview-state')).toHaveText('');
  await expect.poll(async () => {
    const [logoBox, pageBox] = [await preview.getByTestId('frame-logo').boundingBox(), await preview.locator('canvas').boundingBox()];
    return logoBox !== null && pageBox !== null && logoBox.x + logoBox.width / 2 < pageBox.x + pageBox.width / 2;
  }).toBe(true);

  // Switching fills the fields from the drawn frame (left side, the margin), and puts the place aside.
  const switched = nextPreview();
  await position.getByRole('radio', { name: 'Freie Position' }).check();
  await switched;
  await expect(panel.getByLabel('Logo: Bezugsseite')).toHaveValue('left');
  await expect(panel.getByLabel('Platz des Logos')).toBeDisabled();
  const startX = Number(await x.inputValue());
  expect(startX).toBeGreaterThan(5);
  await expect(preview.getByTestId('frame-logo')).toHaveAttribute('title', /Pfeiltasten/u);

  // The fields set the position and the preview follows.
  const typed = nextPreview();
  await x.fill('25');
  await y.fill('12');
  await typed;
  await expect.poll(async () => (await preview.getByTestId('frame-logo').boundingBox())?.x ?? 0).toBeGreaterThan(0);
  const canvas = (await preview.locator('canvas').boundingBox())!;
  const mm = canvas.width / 210;
  await expect.poll(async () => Math.round((((await preview.getByTestId('frame-logo').boundingBox())?.x ?? 0) - canvas.x) / mm)).toBe(25);

  // Dragging: the outline follows inside the letterhead, one change on release, rounded to half a millimetre.
  const box = (await preview.getByTestId('frame-logo').boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 20 * mm, from.y + 6 * mm, { steps: 8 });
  await expect(preview.getByTestId('layout-ghost')).toBeVisible();
  await expect(preview.getByTestId('layout-zone')).toHaveCount(1);
  const dragged = nextPreview();
  await page.mouse.up();
  await dragged;
  await expect(preview.getByTestId('layout-ghost')).toHaveCount(0);
  const newX = Number(await x.inputValue());
  const newY = Number(await y.inputValue());
  expect(newX).toBeGreaterThan(42);
  expect(newX).toBeLessThan(48);
  expect(newY).toBeGreaterThan(16);
  expect(newY).toBeLessThan(20);
  expect((newX * 2) % 1).toBe(0);
  expect((newY * 2) % 1).toBe(0);

  // An arrow key on the focused frame moves it by half a millimetre; Tab is not caught.
  await preview.getByTestId('frame-logo').focus();
  await expect(preview.getByTestId('frame-logo')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(x).toHaveValue(String(newX + 0.5));
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await captureScreen(page, '86-layout-free-position', { settle: async () => { await expect(page.getByTestId('layout-state')).toBeVisible(); } });

  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 3 gespeichert.');
  await page.reload();
  await openSection('logo');
  await expect(panel.getByLabel('Logo: Bezugsseite')).toHaveValue('left');
  await expect(x).toHaveValue(String(newX + 0.5));
  await expect(y).toHaveValue(String(newY));
  await expect(panel.getByLabel('Platz des Logos')).toBeDisabled();

  // Back to the place: the free position goes, the old place applies again.
  await panel.getByTestId('position-Logo').getByRole('radio', { name: 'Platz' }).check();
  await expect(panel.getByLabel('Platz des Logos')).toBeEnabled();
  await expect(panel.getByLabel('Logo: Abstand von oben (mm)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(y).toHaveValue(String(newY));
});

test('the block with the number and the dates: dragged below the address field, made low and wide, with a type size of its own; a click on the title leads to its size', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const preview = page.getByTestId('layout-preview');
  const panel = page.getByTestId('layout-panel');
  const info = preview.getByTestId('frame-infoBlock');
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await info.scrollIntoViewIfNeeded();
  const canvas = (await preview.locator('canvas').boundingBox())!;
  const mm = canvas.width / 210;

  // A plain drag takes the block to a free position: one change on release.
  const box = (await info.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const dropped = nextPreview();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 8 * mm, { steps: 8 });
  await page.mouse.up();
  await dropped;
  // The start of the drag selected the block: its section is open.
  await expect(page.locator('#layout-g-info')).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByTestId('position-Belegdaten').getByRole('radio', { name: 'Freie Position' })).toBeChecked();

  // Low and wide below the address field: the statements stand side by side, and the server has nothing to say against it.
  await panel.getByLabel('Belegdaten: Bezugsseite').selectOption('left');
  await panel.getByLabel('Belegdaten: Abstand vom Seitenrand (mm)').fill('20');
  await panel.getByLabel('Belegdaten: Breite (mm)').fill('170');
  // Beside the window it would lie over it: refused, in words.
  await expect(page.getByTestId('layout-problems')).toContainText('kein Platz für die Belegdaten', { timeout: 15_000 });
  const strip = nextPreview();
  await panel.getByLabel('Belegdaten: Abstand von oben (mm)').fill('92');
  await panel.getByLabel('Belegdaten: größte Höhe (mm)').fill('19');
  await strip;
  await expect(page.getByTestId('layout-problems')).toHaveCount(0);
  await expect.poll(async () => Math.round(((await info.boundingBox())?.width ?? 0) / mm)).toBe(170);

  // The four corners are handles: the top left one moves the top edge and the left edge, the bottom right corner stays. (Invisible until the frame is hovered or selected.)
  await info.hover();
  const handle = (await preview.getByTestId('frame-free-resize-nw').boundingBox())!;
  const grip = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  const trimmed = nextPreview();
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 10 * mm, grip.y + 3 * mm, { steps: 6 });
  await page.mouse.up();
  await trimmed;
  await expect(panel.getByLabel('Belegdaten: Abstand von oben (mm)')).toHaveValue('95');
  await expect(panel.getByLabel('Belegdaten: größte Höhe (mm)')).toHaveValue('16');
  await expect(panel.getByLabel('Belegdaten: Breite (mm)')).toHaveValue('160');
  await expect(panel.getByLabel('Belegdaten: Abstand vom Seitenrand (mm)')).toHaveValue('30');

  // The third arrangement: caption left and value right-aligned in the same size; it has no size of the small caption.
  await expect(panel.getByLabel('Schriftgröße der Bezeichnung (pt)')).toBeVisible();
  const spread = nextPreview();
  await panel.getByLabel('Bezeichnung und Wert').selectOption('spread');
  await spread;
  await expect(panel.getByLabel('Schriftgröße der Bezeichnung (pt)')).toHaveCount(0);
  const roomy = nextPreview();
  await panel.getByLabel('Belegdaten: größte Höhe (mm)').fill('19');
  await roomy;
  await expect(preview.getByTestId('frame-overflow')).toHaveCount(0, { timeout: 15_000 });
  await captureScreen(page, '92a-layouts-info-spread');
  const above = nextPreview();
  await panel.getByLabel('Bezeichnung und Wert').selectOption('above');
  await above;
  await expect(preview.getByTestId('frame-overflow')).toHaveCount(0, { timeout: 15_000 });

  // Type that is too large for the frame: the block gets higher, and the editor says so.
  const size = panel.getByTestId('block-size-infoBlock');
  await size.fill('14');
  await expect(panel.getByText('weggelassen wird nichts', { exact: false }).first()).toBeVisible();
  await expect(preview.getByTestId('frame-overflow')).toBeVisible({ timeout: 15_000 });
  await size.fill('10');
  await expect(preview.getByTestId('frame-overflow')).toHaveCount(0, { timeout: 15_000 });

  // A click on the title leads to the sizes of the texts.
  await preview.getByTestId('frame-title').click();
  await expect(page.locator('#layout-g-title')).toBeFocused();
  await expect(page.locator('#layout-g-title')).toHaveAttribute('aria-expanded', 'true');
  const larger = nextPreview();
  await panel.getByTestId('block-size-title').fill('24');
  await larger;
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await captureScreen(page, '92-layouts-info-block');
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(panel.getByTestId('block-size-title')).toHaveValue('');
});

test('letter paper: an image of the page as background replaces logo, contact block and footer; the statement of the person clears the check; applied and still there after a reload', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(layoutUrl);
  const panel = page.getByTestId('layout-panel');
  const preview = page.getByTestId('layout-preview');
  const group = panel.locator('[data-section="paper"]');
  await openSection('paper');
  await expect(group.getByTestId('layout-paper-none')).toBeVisible();
  await expect(group).toContainText('kein PDF');
  await expect(preview.getByTestId('frame-logo')).toBeVisible();

  // The image of the first page: logo, contact block and footer are no longer drawn; the Austrian register number has no carrier yet.
  await group.getByLabel('Briefpapier hochladen (PNG oder JPEG)').setInputFiles({ name: 'briefpapier.png', mimeType: 'image/png', buffer: letterPaperPng() });
  await expect(group.getByTestId('layout-paper')).toBeVisible();
  await expect(page.getByTestId('layout-problems')).toContainText('Mit Briefpapier druckt MARIE', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  await openSection('logo');
  await expect(panel.getByTestId('layout-paper-replaces-head')).toBeVisible();
  await openSection('contact');
  await expect(panel.getByLabel('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen')).toBeDisabled();

  await openSection('paper');
  const stated = nextPreview();
  await group.getByLabel(/Pflichtangaben meines Unternehmens/u).check();
  await stated;
  await expect(page.getByTestId('layout-problems')).toHaveCount(0);
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await expect(preview.locator('canvas')).toBeVisible();
  await expect(preview.getByTestId('frame-logo')).toHaveCount(0);
  await expect(preview.getByTestId('frame-contact')).toHaveCount(0);
  await expect(preview.getByTestId('frame-footerColumn')).toHaveCount(0);
  await expect(preview.getByTestId('frame-addressField')).toBeVisible();
  await captureScreen(page, '89-layout-letter-paper', { settle: async () => { await expect(page.getByTestId('layout-state')).toBeVisible(); } });

  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 4 gespeichert.');
  await page.reload();
  const again = page.getByTestId('layout-panel').locator('[data-section="paper"]');
  await openSection('paper');
  await expect(again.getByTestId('layout-paper')).toBeVisible();
  await expect(again.getByLabel(/Pflichtangaben meines Unternehmens/u)).toBeChecked();
  await expect(page.getByTestId('layout-preview').locator('canvas')).toBeVisible();
  await expect(page.getByTestId('layout-preview').getByTestId('frame-logo')).toHaveCount(0);

  // The own image of the following pages is offered, and taking the paper away brings logo, contact block and footer back.
  await again.getByLabel('Folgeseiten').selectOption('own');
  await expect(again.getByTestId('layout-paper-following-none')).toBeVisible();
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  const removed = nextPreview();
  await again.getByRole('button', { name: 'Briefpapier entfernen' }).click();
  await removed;
  await expect(page.getByTestId('layout-preview').getByTestId('frame-logo')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 5 gespeichert.');
});

test('further elements: a text in the letterhead and an image at the end of the body are drawn in the real preview, applied, still there after a reload, and removed again', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(layoutUrl);
  const panel = page.getByTestId('layout-panel');
  const preview = page.getByTestId('layout-preview');
  // The buttons to add an element are a section of their own; every element is a section named by its number.
  const group = panel.locator('[data-section="extrasAdd"]');
  await openSection('extrasAdd');
  await expect(group.getByText('Noch keine zusätzlichen Elemente.')).toBeVisible();
  await expect(preview.getByTestId('frame-logo')).toBeVisible();

  // A text: starts at the end of the body, goes to the letterhead as a free frame above the business name.
  await group.getByTestId('extras-add-text').click();
  const text = panel.locator('[data-section="extra:e1"]');
  await openSection('extra:e1');
  await text.getByLabel('Text 1: Text').fill('Mitglied der Wirtschaftskammer');
  await text.getByLabel('Text 1: Ort').selectOption('letterhead');
  await text.getByLabel('Text 1: Abstand von oben (mm)').fill('2');
  await text.getByLabel('Text 1: größte Höhe (mm)').fill('8');
  await expect(preview.getByTestId('frame-extra-e1')).toBeVisible({ timeout: 15_000 });

  // An image at the end of the body: nothing to draw without a file (the server says so in words), then the file.
  await openSection('extrasAdd');
  await group.getByTestId('extras-add-image').click();
  await expect(page.getByTestId('layout-problems')).toContainText('Bilddatei', { timeout: 15_000 });
  await expect(page.locator('#layout-extra-e2').getByTestId('section-mark-extra:e2')).toHaveAttribute('data-mark', 'error');
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  const image = panel.locator('[data-section="extra:e2"]');
  await openSection('extra:e2');
  const drawn = nextPreview();
  await image.getByLabel('Bild hochladen (PNG oder JPEG)').setInputFiles({ name: 'siegel.png', mimeType: 'image/png', buffer: letterPaperPng(80, 40) });
  await expect(image.getByTestId('extra-image-e2')).toBeVisible();
  await drawn;
  await expect(page.getByTestId('layout-problems')).toHaveCount(0);
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await expect(preview.getByTestId('frame-extra-e2')).toBeVisible();
  // A click on the frame of an element opens its section.
  await preview.getByTestId('frame-extra-e1').click();
  await expect(page.locator('#layout-extra-e1')).toBeFocused();
  await preview.getByTestId('frame-extra-e2').click();
  await expect(page.locator('#layout-extra-e2')).toBeFocused();
  await expect(page.locator('#layout-extra-e2')).toHaveAttribute('aria-expanded', 'true');
  await captureScreen(page, '90-layout-extras', { settle: async () => { await expect(page.getByTestId('layout-state')).toBeVisible(); await expect(page.getByTestId('extra-card-e2')).toBeVisible(); } });

  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 6 gespeichert.');
  await page.reload();
  await openSection('extra:e1');
  await expect(text.getByLabel('Text 1: Text')).toHaveValue('Mitglied der Wirtschaftskammer');
  await expect(text.getByLabel('Text 1: Ort')).toHaveValue('letterhead');
  await openSection('extra:e2');
  await expect(image.getByTestId('extra-image-e2')).toBeVisible();
  await expect(page.getByTestId('layout-preview').locator('canvas')).toBeVisible();
  await expect(page.getByTestId('layout-preview').getByTestId('frame-extra-e1')).toBeVisible();
  await expect(page.getByTestId('layout-preview').getByTestId('frame-extra-e2')).toBeVisible();

  // Both removed again: the layout is as before and the next version holds no file.
  await openSection('extra:e1');
  await text.getByTestId('extra-remove-e1').click();
  await openSection('extra:e2');
  await image.getByTestId('extra-remove-e2').click();
  await openSection('extrasAdd');
  await expect(group.getByText('Noch keine zusätzlichen Elemente.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version 7 gespeichert.');
});

test('the layout becomes the standard from the list', async () => {
  await page.getByRole('link', { name: 'Zu den Layouts' }).click();
  const table = page.getByTestId('layouts-table');
  await expect(table.getByRole('row')).toHaveCount(3);
  await table.getByRole('button', { name: 'Zum Standard machen: Briefkopf Blau' }).click();
  const row = table.locator('tbody tr').filter({ hasText: 'Briefkopf Blau' });
  await expect(row.locator('.status-posted')).toHaveText('Standard');
  await expect(table.locator('[data-layout="marie_standard"] .status-posted')).toHaveCount(0);
  // The standard cannot be deleted.
  await expect(row.getByRole('button', { name: /Löschen/u })).toHaveCount(0);
  await captureScreen(page, '82-layouts-list-standard');
});

test('a document kind gets its own columns, and an invoice draft chooses its layout and keeps it after a reload', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(layoutUrl);
  const panel = page.getByTestId('layout-panel');
  await expect(panel).toBeVisible();
  await page.getByLabel('Belegart').selectOption('estimate');
  // The table section opens by itself: its columns are what a kind changes.
  await expect(page.locator('#layout-g-table')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('layout-kind-note')).toBeVisible();
  await expect(page.getByLabel('Grundschrift')).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' }).check();
  const withDeviation = page.waitForResponse(async (response) => response.url().endsWith('/api/commands/layout.preview') && response.ok() && (response.request().postDataJSON() as { documentKind?: string; layout: { deviations?: object } }).documentKind === 'estimate' && hasPage((await response.json()) as { contentBase64: string | null; drawing?: unknown }));
  await page.getByRole('checkbox', { name: /^Spalte Position zeigen$/u }).click();
  await withDeviation;
  await expect(page.getByLabel('Belegart')).toContainText('Angebot (eigene Spalten)');
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await captureScreen(page, '87-layout-kind-estimate', { settle: async () => { await expect(page.getByTestId('layout-kind')).toBeVisible(); } });
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('gespeichert');
  await page.reload();
  await page.getByLabel('Belegart').selectOption('estimate');
  await expect(page.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' })).toBeChecked();

  // An invoice draft: the choice is saved with it and stands after a reload.
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', isBusiness: true, name: 'Kundin Layout GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, lines: [{ name: 'Beratung', unitPrice: 10_000 }] });
  await page.goto(`/invoices/${draft.id}`);
  const select = page.getByLabel('Layout', { exact: true });
  await expect(select).toBeVisible();
  await expect(select.locator('option').first()).toHaveText('Standard (Briefkopf Blau)');
  await select.selectOption({ label: 'MARIE Standard' });
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await page.reload();
  await expect(page.getByLabel('Layout', { exact: true })).toHaveValue('marie_standard');
  await captureScreen(page, '88-invoice-layout-choice', { settle: async () => { await expect(page.getByLabel('Layout', { exact: true })).toBeVisible(); } });
});

/** A shipped static font of the einvoice package (no font file in the repository). */
const shippedFont = (style: string): Buffer => readFileSync(fileURLToPath(new URL(`../../einvoice/node_modules/@expo-google-fonts/ibm-plex-sans-condensed/${style}/IBMPlexSansCondensed_${style}.ttf`, import.meta.url)));

test('own fonts: a file that is no font is refused with its name; two font files are added, chosen in the layout, drawn in the preview and applied', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings/layouts');
  const section = page.getByTestId('fonts-section');
  await expect(section).toBeVisible();
  const form = page.getByTestId('font-new-form');
  await form.getByLabel('Name der Schrift').fill('Hausschrift');
  await form.getByLabel('Normal').setInputFiles({ name: 'kein-font.ttf', mimeType: 'font/ttf', buffer: Buffer.from('this is not a font file at all') });
  await form.getByRole('checkbox').check();
  await form.getByRole('button', { name: 'Schrift hinzufügen' }).click();
  await expect(form.getByRole('alert').filter({ hasText: 'kein-font.ttf' })).toBeVisible();

  await form.getByLabel('Normal').setInputFiles({ name: 'Plex-Regular.ttf', mimeType: 'font/ttf', buffer: shippedFont('400Regular') });
  await form.getByLabel('Fett', { exact: true }).setInputFiles({ name: 'Plex-Bold.ttf', mimeType: 'font/ttf', buffer: shippedFont('700Bold') });
  await form.getByRole('button', { name: 'Schrift hinzufügen' }).click();
  await expect(page.getByTestId('font-new-done')).toContainText('Hausschrift');
  const row = page.getByTestId('fonts-table').locator('tbody tr').filter({ hasText: 'Hausschrift' });
  await expect(row).toContainText('Normal, Fett');
  await captureScreen(page, '90-layout-own-fonts', { settle: async () => { await expect(page.getByTestId('fonts-table')).toBeVisible(); } });

  await page.goto(layoutUrl);
  const panel = page.getByTestId('layout-panel');
  await expect(panel).toBeVisible();
  await openSection('type');
  const drawn = nextPreview();
  await panel.getByLabel('Grundschrift').selectOption({ label: 'Hausschrift' });
  await drawn;
  await expect(page.getByTestId('layout-problems')).toHaveCount(0);
  await expect(panel).toContainText('gibt es keine Datei');
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('gespeichert');
  await page.reload();
  await expect(page.getByLabel('Grundschrift').locator('option:checked')).toHaveText('Hausschrift');

  // The font is in use: it cannot be deleted.
  await page.goto('/settings/layouts');
  await page.getByRole('button', { name: 'Schrift löschen: Hausschrift' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('noch in');
  await expect(dialog.getByRole('button', { name: 'Schrift löschen' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
});

test('a layout as a file: saved from the list, made again from that file, with the own font matched by name', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings/layouts');
  const table = page.getByTestId('layouts-table');
  const row = table.locator(`[data-layout="${layoutUrl.split('/').at(-1)}"]`);
  const name = (await row.locator('th').innerText()).trim();
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByTestId('layout-export').click()]);
  expect(download.suggestedFilename()).toBe(`${name}.marie-layout.json`);
  const path = await download.path();
  const content = JSON.parse(readFileSync(path, 'utf8')) as { format: string; layout: { type: { baseFont: string } }; fonts: Record<string, unknown> };
  expect(content.format).toBe('marie-layout');
  // The own font is named in the file, its bytes and the ids of this installation are not.
  expect(content.layout.type.baseFont).toBe('font:Hausschrift');
  expect(Object.keys(content.fonts)).toEqual(['font:Hausschrift']);
  const text = readFileSync(path, 'utf8');
  expect(text).not.toContain(layoutUrl.split('/').at(-1) as string);
  await expect(page.getByText(/Eigene Schriften sind nicht Teil der Datei/u)).toBeVisible();

  await page.getByTestId('layout-import').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Layout-Datei').setInputFiles(path);
  await dialog.getByRole('button', { name: 'Layout anlegen' }).click();
  const notice = page.getByTestId('layout-import-notice');
  await expect(notice).toContainText(`Das Layout „${name} (2)“ wurde angelegt.`);
  // The same installation has the font: nothing was replaced.
  await expect(page.getByTestId('layout-import-font')).toHaveCount(0);
  await expect(table.getByRole('row').filter({ hasText: `${name} (2)` })).toBeVisible();
  await captureScreen(page, '91-layout-from-file', { settle: async () => { await expect(notice).toBeVisible(); } });
  await page.getByRole('link', { name: `Layout „${name} (2)“ öffnen` }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Layout ${name} (2)` })).toBeVisible();
  await expect(page.getByLabel('Grundschrift').locator('option:checked')).toHaveText('Hausschrift');

  // A file that is no layout file is refused in words and creates nothing.
  await page.goto('/settings/layouts');
  await expect(table).toBeVisible();
  const before = await table.getByRole('row').count();
  await page.getByTestId('layout-import').click();
  await page.getByRole('dialog').getByLabel('Layout-Datei').setInputFiles({ name: 'x.marie-layout.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"anderes"}') });
  await page.getByRole('dialog').getByRole('button', { name: 'Layout anlegen' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Format oder eine Version');
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click();
  await expect(table.getByRole('row')).toHaveCount(before);
});

test('guides: dragged from a ruler, snapped at a corner and not at the middle of an edge, an element moved onto one, deleted with the key, applied and still there after a reload', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(layoutUrl);
  const preview = page.getByTestId('layout-preview');
  const panel = page.getByTestId('layout-panel');
  await expect(preview.getByTestId('frame-contact')).toBeVisible();
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  let previews = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/commands/layout.preview')) previews += 1;
  });
  const canvas = (await preview.locator('canvas').boundingBox())!;
  const mm = canvas.width / 210;
  const at = async (testId: string): Promise<number> => Number(await preview.getByTestId(testId).getAttribute('data-at'));
  const guides = preview.locator('[data-testid^="guide-hit-"]');

  // The rulers lie outside the page: they do not cover it.
  const left = (await preview.getByTestId('ruler-left').boundingBox())!;
  const top = (await preview.getByTestId('ruler-top').boundingBox())!;
  expect(left.x + left.width).toBeLessThanOrEqual(canvas.x + 1);
  expect(top.y + top.height).toBeLessThanOrEqual(canvas.y + 1);
  await expect(guides).toHaveCount(0);

  // A vertical guide from the left ruler, far from every corner: it follows the pointer in half millimetres, with its place as a label.
  const pull = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
  };
  const rulerX = left.x + left.width / 2;
  await pull({ x: rulerX, y: canvas.y + 150 * mm }, { x: canvas.x + 105 * mm, y: canvas.y + 150 * mm });
  await expect(preview.getByTestId('guide-label')).toBeVisible();
  await expect(preview.getByTestId('guide-corner')).toHaveCount(0);
  await page.mouse.up();
  await expect(guides).toHaveCount(1);
  expect(Math.abs((await at('guide-0')) - 105)).toBeLessThanOrEqual(0.6);
  // The new guide is chosen and its row stands highlighted in the section that opened.
  await expect(page.locator('#layout-g-guides')).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('[data-guide-row="0"]')).toHaveAttribute('data-selected', 'true');
  await expect(page.getByTestId('layout-state')).toContainText('Nicht übernommene Änderungen');

  // Released on the ruler or outside the page: nothing is made.
  await pull({ x: rulerX, y: canvas.y + 150 * mm }, { x: rulerX + 2, y: canvas.y + 120 * mm });
  await page.mouse.up();
  await expect(guides).toHaveCount(1);

  // Near a corner of a frame the guide takes it, and the corner is marked: the left edge of the contact block, to 0.1 mm.
  const contact = (await preview.getByTestId('frame-contact').boundingBox())!;
  await pull({ x: rulerX, y: contact.y + 5 }, { x: contact.x + 4, y: contact.y + 4 });
  await expect(preview.getByTestId('guide-corner')).toBeVisible();
  await page.mouse.up();
  await expect(guides).toHaveCount(2);
  const cornerAt = await at('guide-1');
  expect(Math.abs(cornerAt - (contact.x - canvas.x) / mm)).toBeLessThanOrEqual(0.4);
  expect(Math.round(cornerAt * 10) / 10).toBe(cornerAt);

  // At the middle of the same edge it does not snap: half millimetres, no mark.
  const middle = contact.x + contact.width / 2;
  await pull({ x: rulerX, y: contact.y + 3 }, { x: middle, y: contact.y + 3 });
  await expect(preview.getByTestId('guide-corner')).toHaveCount(0);
  await page.mouse.up();
  await expect(guides).toHaveCount(3);
  const middleAt = await at('guide-2');
  expect((middleAt * 2) % 1).toBe(0);
  expect(Math.abs(middleAt - (middle - canvas.x) / mm)).toBeLessThanOrEqual(0.6);

  // Moving or deleting a guide renders nothing anew: it is not printed.
  const before = previews;
  const first = preview.getByTestId('guide-hit-0');
  await first.click({ position: { x: 4.5, y: 6 } });
  await expect(page.locator('#layout-g-guides')).toBeFocused();
  const start = await at('guide-0');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => at('guide-0')).toBeCloseTo(start + 0.5, 5);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => at('guide-0')).toBeCloseTo(start - 4.5, 5);
  // A key in a field never deletes a guide.
  const row = panel.locator('[data-guide-row="2"]');
  await row.getByRole('spinbutton').click();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expect(guides).toHaveCount(3);
  // From the page: the chosen guide goes with Delete.
  await preview.getByTestId('guide-hit-0').click({ position: { x: 4.5, y: 6 } });
  await page.keyboard.press('Delete');
  await expect(guides).toHaveCount(2);
  await page.waitForTimeout(1200);
  expect(previews).toBe(before);

  // "Alle löschen" in the panel; the first row's value can be typed; the new guide is not left to the middle of the page.
  await panel.getByRole('button', { name: 'Alle löschen' }).click();
  await expect(guides).toHaveCount(0);
  await expect(panel.getByTestId('guides-none')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Senkrechte hinzufügen' })).toBeFocused();
  await expect(page.getByTestId('layout-state')).not.toContainText('Nicht übernommene Änderungen');

  // An element that is moved snaps with its edge to a guide, exactly (not to half a millimetre), and the guide is marked while it does.
  await openSection('logo');
  await panel.getByTestId('position-Logo').getByRole('radio', { name: 'Freie Position' }).check();
  await panel.getByLabel('Logo: Abstand vom Seitenrand (mm)').fill('25');
  await panel.getByLabel('Logo: Abstand von oben (mm)').fill('12');
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  await openSection('guides');
  await panel.getByRole('button', { name: 'Senkrechte hinzufügen' }).click();
  await panel.locator('[data-guide-row="0"]').getByRole('spinbutton').fill('60.3');
  await expect(preview.getByTestId('guide-0')).toHaveAttribute('data-at', '60.3');
  const logo = (await preview.getByTestId('frame-logo').boundingBox())!;
  const centre = { x: logo.x + logo.width / 2, y: logo.y + logo.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 35.2 * mm, centre.y + 3 * mm, { steps: 10 });
  await expect(preview.getByTestId('guide-0')).toHaveAttribute('data-hit', 'true');
  const dropped = nextPreview();
  await page.mouse.up();
  await dropped;
  await openSection('logo');
  await expect(panel.getByLabel('Logo: Abstand vom Seitenrand (mm)')).toHaveValue('60.3');

  // "Rahmen zeigen" off takes the rulers with the frames.
  await page.getByLabel('Rahmen zeigen').uncheck();
  await expect(preview.getByTestId('ruler-top')).toHaveCount(0);
  await page.getByLabel('Rahmen zeigen').check();
  await expect(preview.getByTestId('ruler-top')).toBeVisible();

  // Applied, and still there after a reload (with the rulers and the guide at the same place on the page).
  await expect(page.getByRole('button', { name: 'Übernehmen' })).toBeEnabled({ timeout: 15_000 });
  await captureScreen(page, '90-layout-guides', { settle: async () => { await expect(page.getByTestId('layout-state')).toBeVisible(); } });
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version');
  await page.reload();
  await expect(guides).toHaveCount(1);
  expect(await at('guide-0')).toBe(60.3);
  await openSection('guides');
  await expect(panel.locator('[data-guide-row="0"]').getByRole('spinbutton')).toHaveValue('60.3');
  const canvasAfter = (await preview.locator('canvas').boundingBox())!;
  const lineBox = (await preview.getByTestId('guide-0').boundingBox())!;
  expect(Math.abs(lineBox.x - (canvasAfter.x + (60.3 * canvasAfter.width) / 210))).toBeLessThanOrEqual(2);

  // Clean up: the guide goes (a layout without guides is the saved one again after the next apply).
  await panel.getByRole('button', { name: /^Löschen senkrechte Hilfslinie 1/u }).click();
  await expect(guides).toHaveCount(0);
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByTestId('layout-state')).toContainText('Als Version');
});

test('phone width: the panel with the preview below it, nothing scrolls sideways', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(layoutUrl);
  await expect(page.getByTestId('layout-panel')).toBeVisible();
  await expect(page.getByTestId('layout-preview').locator('canvas')).toBeVisible();
  // No dragging on a phone: no layer and no switch.
  await expect(page.getByTestId('layout-frames')).toHaveCount(0);
  await expect(page.getByLabel('Rahmen zeigen')).toHaveCount(0);
  // The sections are collapsed headings here too.
  await expect(page.locator('[data-section][data-open="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const panel = await page.getByTestId('layout-panel').boundingBox();
  const preview = await page.getByTestId('layout-preview').boundingBox();
  expect((preview?.y ?? 0) > (panel?.y ?? 0)).toBe(true);
  await captureScreen(page, 'phone-83-layout-editor');
  await page.goto('/settings/layouts');
  await expect(page.getByTestId('layouts-table')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureScreen(page, 'phone-84-layouts-list');
  await page.setViewportSize({ width: 1280, height: 900 });
});

test('a contact has its own default layout: set on the contact page, an invoice draft for it says "Vom Kontakt"', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await owner.command('layout.create', { name: 'Für Stammkundin' });
  const customer = await owner.command<{ contact: { id: string } }>('contact.create', { kind: 'company', isBusiness: true, name: 'Stammkundin Layout GmbH', addressLine1: 'Ringstraße 7', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999998', isCustomer: true });
  await page.goto(`/contacts/${customer.contact.id}`);
  const choice = page.getByLabel('Layout für Belege an diesen Kontakt');
  await expect(choice).toBeVisible();
  await choice.selectOption({ label: 'Für Stammkundin' });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'gespeichert' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Layout für Belege an diesen Kontakt')).toHaveValue(/^[0-9a-f-]{36}$/u);
  await captureScreen(page, '89-contact-default-layout', { settle: async () => { await expect(page.getByTestId('contact-form-layout')).toBeVisible(); } });
  const draft = await owner.command<{ id: string }>('invoice.draft.create', { contactId: customer.contact.id, lines: [{ name: 'Beratung', unitPrice: 10_000 }] });
  await page.goto(`/invoices/${draft.id}`);
  const select = page.getByLabel('Layout', { exact: true });
  await expect(select).toBeVisible();
  await expect(select.locator('option').first()).toHaveText('Vom Kontakt (Für Stammkundin)');
  await expect(select).toHaveValue('');
});

/** The pixels of the page canvas of the preview, reduced to `width` columns of grey values (0 to 255). */
async function pagePixels(width = 160): Promise<{ w: number; h: number; pixels: number[] }> {
  return page.getByTestId('layout-preview').locator('canvas').first().evaluate((canvas: HTMLCanvasElement, columns: number) => {
    const rows = Math.round((columns * canvas.height) / canvas.width);
    const small = document.createElement('canvas');
    small.width = columns;
    small.height = rows;
    const context = small.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, columns, rows);
    const data = context.getImageData(0, 0, columns, rows).data;
    const pixels: number[] = [];
    for (let at = 0; at < data.length; at += 4) pixels.push(Math.round(0.299 * (data[at] ?? 0) + 0.587 * (data[at + 1] ?? 0) + 0.114 * (data[at + 2] ?? 0)));
    return { w: columns, h: rows, pixels };
  }, width);
}

/** Waits until the page canvas has stopped changing (the PDF is drawn by pdf.js a moment after the answer). */
async function settledPixels(): Promise<{ w: number; h: number; pixels: number[] }> {
  let last = await pagePixels();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.waitForTimeout(150);
    const next = await pagePixels();
    if (next.w === last.w && next.h === last.h && next.pixels.every((value, index) => value === last.pixels[index]) && next.pixels.some((value) => value < 200)) return next;
    last = next;
  }
  throw new Error('the page canvas did not settle');
}

/** The next answer with a page for this sample, as a drawing (the fast preview) or as the PDF. */
const previewOf = (sample: string, kind: 'fast' | 'pdf'): Promise<unknown> =>
  page.waitForResponse(
    async (response) => {
      if (!response.url().endsWith('/api/commands/layout.preview') || !response.ok()) return false;
      const body = response.request().postDataJSON() as { sample?: string; output?: string };
      return body.sample === sample && (body.output === 'drawing') === (kind === 'fast') && hasPage((await response.json()) as { contentBase64: string | null; drawing?: unknown });
    },
  );

const difference = (a: { pixels: number[] }, b: { pixels: number[] }): { mean: number; worstBlock: number } => {
  const diffs = a.pixels.map((value, index) => Math.abs(value - (b.pixels[index] ?? 0)));
  const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
  return { mean, worstBlock: Math.max(...diffs) };
};

test('the fast preview: the page is never blank and its canvas is never replaced while changes are drawn; it is close to the PDF; the box switches, is remembered, and the download is the PDF', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(layoutUrl);
  const panel = page.getByTestId('layout-panel');
  const preview = page.getByTestId('layout-preview');
  const pdfBox = page.getByRole('checkbox', { name: 'PDF-Vorschau' });
  await expect(pdfBox).not.toBeChecked();
  await expect(preview.locator('canvas').first()).toBeVisible();
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });

  // The toolbar is one row at 1280 px and the page does not get wider.
  const toolbar = (await page.getByTestId('layout-toolbar').boundingBox())!;
  expect(toolbar.height, 'one row').toBeLessThan(110);
  for (const part of [page.getByTestId('layout-sample'), page.getByTestId('layout-kind'), pdfBox, page.getByRole('checkbox', { name: 'Rahmen zeigen' })]) {
    const box = (await part.boundingBox())!;
    expect(box.y, 'inside the toolbar').toBeGreaterThanOrEqual(toolbar.y - 1);
    expect(box.y + box.height, 'inside the toolbar').toBeLessThanOrEqual(toolbar.y + toolbar.height + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await captureScreen(page, '94-layout-preview-fast', { settle: async () => { await expect(page.getByTestId('layout-toolbar')).toBeVisible(); await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 }); } });

  // A sampler looks at every frame: the canvas is the same element, and it has ink on it.
  await openSection('type');
  await page.evaluate(() => {
    const first = document.querySelector('[data-testid="layout-preview"] canvas') as HTMLCanvasElement;
    const stats = { frames: 0, blank: 0, replaced: 0, running: true };
    (window as unknown as { __sampler: typeof stats }).__sampler = stats;
    const small = document.createElement('canvas');
    small.width = 40;
    small.height = 56;
    const context = small.getContext('2d')!;
    const tick = (): void => {
      if (!stats.running) return;
      const now = document.querySelector('[data-testid="layout-preview"] canvas') as HTMLCanvasElement | null;
      stats.frames += 1;
      if (now !== first) stats.replaced += 1;
      else if (now.width === 0) stats.blank += 1;
      else {
        context.clearRect(0, 0, 40, 56);
        context.drawImage(now, 0, 0, 40, 56);
        const data = context.getImageData(0, 0, 40, 56).data;
        let ink = false;
        for (let at = 0; at < data.length; at += 4) if ((data[at] ?? 255) < 200) ink = true;
        if (!ink) stats.blank += 1;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const startFont = await panel.getByLabel('Grundschrift').inputValue();
  const other = startFont === 'lora' ? 'inter' : 'lora';
  for (const font of [other, startFont, other, startFont]) {
    const drawn = nextPreview();
    await panel.getByLabel('Grundschrift').selectOption(font);
    await drawn;
  }
  for (const sample of ['several_pages', 'short', 'several_pages', 'short']) {
    const drawn = nextPreview();
    await page.getByTestId('layout-sample').selectOption(sample);
    await drawn;
  }
  await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  const stats = await page.evaluate(() => {
    const s = (window as unknown as { __sampler: { frames: number; blank: number; replaced: number; running: boolean } }).__sampler;
    s.running = false;
    return s;
  });
  expect(stats.frames).toBeGreaterThan(20);
  expect(stats.blank, 'frames with an empty page').toBe(0);
  expect(stats.replaced, 'frames with another canvas').toBe(0);

  // The fast picture and the PDF picture of the same pages are close to each other (this is what keeps the two from drifting apart).
  const reported: string[] = [];
  for (const sample of ['short', 'several_pages']) {
    const select = page.getByTestId('layout-sample');
    if ((await select.inputValue()) !== sample) {
      const fastDrawn = previewOf(sample, 'fast');
      await select.selectOption(sample);
      await fastDrawn;
    }
    await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
    const pages = sample === 'several_pages' ? 2 : 1;
    const fast: Array<Awaited<ReturnType<typeof pagePixels>>> = [];
    for (let number = 1; number <= pages; number += 1) {
      if (number > 1) await page.getByRole('button', { name: 'Nächste Seite' }).click();
      fast.push(await settledPixels());
    }
    // The box on: the view stays where it was (the last page), the old picture is there until the PDF is.
    const pdfDrawn = previewOf(sample, 'pdf');
    await pdfBox.check();
    await pdfDrawn;
    await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
    for (let number = pages; number >= 1; number -= 1) {
      if (number < pages) await page.getByRole('button', { name: 'Vorherige Seite' }).click();
      const pdf = await settledPixels();
      const found = difference(fast[number - 1]!, pdf);
      reported.push(`${sample} page ${number}: mean ${found.mean.toFixed(2)}, worst ${found.worstBlock}`);
      expect(fast[number - 1]!.w).toBe(pdf.w);
      expect(fast[number - 1]!.h).toBe(pdf.h);
      expect(found.mean, `${sample} page ${number}`).toBeLessThan(3);
      expect(found.worstBlock, `${sample} page ${number}`).toBeLessThan(70);
    }
    const backToFast = previewOf(sample, 'fast');
    await pdfBox.uncheck();
    await backToFast;
    await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 });
  }
  console.log(`fast against PDF: ${reported.join('; ')}`);

  // The box is remembered per browser; in the fast preview the download is the real PDF.
  await pdfBox.check();
  await captureScreen(page, '95-layout-preview-pdf', { settle: async () => { await expect(page.getByTestId('layout-preview-state')).toHaveText('', { timeout: 15_000 }); } });
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'PDF-Vorschau' })).toBeChecked();
  await page.getByRole('checkbox', { name: 'PDF-Vorschau' }).uncheck();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'PDF-Vorschau' })).not.toBeChecked();
  await expect(page.getByTestId('layout-preview').locator('canvas').first()).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('layout-preview').getByRole('button', { name: 'Datei herunterladen' }).click();
  const file = await download;
  const bytes = readFileSync((await file.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');

  // The changes of this test are not applied.
  await expect(page.getByRole('button', { name: 'Verwerfen' })).toBeDisabled();
});
