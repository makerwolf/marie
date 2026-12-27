import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hardNavigation } from '../../lib/navigation';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { certificateState, todayIso } from './connectionModel';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CERTIFICATE = '-----BEGIN CERTIFICATE-----\nTUlJQmNlcnRpZmljYXRl\n-----END CERTIFICATE-----\n';
const PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nTUlJQnNlY3JldGtleQ\n-----END PRIVATE KEY-----\n';
const inDays = (days: number): string => todayIso(new Date(Date.now() + days * 86_400_000));

const NONE = { available: true, configured: false, environment: null, clientId: null, certificateUntil: null, setAt: null };
const SET = { available: true, configured: true, environment: 'production', clientId: 'client-1', certificateUntil: '2099-01-01', setAt: '2026-12-26T08:00:00.000Z' };

const pageRoutes = (state: () => unknown, extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['bank:read', 'bank_fetch_key:read', 'bank_fetch_key:write'] })),
    'POST /api/commands/bank_fetch_key.get': () => ok({ configured: false, provider: null, keyId: null, setAt: null, environment: 'production' }),
    'POST /api/commands/bank_erste_connect.get': () => ok(state()),
    ...extra,
  });

async function fill(user: ReturnType<typeof userEvent.setup>, form: HTMLElement): Promise<void> {
  await user.click(within(form).getByRole('radio', { name: 'Testumgebung' }));
  await user.type(within(form).getByLabelText(/^Client-ID/u), 'client-1');
  await user.type(within(form).getByLabelText(/^Client-Secret/u, { selector: 'input' }), 'top-secret-value');
  await user.type(within(form).getByLabelText(/^API-Key/u, { selector: 'input' }), 'api-key-value');
  await user.upload(within(form).getByLabelText(/^Zertifikat: Datei/u), new File([CERTIFICATE], 'client.pem'));
  await user.click(within(form).getByLabelText(/^Privater Schlüssel: oder den Text/u));
  await user.paste(PRIVATE_KEY);
}

