import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, createAppQueryClient } from '../../app/App';
import { isoToInput } from '../../lib/dateInput';
import { hardNavigation } from '../../lib/navigation';
import { createTranslator } from '../../i18n/translator';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { consentState, failureKey, fetchFromTooFarBack, isKeyBackTarget, proposeFetchFrom, todayIso, type ConnectFailure, type FetchFailureReason } from './connectionModel';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const BANK_SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write', 'bank_connections:write', 'agents:read'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const SUMMARY = { bankAccountId: 'ba-1', openCredits: { count: 0, sum: 0 }, openDebits: { count: 0, sum: 0 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: null, lastBookingDate: null };
const STATEMENT = { id: 'st-1', bankAccountId: 'ba-1', fileId: 'f-1', fileName: 'auszug.xml', format: 'camt.053.001.02', periodFrom: '2026-03-01', periodTo: '2026-03-31', openingBalance: 0, closingBalance: 0, entryCount: 0, addedCount: 0, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, sourceAccountRef: null, status: 'imported', warnings: [], createdAt: '2026-04-01T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } };

function connection(overrides: Record<string, unknown> = {}) {
  return { id: 'bc-1', bankAccountId: 'ba-1', provider: 'yaxi', bankName: 'Muster Bank', status: 'active', fetchedFrom: '2026-04-01', consentUntil: '2027-05-30', lastDay: null, lastFetchAt: null, lastFetchResult: null, lastBookingDate: null, ...overrides };
}

const step = (overrides: Record<string, unknown>) => ({ status: 'failed', renewed: false, personReturns: true, redirectUrl: null, retryAfterSeconds: null, connection: null, alsoRenewed: [], failure: null, ...overrides });

function routes(list: { available: boolean; connection?: Record<string, unknown> | null }, overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: BANK_SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [STATEMENT] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_connection.list': () => ok({ available: list.available, providers: list.available ? ['yaxi'] : [], accounts: [{ bankAccountId: 'ba-1', connection: list.connection ?? null }] }),
    ...overrides,
  });
}

describe('connection model', () => {
  it('proposes the day after the newest imported statement, else today', () => {
    const statement = (periodTo: string | null, status = 'imported') => ({ ...STATEMENT, periodTo, status }) as never;
    expect(proposeFetchFrom([statement('2026-03-31'), statement('2026-05-31'), statement('2026-06-30', 'discarded')], null, '2026-12-04')).toBe('2026-06-01');
    expect(proposeFetchFrom([statement('2026-12-31')], null, '2026-12-04')).toBe('2027-01-01');
    expect(proposeFetchFrom([], null, '2026-12-04')).toBe('2026-12-04');
    expect(proposeFetchFrom(undefined, null, '2026-12-04')).toBe('2026-12-04');
  });

  it('proposes the later of the day after the newest statement and the seam date', () => {
    const statement = (periodTo: string) => ({ ...STATEMENT, periodTo }) as never;
    expect(proposeFetchFrom([statement('2026-03-31')], '2026-09-01', '2026-12-04')).toBe('2026-09-01');
    expect(proposeFetchFrom([statement('2026-10-31')], '2026-09-01', '2026-12-04')).toBe('2026-11-01');
    expect(proposeFetchFrom([], '2026-09-01', '2026-12-04')).toBe('2026-09-01');
    expect(proposeFetchFrom(undefined, undefined, '2026-12-04')).toBe('2026-12-04');
  });

  it('says a day is too far back from more than 90 days', () => {
    expect(fetchFromTooFarBack('2026-09-05', '2026-12-04')).toBe(false);
    expect(fetchFromTooFarBack('2026-09-04', '2026-12-04')).toBe(true);
  });

  it('knows the fixed targets of the way back only', () => {
    expect(isKeyBackTarget('import')).toBe(true);
    expect(isKeyBackTarget('bank-accounts')).toBe(true);
    expect(isKeyBackTarget('https://example.com')).toBe(false);
    expect(isKeyBackTarget(undefined)).toBe(false);
  });

  it('warns from 14 days before the consent ends', () => {
    expect(consentState({ consentUntil: '2026-12-19' }, '2026-12-04')).toEqual({ kind: 'ok' });
    expect(consentState({ consentUntil: '2026-12-18' }, '2026-12-04')).toEqual({ kind: 'soon', days: 14 });
    expect(consentState({ consentUntil: '2026-12-04' }, '2026-12-04')).toEqual({ kind: 'soon', days: 0 });
    expect(consentState({ consentUntil: '2026-12-03' }, '2026-12-04')).toEqual({ kind: 'over' });
  });

  it('has a sentence in both languages for every reason and command error', () => {
    const reasons: (ConnectFailure['reason'] | FetchFailureReason)[] = ['canceled', 'unsupported_bank', 'expired', 'needs_person', 'limit_reached', 'period_out_of_bounds', 'provider_error', 'busy', 'deadline', 'account_not_found', 'credentials_refused', 'store_failed', 'connection_unreadable'];
    for (const locale of ['de-AT', 'en'] as const) {
      const translator = createTranslator(locale);
      for (const reason of reasons) expect(translator.has(failureKey(reason)), `${locale} ${reason}`).toBe(true);
      for (const code of ['bank_fetch_off', 'bank_fetch_key_refused', 'bank_connection_exists', 'unknown_bank_connection', 'bank_account_iban_missing', 'bank_connection_needs_person', 'bank_fetch_running', 'bank_statement_fetch_followed', 'bank_erste_connect_refused', 'erste_connect_unreachable', 'erste_connect_certificate_unreadable', 'erste_connect_certificate_mismatch', 'erste_connect_certificate_expired']) expect(translator.has(`error.domain.${code}`), `${locale} ${code}`).toBe(true);
    }
  });
});

