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

const OWNER = ['receipts:read', 'receipts:write', 'extraction_settings:write', 'extraction_provider:write', 'ledger:read'];
const DESTINATION = {
  id: 'hetzner',
  providerName: 'Hetzner Online GmbH',
  baseUrl: 'https://inference.hetzner.com/v1',
  host: 'inference.hetzner.com',
  countries: ['Germany', 'Finland'],
  storageStatement: 'Hetzner says it does not store prompts and outputs.',
  checkedOn: '2026-12-19',
  sources: ['https://docs.hetzner.com/ai/inference-api/data-protection/'],
  models: [
    { id: 'zai-org/GLM-5.3-Flash', label: 'GLM 5.3 Flash', reasoningEffort: 'low', readsImages: true },
    { id: 'Qwen/Qwen4-35B-A3B', label: 'Qwen4 35B A3B', reasoningEffort: 'none', readsImages: true },
  ],
};
const BASE = {
  state: 'undecided',
  url: null,
  model: null,
  trustedNetwork: false,
  reasoningEffort: null,
  onThisMachine: false,
  textRecognition: false,
  inboxWaiting: 0,
  externalConsent: null,
  tokenConfigured: false,
  tokenSetAt: null,
  destinations: [DESTINATION],
  paused: null,
  usageThisMonth: null,
};
const CONSENT = { providerName: 'Hetzner Online GmbH', host: 'inference.hetzner.com', country: 'Germany, Finland', storageStatement: 'x', agreementConcluded: true as const, givenAt: '2026-12-19T09:00:00Z', givenBy: 'u-1' };
const STORED = { ...BASE, state: 'openai_compatible', url: DESTINATION.baseUrl, model: 'zai-org/GLM-5.3-Flash', reasoningEffort: 'low', externalConsent: CONSENT, tokenConfigured: true, tokenSetAt: '2026-12-19T09:05:00Z' };
const PASSED = { provider: 'openai_compatible', status: 'ok', reason: null, onThisMachine: false, models: [{ name: 'zai-org/GLM-5.3-Flash' }], storedModelUsable: true, steps: { models: 'ok', model: 'ok', reading: 'ok' }, usage: { prompt: 3000, cached: 0, completion: 250, reasoning: 0 } };

/** A server that keeps the setting between calls, so that the page can be walked through. */
function routes(initial: Record<string, unknown>, extra: Record<string, Handler> = {}, scopes: string[] = OWNER) {
  let current = initial;
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/extraction_settings.get': () => ok(current),
    'POST /api/commands/extraction_consent.give': () => {
      current = { ...current, externalConsent: CONSENT };
      return ok(CONSENT);
    },
    'POST /api/commands/extraction_token.set': () => {
      current = { ...current, tokenConfigured: true, tokenSetAt: '2026-12-19T09:05:00Z' };
      return ok({ tokenConfigured: true, tokenSetAt: '2026-12-19T09:05:00Z' });
    },
    'POST /api/commands/extraction_settings.set': (request) => {
      const body = request.body as Record<string, unknown>;
      current = { ...current, state: body['state'], url: body['url'] ?? null, model: body['model'] ?? null, reasoningEffort: body['reasoningEffort'] ?? null };
      return ok({ previous: BASE, current });
    },
    ...extra,
  });
}

