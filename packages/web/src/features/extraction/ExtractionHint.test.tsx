import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { ExtractionNote } from '../receipts/ExtractionNote';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const UNDECIDED = { state: 'undecided', url: null, model: null, trustedNetwork: false, onThisMachine: false, textRecognition: false, inboxWaiting: 0 };
const list = { receipts: [], nextAfterId: null, withoutDate: 0, withoutAmount: 0 };
const routes = (scopes: string[], get: unknown, extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/receipt.list': () => ok(list),
    'POST /api/commands/extraction_settings.get': () => ok(get),
    ...extra,
  });
const OWNER = ['receipts:read', 'receipts:write', 'extraction_settings:write', 'ledger:read'];
const MEMBER = ['receipts:read', 'receipts:write', 'ledger:read'];

describe('the hint above the receipt list', () => {
  it('shows the owner a hint while nothing was decided, with the way to the page', async () => {
    mockApi(routes(OWNER, UNDECIDED));
    renderApp('/receipts');
    expect(await screen.findByTestId('extraction-hint')).toHaveTextContent('PDFs mit Text liest MARIE auch ohne Modell');
    expect(screen.getByRole('link', { name: 'Einrichten' })).toHaveAttribute('href', '/settings/extraction');
  });

  it('"Ohne Erkennung arbeiten" stores off and the hint goes away', async () => {
    const user = userEvent.setup();
    let state = 'undecided';
    const api = mockApi(
      routes(OWNER, UNDECIDED, {
        'POST /api/commands/extraction_settings.get': () => ok({ ...UNDECIDED, state }),
        'POST /api/commands/extraction_settings.set': () => {
          state = 'off';
          return ok({ previous: UNDECIDED, current: { ...UNDECIDED, state: 'off' } });
        },
      }),
    );
    renderApp('/receipts');
    await user.click(await screen.findByRole('button', { name: 'Ohne Erkennung arbeiten' }));
    await waitFor(() => expect(screen.queryByTestId('extraction-hint')).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'off' });
  });

  it('shows nothing once it was decided, and nothing to a member without the scope (who does not even ask)', async () => {
    mockApi(routes(OWNER, { ...UNDECIDED, state: 'off' }));
    const { unmount } = renderApp('/receipts');
    await screen.findByRole('tablist');
    await waitFor(() => expect(screen.queryByTestId('extraction-hint')).not.toBeInTheDocument());
    unmount();
    const api = mockApi(routes(MEMBER, UNDECIDED));
    renderApp('/receipts');
    await screen.findByRole('tablist');
    expect(screen.queryByTestId('extraction-hint')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/extraction_settings.get')).toHaveLength(0);
  });
});

const undecidedState = { providerOn: false, provider: null, model: null, providerHost: null, setting: 'undecided' as const, jobRunning: false };
const run = (problems: { code: string; message: string }[]) =>
  ({ method: 'model', outcome: 'failed', provider: 'ollama', model: 'qwen-vision:7b', modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems, fields: [], createdAt: '2026-12-02T10:00:00Z' }) as never;

describe('the hint on the review page of a receipt in the inbox', () => {
  it('replaces "not read yet" for a person who may set it up, while nothing was decided', async () => {
    mockApi({});
    renderIn(<ExtractionNote extraction={null} state={undecidedState} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite canSetUp />, { router: true });
    expect(await screen.findByText('Das Dokument wurde noch nicht gelesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-hint')).toHaveTextContent('Kategorien vorschlagen');
    expect(screen.getByRole('link', { name: 'Einrichten' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ohne Erkennung arbeiten' })).toBeInTheDocument();
  });

  it('is not there for another member, after a decision, for a receipt past the inbox or with a structured run', () => {
    const cases = [
      { canSetUp: false, state: undecidedState, status: 'inbox' as const },
      { canSetUp: true, state: { ...undecidedState, setting: 'off' as const }, status: 'inbox' as const },
      { canSetUp: true, state: undecidedState, status: 'needs_review' as const },
    ];
    for (const props of cases) {
      const { container, unmount } = renderIn(<ExtractionNote extraction={null} receiptId="r-1" mimeType="application/pdf" canWrite {...props} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    const structured = { method: 'structured' as const, syntax: 'cii' as const, specification: null, container: 'xml' as const, problems: [], fileIds: [], createdAt: '2026-12-02T10:00:00Z' };
    renderIn(<ExtractionNote extraction={structured} state={undecidedState} receiptId="r-1" status="inbox" canWrite canSetUp />);
    expect(screen.queryByTestId('extraction-hint')).not.toBeInTheDocument();
  });

  it('stores off from the button', async () => {
    const user = userEvent.setup();
    const api = mockApi({ 'POST /api/commands/extraction_settings.set': () => ok({ previous: UNDECIDED, current: { ...UNDECIDED, state: 'off' } }) });
    renderIn(<ExtractionNote extraction={null} state={undecidedState} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite canSetUp />, { router: true });
    await user.click(await screen.findByRole('button', { name: 'Ohne Erkennung arbeiten' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/extraction_settings.set')[0]?.body).toEqual({ state: 'off' }));
  });
});

describe('a failed run', () => {
  const on = { providerOn: true, provider: 'ollama', model: 'qwen-vision:7b', providerHost: null, setting: 'ollama' as const, jobRunning: false };

  it('links the owner to the settings when the provider was the problem', async () => {
    renderIn(<ExtractionNote extraction={run([{ code: 'provider_unreachable', message: 'x' }])} state={on} receiptId="r-1" status="inbox" mimeType="application/pdf" canWrite canSetUp />, { router: true });
    expect(await screen.findByRole('link', { name: 'Einstellungen der Belegerkennung' })).toHaveAttribute('href', '/settings/extraction');
  });

  it('links for a refused model too, but not for a problem of the document, and not for others', async () => {
    const refused = renderIn(<ExtractionNote extraction={run([{ code: 'provider_refused', message: 'x' }])} state={on} canSetUp />, { router: true });
    expect(await screen.findByTestId('extraction-settings-link')).toBeInTheDocument();
    refused.unmount();
    const document = renderIn(<ExtractionNote extraction={run([{ code: 'invalid_output', message: 'x' }])} state={on} canSetUp />, { router: true });
    await screen.findByText('Das Modell konnte das Dokument nicht lesen');
    expect(screen.queryByTestId('extraction-settings-link')).not.toBeInTheDocument();
    document.unmount();
    renderIn(<ExtractionNote extraction={run([{ code: 'provider_unreachable', message: 'x' }])} state={on} />);
    expect(screen.queryByTestId('extraction-settings-link')).not.toBeInTheDocument();
  });
});
