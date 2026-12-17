import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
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
  documents: [
    { kind: 'invoice', id: 'inv-1', number: 'RE-1', name: 'Anna Bauer', openAmount: 20_000, date: '2026-05-10' },
    { kind: 'invoice', id: 'inv-2', number: 'RE-2', name: 'Anna Bauer', openAmount: 10_000, date: '2026-05-12' },
  ],
  sum: 30_000, difference: -1_200, ambiguous: false, strong: false, reasons: [], ...extra,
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
    expect(card).toHaveTextContent('Der Verwendungszweck nennt diese Dokumente.');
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

const receiptDoc = (id: string, number: string, openAmount: number, extra: Record<string, unknown> = {}) => ({ kind: 'receipt', id, number, name: 'Papier Müller GmbH', openAmount, date: '2026-05-03', receiptDirection: 'expense', ...extra });
const invoiceDoc = (id: string, number: string, openAmount: number) => ({ kind: 'invoice', id, number, name: 'Anna Bauer', openAmount, date: '2026-05-10' });
const strong = (documents: unknown[], extra: Record<string, unknown> = {}) => ({ rule: 'numbers', documents, sum: 36_000, difference: 0, ambiguous: false, strong: true, reasons: [], ...extra });
const ENTRY = { id: 'e-draft', entryDate: '2026-05-20', description: 'Sammelzahlung', sourceType: 'bank_transaction', status: 'draft', lines: [], createdAt: '2026-05-21T08:00:00.000Z' };
const SUGGESTED = { kind: 'invoice', id: 'inv-9', number: 'RE-9', name: 'Anna Bauer', openAmount: 5_000, currency: 'EUR', date: '2026-05-10', step: 1, strong: true, reasons: [{ code: 'number_in_remittance', number: 'RE-9' }] };

