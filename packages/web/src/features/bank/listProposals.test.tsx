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
const base = { bankAccountId: 'ba-1', bookingDate: '2026-03-05', currency: 'EUR', valueDate: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null };
const INVOICE = { ...base, transactionId: 'tx-1', amount: 12_000, openAmount: 12_000, counterpartyName: 'Erika Beispiel', kind: 'document', suggestion: { kind: 'invoice', id: 'inv-1', number: 'RE-2026-0001', name: 'Erika Beispiel', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 1, reasons: [{ code: 'number_in_remittance', number: 'RE-2026-0001' }], strong: true } };
const GROUP = { ...base, transactionId: 'tx-2', amount: 20_000, openAmount: 20_000, counterpartyName: 'Max Muster', kind: 'settlement', settlement: { rule: 'numbers', documents: [{ kind: 'invoice', id: 'inv-2', number: 'RE-2', name: 'Max Muster', openAmount: 10_000, date: null }, { kind: 'invoice', id: 'inv-3', number: 'RE-3', name: 'Max Muster', openAmount: 10_000, date: null }], sum: 20_000, difference: 0, ambiguous: false, strong: true, reasons: [{ code: 'number_in_remittance', number: 'RE-2' }] } };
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

const TEXT = 'Zahlung ER-88 vom 01.03. Kundennummer 4711, mit Dank für die Bestellung im Büroladen am Marktplatz';
const RECEIPT_ROW = {
  ...base, transactionId: 'tx-1', amount: -12_000, openAmount: -12_000, counterpartyName: 'Büroladen Muster', valueDate: '2026-03-04', counterpartyIban: 'AT483200000012345864', remittance: TEXT, endToEndId: 'E2E-77', bankReference: 'BR-99', kind: 'document',
  suggestion: { kind: 'receipt', id: 'r-1', number: 'ER-88', name: 'Büroladen Muster', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 1, reasons: [{ code: 'number_in_remittance', number: 'ER-88' }, { code: 'amount_equal', amount: 12_000 }], strong: true },
};
const file = (id: string, name: string) => ({ id, mimeType: 'application/xml', originalName: name, role: 'page', pageFrom: null, pageTo: null });
const RECEIPT = {
  id: 'r-1', direction: 'expense', supplierName: 'Büroladen Muster', documentNumber: 'ER-88', issueDate: '2026-03-01', serviceDateFrom: '2026-02-01', serviceDateTo: '2026-02-28', dueDate: '2026-03-15', currency: 'EUR', netTotal: 10_000, taxTotal: 2_000, grossTotal: 12_000,
  lines: [{ position: 1, description: 'Kopierpapier und Ordner', accountId: 'a-office', taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2_000, privateShareBp: 0 }],
  files: [file('f-1', 'beleg.xml'), file('f-2', 'seite2.xml')],
};
const OFFICE = { 'POST /api/commands/account.list': () => ok({ accounts: [{ id: 'a-office', key: 'office', name: 'Büromaterial', kind: 'expense', defaultTaxCode: null }] }) };
const MATCHED = {
  'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction('tx-1', 12_000, 'Erika Beispiel'), entry: ENTRY, warnings: [] }),
  'POST /api/commands/journal.post': () => ok({ ...ENTRY, status: 'posted' }),
};
const fileCalls = (api: ReturnType<typeof mockApi>) => api.calls.filter((call) => call.path.startsWith('/api/files/'));