/** The block is closed unless the connection needs the person: opens it where it is closed. */
async function showPanel(): Promise<HTMLElement> {
  const toggle = await screen.findByTestId('connection-toggle');
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle);
  return toggle;
}

async function renderPanel() {
  const view = renderApp('/bank');
  await showPanel();
  return view;
}

describe('the button "Verbindung zur Bank"', () => {
  it('leaves the block of a healthy connection closed, and a press opens and closes it with the focus on the button', async () => {
    mockApi(routes({ available: true, connection: connection({ consentUntil: '2099-01-01' }) }));
    const user = userEvent.setup();
    renderApp('/bank');
    const toggle = await screen.findByRole('button', { name: 'Verbindung zur Bank' });
    const panel = screen.getByTestId('bank-connection');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', panel.id);
    expect(screen.getByTestId('connection-facts')).not.toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('connection-facts')).toBeVisible();
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(panel).not.toBeVisible();
    expect(toggle).toHaveFocus();
  });

  it.each([
    ['needs the person', () => connection({ status: 'needs_person' })],
    ['has a consent that ends soon', () => connection({ consentUntil: todayIso(new Date(Date.now() + 5 * 86_400_000)) })],
  ])('opens by itself where the connection %s, and can be closed', async (_name, make) => {
    mockApi(routes({ available: true, connection: make() }));
    const user = userEvent.setup();
    renderApp('/bank');
    const toggle = await screen.findByTestId('connection-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('connection-facts')).toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('bank-connection')).not.toBeVisible();
  });

  it('fetches and shows the result while the block stays closed', async () => {
    mockApi(routes({ available: true, connection: connection({ consentUntil: '2099-01-01' }) }, { 'POST /api/commands/bank_connection.fetch': () => ok(fetched()) }));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Jetzt abrufen' }));
    expect(await screen.findByTestId('fetch-result')).toBeVisible();
    expect(screen.getByTestId('connection-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('bank-connection')).not.toContainElement(screen.getByTestId('fetch-result'));
  });

  it('drops the result of a fetch when the account changes', async () => {
    mockApi(
      routes({ available: true, connection: connection({ consentUntil: '2099-01-01' }) }, {
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT, { ...ACCOUNT, id: 'ba-2', name: 'Sparkonto' }] }),
        'POST /api/commands/bank_connection.fetch': () => ok(fetched()),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Jetzt abrufen' }));
    await screen.findByTestId('fetch-result');
    await user.selectOptions(screen.getByTestId('bank-account-choice'), 'ba-2');
    await waitFor(() => expect(screen.queryByTestId('fetch-result')).not.toBeInTheDocument());
    await user.selectOptions(screen.getByTestId('bank-account-choice'), 'ba-1');
    await screen.findByRole('button', { name: 'Jetzt abrufen' });
    expect(screen.queryByTestId('fetch-result')).not.toBeInTheDocument();
  });

  it('is there for a person who may only read', async () => {
    mockApi(routes({ available: true }, { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })) }));
    renderApp('/bank');
    expect(await screen.findByTestId('connection-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('statement-upload')).not.toBeInTheDocument();
  });

  it('is not there while the connections cannot be read', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.list': () => ({ status: 403, body: { error: { reason: 'forbidden', code: 'forbidden', message: 'no' } } }) }));
    renderApp('/bank');
    await screen.findByTestId('bank-strip');
    expect(screen.queryByTestId('connection-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bank-connection')).not.toBeInTheDocument();
  });
});

