import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const OWNER_SCOPES = ['receipts:read', 'receipts:write', 'extraction_settings:write', 'ledger:read'];
const UNDECIDED = { state: 'undecided', url: null, model: null, trustedNetwork: false, onThisMachine: false, textRecognition: false, inboxWaiting: 0 };
const ON = { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'qwen-vision:7b', trustedNetwork: false, onThisMachine: true, textRecognition: true, inboxWaiting: 0 };
const OK_HERE = { status: 'ok', onThisMachine: true, models: [{ name: 'qwen-vision:7b' }, { name: 'llava:13b' }], storedModelUsable: null };

const routes = (get: unknown, extra: Record<string, Handler> = {}, scopes: string[] = OWNER_SCOPES) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/extraction_settings.get': () => ok(get),
    ...extra,
  });

describe('the page Belegerkennung', () => {
  it('is linked from the settings', async () => {
    mockApi(routes(UNDECIDED));
    renderApp('/settings');
    expect(await screen.findByTestId('extraction-link')).toHaveAttribute('href', '/settings/extraction');
  });

  it('says that nothing was decided and checks nothing', async () => {
    const api = mockApi(routes(UNDECIDED));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-text')).toHaveTextContent('Noch nicht entschieden');
    expect(api.callsTo('POST /api/commands/extraction_settings.check')).toHaveLength(0);
    expect(screen.getByTestId('extraction-form')).toBeInTheDocument();
    expect(screen.getByLabelText('Adresse von Ollama')).toHaveValue('http://127.0.0.1:11434');
  });

  it('says what is true about photos and scans: read by MARIE itself only when the server has the model files', async () => {
    mockApi(routes({ ...UNDECIDED, textRecognition: true }));
    const { unmount } = renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-text')).toHaveTextContent('den Text von Fotos und Scans selbst');
    unmount();
    mockApi(routes(UNDECIDED));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-text')).toHaveTextContent('liest MARIE nur den Text von PDFs, ohne Modell');
    expect(screen.getByTestId('extraction-state-text')).not.toHaveTextContent('Fotos');
  });

  it('shows a stored setting with address and model and checks the stored address without changing anything', async () => {
    const api = mockApi(routes(ON, { 'POST /api/commands/extraction_settings.check': () => ok({ ...OK_HERE, storedModelUsable: true }) }));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-url')).toHaveTextContent('http://127.0.0.1:11434');
    expect(screen.getByTestId('extraction-state-model')).toHaveTextContent('qwen-vision:7b');
    expect(screen.getByTestId('extraction-ocr-state')).toHaveTextContent('MARIE liest ihren Text zusätzlich selbst');
    expect(await screen.findByTestId('extraction-stored-ok')).toHaveTextContent('das Modell qwen-vision:7b ist bereit');
    expect(api.callsTo('POST /api/commands/extraction_settings.check')[0]?.body).toEqual({});
    expect(api.callsTo('POST /api/commands/extraction_settings.set')).toHaveLength(0);
  });

  it('says when the stored model is gone, and what the stored address fails with', async () => {
    mockApi(routes(ON, { 'POST /api/commands/extraction_settings.check': () => ok({ ...OK_HERE, storedModelUsable: false }) }));
    const { unmount } = renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-stored-missing')).toHaveTextContent('steht dort nicht mehr zur Verfügung');
    unmount();
    mockApi(routes(ON, { 'POST /api/commands/extraction_settings.check': () => ok({ status: 'failed', reason: 'unreachable', onThisMachine: true, storedModelUsable: null }) }));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-stored-failed')).toHaveTextContent('Läuft MARIE in Docker, ist 127.0.0.1 der Container selbst');
  });

  it('checks the address, offers the listed models and saves a loopback address without a statement', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes(UNDECIDED, {
        'POST /api/commands/extraction_settings.check': () => ok(OK_HERE),
        'POST /api/commands/extraction_settings.set': () => ok({ previous: UNDECIDED, current: { ...ON } }),
      }),
    );
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-check'));
    expect(await screen.findByTestId('extraction-check-ok')).toHaveTextContent('2 Modelle können Bilder lesen');
    const select = screen.getByLabelText('Modell');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['qwen-vision:7b', 'llava:13b']);
    expect(screen.getByTestId('extraction-here')).toHaveTextContent('verlassen ihn nicht');
    expect(screen.queryByTestId('extraction-trust')).not.toBeInTheDocument();
    await user.selectOptions(select, 'llava:13b');
    await user.click(screen.getByTestId('extraction-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_settings.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/extraction_settings.check')[0]?.body).toEqual({ url: 'http://127.0.0.1:11434' });
    expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'ollama', url: 'http://127.0.0.1:11434', model: 'llava:13b' });
    expect(await screen.findByTestId('extraction-saved')).toHaveTextContent('Die Belegerkennung ist eingeschaltet');
  });

  it('changing the address after a check drops the models', async () => {
    const user = userEvent.setup();
    mockApi(routes(UNDECIDED, { 'POST /api/commands/extraction_settings.check': () => ok(OK_HERE) }));
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-check'));
    await screen.findByLabelText('Modell');
    await user.type(screen.getByLabelText('Adresse von Ollama'), '1');
    expect(screen.queryByLabelText('Modell')).not.toBeInTheDocument();
    expect(screen.queryByTestId('extraction-check-ok')).not.toBeInTheDocument();
  });

  it('says in words what to do for every reason a check fails with', async () => {
    const user = userEvent.setup();
    let reason = 'address_not_allowed';
    let here = false;
    mockApi(routes(UNDECIDED, { 'POST /api/commands/extraction_settings.check': () => ok({ status: 'failed', reason, onThisMachine: here, storedModelUsable: null }) }));
    renderApp('/settings/extraction');
    const expected: Record<string, RegExp> = {
      address_not_allowed: /nicht erlaubt/u,
      unreachable: /antwortet nichts/u,
      timeout: /nicht rechtzeitig/u,
      provider_error: /nicht wie Ollama/u,
      no_vision_model: /kein Modell, das Bilder lesen kann.*lädt keine Modelle herunter/u,
      busy: /zu viele andere Server/u,
    };
    for (const [code, pattern] of Object.entries(expected)) {
      reason = code;
      await user.click(await screen.findByTestId('extraction-check'));
      await waitFor(() => expect(screen.getByTestId('extraction-check-failed')).toHaveAttribute('data-reason', code));
      expect(screen.getByTestId('extraction-check-failed')).toHaveTextContent(pattern);
    }
    reason = 'unreachable';
    here = true;
    await user.click(screen.getByTestId('extraction-check'));
    await waitFor(() => expect(screen.getByTestId('extraction-check-failed')).toHaveTextContent('Container selbst'));
  });

  it('an address that is not this machine says what it means and needs the checkbox before it saves', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes(UNDECIDED, {
        'POST /api/commands/extraction_settings.check': () => ok({ ...OK_HERE, onThisMachine: false }),
        'POST /api/commands/extraction_settings.set': () => ok({ previous: UNDECIDED, current: { ...ON, url: 'http://192.168.1.20:11434', onThisMachine: false, trustedNetwork: true } }),
      }),
    );
    renderApp('/settings/extraction');
    const address = await screen.findByLabelText('Adresse von Ollama');
    await user.clear(address);
    await user.type(address, 'http://192.168.1.20:11434');
    await user.click(screen.getByTestId('extraction-check'));
    const remote = await screen.findByTestId('extraction-remote');
    expect(remote).toHaveTextContent('unverschlüsselt');
    expect(remote).toHaveTextContent('Ollama hat keine Anmeldung');
    await user.click(screen.getByTestId('extraction-save'));
    expect(await screen.findByText('Bitte bestätigen Sie das, bevor Sie speichern.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/extraction_settings.set')).toHaveLength(0);
    await user.click(screen.getByRole('checkbox', { name: 'Das ist mein Rechner in einem Netz, dem ich vertraue' }));
    await user.click(screen.getByTestId('extraction-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_settings.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'ollama', url: 'http://192.168.1.20:11434', model: 'qwen-vision:7b', trustedNetwork: true });
  });

  it('puts a refusal of the server in a sentence', async () => {
    const user = userEvent.setup();
    mockApi(
      routes(UNDECIDED, {
        'POST /api/commands/extraction_settings.check': () => ok(OK_HERE),
        'POST /api/commands/extraction_settings.set': () => fail(422, 'domain_error', 'The model is gone', { code: 'extraction_model_unavailable' }),
      }),
    );
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-check'));
    await screen.findByLabelText('Modell');
    await user.click(screen.getByTestId('extraction-save'));
    expect(await screen.findByText(/steht bei Ollama nicht zur Verfügung/u)).toBeInTheDocument();
  });

  it('saves "ohne Belegerkennung" without an address', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(UNDECIDED, { 'POST /api/commands/extraction_settings.set': () => ok({ previous: UNDECIDED, current: { ...UNDECIDED, state: 'off' } }) }));
    renderApp('/settings/extraction');
    await user.click(await screen.findByRole('radio', { name: /Ohne Belegerkennung arbeiten/u }));
    expect(screen.queryByLabelText('Adresse von Ollama')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('extraction-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'off' }));
    expect(await screen.findByTestId('extraction-saved')).toHaveTextContent('arbeitet ohne Belegerkennung');
  });

  it('offers to read the inbox after the setting is on, and says how many were queued and how many wait', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes({ ...ON, inboxWaiting: 3 }, {
        'POST /api/commands/extraction_settings.check': () => ok({ ...OK_HERE, storedModelUsable: true }),
        'POST /api/commands/receipt.extract_inbox': () => ok({ queued: 2, left: 1 }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
      }),
    );
    renderApp('/settings/extraction');
    const button = await screen.findByRole('button', { name: '3 Belege im Eingang lesen lassen' });
    expect(api.callsTo('POST /api/commands/receipt.extract_inbox')).toHaveLength(0);
    await user.click(button);
    expect(await screen.findByTestId('extraction-queued')).toHaveTextContent('2 Belege wurden zum Lesen vorgemerkt');
    expect(screen.getByTestId('extraction-left')).toHaveTextContent('Ein weiterer Beleg wartet noch');
  });

  it('offers no reading when nothing waits', async () => {
    mockApi(routes(ON, { 'POST /api/commands/extraction_settings.check': () => ok({ ...OK_HERE, storedModelUsable: true }) }));
    renderApp('/settings/extraction');
    await screen.findByTestId('extraction-state');
    expect(screen.queryByTestId('extraction-inbox')).not.toBeInTheDocument();
  });

  it('is read-only for a person without the scope: the state, a sentence, no form and no check', async () => {
    const api = mockApi(routes(ON, {}, ['receipts:read', 'receipts:write', 'ledger:read']));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-model')).toHaveTextContent('qwen-vision:7b');
    expect(screen.getByTestId('extraction-not-owner')).toHaveTextContent('Nur die Inhaberin oder der Inhaber');
    expect(screen.queryByTestId('extraction-form')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/extraction_settings.check')).toHaveLength(0);
  });

  it('speaks English', async () => {
    mockApi(routes(UNDECIDED));
    renderApp('/settings/extraction', { locale: 'en' });
    expect(await screen.findByRole('heading', { name: 'Receipt recognition' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Address of Ollama')).toBeInTheDocument();
  });
});