describe('the block of very likely matches above the list', () => {
  it('shows the bank text and the link, books on one click and says so after the last one', async () => {
    let booked = false;
    const api = mockApi(
      routes([RECEIPT_ROW], {
        ...MATCHED,
        'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: booked ? [] : [RECEIPT_ROW], capped: false }),
        'POST /api/commands/journal.post': () => {
          booked = true;
          return ok({ ...ENTRY, status: 'posted' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    const block = await screen.findByTestId('bank-strong-block');
    expect(within(block).getByRole('heading', { name: '1 Kontobewegung mit sehr wahrscheinlicher Zuordnung' })).toBeInTheDocument();
    expect(within(block).getByTestId('bank-strong-bulk-open')).toHaveTextContent(/^Ansehen und buchen$/u);
    const row = within(block).getByTestId('bank-strong-quick');
    expect(row).toHaveTextContent(TEXT);
    expect(row).toHaveTextContent('Die Nummer ER-88 steht im Verwendungszweck.');
    expect(within(row).getByRole('link', { name: 'Büroladen Muster' })).toHaveAttribute('href', expect.stringContaining('tx=tx-1'));
    expect(within(row).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', '/receipts/r-1');
    await user.click(within(row).getByRole('button', { name: 'Zuordnen und buchen: Beleg ER-88' }));
    const said = await screen.findByTestId('bank-strong-said');
    expect(said).toHaveTextContent('Büroladen Muster, 05.03.2026: zugeordnet und gebucht.');
    expect(said).toHaveAttribute('role', 'status');
    await waitFor(() => expect(said).toHaveFocus());
    expect(screen.queryByTestId('bank-strong-block')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { receiptId: 'r-1' } });
  });

  it('shows three matches and counts the rest', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => ({ ...INVOICE, transactionId: `tx-${n}`, suggestion: { ...INVOICE.suggestion, id: `inv-${n}`, number: `RE-${n}` } }));
    mockApi(routes(rows));
    renderApp('/bank');
    const block = await screen.findByTestId('bank-strong-block');
    expect(within(block).getAllByTestId('bank-strong-quick')).toHaveLength(3);
    expect(block).toHaveTextContent('und 2 weitere');
    expect(within(block).getByTestId('bank-strong-bulk-open')).toHaveTextContent('Alle ansehen und buchen');
  });

  it('links every document of a collective payment', async () => {
    mockApi(routes([GROUP]));
    renderApp('/bank');
    const row = await screen.findByTestId('bank-strong-quick');
    expect(within(row).getByRole('link', { name: 'RE-2' })).toHaveAttribute('href', '/invoices/inv-2');
    expect(within(row).getByRole('link', { name: 'RE-3' })).toHaveAttribute('href', '/invoices/inv-3');
  });
});

describe('the dialog shows everything MARIE knows', () => {
  it('shows the whole movement, all reasons and the receipt with its lines, and asks for a file only on the click', async () => {
    const api = mockApi(routes([RECEIPT_ROW], { ...OFFICE, 'POST /api/commands/receipt.get': () => ok(RECEIPT), 'GET /api/files/f-1': () => ok({}), 'GET /api/files/f-2': () => ok({}) }, [...SCOPES, 'files:read']));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('bank-strong-bulk-open'));
    const card = await screen.findByTestId('bank-strong-card');
    for (const text of [TEXT, 'AT483200000012345864', 'E2E-77', 'BR-99', '04.03.2026', 'Die Nummer ER-88 steht im Verwendungszweck.']) expect(card).toHaveTextContent(text);
    expect(within(card).getAllByRole('listitem').length).toBeGreaterThanOrEqual(2);
    const lines = await within(card).findByTestId('bank-strong-lines');
    expect(lines).toHaveTextContent('Kopierpapier und Ordner');
    await waitFor(() => expect(lines).toHaveTextContent('Büromaterial · 20 % Normalsteuersatz'));
    expect(card).toHaveTextContent('01.02.2026 – 28.02.2026');
    expect(card).toHaveTextContent('15.03.2026');
    const tab = within(card).getByRole('link', { name: 'Beleg in neuem Tab öffnen' });
    expect(tab).toHaveAttribute('href', '/receipts/r-1');
    expect(tab).toHaveAttribute('target', '_blank');
    expect(tab).toHaveAttribute('rel', 'noopener');
    expect(fileCalls(api)).toHaveLength(0);
    const show = within(card).getByRole('button', { name: 'Beleg hier anzeigen' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    await user.click(show);
    expect(within(card).getByTestId('bank-strong-preview')).toBeInTheDocument();
    await waitFor(() => expect(fileCalls(api).map((call) => call.path)).toEqual(['/api/files/f-1']));
    await user.click(within(card).getByRole('button', { name: 'Seite 2' }));
    await waitFor(() => expect(fileCalls(api)).toHaveLength(2));
    await user.click(within(card).getByRole('button', { name: 'Beleg ausblenden' }));
    expect(within(card).queryByTestId('bank-strong-preview')).not.toBeInTheDocument();
    expect(screen.getByTestId('bank-strong-dialog')).toBeInTheDocument();
  });

  it('offers no file without the right to read files', async () => {
    mockApi(routes([RECEIPT_ROW], { ...OFFICE, 'POST /api/commands/receipt.get': () => ok(RECEIPT) }));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('bank-strong-bulk-open'));
    const card = await screen.findByTestId('bank-strong-card');
    await within(card).findByTestId('bank-strong-lines');
    expect(within(card).queryByRole('button', { name: 'Beleg hier anzeigen' })).not.toBeInTheDocument();
  });

  it('keeps the proposal and the booking when the receipt cannot be read', async () => {
    const api = mockApi(routes([RECEIPT_ROW], { ...MATCHED, 'POST /api/commands/receipt.get': () => fail(404, 'not_found', 'Gone.') }, [...SCOPES, 'files:read']));
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('bank-strong-bulk-open'));
    const card = await screen.findByTestId('bank-strong-card');
    await within(card).findByRole('alert');
    expect(card).toHaveTextContent('ER-88');
    expect(card).toHaveTextContent('Büroladen Muster');
    expect(within(card).getByRole('link', { name: 'Beleg in neuem Tab öffnen' })).toBeInTheDocument();
    await user.click(screen.getByTestId('bank-strong-bulk-run'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
  });

  it('shows the facts of an entry, with links that open a new tab', async () => {
    const entry = { entryId: 'e-9', status: 'posted', sequenceNo: 12, entryDate: '2026-03-02', description: 'Büroladen Muster ER-88', sourceType: 'receipt', documents: [{ kind: 'receipt', id: 'r-1', number: 'ER-88', name: 'Büroladen Muster' }], free: -12_000, moved: -12_000, linkAmount: -12_000, step: 1, strong: true, reasons: [{ code: 'date_distance', days: 3 }] };
    const { suggestion: _suggestion, ...movement } = RECEIPT_ROW;
    mockApi(routes([{ ...movement, kind: 'entry', entry }], { 'POST /api/commands/receipt.get': () => ok(RECEIPT) }));
    const user = userEvent.setup();
    renderApp('/bank');
    expect(await screen.findByTestId('bank-strong-quick')).toHaveTextContent('3 Tage Abstand zum Datum der Buchung.');
    await user.click(screen.getByTestId('bank-strong-bulk-open'));
    const card = await screen.findByTestId('bank-strong-card');
    for (const name of ['Buchung in neuem Tab öffnen', 'Beleg ER-88 (neuer Tab)']) expect(within(card).getByRole('link', { name })).toHaveAttribute('target', '_blank');
  });
});
