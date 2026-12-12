import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const transaction = (overrides: Record<string, unknown> = {}) => ({
  id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: 28_800, links: [],
  bookingDate: '2026-05-20', valueDate: '2026-05-20', amount: 28_800, currency: 'EUR', counterpartyName: 'Moser GmbH', counterpartyIban: null, remittance: 'RE-1 und RE-2', endToEndId: null, bankReference: null,
  details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-05-21T08:00:00.000Z', ...overrides,
});
const proposal = (extra: Record<string, unknown> = {}) => ({
  rule: 'numbers',
  invoices: [
    { id: 'inv-1', number: 'RE-1', contactName: 'Anna Bauer', openAmount: 20_000, dueDate: '2026-05-10' },
    { id: 'inv-2', number: 'RE-2', contactName: 'Anna Bauer', openAmount: 10_000, dueDate: '2026-05-12' },
  ],
  sum: 30_000, difference: -1_200, ambiguous: false, reasons: [], ...extra,
});

function routes(proposals: unknown[], extra: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction()], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 28_800, suggestions: [] }),
    'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals, searchCut: false }),
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
    'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
    'POST /api/commands/account.list': () => ok({ accounts: [] }),
    'POST /api/commands/tax_code.list': () => ok({ codes: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
    'POST /api/commands/bank_transaction.settle_preview': (call) =>
      ok({ parts: (call.body.parts as Array<{ invoiceId: string }>).map((part, index) => ({ index, kind: 'invoice', bankAmount: 10_000, problem: null, invoiceId: part.invoiceId, openAmount: 10_000, number: 'RE', contactName: 'Anna', receiptId: null, documentNumber: null, supplierName: null, grossTotal: null, direction: null })), explained: 20_000, transactionOpen: 28_800, left: 8_800, problems: [], canSettle: false, lines: null, warnings: null }),
    ...extra,
  });
}

describe('proposals of invoices for a settlement', () => {
  it('shows the proposal with its difference and opens the editor with the invoices as parts', async () => {
    mockApi(routes([proposal()]));
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('settle-proposal');
    expect(card).toHaveTextContent('Der Verwendungszweck nennt diese Rechnungen.');
    expect(within(card).getAllByRole('listitem')).toHaveLength(2);
    expect(card).toHaveTextContent('RE-1, Anna Bauer, offen 200,00');
    expect(within(card).getByTestId('settle-proposal-sum')).toHaveTextContent('300,00');
    expect(within(card).getByTestId('settle-proposal-difference')).toHaveTextContent('12,00 € weniger eingegangen');
    expect(within(card).queryByTestId('settle-proposal-ambiguous')).toBeNull();

    await user.click(within(card).getByRole('button', { name: /Vorschlag übernehmen/u }));
    const editor = await screen.findByTestId('settle-editor');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Mit mehreren Teilen erklären' })).toHaveFocus());
    const parts = within(editor).getAllByTestId('settle-part');
    expect(parts).toHaveLength(2);
    expect(within(parts[0]!).getByRole('textbox', { name: /Betrag für RE-1/u })).toHaveValue('200,00');
    expect(within(parts[1]!).getByRole('textbox', { name: /Betrag für RE-2/u })).toHaveValue('100,00');
    expect(screen.queryByTestId('settle-proposals')).toBeNull();
  });

  it('says when several combinations fit and what a surplus means', async () => {
    mockApi(routes([proposal({ rule: 'customer', difference: 0, ambiguous: true }), proposal({ rule: 'customer', difference: 500, ambiguous: true })]));
    renderApp('/bank?tx=tx-1');
    const cards = await screen.findAllByTestId('settle-proposal');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('Diese offenen Rechnungen des Kunden ergeben genau den Betrag.');
    expect(within(cards[0]!).getByTestId('settle-proposal-ambiguous')).toHaveTextContent('Mehrere Kombinationen passen');
    expect(within(cards[0]!).queryByTestId('settle-proposal-difference')).toBeNull();
    expect(within(cards[1]!).getByTestId('settle-proposal-difference')).toHaveTextContent('5,00 € mehr eingegangen');
  });

  it('shows nothing without a proposal', async () => {
    mockApi(routes([]));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('settle-open-editor');
    expect(screen.queryByTestId('settle-proposals')).toBeNull();
  });
});
