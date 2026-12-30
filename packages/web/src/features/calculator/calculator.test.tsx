import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { asNewLine, parseRate, parseRules, segmentsOf, withLine, type Calculation, type Line, type Setting } from './model';

const SCOPES = ['estimates:read', 'estimates:write', 'contacts:read', 'contacts:write', 'items:read', 'items:write', 'receipts:read', 'calculation_settings:write'];
const ID = '00000000-0000-4000-8000-000000000001';
const line = (over: Partial<Line> = {}): Line => ({
  id: 'l-1', name: 'Lackieren', item: null, proposedItem: null, unit: 'hour', unitName: null, quantity: '8', quantityInEstimate: '8', reserve: true, unitPrice: 60_00, priceFrom: 'person', purchasePrice: null,
  amount: 480_00, shareOfSum: 100, derivation: null, problems: [], changed: false, ...over,
});
const calculation = (over: Partial<Calculation> = {}): Calculation => ({
  id: ID, title: 'Türen', text: 'Acht Stunden lackieren', version: 3, lines: [line()], leftOut: [], questions: [], sum: 480_00, open: 0, toldTotal: null, surchargeBp: 0, reserveBp: 0, run: null, estimate: null,
  createdAt: '2026-12-30T10:00:00.000Z', updatedAt: '2026-12-30T10:00:00.000Z', ...over,
});
const setting = (over: Partial<Setting> = {}): Setting => ({
  state: 'off', provider: null, url: null, model: null, reasoningEffort: null, send: [], surchargeBp: 0, reserveBp: 0, rules: [], notAsked: 'calculator_off', providerAvailable: null, onThisMachine: false,
  publicHost: false, measured: null, consent: null, usageThisMonth: { runs: 0, tokensIn: 0, tokensOut: 0 }, ...over,
});
const HETZNER = { provider: 'openai_compatible' as const, url: 'https://inference.hetzner.com/api/v1', host: 'inference.hetzner.com', publicHost: true };

function serve(routes: Record<string, Handler>, role: 'owner' | 'member' = 'owner', current: Setting = setting()) {
  return mockApi(
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ role, scopes: role === 'owner' ? SCOPES : SCOPES.filter((scope) => scope !== 'calculation_settings:write') })),
      'POST /api/commands/calculation_settings.get': () => ok(current),
      'POST /api/commands/calculation.list': () => ok({ calculations: [], nextAfterId: null }),
      'POST /api/commands/item.list': () => ok({ items: [], nextAfterId: null }),
      'POST /api/commands/contact.list': () => ok({ contacts: [], nextAfterId: null }),
      ...routes,
    }),
  );
}

