import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const transaction = (overrides: Record<string, unknown> = {}) => ({
  id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: -1_500, links: [],
  bookingDate: '2026-04-09', valueDate: '2026-04-09', amount: -1_500, currency: 'EUR', counterpartyName: 'Kiosk Beispiel', counterpartyIban: 'AT483200000012345864', remittance: 'Kartenzahlung', endToEndId: null, bankReference: 'REF-7',
  details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-04-10T08:00:00.000Z', ...overrides,
});
const link = (status: 'draft' | 'posted') => ({ entryId: 'e-1', entryStatus: status, amount: -1_500, invoice: null, receiptId: null, createdAt: '2026-04-10T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } });
const entry = (status: 'draft' | 'posted') => ({ id: 'e-1', entryDate: '2026-04-09', description: 'Kiosk Beispiel', sourceType: 'manual', status, sequenceNo: status === 'posted' ? 42 : null, postedAt: null, reversesEntryId: null, lines: [] });

/** The server of one open movement: a booking makes a draft, `post` decides what posting does. */
function server({ credit = false, refusePost = false, scopes = SCOPES, proposals = [] as unknown[] } = {}) {
  const sign = credit ? 1 : -1;
  let state: 'open' | 'draft' | 'posted' = 'open';
  const current = () =>
    transaction({
      amount: sign * 1_500,
      openAmount: state === 'open' ? sign * 1_500 : 0,
      matchedAmount: state === 'open' ? 0 : 1_500,
      state: state === 'open' ? 'open' : state === 'draft' ? 'drafted' : 'matched',
      links: state === 'open' ? [] : [link(state)],
    });
  const routes: Record<string, Handler> = signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [current()], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: current() }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 1_500, suggestions: [] }),
    'POST /api/commands/bank_transaction.suggest_entries': () => ok({ remaining: 1_500, entries: [], cut: false }),
    'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals, searchCut: false }),
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
    'POST /api/commands/account.list': () => ok({ accounts: [] }),
    'POST /api/commands/tax_code.list': () => ok({ codes: [] }),
    'POST /api/commands/tax_profile.options': () => ok({ country: 'AT', knowledgeFrom: '2024-01-01', knowledgeUntil: '2027-12-31', schemes: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
    'POST /api/commands/journal.get': () => ok(entry(state === 'posted' ? 'posted' : 'draft')),
    'POST /api/commands/bank_transaction.book': () => {
      state = 'draft';
      return ok({ transaction: current(), entry: entry('draft'), warnings: [] });
    },
    'POST /api/commands/journal.post': () => {
      if (refusePost) return fail(422, 'domain_error', 'The period was submitted.', { code: 'period_filed' });
      state = 'posted';
      return ok(entry('posted'));
    },
  });
  return mockApi(routes);
}

describe('the quick buttons of an open movement', () => {
  it.each([
    ['a debit', false, 'Als Privatentnahme buchen'],
    ['a credit', true, 'Als Privateinlage buchen'],
  ])('books %s as private and posts it with one click', async (_, credit, label) => {
    const api = server({ credit });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const row = await screen.findByRole('group', { name: 'Schnell buchen' });
    await user.click(within(row).getByRole('button', { name: label }));
    expect(await screen.findByTestId('created-message')).toHaveTextContent('Als Buchung Nr. 42 gebucht.');
    expect(api.callsTo('POST /api/commands/bank_transaction.book')[0]?.body).toEqual({ id: 'tx-1', booking: { kind: 'private' } });
    expect(api.callsTo('POST /api/commands/journal.post')[0]?.body).toEqual({ id: 'e-1' });
    expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched');
    expect(screen.queryByTestId('draft-entry')).toBeNull();
    expect(screen.queryByTestId('quick-actions')).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Verknüpfte Buchungen' })).toHaveFocus());
  });

  it('keeps the draft and says why when posting is refused', async () => {
    server({ refusePost: true });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('quick-private'));
    const draft = await screen.findByTestId('draft-entry');
    expect(within(draft).getByTestId('post-entry')).toBeEnabled();
    expect(within(draft).getByTestId('discard-entry')).toBeEnabled();
    expect(within(draft).getAllByRole('alert').length).toBeGreaterThan(0);
    expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'drafted');
  });

  it('has no private button for a person who cannot post', async () => {
    server({ scopes: SCOPES.filter((scope) => scope !== 'ledger:post') });
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('quick-actions');
    expect(screen.queryByTestId('quick-private')).toBeNull();
    expect(screen.getByTestId('quick-transfer')).toBeEnabled();
  });

  it.each([
    ['Umbuchung', 'transfer'],
    ['Finanzamt', 'tax_office'],
    ['Ohne Beleg (Kategorie)', 'category'],
  ])('"%s" opens the form with its kind and takes the keyboard there', async (label, kind) => {
    server();
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const row = await screen.findByTestId('quick-actions');
    expect(screen.queryByTestId('book-without-form')).toBeNull();
    await user.click(within(row).getByRole('button', { name: label }));
    const form = await screen.findByTestId('book-without-form');
    const chosen = form.querySelector(`input[name="bank-book-kind"][value="${kind}"]`);
    expect(chosen).toBeChecked();
    expect(chosen).toHaveFocus();
    // the form's own toggle still closes it
    await user.click(screen.getByTestId('book-without-toggle'));
    expect(screen.queryByTestId('book-without-form')).toBeNull();
  });
});

describe('the data of the bank and the rare ways', () => {
  it('folds the technical details and the rare ways away', async () => {
    server();
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const all = (await screen.findByTestId('tx-all-data')) as HTMLDetailsElement;
    expect(all.open).toBe(false);
    expect(within(all).getByText('REF-7')).toBeInTheDocument();
    expect(within(all).getByText('Girokonto')).toBeInTheDocument();
    expect(within(all).queryByText('Kartenzahlung')).toBeNull();
    const more = screen.getByTestId('bank-more') as HTMLDetailsElement;
    expect(more.open).toBe(false);
    expect(within(more).getByTestId('settle-section')).toBeInTheDocument();
    expect(within(more).getByTestId('ignore')).toBeInTheDocument();
    await user.click(screen.getByText('Weitere Möglichkeiten'));
    expect(more.open).toBe(true);
  });

  it('opens the group by itself when a settlement is proposed inside it, and it can be closed', async () => {
    server({
      proposals: [
        {
          rule: 'numbers',
          documents: [{ kind: 'receipt', id: 'r-1', number: 'ER-1', name: 'Kiosk Beispiel', openAmount: 1_000, date: '2026-04-01', receiptDirection: 'expense' }, { kind: 'receipt', id: 'r-2', number: 'ER-2', name: 'Kiosk Beispiel', openAmount: 600, date: '2026-04-01', receiptDirection: 'expense' }],
          sum: 1_600, difference: -100, ambiguous: false, strong: false, reasons: [],
        },
      ],
    });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('settle-proposal');
    const more = screen.getByTestId('bank-more') as HTMLDetailsElement;
    await waitFor(() => expect(more.open).toBe(true));
    await user.click(screen.getByText('Weitere Möglichkeiten'));
    await waitFor(() => expect(more.open).toBe(false));
  });
});