describe('the connection on the bank page', () => {
  it('says where the fetch is not set up that it needs the key, with a link to the settings', async () => {
    mockApi(routes({ available: false }, { 'GET /api/auth/session': () => ok(sessionView({ scopes: [...BANK_SCOPES, 'bank_fetch_key:read'] })) }));
    await renderPanel();
    const note = await screen.findByTestId('connection-unavailable');
    expect(note).toHaveTextContent('nicht eingerichtet');
    expect(within(note).getByRole('link', { name: 'Bankabruf einrichten' })).toHaveAttribute('href', '/settings/bank-fetch');
    expect(screen.queryByText('Bank verbinden')).not.toBeInTheDocument();
  });

  it('shows that line without a link to a person who may not read the key', async () => {
    mockApi(routes({ available: false }));
    await renderPanel();
    const note = await screen.findByTestId('connection-unavailable');
    expect(within(note).queryByRole('link')).not.toBeInTheDocument();
  });

  it('offers to connect a bank where the fetch is set up', async () => {
    mockApi(routes({ available: true }));
    await renderPanel();
    const panel = await screen.findByTestId('bank-connection');
    expect(within(panel).getByText(/nicht mit der Bank verbunden/u)).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Bank verbinden' })).toBeInTheDocument();
  });

  it('says why an account without IBAN cannot be connected', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [{ ...ACCOUNT, iban: null }] }) }));
    await renderPanel();
    const panel = await screen.findByTestId('bank-connection');
    expect(await within(panel).findByTestId('connection-no-iban')).toHaveTextContent('Ohne IBAN');
    expect(within(panel).queryByRole('button', { name: 'Bank verbinden' })).not.toBeInTheDocument();
  });

  it('shows an active connection with bank, first day and consent, and no notice far from the end', async () => {
    mockApi(routes({ available: true, connection: connection({ consentUntil: '2099-01-01' }) }));
    await renderPanel();
    const facts = await screen.findByTestId('connection-facts');
    expect(facts).toHaveTextContent('Muster Bank');
    expect(facts).toHaveTextContent('Abruf ab');
    expect(facts).toHaveTextContent('Zustimmung bis');
    expect(screen.queryByTestId('consent-soon')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verbindung beenden: Muster Bank' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bank verbinden' })).not.toBeInTheDocument();
  });

  it('warns 14 days before the consent ends and offers to renew', async () => {
    const soon = new Date();
    soon.setDate(soon.getDate() + 10);
    mockApi(routes({ available: true, connection: connection({ consentUntil: todayIso(soon) }) }));
    renderApp('/bank');
    const notice = await screen.findByTestId('consent-soon');
    expect(notice).toHaveTextContent('in 10 Tagen');
    expect(notice).not.toHaveTextContent('beenden Sie die Verbindung');
    expect(within(notice.closest('[role]') as HTMLElement).getByRole('button', { name: 'Verbindung erneuern' })).toBeInTheDocument();
  });

  it('offers to renew when the consent has ended', async () => {
    mockApi(routes({ available: true, connection: connection({ consentUntil: '2020-01-01' }) }));
    renderApp('/bank');
    expect(await screen.findByTestId('consent-over')).toHaveTextContent('Erneuern Sie die Verbindung');
    expect(screen.getByTestId('connection-renew')).toBeInTheDocument();
  });

  it('asks to renew a connection that needs the person, with the action on the notice', async () => {
    mockApi(routes({ available: true, connection: connection({ status: 'needs_person' }) }));
    renderApp('/bank');
    expect(await screen.findByText('Die Verbindung muss erneuert werden')).toBeInTheDocument();
    expect(screen.queryByText(/beenden Sie die Verbindung und verbinden/u)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verbindung erneuern' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verbindung beenden: Muster Bank/u })).toBeInTheDocument();
  });

  it('shows no renew action without the right to write', async () => {
    mockApi(routes({ available: true, connection: connection({ status: 'needs_person' }) }, { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })) }));
    renderApp('/bank');
    await screen.findByText('Die Verbindung muss erneuert werden');
    expect(screen.queryByTestId('connection-renew')).not.toBeInTheDocument();
  });

  it('goes to the bank when renewing, for this bank account', async () => {
    const go = vi.spyOn(hardNavigation, 'go').mockImplementation(() => undefined);
    const api = mockApi(
      routes({ available: true, connection: connection({ status: 'needs_person' }) }, { 'POST /api/commands/bank_connection.renew': () => ok(step({ status: 'redirect', redirectUrl: 'https://bank.example/renew?s=1' })) }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Verbindung erneuern' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://bank.example/renew?s=1'));
    expect(api.callsTo('POST /api/commands/bank_connection.renew')[0]?.body).toEqual({ bankAccountId: 'ba-1' });
  });

  it('says why renewing did not start', async () => {
    mockApi(
      routes({ available: true, connection: connection({ status: 'needs_person' }) }, { 'POST /api/commands/bank_connection.renew': () => ok(step({ failure: { reason: 'provider_error', message: null } })) }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Verbindung erneuern' }));
    expect(await screen.findByText('Der Anbieter hat einen Fehler gemeldet. Versuchen Sie es später noch einmal.')).toBeInTheDocument();
  });

  it('shows an ended connection as one quiet line and offers to connect again', async () => {
    mockApi(routes({ available: true, connection: connection({ status: 'ended', lastDay: '2026-09-30' }) }));
    await renderPanel();
    expect(await screen.findByTestId('connection-ended')).toHaveTextContent('Verbindung beendet, Abruf bis');
    expect(screen.getByRole('button', { name: 'Bank verbinden' })).toBeInTheDocument();
  });

  it('keeps an active connection and its end action where the fetch is switched off, without the connect action', async () => {
    mockApi(routes({ available: false, connection: connection({ consentUntil: '2099-01-01' }) }));
    renderApp('/bank');
    expect(await screen.findByTestId('connection-facts')).toBeInTheDocument();
    expect(screen.getByTestId('connection-paused')).toHaveTextContent('Der Abruf ist pausiert');
    expect(screen.queryByRole('button', { name: 'Jetzt abrufen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verbindung beenden: Muster Bank/u })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bank verbinden' })).not.toBeInTheDocument();
  });

  it('shows an ended connection without the connect action where the fetch is switched off', async () => {
    mockApi(routes({ available: false, connection: connection({ status: 'ended', lastDay: '2026-09-30' }) }));
    await renderPanel();
    expect(await screen.findByTestId('connection-ended')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bank verbinden' })).not.toBeInTheDocument();
  });

  it('shows no action to a person who may only read', async () => {
    mockApi(routes({ available: true }, { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })) }));
    await renderPanel();
    await screen.findByTestId('bank-connection');
    expect(screen.queryByRole('button', { name: 'Bank verbinden' })).not.toBeInTheDocument();
  });
});