describe('what the page calculates with', () => {
  it('reads a rate as it is typed, and refuses what is none', () => {
    expect([parseRate('12,5'), parseRate('150 %'), parseRate(''), parseRate('0'), parseRate('1000')]).toEqual([1250, 15_000, 0, 0, 100_000]);
    expect([parseRate('-5'), parseRate('zehn'), parseRate('1000,01'), parseRate('1,234')]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('reads one rule per line and leaves out empty ones', () => {
    expect(parseRules(' a \n\n b')).toEqual(['a', 'b']);
    expect(parseRules('x'.repeat(301))).toBeUndefined();
    expect(parseRules(Array.from({ length: 31 }, (_, n) => `r${n}`).join('\n'))).toBeUndefined();
  });

  it('marks told words where they stand as words, whatever their case and the space between them', () => {
    const marked = (text: string, words: string[]) => segmentsOf(text, words).filter((segment) => segment.marked).map((segment) => segment.text);
    expect(marked('Acht Stunden, dann 18 Stunden', ['8 Stunden', 'acht stunden'])).toEqual(['Acht Stunden']);
    expect(marked('zwei\n Tage (fix)', ['zwei Tage', '(fix)'])).toEqual(['zwei\n Tage', '(fix)']);
    expect(segmentsOf('ab c', ['x']).map((segment) => segment.text)).toEqual(['ab c']);
    expect(segmentsOf('ab c', ['ab']).map((segment) => segment.text).join('')).toBe('ab c');
  });

  it('changes one line among all, and nothing when it is gone', () => {
    const both = calculation({ lines: [line(), line({ id: 'l-2' })] });
    expect(withLine('l-2', { quantity: '3' })(both)).toEqual({ lines: [{ id: 'l-1' }, { id: 'l-2', quantity: '3' }] });
    expect(withLine('l-9', { quantity: '3' })(both)).toBeUndefined();
  });

  it('brings a line back with what its price came from', () => {
    expect(asNewLine(line({ priceFrom: 'bought', purchasePrice: 100_00, unitPrice: 120_00 }))).toEqual({ name: 'Lackieren', unit: 'hour', unitName: null, quantity: '8', purchasePrice: 100_00, reserve: true });
    expect(asNewLine(line({ item: { id: 'i-1', number: null, name: 'Stunde' }, priceFrom: 'item' }))).toEqual({ name: 'Lackieren', itemId: 'i-1', quantity: '8', reserve: true });
  });
});

describe('a calculation', () => {
  it('makes a change once more when an answer came in between, and keeps what was typed', async () => {
    let version = 3;
    const api = serve({
      'POST /api/commands/calculation.get': () => ok({ calculation: calculation({ version }) }),
      'POST /api/commands/calculation.update': ({ body }) => {
        if (body.expectedVersion !== 4) {
          version = 4;
          return fail(422, 'domain_error', 'changed', { code: 'calculation_changed' });
        }
        return ok({ calculation: calculation({ version: 5, lines: [line({ quantity: '9', amount: 540_00 })], sum: 540_00 }) });
      },
    });
    const user = userEvent.setup();
    renderApp(`/calculator/${ID}`);
    const field = await screen.findByLabelText('Menge');
    await user.clear(field);
    await user.type(field, '9{Enter}');
    await waitFor(() => expect(screen.getByTestId('calc-sum')).toHaveTextContent('540,00'));
    expect(field).toHaveValue('9');
    expect(api.callsTo('POST /api/commands/calculation.update').map((call) => call.body)).toEqual([
      { id: ID, expectedVersion: 3, lines: [{ id: 'l-1', quantity: '9' }] },
      { id: ID, expectedVersion: 4, lines: [{ id: 'l-1', quantity: '9' }] },
    ]);
  });

  it('says that a line is gone instead of saving into another one', async () => {
    let lines = [line()];
    const api = serve({
      'POST /api/commands/calculation.get': () => ok({ calculation: calculation({ lines }) }),
      'POST /api/commands/calculation.update': () => {
        lines = [line({ id: 'l-new' })];
        return fail(422, 'domain_error', 'changed', { code: 'calculation_changed' });
      },
    });
    const user = userEvent.setup();
    renderApp(`/calculator/${ID}`);
    await user.type(await screen.findByLabelText('Menge'), '1{Enter}');
    expect(await screen.findByText(/Diese Zeile gibt es nicht mehr/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/calculation.update')).toHaveLength(1);
  });

  it('marks doubt, what was not counted, problems and a line that is most of the sum', async () => {
    const factor = { words: 'acht', origin: 'told' as const, op: 'times' as const, value: 8, unit: 'hour', per: null, doubt: null, counted: true };
    const doubtful = line({
      shareOfSum: 80,
      problems: ['price_not_in_text'],
      derivation: { parts: [{ sign: 'plus', factors: [factor, { ...factor, words: 'beide Seiten', value: 2, unit: 'face', counted: false }, { ...factor, words: 'drei', value: 3, unit: 'day', doubt: 'words_not_found' }] }], waste: null, way: null, assumptions: ['there_and_back'] },
    });
    serve({ 'POST /api/commands/calculation.get': () => ok({ calculation: calculation({ lines: [doubtful, line({ id: 'l-2', shareOfSum: 10 }), line({ id: 'l-3', shareOfSum: 10 })] }) }) });
    renderApp(`/calculator/${ID}`);
    const how = await screen.findByTestId('calc-how');
    expect(how).toHaveTextContent('2 Seiten („beide Seiten“) (nicht mitgerechnet)');
    expect(how).toHaveTextContent('3 Tage („drei“)angenommen Diese Worte stehen nicht in Ihrem Text.');
    expect(how).toHaveTextContent('hin und zurück, also doppelt (angenommen)');
    expect(screen.getByTestId('calc-line-large')).toHaveTextContent('80 %');
    expect(screen.getByText(/einen Preis genannt, der nicht in Ihrem Text steht/u)).toBeInTheDocument();
  });

  it('a failed question names the reason and can be asked again', async () => {
    const run = { id: 'r-1', state: 'failed' as const, failure: 'timeout' as const, host: 'h', model: 'm', sent: [], itemsSent: 0, itemsTotal: 0, tokensIn: 0, tokensOut: 0, durationMs: 1, createdAt: '2026-12-30T10:00:00.000Z', finishedAt: '2026-12-30T10:00:01.000Z' };
    const api = serve(
      { 'POST /api/commands/calculation.get': () => ok({ calculation: calculation({ run }) }), 'POST /api/commands/calculation.run': () => ok({ calculation: calculation({ run: { ...run, state: 'done', failure: null } }) }) },
      'owner',
      setting({ state: 'on', notAsked: null, provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'm', onThisMachine: true, measured: 'not_measured' }),
    );
    const user = userEvent.setup();
    renderApp(`/calculator/${ID}`);
    expect(await screen.findByTestId('calc-run-failed')).toHaveTextContent('nicht rechtzeitig');
    await user.click(await screen.findByRole('button', { name: 'Noch einmal versuchen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/calculation.run')).toHaveLength(1));
  });
});

describe('who sees the calculator', () => {
  it('without a provider only the owner has it in the navigation', async () => {
    serve({}, 'member');
    renderApp('/calculator');
    await screen.findByRole('heading', { name: 'Kalkulator', level: 1 });
    expect(await screen.findByTestId('calc-not-asked')).toHaveTextContent('Einstellen kann das die Inhaberin oder der Inhaber.');
    expect(screen.queryByRole('link', { name: 'Kalkulator' })).not.toBeInTheDocument();
  });

  it('with a provider everybody who may read estimates has it', async () => {
    serve({}, 'member', setting({ providerAvailable: HETZNER }));
    renderApp('/calculator');
    expect((await screen.findAllByRole('link', { name: 'Kalkulator' })).length).toBeGreaterThan(0);
  });

  it('before a text goes to a public host the page says where it goes and that persons can stand in it', async () => {
    serve({}, 'member', setting({ state: 'on', notAsked: null, ...HETZNER, model: 'glm', send: ['item_names'], publicHost: true, measured: 'not_measured', providerAvailable: HETZNER }));
    renderApp('/calculator');
    expect(await screen.findByTestId('calc-where')).toHaveTextContent('Der Text geht an inference.hetzner.com. Nennt er Personen oder Adressen, gehen sie mit.');
    expect(screen.getByTestId('calc-where')).toHaveTextContent('Dazu sieht das Modell: Namen und Einheiten der Artikel.');
  });
});

describe('the setting for a public host', () => {
  const routes = (current: () => Setting): Record<string, Handler> => ({
    'POST /api/commands/calculation_settings.get': () => ok(current()),
    'POST /api/commands/calculation_settings.check': () => ok({ status: 'ok', provider: 'openai_compatible', host: HETZNER.host, models: [{ name: 'glm', measured: 'not_measured' }] }),
    'POST /api/commands/extraction_settings.get': () =>
      ok({ destinations: [{ id: 'hetzner', providerName: 'Hetzner Online GmbH', host: HETZNER.host, baseUrl: HETZNER.url, countries: ['DE'], storageStatement: 'No prompts are stored.', readOn: '2026-12-19', sources: [], models: [] }] }),
    'POST /api/commands/calculation_settings.set': () => ok({}),
    'POST /api/commands/calculation_consent.give': () => ok({}),
  });

  it('starts with no tick, and nothing is stored before the person agrees; the consent names the kinds and comes first', async () => {
    const api = serve(routes(() => setting({ providerAvailable: HETZNER })));
    const user = userEvent.setup();
    renderApp('/settings/calculator');
    await user.click(await screen.findByRole('radio', { name: /Mit einem Modell/u }));
    for (const box of within(screen.getByRole('group', { name: 'Was das Modell sehen darf' })).getAllByRole('checkbox')) expect(box).not.toBeChecked();
    expect(await screen.findByText('Hetzner Online GmbH')).toBeInTheDocument();
    const agree = screen.getByTestId('calc-setup-agree');
    await user.click(agree);
    // A tick after the agreement changes what was agreed to.
    await user.click(screen.getByTestId('calc-sees-item_names'));
    expect(agree).not.toBeChecked();
    expect(screen.getByTestId('calc-setup-consent')).toHaveTextContent('an inference.hetzner.com sendet und dazu: Namen und Einheiten der Artikel.');
    await user.selectOptions(await screen.findByLabelText('Modell', { selector: 'select' }), 'glm');
    await user.click(screen.getByTestId('calc-setup-save'));
    expect(await screen.findByText('Bitte bestätigen Sie die Zustimmung.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/calculation_consent.give')).toHaveLength(0);
    expect(api.callsTo('POST /api/commands/calculation_settings.set')).toHaveLength(0);
    await user.click(agree);
    await user.click(screen.getByTestId('calc-setup-save'));
    await screen.findByTestId('calc-setup-saved');
    const stored = api.calls.filter((call) => /consent\.give|settings\.set$/u.test(call.path)).map((call) => [call.path.split('/').at(-1), call.body]);
    expect(stored).toEqual([
      ['calculation_consent.give', { host: HETZNER.host, agreementConcluded: true, send: ['item_names'] }],
      ['calculation_settings.set', { state: 'on', model: 'glm', send: ['item_names'], reasoningEffort: null }],
    ]);
  });

  it('a tick less needs no new consent', async () => {
    const consent = { providerName: 'Hetzner Online GmbH', host: HETZNER.host, country: 'DE', storageStatement: 's', agreementConcluded: true as const, send: ['item_names' as const, 'rules' as const], givenAt: '2026-12-30T10:00:00.000Z', givenBy: 'u-1' };
    const api = serve(routes(() => setting({ state: 'on', notAsked: null, provider: 'openai_compatible', url: HETZNER.url, model: 'glm', send: ['item_names', 'rules'], publicHost: true, measured: 'not_measured', consent, providerAvailable: HETZNER })));
    const user = userEvent.setup();
    renderApp('/settings/calculator');
    expect(await screen.findByTestId('calc-setup-consent-stored')).toBeInTheDocument();
    expect(screen.queryByTestId('calc-setup-consent')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('calc-sees-rules'));
    expect(screen.queryByTestId('calc-setup-consent')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('calc-setup-save'));
    await screen.findByTestId('calc-setup-saved');
    expect(api.callsTo('POST /api/commands/calculation_consent.give')).toHaveLength(0);
    expect(api.callsTo('POST /api/commands/calculation_settings.set')[0]?.body).toMatchObject({ send: ['item_names'] });
    await user.click(screen.getByTestId('calc-sees-item_prices'));
    expect(screen.getByTestId('calc-setup-consent')).toBeInTheDocument();
  });
});
