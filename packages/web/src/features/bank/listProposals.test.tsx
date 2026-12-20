import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const SUMMARY = { bankAccountId: 'ba-1', openCredits: { count: 2, sum: 0 }, openDebits: { count: 0, sum: 0 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: null, lastBookingDate: null };
const transaction = (id: string, amount: number, name: string) => ({
  id, bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: amount, links: [], bookingDate: '2026-03-05', valueDate: '2026-03-05', amount, currency: 'EUR',
  counterpartyName: name, counterpartyIban: null, remittance: 'Test', endToEndId: null, bankReference: id, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-03-06T08:00:00.000Z',
});
const base = { bankAccountId: 'ba-1', bookingDate: '2026-03-05', currency: 'EUR' };
const INVOICE = { ...base, transactionId: 'tx-1', openAmount: 12_000, counterpartyName: 'Erika Beispiel', kind: 'document', suggestion: { kind: 'invoice', id: 'inv-1', number: 'RE-2026-0001', name: 'Erika Beispiel', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 1, reasons: [{ code: 'number_in_remittance', number: 'RE-2026-0001' }], strong: true } };
const GROUP = { ...base, transactionId: 'tx-2', openAmount: 20_000, counterpartyName: 'Max Muster', kind: 'settlement', settlement: { rule: 'numbers', documents: [{ kind: 'invoice', id: 'inv-2', number: 'RE-2', name: 'Max Muster', openAmount: 10_000, date: null }, { kind: 'invoice', id: 'inv-3', number: 'RE-3', name: 'Max Muster', openAmount: 10_000, date: null }], sum: 20_000, difference: 0, ambiguous: false, strong: true, reasons: [{ code: 'number_in_remittance', number: 'RE-2' }] } };
const ENTRY = { id: 'e-1', entryDate: '2026-03-05', description: 'Zahlung', sourceType: 'document', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [] };

function routes(proposals: unknown[], overrides: Record<string, Handler> = {}, scopes = SCOPES) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction('tx-1', 12_000, 'Erika Beispiel'), transaction('tx-2', 20_000, 'Max Muster')], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals, capped: false }),
    ...overrides,
  });
}