describe('the dialog "Bank verbinden"', () => {
  const banks = [
    { provider: 'yaxi', id: 'b-1', name: 'Muster Bank', country: 'AT', redirect: true, beta: false },
    { provider: 'yaxi', id: 'b-2', name: 'Beta Bank', country: 'DE', redirect: true, beta: true },
    { provider: 'yaxi', id: 'b-3', name: 'Passwort Bank', country: 'AT', redirect: false, beta: false },
  ];

  async function openDialog(extra: Record<string, Handler> = {}) {
    const api = mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.search_banks': () => ok({ banks, failure: null }), ...extra }));
    const user = userEvent.setup();
    await renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Bank verbinden' }));
    return { api, user, dialog: await screen.findByTestId('connect-dialog') };
  }

  it('searches only on submit and only from two characters', async () => {
    const { api, user, dialog } = await openDialog();
    const submit = within(dialog).getByTestId('bank-search-submit');
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'M');
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'us');
    expect(api.callsTo('POST /api/commands/bank_connection.search_banks')).toHaveLength(0);
    await user.click(submit);
    expect(await within(dialog).findByText('Muster Bank')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_connection.search_banks')).toHaveLength(1);
    expect(api.callsTo('POST /api/commands/bank_connection.search_banks')[0]?.body).toEqual({ term: 'Mus' });
    expect(within(dialog).getByText('3 Banken gefunden')).toBeInTheDocument();
  });

  it('marks a beta bank and lists a bank that wants credentials as not connectable', async () => {
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Bank{Enter}');
    await within(dialog).findByText('Beta Bank');
    expect(within(dialog).getByText('Beta')).toBeInTheDocument();
    const credentialBank = within(dialog).getByRole('radio', { name: /Passwort Bank/u });
    expect(credentialBank).toBeDisabled();
    expect(credentialBank).toHaveAccessibleDescription(/Nicht verbindbar: Diese Bank verlangt die Anmeldedaten/u);
    expect(within(dialog).getByRole('radio', { name: /Muster Bank/u })).toBeEnabled();
  });

  it('proposes the day after the newest statement and explains the split between files and fetch', async () => {
    const { dialog } = await openDialog();
    expect(within(dialog).getByLabelText(/^Abruf ab/u)).toHaveValue('01.04.2026');
    expect(within(dialog).getByText(/Kontoauszugsdateien gelten für die Tage vor diesem Datum/u)).toBeInTheDocument();
    expect(within(dialog).getByText(/laufen über den Anbieter YAXI/u)).toBeInTheDocument();
  });

  it('proposes the seam date of the account where it is later than the statements', async () => {
    const { dialog } = await openDialog({ 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [{ ...ACCOUNT, seamDate: '2026-09-15' }] }) });
    expect(within(dialog).getByLabelText(/^Abruf ab/u)).toHaveValue('15.09.2026');
  });

  it('says that the days before a date more than 90 days back come as files only', async () => {
    const { user, dialog } = await openDialog();
    const field = within(dialog).getByLabelText(/^Abruf ab/u);
    await user.clear(field);
    await user.type(field, isoToInput(todayIso()));
    expect(within(dialog).queryByTestId('fetch-from-far-back')).not.toBeInTheDocument();
    await user.clear(field);
    await user.type(field, '01.01.2020');
    expect(within(dialog).getByTestId('fetch-from-far-back')).toHaveTextContent('Die Tage davor können nur als Kontoauszugsdatei kommen');
  });

  it('asks for a bank before it starts', async () => {
    const { api, user, dialog } = await openDialog();
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await within(dialog).findByText('Wählen Sie zuerst eine Bank.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_connection.start')).toHaveLength(0);
  });

  it('does not follow an address that is not https (a script or a plain-HTTP host)', async () => {
    const go = vi.spyOn(hardNavigation, 'go').mockImplementation(() => undefined);
    const { user, dialog } = await openDialog({ 'POST /api/commands/bank_connection.start': () => ok(step({ status: 'redirect', redirectUrl: 'javascript:alert(1)' })) });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toBeInTheDocument());
    expect(go).not.toHaveBeenCalled();
  });

  it('goes to the address of the bank in the same tab', async () => {
    const go = vi.spyOn(hardNavigation, 'go').mockImplementation(() => undefined);
    const { api, user, dialog } = await openDialog({ 'POST /api/commands/bank_connection.start': () => ok(step({ status: 'redirect', redirectUrl: 'https://bank.example/consent?s=1' })) });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://bank.example/consent?s=1'));
    expect(api.callsTo('POST /api/commands/bank_connection.start')[0]?.body).toEqual({ bankAccountId: 'ba-1', provider: 'yaxi', bankId: 'b-1', fetchedFrom: '2026-04-01' });
  });

  it('goes to the return page when the provider says waiting', async () => {
    const { api, user, dialog } = await openDialog({
      'POST /api/commands/bank_connection.start': () => ok(step({ status: 'waiting', retryAfterSeconds: 2 })),
      'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'waiting', retryAfterSeconds: 60 })),
    });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await screen.findByTestId('return-waiting')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_connection.continue')[0]?.body).toEqual({ bankAccountId: 'ba-1' });
  });

  it('shows the reason of a failed start, with the bank\'s words below', async () => {
    const { user, dialog } = await openDialog({
      'POST /api/commands/bank_connection.start': () => ok(step({ failure: { reason: 'period_out_of_bounds', message: 'Max 90 days.' } })),
    });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await within(dialog).findByText(/liefert Bewegungen nicht so weit zurück/u)).toBeInTheDocument();
    expect(within(dialog).getByText('Max 90 days.')).toBeInTheDocument();
  });

  it('puts a command error into words', async () => {
    const { user, dialog } = await openDialog({
      'POST /api/commands/bank_connection.start': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'bank_connection_exists', message: 'exists' } } }),
    });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await within(dialog).findByText(/hat schon eine Verbindung/u)).toBeInTheDocument();
  });

  it('shows the connection when it is made at once', async () => {
    const { user, dialog } = await openDialog({ 'POST /api/commands/bank_connection.start': () => ok(step({ status: 'connected', connection: connection() })) });
    await user.type(within(dialog).getByLabelText(/^Bank suchen/u), 'Muster{Enter}');
    await user.click(await within(dialog).findByRole('radio', { name: /Muster Bank/u }));
    await user.click(within(dialog).getByTestId('connect-confirm'));
    expect(await screen.findByTestId('connected-note')).toHaveTextContent('Muster Bank ist mit dem Bankkonto verbunden');
  });
});