describe('receipts in proposals for a debit', () => {
  const debit = (overrides: Record<string, unknown> = {}) => transaction({ amount: -36_000, openAmount: -36_000, counterpartyName: 'Papier Müller GmbH', remittance: 'ER-1 und ER-2', ...overrides });
  const debitRoutes = (proposals: unknown[], extra: Record<string, Handler> = {}) =>
    routes(proposals, { 'POST /api/commands/bank_transaction.get': () => ok({ transaction: debit() }), 'POST /api/commands/bank_transaction.list': () => ok({ transactions: [debit()], nextAfterId: null, accounts: [] }), ...extra });

  it('shows the receipts of a supplier, words the sentences for receipts, and opens the editor with receipt parts', async () => {
    const proposals = [{ rule: 'customer', documents: [receiptDoc('r-1', 'ER-1', 12_000), receiptDoc('r-2', 'ER-2', 24_000)], sum: 36_000, difference: 0, ambiguous: false, strong: false, reasons: [] }];
    mockApi(debitRoutes(proposals));
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('settle-proposal');
    expect(card).toHaveTextContent('Diese offenen Belege des Lieferanten ergeben genau den Betrag.');
    expect(card).toHaveTextContent('Beleg ER-1, Papier Müller GmbH, offen 120,00');
    await user.click(within(card).getByRole('button', { name: /Vorschlag übernehmen/u }));
    const editor = await screen.findByTestId('settle-editor');
    expect(within(editor).getAllByTestId('settle-part')).toHaveLength(2);
  });

  it('says "abgebucht" for a difference of a debit', async () => {
    mockApi(debitRoutes([{ rule: 'numbers', documents: [receiptDoc('r-1', 'ER-1', 12_000), receiptDoc('r-2', 'ER-2', 24_000)], sum: 36_000, difference: 500, ambiguous: false, strong: false, reasons: [] }]));
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByTestId('settle-proposal-difference')).toHaveTextContent('5,00 € mehr abgebucht');
  });

  it('asks nothing of a debit without the right to read receipts', async () => {
    const api = mockApi(debitRoutes([], { 'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES.filter((scope) => scope !== 'receipts:read') })) }));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('settle-open-editor');
    expect(api.callsTo('POST /api/commands/bank_transaction.suggest_settlement')).toHaveLength(0);
  });
});

describe('the card of a collective payment', () => {
  const debit = (overrides: Record<string, unknown> = {}) => transaction({ amount: -36_000, openAmount: -36_000, counterpartyName: 'Papier Müller GmbH', remittance: 'ER-1 und ER-2', ...overrides });
  const GROUP = strong([receiptDoc('r-1', 'ER-1', 12_000), receiptDoc('r-2', 'ER-2', 24_000, { receiptDirection: 'expense' })]);
  const cardRoutes = (proposals: unknown[], suggestions: unknown[] = [], extra: Record<string, Handler> = {}) => {
    let settled = false;
    const drafted = () => debit({ state: 'drafted', matchedAmount: -36_000, openAmount: 0, links: [{ entryId: 'e-draft', entryStatus: 'draft', amount: -36_000, invoice: null, receiptId: 'r-1', documents: [], createdAt: '2026-05-21T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] });
    return routes(proposals, {
      'POST /api/commands/bank_transaction.get': () => ok({ transaction: settled ? drafted() : debit() }),
      'POST /api/commands/bank_transaction.list': () => ok({ transactions: [debit()], nextAfterId: null, accounts: [] }),
      'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -36_000, suggestions }),
      'POST /api/commands/bank_transaction.settle': () => {
        settled = true;
        return ok({ transaction: drafted(), entry: ENTRY, warnings: [] });
      },
      'POST /api/commands/journal.get': () => ok(ENTRY),
      ...extra,
    });
  };

  it('stands on top with the documents, one reason and a button that names the numbers; the list leaves the group out', async () => {
    mockApi(cardRoutes([GROUP]));
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-settlement');
    expect(within(card).getByRole('heading', { name: 'Sammelzahlung: passt sehr wahrscheinlich' })).toBeInTheDocument();
    expect(within(card).getByTestId('strong-settlement-sum')).toHaveTextContent('360,00');
    expect(card).toHaveTextContent('2 Dokumente');
    const documents = within(card).getAllByTestId('strong-settlement-document');
    expect(documents).toHaveLength(2);
    expect(within(documents[0]!).getByRole('link', { name: 'ER-1' })).toHaveAttribute('href', '/receipts/r-1');
    expect(card).toHaveTextContent('Alle Nummern stehen im Verwendungszweck, und die Summe stimmt genau.');
    expect(within(card).getByRole('button', { name: 'Alle zuordnen: ER-1, ER-2' })).toBeEnabled();
    // not repeated in the list of proposals
    expect(screen.queryByTestId('settle-proposals')).toBeNull();
    const dataHeading = screen.getByRole('heading', { name: 'Angaben der Bank' });
    expect(card.compareDocumentPosition(dataHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('marks an income receipt and links an invoice', async () => {
    mockApi(cardRoutes([strong([invoiceDoc('inv-1', 'RE-1', 10_000), receiptDoc('r-2', 'ER-2', 26_000, { receiptDirection: 'income' })])]));
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-settlement');
    expect(within(card).getByTestId('income-mark')).toHaveTextContent('Einnahme');
    expect(within(card).getByRole('link', { name: 'RE-1' })).toHaveAttribute('href', '/invoices/inv-1');
  });

  it('settles every document with one part each and no amounts, and shows the draft', async () => {
    const api = mockApi(cardRoutes([GROUP]));
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-settlement');
    await user.click(within(card).getByTestId('strong-settlement-assign'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.settle')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.settle')[0]?.body).toEqual({ id: 'tx-1', parts: [{ receiptId: 'r-1' }, { receiptId: 'r-2' }] });
    expect(await screen.findByTestId('draft-entry')).toBeInTheDocument();
  });

  it('shows the error of a refused settlement in the card', async () => {
    mockApi(cardRoutes([GROUP], [], { 'POST /api/commands/bank_transaction.settle': () => fail(409, 'domain_error', 'Der Beleg ist nicht bereit.', { code: 'not_ready' }) }));
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-settlement');
    await user.click(within(card).getByTestId('strong-settlement-assign'));
    expect(await within(card).findByText(/nicht bereit/u)).toBeInTheDocument();
    expect(within(card).getByTestId('strong-settlement-assign')).toBeEnabled();
  });

  it('is disabled with the hint without a right to book', async () => {
    mockApi(cardRoutes([GROUP], [], { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['bank:read', 'bank:write', 'receipts:read'] })) }));
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-settlement');
    expect(within(card).getByTestId('strong-settlement-assign')).toBeDisabled();
    expect(card).toHaveTextContent('Für das Zuordnen fehlt Ihnen die Berechtigung.');
  });

  it('has no single card beside it; its document, outside the group, goes back to the list', async () => {
    mockApi(cardRoutes([GROUP], [SUGGESTED, { ...SUGGESTED, id: 'r-1', kind: 'receipt', number: 'ER-1', strong: false }]));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('strong-settlement');
    const list = await screen.findByTestId('suggestions');
    expect(screen.queryByTestId('strong-match')).toBeNull();
    // RE-9 is back in the list, ER-1 is in the group and not offered again
    expect(within(list).getAllByTestId('suggestion')).toHaveLength(1);
    expect(within(list).getByText('RE-9')).toBeInTheDocument();
    // the card has the accent, the list steps back
    expect(within(list).getByTestId('assign')).not.toHaveClass('btn-primary');
  });

  it('says there are no further suggestions when the group takes them all', async () => {
    mockApi(cardRoutes([GROUP], [{ ...SUGGESTED, id: 'r-1', kind: 'receipt', number: 'ER-1', strong: true }]));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('strong-settlement');
    expect(await screen.findByTestId('no-suggestions')).toHaveTextContent('Keine weiteren Vorschläge.');
  });

  it('waits for the settlement answer before it shows the single card (no flash)', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    mockApi(
      cardRoutes([GROUP], [SUGGESTED], {
        'POST /api/commands/bank_transaction.suggest_settlement': async () => {
          await held;
          return ok({ proposals: [GROUP], searchCut: false });
        },
      }),
    );
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('transaction-detail');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.queryByTestId('strong-match')).toBeNull();
    expect(screen.queryByTestId('suggestion')).toBeNull();
    release?.();
    await screen.findByTestId('strong-settlement');
    expect(screen.queryByTestId('strong-match')).toBeNull();
  });

  it('shows the single card when no proposal is strong, and keeps the other proposals with a secondary button', async () => {
    mockApi(cardRoutes([{ rule: 'customer', documents: [receiptDoc('r-1', 'ER-1', 12_000), receiptDoc('r-2', 'ER-2', 24_000)], sum: 36_000, difference: 0, ambiguous: true, strong: false, reasons: [] }], [SUGGESTED]));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('strong-match');
    expect(screen.queryByTestId('strong-settlement')).toBeNull();
    expect(within(await screen.findByTestId('settle-proposal')).getByTestId('settle-proposal-take')).not.toHaveClass('btn-primary');
  });

  it('is no card while loading or when the question fails', async () => {
    mockApi(cardRoutes([], [], { 'POST /api/commands/bank_transaction.suggest_settlement': () => fail(500, 'internal_error', 'Fehler') }));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('no-suggestions');
    expect(screen.queryByTestId('strong-settlement')).toBeNull();
  });
});