describe('the page Belegerkennung, external service', () => {
  it('goes through consent, token, save and check in this order, and never shows the token again', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(BASE, { 'POST /api/commands/extraction_settings.check': () => ok(PASSED) }));
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-choice-external'));
    const external = await screen.findByTestId('extraction-external');
    // what leaves, and the facts with their date and sources
    expect(within(external).getByTestId('extraction-leaves')).toHaveTextContent('die Bilder der Seiten');
    expect(within(external).getByTestId('extraction-leaves')).toHaveTextContent('Namen Ihrer Kategorien, der Betreff jeder Zeile');
    const facts = within(external).getByTestId('extraction-facts');
    expect(facts).toHaveTextContent('Hetzner Online GmbH');
    expect(facts).toHaveTextContent('Deutschland, Finnland');
    expect(facts).toHaveTextContent('Hetzner says it does not store prompts and outputs.');
    expect(facts).toHaveTextContent('19. Dezember 2026');
    expect(within(facts).getByRole('link', { name: /docs.hetzner.com/u })).toHaveAttribute('href', DESTINATION.sources[0]);
    expect(external).toHaveTextContent('Vertrag zur Auftragsverarbeitung');
    // the proposed model is preselected, its reasoning effort is not asked
    expect(within(external).getByTestId('extraction-ext-model')).toHaveValue('zai-org/GLM-5.3-Flash');
    expect(within(external).queryByLabelText(/Denkaufwand/u)).not.toBeInTheDocument();
    // the consent needs the checkbox
    expect(screen.getByTestId('extraction-consent-give')).toBeDisabled();
    await user.click(screen.getByTestId('extraction-agreement'));
    await user.click(screen.getByTestId('extraction-consent-give'));
    expect(await screen.findByTestId('extraction-consent-stored')).toHaveTextContent('Zustimmung für Hetzner Online GmbH');
    expect(api.callsTo('POST /api/commands/extraction_consent.give')[0]?.body).toEqual({ host: 'inference.hetzner.com', agreementConcluded: true });
    // the token
    const field = screen.getByLabelText('Token');
    expect(field).toHaveAttribute('type', 'password');
    await user.type(field, 'secret-token-value');
    await user.click(screen.getByTestId('extraction-token-save'));
    expect(await screen.findByTestId('extraction-token-stored')).toHaveTextContent('seit');
    expect(api.callsTo('POST /api/commands/extraction_token.set')[0]?.body).toEqual({ token: 'secret-token-value' });
    await waitFor(() => expect(screen.getByLabelText('Neues Token')).toHaveValue(''));
    expect(document.body.innerHTML).not.toContain('secret-token-value');
    // the check waits for the save
    expect(screen.queryByTestId('extraction-ext-check')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('extraction-ext-save'));
    expect(await screen.findByTestId('extraction-ext-saved')).toHaveTextContent('inference.hetzner.com');
    expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'openai_compatible', url: 'https://inference.hetzner.com/v1', model: 'zai-org/GLM-5.3-Flash', reasoningEffort: 'low' });
    await user.click(await screen.findByTestId('extraction-ext-check-button'));
    expect(await screen.findByTestId('extraction-ext-check-ok')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/extraction_settings.check').at(-1)?.body).toEqual({});
    expect(screen.getByTestId('extraction-step-reading')).toHaveAttribute('data-result', 'ok');
    expect(screen.getByTestId('extraction-ext-models')).toHaveTextContent('ein Modell');
  });

  it('shows the refusal for a missing consent as a sentence', async () => {
    const user = userEvent.setup();
    mockApi(routes(BASE, { 'POST /api/commands/extraction_settings.set': () => fail(422, 'domain_error', 'consent', { code: 'extraction_consent_needed' }) }));
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-choice-external'));
    await user.click(await screen.findByTestId('extraction-ext-save'));
    expect(await screen.findByText(/fehlt Ihre Zustimmung/u)).toBeInTheDocument();
  });

  it('says in words what to do for every code of the check', async () => {
    const user = userEvent.setup();
    let reason = 'provider_auth';
    mockApi(routes(STORED, { 'POST /api/commands/extraction_settings.check': () => ok({ ...PASSED, status: 'failed', reason, steps: { models: 'provider_auth', model: 'skipped', reading: 'skipped' }, models: [], storedModelUsable: null, usage: null }) }));
    renderApp('/settings/extraction');
    const expected: Record<string, RegExp> = {
      no_token: /kein Token gespeichert/u,
      provider_auth: /nicht angenommen/u,
      unreachable: /per HTTPS/u,
      timeout: /nicht rechtzeitig/u,
      provider_error: /mit einem Fehler/u,
      model_unavailable: /nicht mehr zur Verfügung/u,
      model_no_vision: /keine Bilder lesen/u,
      schema_ignored: /verlangten Form/u,
      provider_budget: /Limit Ihres Tokens/u,
      rate_limited: /zu viele Anfragen/u,
      request_too_large: /zu groß/u,
      address_not_allowed: /https:\/\//u,
      busy: /zu viele andere Server/u,
    };
    for (const [code, pattern] of Object.entries(expected)) {
      reason = code;
      await user.click(await screen.findByTestId('extraction-ext-check-button'));
      await waitFor(() => expect(screen.getByTestId('extraction-ext-check-failed')).toHaveAttribute('data-reason', code));
      expect(screen.getByTestId('extraction-ext-check-failed')).toHaveTextContent(pattern);
    }
  });

  it('shows a pause with its cause and what lifts it, and the usage of the month in tokens without a price', async () => {
    mockApi(routes({ ...STORED, paused: { code: 'provider_budget', since: '2026-12-19T10:00:00Z' }, usageThisMonth: { runs: 3, prompt: 12000, cached: 0, completion: 800, reasoning: 20 } }));
    renderApp('/settings/extraction');
    const paused = await screen.findByTestId('extraction-paused');
    expect(paused).toHaveAttribute('data-code', 'provider_budget');
    expect(paused).toHaveTextContent('Limit Ihres Tokens');
    expect(paused).toHaveTextContent('Die Pause endet, wenn Sie die Einstellung speichern, ein Token eintragen oder die Prüfung besteht');
    const usage = screen.getByTestId('extraction-usage');
    expect(usage).toHaveTextContent('3 Lesevorgänge');
    expect(usage).toHaveTextContent('12.000 Tokens gesendet');
    expect(usage).toHaveTextContent('keinen Eurobetrag');
    expect(usage).not.toHaveTextContent('€');
    expect(screen.getByTestId('extraction-state-token')).toHaveTextContent('Gespeichert seit');
  });

  it('withdraws the consent and removes the token on request', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes(STORED, {
        'POST /api/commands/extraction_consent.withdraw': () => ok({ withdrawn: true, current: { state: 'off' } }),
        'POST /api/commands/extraction_token.clear': () => ok({ tokenConfigured: false, tokenSetAt: null }),
      }),
    );
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-consent-withdraw'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_consent.withdraw')).toHaveLength(1));
    await user.click(await screen.findByTestId('extraction-token-clear'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_token.clear')).toHaveLength(1));
  });

  it('an own public address asks for the facts, an own network address for the trusted-network statement, a loopback address for nothing', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(BASE));
    renderApp('/settings/extraction');
    await user.click(await screen.findByTestId('extraction-choice-external'));
    await user.click(await screen.findByTestId('extraction-dest-own'));
    const address = screen.getByLabelText('Basisadresse des Dienstes');
    await user.type(address, 'https://api.example.com/v1');
    expect(await screen.findByLabelText('Anbieter')).toBeInTheDocument();
    expect(screen.getByLabelText('Verarbeitung in (Land)')).toBeInTheDocument();
    await user.clear(address);
    await user.type(address, 'http://192.168.1.20:8080/v1');
    expect(screen.queryByTestId('extraction-consent')).not.toBeInTheDocument();
    expect(screen.getByTestId('extraction-ext-save')).toBeDisabled();
    await user.click(screen.getByTestId('extraction-ext-trust'));
    await user.type(screen.getByLabelText('Modell'), 'vision-x');
    await user.click(screen.getByTestId('extraction-ext-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_settings.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'openai_compatible', url: 'http://192.168.1.20:8080/v1', model: 'vision-x', trustedNetwork: true });
    await user.clear(address);
    await user.type(address, 'http://127.0.0.1:9000/v1');
    expect(screen.queryByTestId('extraction-ext-trust')).not.toBeInTheDocument();
    expect(screen.getByTestId('extraction-leaves')).toHaveTextContent('Nichts davon verlässt ihn');
  });

  it('hides the controls without the scope of the provider: the choice is disabled and says why', async () => {
    mockApi(routes(BASE, {}, ['receipts:read', 'extraction_settings:write']));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-choice-external')).toBeDisabled();
    expect(screen.queryByTestId('extraction-external')).not.toBeInTheDocument();
    expect(screen.getByText(/Nur die Inhaberin oder der Inhaber der Firma darf einen externen Dienst freigeben/u)).toBeInTheDocument();
  });

  it('shows the stored setting to someone who may only look, without a token field', async () => {
    mockApi(routes(STORED, {}, ['receipts:read']));
    renderApp('/settings/extraction');
    expect(await screen.findByTestId('extraction-state-provider')).toHaveTextContent('Hetzner Online GmbH');
    expect(screen.getByTestId('extraction-state-model')).toHaveTextContent('zai-org/GLM-5.3-Flash');
    expect(screen.queryByTestId('extraction-token')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Token')).not.toBeInTheDocument();
  });

  it('speaks English', async () => {
    mockApi(routes(STORED));
    renderApp('/settings/extraction', { locale: 'en' });
    expect(await screen.findByText('External service')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-facts')).toHaveTextContent('Germany, Finland');
  });
});