describe('ending a connection', () => {
  it('asks for the last day, explains it cannot be undone and ends the connection', async () => {
    let ended = false;
    const api = mockApi(
      routes({ available: true, connection: connection({ consentUntil: '2099-01-01' }) }, {
        'POST /api/commands/bank_connection.list': () => ok({ available: true, providers: ['yaxi'], accounts: [{ bankAccountId: 'ba-1', connection: ended ? connection({ status: 'ended', lastDay: todayIso() }) : connection({ consentUntil: '2099-01-01' }) }] }),
        'POST /api/commands/bank_connection.end': () => {
          ended = true;
          return ok({ connection: connection({ status: 'ended', lastDay: todayIso() }) });
        },
      }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(await screen.findByRole('button', { name: /Verbindung beenden: Muster Bank/u }));
    const dialog = await screen.findByTestId('end-dialog');
    expect(within(dialog).getByText(/lässt sich nicht rückgängig machen/u)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Letzter Tag des Abrufs/u)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('end-confirm'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_connection.end')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_connection.end')[0]?.body).toEqual({ bankAccountId: 'ba-1', lastDay: todayIso() });
    expect(await screen.findByTestId('connection-ended')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bank verbinden' })).toBeInTheDocument();
  });
});

describe('the return page', () => {
  const RETURN = '/bank/connection/return?account=ba-1';

  it('waits, asks again after the time the server names, and shows the connection', async () => {
    vi.useFakeTimers();
    const answers = [step({ status: 'waiting', retryAfterSeconds: 3 }), step({ status: 'connected', connection: connection() })];
    const api = mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(answers.shift()) }));
    renderApp(RETURN);
    await vi.waitFor(() => expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(10);
    expect(screen.getByTestId('return-waiting')).toHaveTextContent('Die Bank wird abgefragt');
    expect(screen.getByTestId('bank-return').querySelector('[role="status"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(50);
    expect(screen.getByTestId('connected-note')).toHaveTextContent('Muster Bank ist mit dem Bankkonto verbunden');
    expect(screen.getByTestId('return-back')).toHaveAttribute('href', expect.stringContaining('/bank'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(2);
  });

  it('never calls twice at once', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = mockApi(
      routes({ available: true }, {
        'POST /api/commands/bank_connection.continue': async () => {
          await held;
          return ok(step({ status: 'connected', connection: connection() }));
        },
      }),
    );
    // React's strict mode runs every effect twice: the second run must not start a second call.
    render(
      <StrictMode>
        <App history={createMemoryHistory({ initialEntries: [RETURN] })} queryClient={createAppQueryClient()} locale="de-AT" />
      </StrictMode>,
    );
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1);
    release?.();
    expect(await screen.findByTestId('connected-note')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1);
  });

  it('says that the connection is renewed, with the new end of the consent', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'connected', renewed: true, connection: connection({ consentUntil: '2027-07-09' }) })) }));
    renderApp(RETURN);
    expect(await screen.findByText('Verbindung erneuert')).toBeInTheDocument();
    expect(screen.getByTestId('renewed-note')).toHaveTextContent('Die Verbindung zu Muster Bank ist erneuert. Die Zustimmung bei Ihrer Bank gilt bis');
    expect(screen.getByTestId('renewed-note')).toHaveTextContent('2027');
    expect(screen.queryByTestId('connected-note')).not.toBeInTheDocument();
  });

  it('shows a button to the bank and does not navigate by itself', async () => {
    const go = vi.spyOn(hardNavigation, 'go').mockImplementation(() => undefined);
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'redirect', redirectUrl: 'https://bank.example/again' })) }));
    const user = userEvent.setup();
    renderApp(RETURN);
    const button = await screen.findByTestId('return-to-bank');
    expect(go).not.toHaveBeenCalled();
    await user.click(button);
    expect(go).toHaveBeenCalledWith('https://bank.example/again');
  });

  it('says why it failed, with the bank\'s words, and links back', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ failure: { reason: 'canceled', message: 'Customer aborted.' } })) }));
    renderApp(RETURN);
    const failed = await screen.findByTestId('return-failed');
    expect(failed).toHaveTextContent('Die Verbindung wurde abgebrochen.');
    expect(failed).toHaveTextContent('Customer aborted.');
    expect(screen.getByTestId('return-back')).toBeInTheDocument();
  });

  it('does not repeat the English text of MARIE\'s own reasons', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ failure: { reason: 'busy', message: 'Too many calls to the bank provider' } })) }));
    renderApp(RETURN);
    const failed = await screen.findByTestId('return-failed');
    expect(failed).toHaveTextContent('Der Anbieter wird gerade zu oft angefragt');
    expect(failed).not.toHaveTextContent('Too many calls');
  });

  it('puts a refused call into words', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'bank_fetch_off', message: 'off' } } }) }));
    renderApp(RETURN);
    expect(await screen.findByText(/nicht eingerichtet/u)).toBeInTheDocument();
  });

  it('stops after three minutes', async () => {
    vi.useFakeTimers();
    const api = mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'waiting', retryAfterSeconds: 30 })) }));
    renderApp(RETURN);
    await vi.waitFor(() => expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(200_000);
    expect(screen.getByTestId('return-timeout')).toBeInTheDocument();
    const calls = api.callsTo('POST /api/commands/bank_connection.continue').length;
    expect(calls).toBeGreaterThanOrEqual(5);
    expect(calls).toBeLessThanOrEqual(7);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(calls);
  });

  it('stops asking when the page is left', async () => {
    vi.useFakeTimers();
    const api = mockApi(routes({ available: true }, { 'POST /api/commands/bank_connection.continue': () => ok(step({ status: 'waiting', retryAfterSeconds: 5 })) }));
    const view = renderApp(RETURN);
    await vi.waitFor(() => expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(10);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1);
    view.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.callsTo('POST /api/commands/bank_connection.continue')).toHaveLength(1);
  });

  it('names a missing account', async () => {
    mockApi(routes({ available: true }));
    renderApp('/bank/connection/return');
    expect(await screen.findByText('Es wurde kein Bankkonto angegeben.')).toBeInTheDocument();
  });
});