describe('the section "Erste Connect"', () => {
  it('is hidden where the installation does not offer it', async () => {
    mockApi(pageRoutes(() => ({ ...NONE, available: false })));
    renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('bank-key-none')).toBeInTheDocument();
    expect(screen.queryByTestId('bank-erste-section')).not.toBeInTheDocument();
  });

  it('takes the credentials and leaves no secret on the page', async () => {
    let saved = false;
    const api = mockApi(
      pageRoutes(() => (saved ? SET : NONE), {
        'POST /api/commands/bank_erste_connect.set': () => {
          saved = true;
          return ok(SET);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-fetch');
    const form = await screen.findByTestId('erste-form');
    expect(screen.getByText(/nur für Geschäftskonten/u)).toBeInTheDocument();
    for (const radio of within(form).getAllByRole('radio')) expect(radio).not.toBeChecked();
    await fill(user, form);
    expect(await within(form).findByText('Datei „client.pem“ gewählt.')).toBeInTheDocument();
    expect(within(form).getByTestId('erste-privateKey-taken')).toHaveTextContent('Text eingefügt.');
    expect(within(form).getByLabelText(/^Privater Schlüssel: oder den Text/u)).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('TUlJQnNlY3JldGtleQ');
    expect(document.body.innerHTML).not.toContain('TUlJQmNlcnRpZmljYXRl');
    await user.click(within(form).getByTestId('erste-save'));
    expect(await screen.findByTestId('erste-saved')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_erste_connect.set')[0]?.body).toEqual({ environment: 'sandbox', clientId: 'client-1', clientSecret: 'top-secret-value', apiKey: 'api-key-value', certificate: CERTIFICATE, privateKey: PRIVATE_KEY });
    expect(screen.getByTestId('erste-facts')).toHaveTextContent('Echtbetrieb');
    expect(screen.getByTestId('erste-facts')).toHaveTextContent('client-1');
    expect(screen.queryByTestId('erste-form')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('top-secret-value');
    expect(document.body.innerHTML).not.toContain('api-key-value');
  });

  it('asks for every field and refuses a text without its BEGIN line or above the length', async () => {
    const api = mockApi(pageRoutes(() => NONE));
    const user = userEvent.setup();
    renderApp('/settings/bank-fetch');
    const form = await screen.findByTestId('erste-form');
    await user.click(within(form).getByTestId('erste-save'));
    expect(within(form).getByText('Wählen Sie die Umgebung.')).toBeInTheDocument();
    await user.upload(within(form).getByLabelText(/^Zertifikat: Datei/u), new File([PRIVATE_KEY], 'wrong.pem'));
    expect(await within(form).findByText(/Das ist kein Zertifikat im PEM-Format/u)).toBeInTheDocument();
    await user.upload(within(form).getByLabelText(/^Privater Schlüssel: Datei/u), new File([PRIVATE_KEY + 'x'.repeat(20_000)], 'long.key'));
    expect(await within(form).findByText(/Der Text ist zu lang/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_erste_connect.set')).toHaveLength(0);
  });

  it('shows why the bank refused and keeps what was entered for another try', async () => {
    mockApi(pageRoutes(() => NONE, { 'POST /api/commands/bank_erste_connect.set': () => fail(422, 'domain_error', 'mismatch', { code: 'erste_connect_certificate_mismatch' }) }));
    const user = userEvent.setup();
    renderApp('/settings/bank-fetch');
    const form = await screen.findByTestId('erste-form');
    await fill(user, form);
    await within(form).findByText('Datei „client.pem“ gewählt.');
    await user.click(within(form).getByTestId('erste-save'));
    expect(await within(form).findByText(/passen nicht zusammen/u)).toBeInTheDocument();
    expect(within(form).getByLabelText(/^Client-ID/u)).toHaveValue('client-1');
  });

  it('replaces with the environment and client id prefilled and no secret, and removes after a question', async () => {
    let configured = true;
    const api = mockApi(
      pageRoutes(() => (configured ? SET : NONE), {
        'POST /api/commands/bank_erste_connect.remove': () => {
          configured = false;
          return ok(NONE);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-fetch');
    await user.click(await screen.findByTestId('erste-replace'));
    const form = screen.getByTestId('erste-form');
    expect(within(form).getByRole('radio', { name: 'Echtbetrieb' })).toBeChecked();
    expect(within(form).getByLabelText(/^Client-ID/u)).toHaveValue('client-1');
    expect(within(form).getByLabelText(/^Client-Secret/u, { selector: 'input' })).toHaveValue('');
    await user.click(within(form).getByRole('button', { name: 'Abbrechen' }));
    await user.click(screen.getByTestId('erste-remove'));
    const dialog = await screen.findByTestId('erste-remove-dialog');
    expect(dialog).toHaveTextContent('einmal bei der Bank erneuert');
    await user.click(within(dialog).getByTestId('erste-remove-confirm'));
    expect(await screen.findByTestId('erste-none')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_erste_connect.remove')).toHaveLength(1);
  });

  it('warns from 30 days before the certificate ends, after its end, and about the test environment', async () => {
    expect(certificateState('2026-01-31', '2026-01-01')).toEqual({ kind: 'soon', days: 30 });
    expect(certificateState('2026-02-01', '2026-01-01')).toEqual({ kind: 'ok' });
    mockApi(pageRoutes(() => ({ ...SET, environment: 'sandbox', certificateUntil: inDays(10) })));
    const { unmount } = renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('erste-certificate-soon')).toHaveTextContent('in 10 Tagen');
    expect(screen.getByTestId('erste-sandbox')).toHaveTextContent('erfunden');
    unmount();
    mockApi(pageRoutes(() => ({ ...SET, certificateUntil: inDays(-1) })));
    renderApp('/settings/bank-fetch');
    expect(await screen.findByTestId('erste-certificate-over')).toHaveTextContent('abgelaufen');
    expect(screen.queryByTestId('erste-sandbox')).not.toBeInTheDocument();
  });
});

const SCOPES = ['ledger:read', 'bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const SUMMARY = { bankAccountId: 'ba-1', openCredits: { count: 0, sum: 0 }, openDebits: { count: 0, sum: 0 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: null, lastBookingDate: null };
const connection = (overrides: Record<string, unknown> = {}) => ({ id: 'bc-1', bankAccountId: 'ba-1', provider: 'erste_connect', bankName: 'Erste Bank und Sparkassen', status: 'active', fetchedFrom: '2026-04-01', consentUntil: '2099-01-01', lastDay: null, lastFetchAt: null, lastFetchResult: null, lastBookingDate: null, ...overrides });
const step = (overrides: Record<string, unknown>) => ({ status: 'failed', renewed: false, personReturns: false, redirectUrl: null, retryAfterSeconds: null, connection: null, alsoRenewed: [], failure: null, ...overrides });

function bankRoutes(providers: string[], current: Record<string, unknown> | null, extra: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_connection.list': () => ok({ available: providers.length > 0, providers, accounts: [{ bankAccountId: 'ba-1', connection: current }] }),
    ...extra,
  });
}

const HITS = [
  { provider: 'yaxi', id: 'same', name: 'Muster Bank', country: 'AT', redirect: true, beta: false },
  { provider: 'erste_connect', id: 'same', name: 'Erste Bank und Sparkassen', country: 'AT', redirect: true, beta: false },
];

async function openDialog(extra: Record<string, Handler>) {
  const api = mockApi(bankRoutes(['yaxi', 'erste_connect'], null, { 'POST /api/commands/bank_connection.search_banks': () => ok({ banks: HITS, failure: null }), ...extra }));
  const user = userEvent.setup();
  renderApp('/bank');
  await user.click(await screen.findByTestId('connection-toggle'));
  await user.click(await screen.findByRole('button', { name: 'Bank verbinden' }));
  const dialog = await screen.findByTestId('connect-dialog');
  await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Bank{Enter}');
  await within(dialog).findByTestId('bank-results');
  return { api, user, dialog };
}

describe('two providers', () => {
  it('names the provider of each hit and starts with the chosen one', async () => {
    const { api, user, dialog } = await openDialog({ 'POST /api/commands/bank_connection.start': () => ok(step({ status: 'connected', connection: connection() })) });
    expect(within(dialog).getByRole('radio', { name: /Muster Bank.*YAXI/u })).toBeInTheDocument();
    const erste = within(dialog).getByRole('radio', { name: /Sparkassen.*Erste Connect/u });
    await user.click(erste);
    expect(erste).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Muster Bank/u })).not.toBeChecked();
    expect(within(dialog).getByTestId('bank-privacy')).toHaveTextContent('direkt von Ihrer Bank');
    await user.click(within(dialog).getByTestId('connect-confirm'));
    await screen.findByTestId('connected-note');
    expect(api.callsTo('POST /api/commands/bank_connection.start')[0]?.body).toMatchObject({ provider: 'erste_connect', bankId: 'same' });
  });

  it('shows the hits of one provider together with the failure of the other', async () => {
    const { dialog } = await openDialog({ 'POST /api/commands/bank_connection.search_banks': () => ok({ banks: [HITS[1]], failure: { reason: 'credentials_refused', message: null } }) });
    expect(within(dialog).getByText('1 Bank gefunden')).toBeInTheDocument();
    expect(within(dialog).getByText(/nimmt die gespeicherten Zugangsdaten/u)).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Sparkassen/u })).toBeInTheDocument();
  });
});

describe('a bank that does not lead back', () => {
  it('offers the bank in a new tab, and the own tab waits', async () => {
    const go = vi.spyOn(hardNavigation, 'go').mockImplementation(() => undefined);
    const { api, user, dialog } = await openDialog({
      'POST /api/commands/bank_connection.start': () => ok(step({ status: 'redirect', redirectUrl: 'https://bank.example/login?s=1' })),
      'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'waiting', retryAfterSeconds: 60 })),
    });
    await user.click(within(dialog).getByRole('radio', { name: /Sparkassen/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    const link = await screen.findByRole('link', { name: 'Zur Bank (neuer Tab)' });
    expect(link).toHaveAttribute('href', 'https://bank.example/login?s=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveFocus();
    expect(go).not.toHaveBeenCalled();
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(0);
    await user.click(link);
    expect(await screen.findByTestId('return-waiting')).toHaveTextContent('Melden Sie sich im neuen Tab bei der Bank an. MARIE wartet hier.');
    expect(document.body.innerHTML).not.toContain('bank.example');
  });

  it('refuses an address that is not https', async () => {
    const { user, dialog } = await openDialog({ 'POST /api/commands/bank_connection.start': () => ok(step({ status: 'redirect', redirectUrl: 'javascript:alert(1)' })) });
    await user.click(within(dialog).getByRole('radio', { name: /Sparkassen/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('bank-new-tab-link')).not.toBeInTheDocument();
  });

  it('offers the same link next to the renew button', async () => {
    mockApi(bankRoutes(['erste_connect'], connection({ status: 'needs_person' }), { 'POST /api/commands/bank_connection.renew': () => ok(step({ status: 'redirect', redirectUrl: 'https://bank.example/renew' })) }));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Verbindung erneuern' }));
    expect(await screen.findByRole('link', { name: 'Zur Bank (neuer Tab)' })).toHaveAttribute('href', 'https://bank.example/renew');
    expect(screen.getByRole('button', { name: 'Verbindung erneuern' })).toBeInTheDocument();
  });

  const WAIT = '/bank/connection/return?account=ba-1&wait=true';
  const calls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/bank_connection.continue').length;

  it('asks at once when the window gets the focus, never twice at a time, and stops after 15 minutes', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    let held: Promise<void> | undefined;
    const api = mockApi(
      bankRoutes(['erste_connect'], null, {
        'POST /api/commands/bank_connection.continue': async () => {
          await held;
          return ok(step({ status: 'waiting', retryAfterSeconds: 60 }));
        },
      }),
    );
    renderApp(WAIT);
    await vi.waitFor(() => expect(calls(api)).toBe(1), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(10);
    held = new Promise((resolve) => {
      release = resolve;
    });
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls(api)).toBe(2);
    release?.();
    held = undefined;
    await vi.advanceTimersByTimeAsync(10);
    // Still waiting long after the three minutes of a bank that leads back.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(screen.getByTestId('return-waiting')).toBeInTheDocument();
    // Step by step: an answer of the mock takes real ticks, so the pauses of the page drift against the fake clock.
    for (let step = 0; step < 60 && screen.queryByTestId('return-timeout') === null; step += 1) await vi.advanceTimersByTimeAsync(10_000);
    expect(screen.getByTestId('return-timeout')).toHaveTextContent('Nach 15 Minuten');
    const after = calls(api);
    expect(after).toBeLessThanOrEqual(17);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls(api)).toBe(after);
  });

  it('does not ask on focus where the bank leads back', async () => {
    const api = mockApi(bankRoutes(['yaxi'], null, { 'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'waiting', personReturns: true, retryAfterSeconds: 60 })) }));
    renderApp('/bank/connection/return?account=ba-1');
    await waitFor(() => expect(calls(api)).toBe(1));
    expect(screen.getByTestId('return-waiting')).toHaveTextContent('Die Bank wird abgefragt');
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls(api)).toBe(1);
  });
});

describe('paused per provider', () => {
  it('pauses the connection whose provider is not set up, although another is', async () => {
    mockApi(bankRoutes(['yaxi'], connection()));
    renderApp('/bank');
    expect(await screen.findByTestId('connection-paused')).toHaveTextContent('keine Zugangsdaten für Erste Connect');
    expect(screen.queryByRole('button', { name: 'Jetzt abrufen' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('connection-renew')).not.toBeInTheDocument();
  });

  it('fetches where the provider of the connection is set up', async () => {
    mockApi(bankRoutes(['erste_connect'], connection()));
    renderApp('/bank');
    expect(await screen.findByRole('button', { name: 'Jetzt abrufen' })).toBeInTheDocument();
    expect(screen.queryByTestId('connection-paused')).not.toBeInTheDocument();
  });
});
