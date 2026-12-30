/**
 * The calculator (ADR-0079) in a real browser against the real server and a mock Ollama on a loopback port: the setting with its ticks, a told project, the questions, the lines a
 * person completes, and the estimate draft. Its own server and database.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { Answer, AnswerLine, Factor } from '../../extraction/src/calculation/answer.ts';
import { VISION_MODEL, startMockOllama, type MockOllama } from '../../extraction/src/ollama-vision/mock-ollama.ts';
import { bootstrapOwner, type Owner } from './bootstrap.ts';
import { captureScreen, expect, expectAccessible, expectNoForeignRequests, openApp, test } from './fixtures.ts';
import { startHarness, type Harness } from './harness.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

let harness: Harness;
let owner: Owner;
let ollama: MockOllama;
let context: BrowserContext;
let page: Page;
let requests: string[] = [];
let answer: Answer;

const TEXT = 'Beim Kunden sechs Türen abschleifen und lackieren, zwei Tage zu acht Stunden. Vorher drei Stunden abkleben. Den Lack kaufe ich um 100 Euro, dazu eine Leiter mieten. Insgesamt habe ich 2000 Euro gesagt.';
const factor = (words: string, value: number, more: Partial<Factor> = {}): Factor => ({ words, origin: 'told', op: 'times', value, unit: 'none', per: null, ...more });
const line = (name: string, more: Partial<AnswerLine>): AnswerLine => ({ name, item: null, unit: null, unitName: null, quantity: null, waste: null, way: null, price: null, ...more });

/** What the model says: one item of the list, an assumed number, a bought thing, a line without a price, a question. */
const firstAnswer: Answer = {
  lines: [
    line('Türen schleifen und lackieren', { item: '1', quantity: [{ sign: 'plus', factors: [factor('zwei Tage', 2, { unit: 'day' }), factor('acht Stunden', 8, { unit: 'hour', per: 'day' })] }] }),
    line('Abkleben', { item: '1', quantity: [{ sign: 'plus', factors: [factor('drei Stunden', 3, { unit: 'hour' }), factor('zwei Räume', 2, { origin: 'assumed' })] }] }),
    line('Lack', { unit: 'flat', price: { words: 'um 100 Euro', kind: 'purchase', per: 'line', amount: 100 } }),
    line('Leiter mieten', { unit: 'day', quantity: [{ sign: 'plus', factors: [factor('zwei Tage', 2, { unit: 'day' })] }] }),
  ],
  questions: [{ question: 'Wie viele Anstriche?', assumed: 'einer' }],
  total: { words: 'Insgesamt habe ich 2000 Euro gesagt', amount: 2000 },
};

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  answer = firstAnswer;
  ollama = await startMockOllama({
    tags: VISION_MODEL.tags,
    show: VISION_MODEL.show,
    assign: (_body, res) => {
      // Slow enough that the page is seen while it waits.
      setTimeout(() => res.end(`${JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(answer) }, done: true, done_reason: 'stop', prompt_eval_count: 1200, eval_count: 340 })}\n`), 400);
    },
  });
  harness = await startHarness();
  owner = await bootstrapOwner(harness);
  ({ context, page, requests } = await openApp(browser, harness));
  await context.addCookies([{ name: owner.cookie.name, value: owner.cookie.value, url: harness.origin }]);
  await owner.command('contact.create', { kind: 'company', name: 'Kundin Moser GmbH', addressLine1: 'Ringstraße 5', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU99999999', isCustomer: true });
});

test.afterAll(async () => {
  expectNoForeignRequests(requests, harness.origin);
  await context.close();
  await harness.stop();
  await ollama.close();
});

const saved = () => expect(page.getByTestId('calc-save-state')).toHaveAttribute('data-state', 'saved');
const lineNamed = (name: string) => page.getByTestId('calc-line').filter({ has: page.getByRole('button', { name: `Herausnehmen: ${name}` }) });