const COUNTS = { new: 3, known: 0, pending: 0, beforeFirstDay: 0, skippedBeforeSeam: 0, skippedZero: 0 };
const BALANCE = { status: 'equal', difference: 0, note: null };
const fetched = (overrides: Record<string, unknown> = {}) => ({ status: 'fetched', statementId: 'st-f', counts: COUNTS, warnings: [], balance: BALANCE, failure: null, ...overrides });

describe('fetching now', () => {
  const active = (overrides: Record<string, unknown> = {}) => connection({ consentUntil: '2099-01-01', ...overrides });

  async function fetchOnce(result: unknown, extra: Record<string, Handler> = {}) {
    const api = mockApi(routes({ available: true, connection: active() }, { 'POST /api/commands/bank_connection.fetch': () => ok(result), ...extra }));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByRole('button', { name: 'Jetzt abrufen' }));
    return { api, user };
  }

  it('says how many new movements came and leaves a part of zero out', async () => {
    const { api } = await fetchOnce(fetched());
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent(/^3 neue Bewegungen\.$/u);
    expect(api.callsTo('POST /api/commands/bank_connection.fetch')[0]?.body).toEqual({ bankAccountId: 'ba-1' });
  });

  it('names the parts that were not new, one movement in the singular', async () => {
    await fetchOnce(fetched({ counts: { ...COUNTS, new: 1, known: 4, pending: 2, beforeFirstDay: 1 } }));
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent('1 neue Bewegung (4 schon bekannt, 2 noch nicht gebucht, 1 vor dem ersten Tag).');
  });

  it('says how many movements were booked by themselves (ADR-0020)', async () => {
    await fetchOnce(fetched({ autoBooked: 2, autoRefused: 0, autoBookings: [] }));
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent(/^3 neue Bewegungen\. 2 automatisch gebucht\.$/u);
  });

  it('says how many transfers were booked by themselves (ADR-0076)', async () => {
    await fetchOnce(fetched({ autoBooked: 0, autoRefused: 0, autoBookings: [], autoTransfers: 2 }));
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent(/^3 neue Bewegungen\. 2 Umbuchungen automatisch gebucht\.$/u);
  });

  it('says there is nothing new', async () => {
    await fetchOnce(fetched({ status: 'nothing_new', statementId: null, counts: { ...COUNTS, new: 0, known: 5 } }));
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent('Keine neuen Bewegungen (5 schon bekannt).');
  });

  it("puts the reason of a failed fetch into words and shows the bank's own words below", async () => {
    await fetchOnce(fetched({ status: 'failed', statementId: null, failure: { reason: 'limit_reached', message: 'Daily limit.' } }));
    const result = await screen.findByTestId('fetch-result');
    expect(result).toHaveTextContent('Der Abruf ist fehlgeschlagen. Die Bank erlaubt heute keine weiteren Abrufe');
    expect(screen.getByText('Daily limit.')).toBeInTheDocument();
  });

  it("does not print MARIE's English text of its own reasons", async () => {
    await fetchOnce(fetched({ status: 'failed', statementId: null, failure: { reason: 'store_failed', message: 'The entries could not be stored.' } }));
    expect(await screen.findByTestId('fetch-result')).toHaveTextContent('Die Bewegungen konnten nicht gespeichert werden');
    expect(document.body).not.toHaveTextContent('The entries could not');
  });

  it("shows the warning of a possible duplicate in MARIE's own sentence", async () => {
    await fetchOnce(fetched({ warnings: [{ code: 'possible_duplicate', message: '1 new entry equals a stored transaction' }] }));
    const warning = await screen.findByTestId('fetch-warning-possible_duplicate');
    expect(warning).toHaveTextContent('Mindestens eine neue Bewegung gleicht einer gespeicherten');
    expect(document.body).not.toHaveTextContent('equals a stored');
  });

  it('shows the difference of the balance as money', async () => {
    await fetchOnce(fetched({ warnings: [{ code: 'balance_differs', message: "The bank's booked balance differs by 12.50 EUR" }], balance: { status: 'differs', difference: 1250, note: null } }));
    const warning = await screen.findByTestId('fetch-warning-balance_differs');
    expect(warning).toHaveTextContent(/weicht um\s+12,50\s*€ von dem Saldo ab/u);
    expect(document.body).not.toHaveTextContent('booked balance');
  });

  it('cannot be pressed twice while it runs', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = mockApi(
      routes({ available: true, connection: active() }, {
        'POST /api/commands/bank_connection.fetch': async () => {
          await held;
          return ok(fetched());
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    const button = await screen.findByRole('button', { name: 'Jetzt abrufen' });
    await user.click(button);
    const busy = await screen.findByRole('button', { name: 'Wird abgerufen …' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    await user.click(busy);
    expect(api.callsTo('POST /api/commands/bank_connection.fetch')).toHaveLength(1);
    release?.();
    expect(await screen.findByTestId('fetch-result')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jetzt abrufen' })).toBeEnabled();
    expect(api.callsTo('POST /api/commands/bank_connection.fetch')).toHaveLength(1);
  });

  it('asks again for the lists, the head figures and the statements afterwards', async () => {
    const { api } = await fetchOnce(fetched());
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_statement.list').length).toBeGreaterThanOrEqual(2));
    expect(api.callsTo('POST /api/commands/bank_transaction.list').length).toBeGreaterThanOrEqual(2);
  });

  it('puts a refusal into words', async () => {
    await fetchOnce(null, { 'POST /api/commands/bank_connection.fetch': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'bank_connection_needs_person', message: 'needs' } } }) });
    expect(await screen.findByText(/verlangt wieder Ihre Zustimmung/u)).toBeInTheDocument();
  });

  it('offers no fetch while the connection needs the person, and keeps the notice', async () => {
    mockApi(routes({ available: true, connection: active({ status: 'needs_person' }) }));
    renderApp('/bank');
    expect(await screen.findByText('Die Verbindung muss erneuert werden')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Jetzt abrufen' })).not.toBeInTheDocument();
  });

  it('offers no fetch where the installation has none', async () => {
    mockApi(routes({ available: false, connection: active() }));
    renderApp('/bank');
    await screen.findByTestId('connection-paused');
    expect(screen.queryByRole('button', { name: 'Jetzt abrufen' })).not.toBeInTheDocument();
  });

  it('offers no fetch to a person who may only read', async () => {
    mockApi(routes({ available: true, connection: active() }, { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })) }));
    await renderPanel();
    await screen.findByTestId('connection-facts');
    expect(screen.queryByRole('button', { name: 'Jetzt abrufen' })).not.toBeInTheDocument();
  });

  it('shows the last fetch with date, time and result', async () => {
    mockApi(routes({ available: true, connection: active({ lastFetchAt: '2026-12-04T09:30:00.000Z', lastFetchResult: 'nothing_new' }) }));
    await renderPanel();
    const line = await screen.findByTestId('connection-last-fetch');
    expect(line).toHaveTextContent(/^Letzter Abruf: .*2026.* – nichts Neues$/u);
  });

  it('shows no last-fetch line before the first fetch', async () => {
    mockApi(routes({ available: true, connection: active() }));
    await renderPanel();
    await screen.findByTestId('connection-facts');
    expect(screen.queryByTestId('connection-last-fetch')).not.toBeInTheDocument();
  });
});

