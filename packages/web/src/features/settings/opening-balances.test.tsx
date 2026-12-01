import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { parseSignedAmount } from './OpeningBalancesPage';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'bank:read', 'bank:write'];

function target(overrides: Record<string, unknown> = {}): Record<string, any> {
  return { kind: 'bank_account', bankAccountId: 'ba-1', name: 'Girokonto', active: true, openingAmount: null, entryId: null, entryDate: null, date: '2026-01-01', ledgerBalance: 12_345, ...overrides };
}

const CASH = { kind: 'cash', bankAccountId: null, name: 'Kassa', active: true, openingAmount: null, entryId: null, entryDate: null, date: null, ledgerBalance: 0 };

function routes(overview: () => unknown, overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/opening.overview': () => ok(overview()),
    ...overrides,
  });
}

describe('parseSignedAmount', () => {
  it('reads Austrian amounts, negative ones and the empty text', () => {
    expect(parseSignedAmount('1.234,56')).toBe(123_456);
    expect(parseSignedAmount('-250,00')).toBe(-25_000);
    expect(parseSignedAmount('− 5')).toBe(-500);
    expect(parseSignedAmount('')).toBe(0);
    expect(parseSignedAmount('abc')).toBeUndefined();
    expect(parseSignedAmount('1.234')).toBeUndefined();
  });
});

describe('opening balances in the settings', () => {
  it('is linked from the settings overview', async () => {
    mockApi(routes(() => ({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [] })));
    renderApp('/settings');
    expect(await screen.findByTestId('opening-balances-link')).toHaveAttribute('href', '/settings/opening-balances');
  });

  it('shows the carry-over date, the accounts and the balance today, sets and changes a balance', async () => {
    let account = target();
    const api = mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: { ...CASH, date: '2026-01-01' }, bankAccounts: [account, target({ bankAccountId: 'ba-2', name: 'Altkonto', active: false })] }), {
        'POST /api/commands/opening.set_balance': (call) => {
          const before = account.openingAmount;
          account = { ...account, openingAmount: call.body.amount === 0 ? null : call.body.amount, entryDate: '2026-01-01' };
          return ok({ target: account, changed: before !== account.openingAmount, entry: null, reversedEntryId: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const rows = await screen.findAllByTestId('opening-row');
    expect(rows).toHaveLength(3);
    expect(screen.getByTestId('opening-carry-over')).toHaveTextContent('Stichtag: 1. Jänner 2026, aus dem Import.');
    const girokonto = rows[1] as HTMLElement;
    expect(within(girokonto).getByTestId('opening-amount')).toHaveTextContent('nicht gesetzt');
    expect(within(girokonto).getByText(/Vergleichen Sie diesen Betrag/u)).toBeInTheDocument();
    // The inactive account is shown with its reason and cannot be edited; the cash box needs no date with a carry-over date.
    expect(within(rows[2] as HTMLElement).getByText(/stillgelegt/u)).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).queryByRole('button', { name: /speichern/iu })).toBeNull();
    expect(within(rows[0] as HTMLElement).queryByLabelText(/Erster Tag/u)).toBeNull();

    await user.type(within(girokonto).getByLabelText('Neuer Eröffnungssaldo für Girokonto'), 'x');
    await user.click(within(girokonto).getByRole('button', { name: /speichern/iu }));
    expect(await within(girokonto).findByText(/nicht lesbar/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/opening.set_balance')).toHaveLength(0);

    await user.clear(within(girokonto).getByLabelText('Neuer Eröffnungssaldo für Girokonto'));
    await user.type(within(girokonto).getByLabelText('Neuer Eröffnungssaldo für Girokonto'), '-1.500,50');
    await user.click(within(girokonto).getByRole('button', { name: /speichern/iu }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/opening.set_balance')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/opening.set_balance')[0]?.body).toEqual({ target: 'bank_account', bankAccountId: 'ba-1', amount: -150_050 });
    expect(await screen.findByTestId('opening-result')).toHaveTextContent('Eröffnungssaldo von Girokonto gesetzt');
    await waitFor(() => expect(within(screen.getAllByTestId('opening-row')[1] as HTMLElement).getByTestId('opening-amount')).toHaveTextContent('1.500,50'));

    // Clearing the field removes it.
    const again = screen.getAllByTestId('opening-row')[1] as HTMLElement;
    await user.clear(within(again).getByLabelText('Neuer Eröffnungssaldo für Girokonto'));
    await user.click(within(again).getByRole('button', { name: /speichern/iu }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/opening.set_balance')).toHaveLength(2));
    expect(api.callsTo('POST /api/commands/opening.set_balance')[1]?.body).toMatchObject({ amount: 0 });
    expect(await screen.findByText('Eröffnungssaldo von Girokonto entfernt.')).toBeInTheDocument();
  });

  it('asks for a 1 January for the cash box without an import and names a refusal in German', async () => {
    const api = mockApi(
      routes(() => ({ carryOverDate: null, currency: 'EUR', cash: CASH, bankAccounts: [] }), {
        'POST /api/commands/opening.set_balance': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'opening_date_invalid', message: 'x' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    expect(await screen.findByTestId('opening-carry-over')).toHaveTextContent('keinen Stichtag');
    await user.type(screen.getByLabelText('Neuer Eröffnungssaldo für Kassa'), '100');
    await user.type(screen.getByLabelText(/^Erster Tag des ersten Jahres/u), '2.3.2026');
    await user.click(screen.getByRole('button', { name: /speichern/iu }));
    expect(await screen.findByText('Ein Eröffnungssaldo gehört auf einen 1. Jänner.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/opening.set_balance')[0]?.body).toEqual({ target: 'cash', amount: 10_000, date: '2026-03-02' });
  });

  it('shows the list without a form to a person who may only read', async () => {
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })),
        'POST /api/commands/opening.overview': () => ok({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [target()] }),
      }),
    );
    renderApp('/settings/opening-balances');
    expect(await screen.findByTestId('opening-row')).toBeInTheDocument();
    expect(screen.queryByTestId('opening-form')).toBeNull();
    expect(screen.getByText(/nicht ändern/u)).toBeInTheDocument();
  });
});