test('without a provider the owner is told where to set one up, and a project can still be filled in by hand', async () => {
  await page.goto('/calculator');
  await expect(page.getByTestId('calc-not-asked')).toHaveAttribute('data-reason', 'calculator_off');
  await expect(page.getByTestId('calc-no-items')).toBeVisible();
  await page.getByTestId('calc-text').fill('Ein Tag Beratung');
  await page.getByTestId('calc-create').click();
  await expect(page.getByTestId('calc-told')).toHaveText('Ein Tag Beratung');
  await page.getByRole('textbox', { name: 'Neue Zeile' }).fill('Beratung');
  await page.getByTestId('calc-add-line').click();
  const line = lineNamed('Beratung');
  await expect(line).toHaveAttribute('data-open', 'true');
  await line.getByLabel('Menge').fill('1');
  await line.getByLabel('Einheit').selectOption('day');
  await line.getByLabel('Preis netto').first().fill('800');
  await page.keyboard.press('Enter');
  await expect(line.getByTestId('calc-line-amount')).toHaveText(/800,00\s€/u);
  await expect(page.getByTestId('calc-sum')).toHaveText(/800,00\s€/u);
  await page.goto('/settings/calculator');
  await expect(page.getByTestId('calc-setup-no-provider')).toBeVisible();
});

