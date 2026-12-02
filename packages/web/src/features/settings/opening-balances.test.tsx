import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { parseSignedAmount } from './OpeningBalancesPage';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'filings:write'];

function target(overrides: Record<string, unknown> = {}): Record<string, any> {
  return { kind: 'bank_account', bankAccountId: 'ba-1', name: 'Girokonto', active: true, openingAmount: null, entryId: null, entryDate: null, date: '2026-01-01', ledgerBalance: 12_345, ...overrides };
}

const CASH = { kind: 'cash', bankAccountId: null, name: 'Kassa', active: true, openingAmount: null, entryId: null, entryDate: null, date: null, ledgerBalance: 0 };

function routes(overview: () => unknown, overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/opening.overview': () => ok({ vatPeriods: [], ...(overview() as object) }),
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
    expect(api.callsTo('POST /api/commands/opening.set_balance')[0]?.body).toEqual({ target: 'bank_account', bankAccountId: 'ba-1', amount: -150_050, expectedEntryId: null });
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

  it('says so and reads the balance again when someone else changed it meanwhile', async () => {
    let account = target();
    const api = mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [account] }), {
        'POST /api/commands/opening.set_balance': () => {
          account = { ...account, openingAmount: 99_900, entryId: 'entry-2', entryDate: '2026-01-01' };
          return { status: 422, body: { error: { reason: 'domain_error', code: 'opening_changed', message: 'x' } } };
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const row = await screen.findByTestId('opening-row');
    await user.type(within(row).getByLabelText('Neuer Eröffnungssaldo für Girokonto'), '10');
    await user.click(within(row).getByRole('button', { name: /speichern/iu }));
    expect(await screen.findByText(/von jemand anderem geändert/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/opening.set_balance')[0]?.body).toMatchObject({ expectedEntryId: null });
    await waitFor(() => expect(within(screen.getByTestId('opening-row')).getByTestId('opening-amount')).toHaveTextContent('999,00'));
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
    expect(api.callsTo('POST /api/commands/opening.set_balance')[0]?.body).toEqual({ target: 'cash', amount: 10_000, expectedEntryId: null, date: '2026-03-02' });
  });

  it('shows the list without a form to a person who may only read', async () => {
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read'] })),
        'POST /api/commands/opening.overview': () => ok({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [target()], vatPeriods: [] }),
      }),
    );
    renderApp('/settings/opening-balances');
    expect(await screen.findByTestId('opening-row')).toBeInTheDocument();
    expect(screen.queryByTestId('opening-form')).toBeNull();
    expect(screen.getByText(/Eröffnungssalden ansehen, aber nicht ändern/u)).toBeInTheDocument();
  });
});

function vatRow(overrides: Record<string, unknown> = {}): Record<string, any> {
  return { period: { kind: 'month', from: '2025-12-01', to: '2025-12-31' }, openingAmount: null, entryId: null, filedElsewhere: null, ...overrides };
}