describe('very likely matches in the list of the bank page', () => {
  it('shows the proposal in the row, beside the link, and matches then posts on one click', async () => {
    const api = mockApi(
      routes([INVOICE], {
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction('tx-1', 12_000, 'Erika Beispiel'), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.post': () => ok({ ...ENTRY, status: 'posted', sequenceNo: 7 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    const list = await screen.findByTestId('bank-tx-list');
    const part = await within(list).findByTestId('bank-strong-proposal');
    expect(part).toHaveTextContent('Rechnung');
    expect(part).toHaveTextContent('RE-2026-0001');
    expect(part).toHaveTextContent('Die Nummer RE-2026-0001 steht im Verwendungszweck.');
    // a sibling of the row's link, not inside it
    expect(part.closest('a')).toBeNull();
    expect(part.parentElement?.querySelector('a[data-bank-row]')).not.toBeNull();
    expect(within(list).getAllByTestId('bank-strong-proposal')).toHaveLength(1);
    await user.click(within(part).getByRole('button', { name: 'Zuordnen und buchen: Rechnung RE-2026-0001' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { invoiceId: 'inv-1' } });
    expect(api.callsTo('POST /api/commands/journal.post')[0]?.body).toEqual({ id: 'e-1' });
  });

  it('keeps arrow keys on the rows and the button on Tab', async () => {
    mockApi(routes([INVOICE]));
    const user = userEvent.setup();
    renderApp('/bank');
    const list = await screen.findByTestId('bank-tx-list');
    const button = await within(list).findByRole('button', { name: /Zuordnen und buchen/u });
    const rows = list.querySelectorAll<HTMLAnchorElement>('[data-bank-row]');
    rows[0]?.focus();
    await user.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(rows[0]).toHaveFocus();
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(button).toHaveFocus();
  });

  it('settles a collective payment with its documents as parts', async () => {
    const api = mockApi(
      routes([GROUP], {
        'POST /api/commands/bank_transaction.settle': () => ok({ transaction: transaction('tx-2', 20_000, 'Max Muster'), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.post': () => ok({ ...ENTRY, status: 'posted' }),
      }),
    );
    renderApp('/bank');
    const part = await screen.findByTestId('bank-strong-proposal');
    expect(part).toHaveTextContent('Sammelzahlung, 2 Belege');
    await userEvent.click(within(part).getByRole('button', { name: /Zuordnen und buchen/u }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.settle')[0]?.body).toEqual({ id: 'tx-2', parts: [{ invoiceId: 'inv-2' }, { invoiceId: 'inv-3' }] });
  });

  it('shows the proposal without a button when the rights are missing', async () => {
    const api = mockApi(routes([INVOICE], {}, SCOPES.filter((scope) => scope !== 'ledger:post')));
    renderApp('/bank');
    const part = await screen.findByTestId('bank-strong-proposal');
    expect(part).toHaveTextContent('RE-2026-0001');
    expect(within(part).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bank-strong-bulk-open')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(0);
  });

  it('keeps the draft and says so when the posting is refused', async () => {
    mockApi(
      routes([INVOICE], {
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction('tx-1', 12_000, 'Erika Beispiel'), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.post': () => fail(409, 'domain_error', 'The period is filed.', { code: 'period_filed' }),
      }),
    );
    renderApp('/bank');
    const part = await screen.findByTestId('bank-strong-proposal');
    await userEvent.click(within(part).getByRole('button', { name: /Zuordnen und buchen/u }));
    const failed = await screen.findByTestId('bank-strong-failed');
    expect(failed).toHaveTextContent('Der Entwurf wurde angelegt, aber nicht gebucht.');
    expect(failed).toHaveTextContent('Dieser Zeitraum ist als eingereicht markiert');
  });

  it('lists every proposal in a dialog, books the checked ones and shows each result', async () => {
    const api = mockApi(
      routes([INVOICE, GROUP], {
        'POST /api/commands/bank_transaction.match': () => fail(409, 'domain_error', 'The invoice is paid.', { code: 'wrong_status' }),
        'POST /api/commands/bank_transaction.settle': () => ok({ transaction: transaction('tx-2', 20_000, 'Max Muster'), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.post': () => ok({ ...ENTRY, status: 'posted' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    expect(await screen.findByText('2 Kontobewegungen mit sehr wahrscheinlicher Zuordnung')).toBeInTheDocument();
    expect(screen.getByText(/Jede Buchung können Sie danach stornieren/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('bank-strong-bulk-open'));
    const dialog = await screen.findByTestId('bank-strong-dialog');
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(dialog).toHaveTextContent('Erika Beispiel');
    expect(dialog).toHaveTextContent('Max Muster');
    await user.click(screen.getByTestId('bank-strong-bulk-run'));
    const results = await screen.findByTestId('bank-strong-results');
    await waitFor(() => expect(results.querySelectorAll('li')).toHaveLength(2));
    const items = Array.from(results.querySelectorAll('li')).map((item) => [item.getAttribute('data-status'), item.textContent]);
    expect(items[0]?.[0]).toBe('refused');
    expect(items[0]?.[1]).toContain('Erika Beispiel');
    expect(items[0]?.[1]).toContain('nicht gebucht');
    expect(items[1]).toEqual(['booked', 'Max Muster, 05.03.2026: zugeordnet und gebucht.']);
    expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1);
  });

  it('books only the proposals that stay checked', async () => {
    const api = mockApi(
      routes([INVOICE, GROUP], {
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction('tx-1', 12_000, 'Erika Beispiel'), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.post': () => ok({ ...ENTRY, status: 'posted' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('bank-strong-bulk-open'));
    const dialog = await screen.findByTestId('bank-strong-dialog');
    await user.click(within(dialog).getAllByRole('checkbox')[1] as HTMLElement);
    await user.click(screen.getByRole('button', { name: '1 zuordnen und buchen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.settle')).toHaveLength(0);
  });
});