describe('statements of a fetch', () => {
  const FETCHED = { ...STATEMENT, id: 'st-f', fileName: 'fetch-ba-1-2026-12-04T09-30-00-000Z.json', format: 'fetched', openingBalance: null, closingBalance: null, addedCount: 3, duplicateCount: 1, skippedPending: 0 };

  it('is called "Abruf", names no file and shows no balances', async () => {
    mockApi(routes({ available: true }, { 'POST /api/commands/bank_statement.list': () => ok({ statements: [FETCHED] }) }));
    renderApp('/bank?view=statements');
    const row = await screen.findByTestId('statement-row');
    expect(within(row).getByText('Abruf von der Bank')).toBeInTheDocument();
    expect(within(row).getByText('Abruf')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('fetch-ba-1');
    expect(row).not.toHaveTextContent('Saldo');
    expect(within(row).getByRole('button', { name: 'Abruf von der Bank verwerfen' })).toBeInTheDocument();
  });

  it('explains a refused discard because a later fetch builds on it', async () => {
    mockApi(
      routes({ available: true }, {
        'POST /api/commands/bank_statement.list': () => ok({ statements: [FETCHED] }),
        'POST /api/commands/bank_statement.discard': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'bank_statement_fetch_followed', message: 'followed' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'Abruf von der Bank verwerfen' }));
    const dialog = await screen.findByTestId('discard-dialog');
    await user.click(within(dialog).getByTestId('discard-confirm'));
    expect(await within(dialog).findByText(/Ein späterer Abruf baut darauf auf/u)).toBeInTheDocument();
  });
});

describe('a statement file next to a fetch', () => {
  const UP = { ...STATEMENT, id: 'st-up', status: 'uploaded', addedCount: null, entryCount: null, skippedPending: null, skippedBeforeSeam: null, skippedAfterSeam: null };
  const camt = (overrides: Record<string, unknown>) => ({ format: 'camt.053.001.02', csv: null, statements: [{ accountIban: 'AT611904300234573201', currency: 'EUR', periodFrom: '2026-03-01', periodTo: '2026-03-31', openingBalance: 0, closingBalance: 0, entryCount: 5, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, coveredByFetch: 0, unreadable: {}, balanceCheck: 'ok', balanceDifference: null, ibanMatches: true, ...overrides }] });
  const counts = (overrides: Record<string, unknown>) => ({ added: 3, duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, coveredByFetch: 0, unreadable: {}, ...overrides });

  async function resume(preview: unknown, resultCounts: unknown, warnings: unknown[] = []) {
    mockApi(
      routes({ available: true }, {
        'POST /api/commands/bank_statement.list': () => ok({ statements: [UP] }),
        'POST /api/commands/bank_statement.preview': () => ok({ statement: UP, preview }),
        'POST /api/commands/bank_statement.import': () => ok({ statement: { ...STATEMENT, warnings }, counts: resultCounts, csvMappingSaved: false }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'auszug.xml fortsetzen' }));
    return { user, preview: await screen.findByTestId('camt-preview') };
  }

  it('shows how many movements lie on days the fetch covers, in the preview and in the result', async () => {
    const { user, preview } = await resume(camt({ coveredByFetch: 2 }), counts({ added: 3, coveredByFetch: 2 }), [{ code: 'covered_by_fetch', message: 'English text' }]);
    expect(within(preview).getByTestId('preview-covered')).toHaveTextContent('2 Bewegungen liegen an Tagen, die der Abruf abdeckt, und werden nicht übernommen');
    expect(within(preview).queryByTestId('preview-all-covered')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(within(result).getByTestId('count-covered')).toHaveTextContent('2');
    expect(within(result).getByTestId('covered-hint')).toHaveTextContent('2 Bewegungen liegen an Tagen, die der Abruf abdeckt, und wurden nicht übernommen.');
    expect(result).not.toHaveTextContent('English text');
  });

  it('shows nothing about the fetch where no movement is covered', async () => {
    const { user, preview } = await resume(camt({}), counts({}));
    expect(within(preview).queryByTestId('preview-covered')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(within(result).queryByTestId('count-covered')).not.toBeInTheDocument();
    expect(within(result).queryByTestId('covered-hint')).not.toBeInTheDocument();
  });

  it('says that nothing is imported when the fetch covers every movement', async () => {
    const { user, preview } = await resume(camt({ entryCount: 4, coveredByFetch: 4 }), counts({ added: 0, coveredByFetch: 4 }));
    expect(within(preview).getByTestId('preview-all-covered')).toHaveTextContent('Es würde nichts übernommen');
    await user.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(within(result).getByTestId('import-all-covered')).toHaveTextContent('Alle Bewegungen dieser Datei liegen an Tagen, die der Abruf bei der Bank abdeckt.');
  });
});

describe('the entry "connect to the bank" on the bank accounts page', () => {
  const entryRoutes = (list: { available: boolean; connection?: Record<string, unknown> | null }, accounts: unknown[] = [ACCOUNT], scopes: string[] = [...BANK_SCOPES, 'bank_fetch_key:read']) =>
    routes(list, { 'GET /api/auth/session': () => ok(sessionView({ scopes })), 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: accounts }) });

  it('offers the button for an account with an IBAN and opens the dialog', async () => {
    mockApi(entryRoutes({ available: true }));
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    await user.click(await screen.findByRole('button', { name: 'Bank verbinden: Girokonto' }));
    expect(await screen.findByTestId('connect-dialog')).toBeInTheDocument();
  });

  it('offers nothing for an account without an IBAN', async () => {
    mockApi(entryRoutes({ available: true }, [{ ...ACCOUNT, iban: null }]));
    renderApp('/settings/bank-accounts');
    await screen.findByTestId('bank-account-row');
    expect(screen.queryByTestId('connect-entry-button')).not.toBeInTheDocument();
  });

  it('says so without a key and leads to the page that leads back', async () => {
    mockApi(entryRoutes({ available: false }));
    const user = userEvent.setup();
    const view = renderApp('/settings/bank-accounts');
    const link = within(await screen.findByTestId('connect-entry-unavailable')).getByRole('link', { name: 'Bankabruf einrichten' });
    expect(link).toHaveAttribute('href', '/settings/bank-fetch?back=bank-accounts');
    await user.click(link);
    expect(await screen.findByTestId('bank-key-back-to')).toHaveTextContent('Zurück zu den Bankkonten');
    expect(view.history.location.search).toContain('back=bank-accounts');
  });

  it('shows the state of an existing connection instead of the button', async () => {
    mockApi(entryRoutes({ available: true, connection: connection() }));
    renderApp('/settings/bank-accounts');
    expect(await screen.findByTestId('connect-entry-connected')).toHaveTextContent('Verbunden mit Muster Bank. Der Abruf beginnt am 01.04.2026.');
    expect(screen.queryByTestId('connect-entry-button')).not.toBeInTheDocument();
  });

  it('ignores an address as the way back', async () => {
    mockApi({ ...entryRoutes({ available: true }), 'POST /api/commands/bank_fetch_key.get': () => ok({ configured: false, provider: null, keyId: null, setAt: null, environment: 'production' }) });
    renderApp('/settings/bank-fetch?back=https%3A%2F%2Fevil.example');
    await screen.findByTestId('bank-key-none');
    expect(screen.queryByTestId('bank-key-back-to')).not.toBeInTheDocument();
  });
});
