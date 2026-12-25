import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const SUMMARY = { bankAccountId: 'ba-1', openCredits: { count: 0, sum: 0 }, openDebits: { count: 0, sum: 0 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: null, lastBookingDate: null };
const transaction = (id: string, amount: number) => ({
  id, bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: amount, links: [], bookingDate: '2026-03-05', valueDate: '2026-03-05', amount, currency: 'EUR',
  counterpartyName: 'Erika Beispiel', counterpartyIban: null, remittance: 'Test', endToEndId: null, bankReference: id, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-03-06T08:00:00.000Z',
});

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction('tx-1', -4990)], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    ...overrides,
  });
}

const listCalls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/bank_transaction.list').map((call) => call.body as Record<string, unknown>).filter((body) => body['order'] === 'newest');

describe('the filters of the bank list', () => {
  it('sends the period, the direction and the amount together with state and search', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/bank?state=all&q=Erika&period=2026-03&dir=out&min=4000&max=5000');
    await screen.findByTestId('bank-tx-list');
    expect(listCalls(api)[0]).toMatchObject({ bankAccountId: 'ba-1', text: 'Erika', from: '2026-03-01', to: '2026-03-31', direction: 'out', amountFrom: 4000, amountTo: 5000 });
    expect(listCalls(api)[0]).not.toHaveProperty('state');
    const chips = within(screen.getByTestId('list-filter-chips'));
    expect(chips.getByText('Ausgang')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter · 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Filter( ·|$)/u }));
    expect(screen.getByLabelText('Richtung')).toHaveValue('out');
    expect(screen.getByRole('option', { name: 'Eingang' })).toBeInTheDocument();
  });

  it('keeps state and search in the address when a chip is removed, and drops only that filter', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const view = renderApp('/bank?state=matched&q=Erika&dir=in&min=100');
    await screen.findByTestId('bank-tx-list');
    await user.click(screen.getByRole('button', { name: 'Filter entfernen: Eingang' }));
    await waitFor(() => expect(view.history.location.search).not.toContain('dir='));
    expect(view.history.location.search).toContain('state=matched');
    expect(view.history.location.search).toContain('q=Erika');
    expect(view.history.location.search).toContain('min=100');
    await waitFor(() => expect(listCalls(api).some((body) => body['direction'] === undefined && body['amountFrom'] === 100)).toBe(true));
  });

  it('sets the direction from the bar into the address', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    const view = renderApp('/bank');
    await user.selectOptions(await screen.findByLabelText('Richtung'), 'in');
    await waitFor(() => expect(view.history.location.search).toContain('dir=in'));
  });

  it('shows the filtered empty state instead of the normal one and clears it', async () => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/bank_transaction.list': () => ok({ transactions: [], nextAfterId: null, accounts: [SUMMARY] }) }));
    const second = renderApp('/bank?dir=in');
    expect(await screen.findByTestId('filtered-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('bank-tx-empty')).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('filtered-empty')).getByRole('button', { name: 'Alle Filter entfernen' }));
    await waitFor(() => expect(second.history.location.search).not.toContain('dir='));
    expect(await screen.findByTestId('bank-tx-empty')).toBeInTheDocument();
  });
});

describe('the sort buttons of the bank list', () => {
  const sortOf = (api: ReturnType<typeof mockApi>) => {
    const body = api.callsTo('POST /api/commands/bank_transaction.list').map((call) => call.body as Record<string, unknown>).filter((entry) => entry['sort'] !== undefined).at(-1);
    return { sort: body?.['sort'], order: body?.['order'] };
  };
  const group = () => screen.getByRole('group', { name: 'Sortieren nach' });

  it('sorts by date, newest first, and keeps that out of the address', async () => {
    const api = mockApi(routes());
    const { history } = renderApp('/bank');
    await screen.findByTestId('bank-tx-list');
    expect(sortOf(api)).toEqual({ sort: 'date', order: 'newest' });
    expect(within(group()).getByRole('button', { name: /Datum: absteigend/u })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group()).getByRole('button', { name: 'Name' })).toHaveAttribute('aria-pressed', 'false');
    expect(history.location.search).not.toContain('sort');
    expect(history.location.search).not.toContain('order');
  });

  it('sorts by the clicked column, turns it on a second click, and keeps account, search, filter and state', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction('tx-1', -4990) }) }));
    const { history } = renderApp('/bank?account=ba-1&q=Erika&dir=out&tx=tx-1');
    await screen.findByTestId('bank-tx-list');
    await user.click(within(group()).getByRole('button', { name: 'Name' }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'name', order: 'oldest' }));
    expect(history.location.search).toContain('sort=name');
    expect(history.location.search).not.toContain('order');
    for (const kept of ['account=ba-1', 'q=Erika', 'dir=out', 'tx=tx-1']) expect(history.location.search).toContain(kept);
    await user.click(within(group()).getByRole('button', { name: /Name: aufsteigend/u }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'name', order: 'newest' }));
    expect(history.location.search).toContain('order=desc');
    await user.click(within(group()).getByRole('button', { name: 'Betrag' }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'amount', order: 'newest' }));
    await user.selectOptions(screen.getByTestId('bank-state'), 'all');
    await waitFor(() => expect(history.location.search).toContain('state=all'));
    expect(history.location.search).toContain('sort=amount');
    await screen.findByTestId('bank-tx-list');
    await user.click(within(group()).getByRole('button', { name: 'Datum' }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'date', order: 'newest' }));
    expect(history.location.search).not.toContain('sort=');
  });

  it('reads the sort from the address', async () => {
    const api = mockApi(routes());
    renderApp('/bank?sort=amount&order=asc');
    await screen.findByTestId('bank-tx-list');
    expect(sortOf(api)).toEqual({ sort: 'amount', order: 'oldest' });
  });

  it('keeps the rows and the focus while a new sort loads, but not while another state loads', async () => {
    const user = userEvent.setup();
    // Answers for another sort or state never arrive.
    const never = new Promise<never>(() => undefined);
    const list: Handler = (call) => {
      const body = call.body as Record<string, unknown>;
      if (body['limit'] === 25 && (body['sort'] !== 'date' || body['state'] !== 'open')) return never;
      return ok({ transactions: [transaction('tx-1', -4990)], nextAfterId: null, accounts: [SUMMARY] });
    };
    mockApi(routes({ 'POST /api/commands/bank_transaction.list': list }));
    renderApp('/bank');
    await screen.findByTestId('bank-tx-list');
    await user.click(within(group()).getByRole('button', { name: 'Betrag' }));
    await waitFor(() => expect(within(group()).getByRole('button', { name: /Betrag: absteigend/u })).toHaveFocus());
    expect(screen.getByTestId('bank-tx-list')).toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('bank-state'), 'matched');
    await waitFor(() => expect(screen.queryByTestId('bank-tx-list')).not.toBeInTheDocument());
    expect(screen.getByText('Wird geladen …')).toBeInTheDocument();
  });
});