test('the setting: the model, a tick for each kind of data, surcharge, reserve and rules', async () => {
  await owner.command('item.create', { name: 'Arbeitsstunde', unit: 'hour', unitPriceNet: 60_00 });
  await owner.command('extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'vision-test:8b' });
  await page.goto('/settings');
  await page.getByTestId('calculator-link').click();
  await page.getByRole('radio', { name: /Mit einem Modell/u }).check();
  await page.getByTestId('calc-setup-models').selectOption('vision-test:8b');
  // In the own network everything is ticked at the start.
  for (const kind of ['item_names', 'item_descriptions', 'item_prices', 'rules', 'percentages']) await expect(page.getByTestId(`calc-sees-${kind}`)).toBeChecked();
  await page.getByTestId('calc-sees-percentages').uncheck();
  await page.getByTestId('calc-setup-save').click();
  await expect(page.getByTestId('calc-setup-saved')).toContainText('vision-test:8b');
  await expect(page.getByTestId('calc-setup-state')).toContainText('vision-test:8b');
  await expect(page.getByTestId('calc-setup-measured')).toContainText('nicht gemessen');
  await page.getByLabel('Aufschlag auf Einkauf in %').fill('20');
  await page.getByLabel('Reserve auf Arbeitszeit in %').fill('10');
  await page.getByLabel('Eigene Regeln').fill('Anfahrt ab 20 km verrechnen\nMindestens zwei Stunden');
  await page.getByTestId('calc-basis-save').click();
  await expect(page.getByTestId('calc-basis-saved')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureScreen(page, 'calculator-settings');
});

test('a told project: lines with where each number comes from, the open price, the question and the told total', async () => {
  await page.goto('/calculator');
  await expect(page.getByTestId('calc-where')).toContainText('verlässt ihn nicht');
  await page.getByTestId('calc-text').fill(TEXT);
  await page.getByLabel('Titel (freiwillig)').fill('Türen Moser');
  await captureScreen(page, 'calculator');
  await page.getByTestId('calc-create').click();
  await expect(page.getByTestId('calc-asking')).toBeVisible();
  await expect(page.getByTestId('calc-line')).toHaveCount(4, { timeout: 20_000 });
  // 16 hours, 17,6 with the reserve, at 60 euros.
  const doors = lineNamed('Türen schleifen und lackieren');
  await expect(doors.getByLabel('Menge')).toHaveValue('16');
  await expect(doors.getByTestId('calc-line-printed')).toContainText('17,6');
  await expect(doors.getByTestId('calc-line-amount')).toHaveText(/1\.056,00\s€/u);
  await expect(lineNamed('Abkleben').getByTestId('calc-how')).toContainText('angenommen');
  await expect(lineNamed('Lack')).toContainText('Einkaufspreis plus Aufschlag');
  await expect(lineNamed('Lack').getByTestId('calc-line-amount')).toHaveText(/120,00\s€/u);
  await expect(lineNamed('Leiter mieten')).toContainText('Der Preis fehlt.');
  await expect(page.getByTestId('calc-open')).toContainText('Eine Zeile ist noch offen');
  await expect(page.getByTestId('calc-told-total')).toContainText('darunter');
  await expect(page.getByTestId('calc-told').locator('mark').first()).toHaveText('zwei Tage');
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureScreen(page, 'calculation');
});

test('an open line keeps the draft back; the price is typed, the line becomes an item, a line goes and comes back', async () => {
  await page.getByTestId('calc-make-estimate').click();
  await expect(page.getByTestId('calc-obstacle')).toHaveAttribute('data-kind', 'needsComplete');
  const ladder = lineNamed('Leiter mieten');
  await ladder.getByLabel('Preis netto').first().fill('zwölf');
  await page.keyboard.press('Tab');
  await expect(ladder).toContainText('Bitte ein Betrag wie');
  await page.getByTestId('calc-make-estimate').click();
  await expect(page.getByTestId('calc-obstacle')).toHaveAttribute('data-kind', 'needsValid');
  await ladder.getByLabel('Preis netto').first().fill('25');
  await page.keyboard.press('Tab');
  // Days count as working time: the reserve is on a rented ladder too, the line shows it, and a tick takes it off.
  await expect(ladder.getByTestId('calc-line-amount')).toHaveText(/55,00\s€/u);
  await ladder.locator('summary').click();
  await ladder.getByLabel('Reserve auf diese Arbeitszeit rechnen').uncheck();
  await expect(ladder.getByTestId('calc-line-amount')).toHaveText(/50,00\s€/u);
  await ladder.getByRole('button', { name: 'Als Artikel speichern: Leiter mieten' }).click();
  await expect(ladder).toContainText('Artikel: Leiter mieten');
  await saved();
  await lineNamed('Lack').getByRole('button', { name: 'Herausnehmen: Lack' }).click();
  await expect(page.getByTestId('calc-line')).toHaveCount(3);
  await page.getByTestId('calc-removed').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(lineNamed('Lack').getByTestId('calc-line-amount')).toHaveText(/120,00\s€/u);
});

test('an answered question asks the model again; what the person changed stays', async () => {
  answer = { ...firstAnswer, questions: [], lines: firstAnswer.lines.map((one) => (one.name === 'Abkleben' ? { ...one, quantity: [{ sign: 'plus', factors: [factor('drei Stunden', 3, { unit: 'hour' })] }] } : one)) };
  await page.getByLabel('Wie viele Anstriche?').fill('zwei');
  await page.getByTestId('calc-answer').click();
  await expect(lineNamed('Abkleben').getByLabel('Menge')).toHaveValue('3', { timeout: 20_000 });
  await expect(lineNamed('Leiter mieten')).toContainText('von Ihnen geändert');
  await expect(page.getByTestId('calc-left-out')).toContainText('Leiter mieten');
  const asked = ollama.requests.filter((request) => request.path === '/api/chat').at(-1);
  expect(JSON.stringify(asked?.body)).toContain('zwei');
  await page.getByTestId('calc-sent').locator('summary').click();
  await expect(page.getByTestId('calc-sent')).toContainText('1.200 Tokens');
});

test('the draft: a fixed price names the services without prices, and the calculation links to it', async () => {
  await page.getByRole('combobox', { name: 'Kunde' }).fill('moser');
  await page.getByRole('option', { name: /Kundin Moser GmbH/u }).click();
  await page.getByRole('radio', { name: /Pauschale/u }).check();
  await page.getByTestId('calc-make-estimate').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Angebot bearbeiten' })).toBeVisible();
  await expect(page.locator('#line-0-name')).toHaveValue('Türen Moser');
  await page.goBack();
  await expect(page.getByTestId('calc-estimate-link')).toContainText('Entwurf öffnen');
  await page.goto('/calculator');
  await expect(page.getByTestId('calc-table')).toContainText('Angebot angelegt');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('Türen');
  await expect(page.getByTestId('calc-table').getByRole('row')).toHaveCount(2);
});

test('on a phone the page has no sideways scrolling and passes the accessibility check; deleting asks first', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Türen Moser' }).click();
  await expect(page.getByTestId('calc-line').first()).toBeVisible();
  await page.getByTestId('calc-sent').scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectAccessible(page, 'calculation on a phone');
  await captureScreen(page, 'calculation-phone', { locales: ['de-AT'] });
  await page.getByTestId('calc-delete').click();
  await page.getByTestId('calc-delete-confirm').click();
  await expect(page).toHaveURL(/\/calculator$/u);
  await expect(page.getByTestId('calc-table')).not.toContainText('Türen Moser');
  await page.setViewportSize({ width: 1280, height: 800 });
});