describe('VAT of the old time in the settings', () => {
  it('says that it needs an import and shows no form without a carry-over date', async () => {
    mockApi(routes(() => ({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [] })));
    renderApp('/settings/opening-balances');
    expect(await screen.findByRole('heading', { name: 'Umsatzsteuer aus der Zeit davor' })).toBeInTheDocument();
    expect(screen.getByTestId('opening-vat-none')).toHaveTextContent('braucht es einen Import');
    expect(screen.queryByTestId('opening-vat-add')).toBeNull();
  });

  it('lists the periods, edits one and removes it, adds a quarter', async () => {
    let rows = [
      vatRow({ openingAmount: 123_400, filedElsewhere: { filingId: 'f-1', note: 'FinanzOnline 12/2025' } }),
      vatRow({ period: { kind: 'quarter', from: '2025-10-01', to: '2025-12-31' } }),
    ];
    const api = mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: rows }), {
        'POST /api/commands/opening.set_vat_carry_over': (call) => {
          const amount = call.body.amount as number;
          const from = call.body.period.kind === 'quarter' ? `${call.body.period.year}-${String((call.body.period.quarter - 1) * 3 + 1).padStart(2, '0')}-01` : `${call.body.period.year}-${String(call.body.period.month).padStart(2, '0')}-01`;
          const row = vatRow({ period: { kind: call.body.period.kind, from, to: from }, openingAmount: amount });
          rows = [...rows.filter((r) => r.period.from !== from || r.period.kind !== row.period.kind), row].filter((r) => r.openingAmount !== null || r.filedElsewhere !== null || r.period.kind === 'quarter');
          return ok({ period: row, changed: true, entry: null, reversedEntryId: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const list = await screen.findAllByTestId('opening-vat-row');
    expect(list).toHaveLength(2);
    expect(within(list[0] as HTMLElement).getByRole('heading', { name: 'Dezember 2025' })).toBeInTheDocument();
    expect(within(list[0] as HTMLElement).getByTestId('opening-vat-filed')).toHaveTextContent('in der Vorgängersoftware eingereicht: FinanzOnline 12/2025');
    expect(within(list[0] as HTMLElement).getByTestId('opening-vat-amount')).toHaveTextContent('1.234,00');
    expect(within(list[1] as HTMLElement).getByRole('heading', { name: '4. Quartal 2025' })).toBeInTheDocument();
    expect(within(list[1] as HTMLElement).getByTestId('opening-vat-amount')).toHaveTextContent('nicht gesetzt');

    // Edit with a credit.
    const december = list[0] as HTMLElement;
    const field = within(december).getByLabelText('Betrag der eingereichten Erklärung für Dezember 2025');
    await user.clear(field);
    await user.type(field, 'x');
    await user.click(within(december).getByRole('button', { name: /speichern/iu }));
    expect(await within(december).findByText(/nicht lesbar/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '-50,25');
    await user.click(within(december).getByRole('button', { name: /speichern/iu }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')[0]?.body).toEqual({ period: { kind: 'month', year: 2025, month: 12 }, amount: -5025, expectedEntryId: null });
    expect(await screen.findByTestId('opening-vat-result')).toHaveTextContent('Umsatzsteuer für Dezember 2025');

    // Add a quarter (default: the last quarter before the carry-over date).
    const form = screen.getByTestId('opening-vat-add');
    await user.click(within(form).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    expect(await within(form).findByText(/ungleich 0/u)).toBeInTheDocument();
    await user.selectOptions(within(form).getByLabelText('Quartal'), '3');
    await user.type(within(form).getByLabelText(/^Betrag der eingereichten Erklärung/u), '2.000');
    await user.click(within(form).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    expect(await within(form).findByText(/ungleich 0/u)).toBeInTheDocument();
    await user.clear(within(form).getByLabelText(/^Betrag der eingereichten Erklärung/u));
    await user.type(within(form).getByLabelText(/^Betrag der eingereichten Erklärung/u), '2000,00');
    await user.click(within(form).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')).toHaveLength(2));
    expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')[1]?.body).toEqual({ period: { kind: 'quarter', year: 2025, quarter: 3 }, amount: 200_000, expectedEntryId: null });
    expect(await screen.findByText(/Umsatzsteuer für 3\. Quartal 2025 übertragen/u)).toBeInTheDocument();
  });

  it('lets a period without a statement be stated as nothing open, and shows it so', async () => {
    let rows = [vatRow({ filedElsewhere: { filingId: 'f-1', note: null } }), vatRow({ period: { kind: 'month', from: '2025-11-01', to: '2025-11-30' }, openingAmount: 0 })];
    const api = mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: rows }), {
        'POST /api/commands/opening.set_vat_carry_over': () => {
          rows = [vatRow({ openingAmount: 0, filedElsewhere: { filingId: 'f-1', note: null } }), rows[1] as Record<string, any>];
          return ok({ period: rows[0], changed: true, entry: null, reversedEntryId: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const list = await screen.findAllByTestId('opening-vat-row');
    expect(within(list[0] as HTMLElement).getByTestId('opening-vat-amount')).toHaveTextContent('nicht gesetzt');
    expect(within(list[1] as HTMLElement).getByTestId('opening-vat-amount')).toHaveTextContent('nichts offen');
    const field = within(list[0] as HTMLElement).getByLabelText('Betrag der eingereichten Erklärung für Dezember 2025');
    await user.type(field, '0');
    await user.click(within(list[0] as HTMLElement).getByRole('button', { name: /speichern/iu }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')[0]?.body).toEqual({ period: { kind: 'month', year: 2025, month: 12 }, amount: 0, expectedEntryId: null });
    expect(await screen.findByTestId('opening-vat-result')).toHaveTextContent('nichts offen');
    await waitFor(() => expect(within(screen.getAllByTestId('opening-vat-row')[0] as HTMLElement).getByTestId('opening-vat-amount')).toHaveTextContent('nichts offen'));
  });

  it('names a refusal in German', async () => {
    mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [] }), {
        'POST /api/commands/opening.set_vat_carry_over': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'vat_carry_over_overlap', message: 'x' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const form = await screen.findByTestId('opening-vat-add');
    await user.type(within(form).getByLabelText(/^Betrag der eingereichten Erklärung/u), '100');
    await user.click(within(form).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    expect(await within(form).findByText(/Ein Monat und ein Quartal, die sich überschneiden/u)).toBeInTheDocument();
  });

  it('sends the entry it saw and reads the overview again when someone else changed the VAT meanwhile', async () => {
    let rows = [vatRow({ openingAmount: 123_400, entryId: 'entry-1' })];
    const api = mockApi(
      routes(() => ({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: rows }), {
        'POST /api/commands/opening.set_vat_carry_over': () => {
          rows = [vatRow({ openingAmount: 99_900, entryId: 'entry-2' })];
          return { status: 422, body: { error: { reason: 'domain_error', code: 'opening_changed', message: 'x' } } };
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/opening-balances');
    const row = await screen.findByTestId('opening-vat-row');
    const field = within(row).getByLabelText('Betrag der eingereichten Erklärung für Dezember 2025');
    await user.clear(field);
    await user.type(field, '10');
    await user.click(within(row).getByRole('button', { name: /speichern/iu }));
    expect(await screen.findByText(/von jemand anderem geändert/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/opening.set_vat_carry_over')[0]?.body).toMatchObject({ expectedEntryId: 'entry-1' });
    await waitFor(() => expect(within(screen.getByTestId('opening-vat-row')).getByTestId('opening-vat-amount')).toHaveTextContent('999,00'));
  });

  it('is read-only without the scope to write filings', async () => {
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read', 'bank:write'] })),
        'POST /api/commands/opening.overview': () => ok({ carryOverDate: '2026-01-01', currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [vatRow({ openingAmount: 5000 })] }),
      }),
    );
    renderApp('/settings/opening-balances');
    expect(await screen.findByTestId('opening-vat-row')).toBeInTheDocument();
    expect(screen.queryByTestId('opening-vat-form')).toBeNull();
    expect(screen.queryByTestId('opening-vat-add')).toBeNull();
    expect(screen.getByText('Sie dürfen diese Beträge ansehen, aber nicht ändern.')).toBeInTheDocument();
  });
});
