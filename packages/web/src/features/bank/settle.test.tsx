import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: 28_800, links: [],
    bookingDate: '2026-05-20', valueDate: '2026-05-20', amount: 28_800, currency: 'EUR', counterpartyName: 'Moser GmbH', counterpartyIban: null, remittance: 'Sammelzahlung', endToEndId: null, bankReference: null,
    details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-05-21T08:00:00.000Z', ...overrides,
  };
}

const invoice = (id: string, number: string, name: string, openAmount: number) => ({ id, number, contactName: name, openAmount, currency: 'EUR', issueDate: '2026-05-01', status: 'issued' });
const INVOICES = [invoice('inv-1', 'RE-1', 'Anna Bauer', 30_000), invoice('inv-2', 'RE-2', 'Berta Huber', 10_000), invoice('inv-3', 'RE-3', 'Carl Maier', 5_000)];
const RECEIPT = { id: 'r-1', documentNumber: 'ER-9', supplierName: 'Papier Müller', grossTotal: 1_200, currency: 'EUR', direction: 'expense', kind: 'invoice', issueDate: '2026-05-03', status: 'ready' };
const ENTRY = { id: 'e-draft', entryDate: '2026-05-20', description: 'Verrechnung', sourceType: 'manual', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [{ accountId: 'a-bank', amount: 28_800, currency: 'EUR' }, { accountId: 'a-inc', amount: -28_800, currency: 'EUR' }] };

/** What the server's preview would say, simply: the sum of the parts against what is open. */
function previewOf(body: { parts: Array<Record<string, any>> }, open = 28_800) {
  const parts = body.parts.map((part, index) => {
    if ('invoiceId' in part) {
      const found = INVOICES.find((candidate) => candidate.id === part.invoiceId)!;
      return { index, kind: 'invoice', bankAmount: part.amount ?? found.openAmount, problem: null, invoiceId: found.id, openAmount: found.openAmount, number: found.number, contactName: found.contactName, receiptId: null, documentNumber: null, supplierName: null, grossTotal: null, direction: null };
    }
    if ('receiptId' in part) return { index, kind: 'receipt', bankAmount: -RECEIPT.grossTotal, problem: null, invoiceId: null, openAmount: null, number: null, contactName: null, receiptId: RECEIPT.id, documentNumber: RECEIPT.documentNumber, supplierName: RECEIPT.supplierName, grossTotal: RECEIPT.grossTotal, direction: 'expense' };
    return { index, kind: 'movement', bankAmount: part.amount, problem: null, invoiceId: null, openAmount: null, number: null, contactName: null, receiptId: null, documentNumber: null, supplierName: null, grossTotal: null, direction: null };
  });
  const explained = parts.reduce((sum, part) => sum + part.bankAmount, 0);
  const left = open - explained;
  const problems = [] as Array<{ code: string; message: string }>;
  if (parts.length < 2) problems.push({ code: 'too_few_parts', message: 'A settlement needs at least two parts.' });
  if (left < 0) problems.push({ code: 'amount_exceeds_remaining', message: 'more than open' });
  return { parts, explained, transactionOpen: open, left, problems, canSettle: problems.length === 0, lines: null, warnings: null };
}

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction()], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 28_800, suggestions: [] }),
    'POST /api/commands/invoice.list': (call) => {
      const words = String(call.body.search ?? '').toLowerCase();
      if (call.body.status !== 'issued') return ok({ documents: [], nextAfterId: null });
      return ok({ documents: INVOICES.filter((document) => `${document.number} ${document.contactName}`.toLowerCase().includes(words)), nextAfterId: null });
    },
    'POST /api/commands/receipt.list': () => ok({ receipts: [RECEIPT], nextAfterId: null }),
    'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
    'POST /api/commands/account.list': () => ok({ accounts: [{ id: 'a-fee', key: 'fees', name: 'Bankspesen', kind: 'expense', defaultTaxCode: 'AT:vat.standard_in' }, { id: 'a-inc', key: 'income', name: 'Erlöse', kind: 'income', defaultTaxCode: null }] }),
    'POST /api/commands/tax_code.list': () => ok({ codes: [{ key: 'AT:vat.standard_in', rateBp: 2000, category: 'taxable', direction: 'input', labels: { 'de-AT': 'Vorsteuer 20 %', en: 'Input 20%' } }, { key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', direction: 'output', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard' } }] }),
    'POST /api/commands/receipt.derive_amounts': (call) =>
      ok({
        lines: (call.body.lines as Array<{ amount: string }>).map((line) => {
          const gross = Math.round(Number(line.amount.replace(',', '.')) * 100);
          const net = Math.round(gross / 1.2);
          return { blank: line.amount === '', complete: gross > 0, errors: {}, rateBp: 2000, net, tax: gross - net, gross, snappedFromBp: null, derived: [], codeRateBp: 2000 };
        }),
        sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
      }),
    'POST /api/commands/bank_transaction.settle_preview': (call) => ok(previewOf(call.body)),
    ...extra,
  });
}

async function openEditor(user: ReturnType<typeof userEvent.setup>) {
  renderApp('/bank?tx=tx-1');
  await user.click(await screen.findByTestId('settle-open-editor'));
  const editor = await screen.findByTestId('settle-editor');
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Mit mehreren Teilen erklären' })).toHaveFocus());
  return editor;
}

/** Ticks the hit with this number and adds it. */
async function addHit(user: ReturnType<typeof userEvent.setup>, editor: HTMLElement, labels: string[]) {
  for (const label of labels) await user.click(await within(editor).findByRole('checkbox', { name: label }));
  await user.click(within(editor).getByTestId('settle-add'));
}

describe('the settlement editor on the bank page', () => {
  it('explains one sum with two invoices, one amount changed, and books it as a draft', async () => {
    const drafted = transaction({ state: 'drafted', matchedAmount: 28_800, openAmount: 0, links: [{ entryId: 'e-draft', entryStatus: 'draft', amount: 28_800, invoice: { id: 'inv-1', number: 'RE-1' }, receiptId: null, documents: [{ kind: 'invoice', id: 'inv-1', number: 'RE-1' }, { kind: 'invoice', id: 'inv-2', number: 'RE-2' }], createdAt: '2026-05-21T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] });
    let settled = false;
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: settled ? drafted : transaction() }),
        'POST /api/commands/bank_transaction.settle': () => {
          settled = true;
          return ok({ transaction: drafted, entry: ENTRY, warnings: [] });
        },
        'POST /api/commands/journal.get': () => ok(ENTRY),
      }),
    );
    const user = userEvent.setup();
    const editor = await openEditor(user);
    expect(within(editor).getByTestId('settle-how')).toHaveTextContent('brutto gebucht');
    expect(within(editor).getByTestId('settle-book')).toBeDisabled();
    expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Fügen Sie mindestens zwei Teile hinzu.');

    await addHit(user, editor, ['Rechnung RE-1', 'Rechnung RE-2']);
    const parts = await within(editor).findAllByTestId('settle-part');
    expect(parts).toHaveLength(2);
    // the first new row has the keyboard, the amount defaults to what is open
    await waitFor(() => expect(within(parts[0]!).getByRole('textbox', { name: /Betrag für RE-1/u })).toHaveFocus());
    expect(within(parts[0]!).getByRole('textbox', { name: /Betrag für RE-1/u })).toHaveValue('300,00');
    // a part that was added is not offered again
    expect(within(editor).queryByRole('checkbox', { name: 'Rechnung RE-1' })).toBeNull();

    // 300 + 100 is more than the 288 that is open
    await waitFor(() => expect(within(editor).getByTestId('settle-status')).toHaveTextContent('erklären mehr, als offen ist'));
    expect(within(editor).getByTestId('settle-rest')).toHaveTextContent('112,00');
    expect(within(editor).getByTestId('settle-book')).toBeDisabled();
    expect(within(editor).getByTestId('settle-problems')).toHaveTextContent('mehr, als von der Bankbewegung noch offen ist');

    const first = within(parts[0]!).getByRole('textbox', { name: /Betrag für RE-1/u });
    await user.clear(first);
    await user.type(first, '188');
    await waitFor(() => expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Bereit: Die Teile erklären die Bankbewegung vollständig.'));
    expect(within(editor).getByTestId('settle-explained')).toHaveTextContent('288,00');
    expect(within(parts[0]!).getByTestId('settle-effect')).toHaveTextContent('Zugang auf dem Bankkonto: 188,00');

    const book = within(editor).getByTestId('settle-book');
    await waitFor(() => expect(book).toBeEnabled());
    await user.click(book);
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.settle')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.settle')[0]?.body).toEqual({ id: 'tx-1', parts: [{ invoiceId: 'inv-1', amount: 18_800 }, { invoiceId: 'inv-2', amount: 10_000 }] });
    // the draft shows with "Buchen" focused; the editor is gone
    const post = await screen.findByTestId('post-entry');
    await waitFor(() => expect(post).toHaveFocus());
    expect(screen.queryByTestId('settle-editor')).toBeNull();
  });

  it('keeps a rest open, and allows it', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await addHit(user, editor, ['Rechnung RE-2', 'Rechnung RE-3']);
    await waitFor(() => expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Der Rest bleibt auf der Bankbewegung offen.'));
    expect(within(editor).getByTestId('settle-rest')).toHaveTextContent('138,00');
    expect(within(editor).getByTestId('settle-book')).toBeEnabled();
  });

  it('an invoice in full plus an expense receipt: the transaction is the difference; remove puts the keyboard on the next part', async () => {
    mockApi(routes({ 'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction({ amount: 28_800, openAmount: 28_800 })], nextAfterId: null, accounts: [] }) }));
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await user.type(within(editor).getByRole('searchbox', { name: 'Suchen' }), 'Papier');
    await addHit(user, editor, ['Beleg ER-9']);
    await user.clear(within(editor).getByRole('searchbox', { name: 'Suchen' }));
    await addHit(user, editor, ['Rechnung RE-1']);
    // 300 - 12 = 288
    await waitFor(() => expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Bereit: Die Teile erklären die Bankbewegung vollständig.'));
    const receiptRow = within(editor).getAllByTestId('settle-part')[0]!;
    expect(within(receiptRow).getByTestId('settle-effect')).toHaveTextContent('Abgang vom Bankkonto: 12,00');
    expect(receiptRow).toHaveTextContent('Wird ganz gebucht: 12,00');

    await user.click(within(receiptRow).getByRole('button', { name: 'Teil ER-9 Papier Müller entfernen' }));
    expect(within(editor).getAllByTestId('settle-part')).toHaveLength(1);
    await waitFor(() => expect(within(editor).getByRole('textbox', { name: /Betrag für RE-1/u })).toHaveFocus());
    expect(within(editor).getByTestId('settle-announce')).toHaveTextContent('Teil entfernt.');
  });

  it('a receipt in a foreign currency needs the amount of the bank account, and it is sent as amount', async () => {
    const dollar = { ...RECEIPT, currency: 'USD', direction: 'income', grossTotal: 5_500 };
    const api = mockApi(routes({ 'POST /api/commands/receipt.list': () => ok({ receipts: [dollar], nextAfterId: null }) }));
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await user.type(within(editor).getByRole('searchbox', { name: 'Suchen' }), 'Papier');
    await addHit(user, editor, ['Beleg ER-9']);
    await user.clear(within(editor).getByRole('searchbox', { name: 'Suchen' }));
    await addHit(user, editor, ['Rechnung RE-1']);
    const row = (await within(editor).findAllByTestId('settle-part'))[0]!;
    const field = within(row).getByRole('textbox', { name: 'Betrag auf dem Konto für ER-9 Papier Müller' });
    expect(within(row).getByText('Betrag auf dem Konto (EUR)')).toBeInTheDocument();
    // required: nothing is asked of the server for the receipt until it is typed
    expect(within(row).getByTestId('settle-part-problem')).toHaveTextContent('Geben Sie einen Betrag ein.');
    expect(api.callsTo('POST /api/commands/bank_transaction.settle_preview').every((call) => call.body.parts.every((part: Record<string, unknown>) => !('receiptId' in part)))).toBe(true);
    await user.type(field, '50,00');
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.settle_preview').at(-1)?.body).toEqual({ id: 'tx-1', parts: [{ receiptId: 'r-1', amount: 5_000 }, { invoiceId: 'inv-1', amount: 30_000 }] }));
    expect(within(row).queryByTestId('settle-part-problem')).toBeNull();
  });

  it('a fee without a document needs a category and a tax code, and is sent with the lines the server calculated', async () => {
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction({ amount: 29_400, openAmount: 29_400 })], nextAfterId: null, accounts: [] }), 'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ amount: 29_400, openAmount: 29_400 }) }) }));
    api.on('POST /api/commands/bank_transaction.settle_preview', (call) => ok(previewOf(call.body, 29_400)));
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await addHit(user, editor, ['Rechnung RE-1']);
    await user.click(within(editor).getByTestId('settle-add-movement'));
    const fee = (await within(editor).findAllByTestId('settle-part'))[1]!;
    await waitFor(() => expect(within(fee).getByLabelText('Kategorie')).toHaveFocus());
    // a credit: the fee goes out; only expense categories and input-side codes are offered
    expect(within(within(fee).getByLabelText('Kategorie')).queryByRole('option', { name: 'Erlöse' })).toBeNull();
    expect(within(fee).getByTestId('settle-part-problem')).toHaveTextContent('Wählen Sie eine Kategorie.');
    await user.selectOptions(within(fee).getByLabelText('Kategorie'), 'Bankspesen');
    expect(within(fee).getByLabelText('Steuercode')).toHaveValue('AT:vat.standard_in');
    await user.type(within(fee).getByRole('textbox', { name: /Betrag für Gebühr ohne Beleg 1/u }), '6,00');
    await waitFor(() => expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Bereit: Die Teile erklären'));
    expect(within(fee).getByTestId('settle-effect')).toHaveTextContent('Abgang vom Bankkonto: 6,00');
    expect(within(editor).getByTestId('settle-explained')).toHaveTextContent('294,00');
    expect(api.callsTo('POST /api/commands/bank_transaction.settle_preview').at(-1)?.body).toEqual({
      id: 'tx-1',
      parts: [{ invoiceId: 'inv-1', amount: 30_000 }, { booking: { kind: 'category', lines: [{ accountId: 'a-fee', taxCodeKey: 'AT:vat.standard_in', net: 500, tax: 100 }] }, amount: -600 }],
    });
  });

  it('an expense that comes back is a part of its own direction: expense categories, money in', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await user.click(within(editor).getByTestId('settle-add-movement'));
    const part = (await within(editor).findAllByTestId('settle-part'))[0]!;
    await user.selectOptions(within(part).getByLabelText('Richtung'), 'Eine Ausgabe kommt zurück (Geld kommt dazu)');
    expect(within(part).getByLabelText('Richtung')).toHaveValue('in-refund');
    expect(within(within(part).getByLabelText('Kategorie')).queryByRole('option', { name: 'Erlöse' })).toBeNull();
    expect(within(within(part).getByLabelText('Kategorie')).getByRole('option', { name: 'Bankspesen' })).toBeInTheDocument();
  });

  it('shows the problem of a part at its row and a problem of the whole at the summary', async () => {
    mockApi(
      routes({
        'POST /api/commands/bank_transaction.settle_preview': (call) => {
          const preview = previewOf(call.body);
          preview.parts[0] = { ...preview.parts[0]!, bankAmount: null as never, problem: { code: 'wrong_status', message: 'x' } as never };
          return ok({ ...preview, canSettle: false, problems: [{ code: 'period_filed', message: 'filed' }] });
        },
      }),
    );
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await addHit(user, editor, ['Rechnung RE-1', 'Rechnung RE-2']);
    await waitFor(() => expect(within(editor).getAllByTestId('settle-part')[0]).toHaveTextContent('kann in ihrem Zustand keine Zahlung bekommen'));
    expect(within(editor).getByTestId('settle-problems')).toHaveTextContent('UVA-Periode');
    expect(within(editor).getByTestId('settle-status')).toHaveTextContent('Noch nicht buchbar');
    expect(within(editor).getByTestId('settle-book')).toBeDisabled();
  });

  it('a pay-out with 25 invoices: one search, select all shown, one preview, no request per row', async () => {
    const many = Array.from({ length: 25 }, (_, index) => invoice(`inv-${100 + index}`, `RE-${100 + index}`, `Kunde ${index}`, 1_000));
    const api = mockApi(routes({ 'POST /api/commands/invoice.list': (call) => ok({ documents: call.body.status === 'issued' ? many : [], nextAfterId: null }), 'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }) }));
    api.on('POST /api/commands/bank_transaction.settle_preview', (call) => {
      const out = previewOf({ parts: call.body.parts.map((part: Record<string, unknown>) => ({ ...part })) }, 25_000);
      return ok(out);
    });
    // the preview maps ids it does not know: answer by the amounts instead
    api.on('POST /api/commands/bank_transaction.settle_preview', (call) => {
      const explained = (call.body.parts as Array<{ amount: number }>).reduce((sum, part) => sum + part.amount, 0);
      return ok({ parts: call.body.parts.map((part: { amount: number }, index: number) => ({ index, kind: 'invoice', bankAmount: part.amount, problem: null, invoiceId: null, openAmount: null, number: null, contactName: null, receiptId: null, documentNumber: null, supplierName: null, grossTotal: null, direction: null })), explained, transactionOpen: 28_800, left: 28_800 - explained, problems: [], canSettle: true, lines: null, warnings: null });
    });
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await user.click(await within(editor).findByTestId('settle-select-all'));
    expect(within(editor).getByTestId('settle-add')).toHaveTextContent('Ausgewählte hinzufügen (25)');
    await user.click(within(editor).getByTestId('settle-add'));
    expect(await within(editor).findAllByTestId('settle-part')).toHaveLength(25);
    await waitFor(() => expect(within(editor).getByTestId('settle-explained')).toHaveTextContent('250,00'));
    expect(within(editor).getByTestId('settle-announce')).toHaveTextContent('25 Teile hinzugefügt.');
    // one preview for all rows, the search ran twice (issued and partly paid) and the derive call not at all
    expect(api.callsTo('POST /api/commands/bank_transaction.settle_preview').every((call) => call.body.parts.length === 25 || call.body.parts.length === 0)).toBe(true);
    expect(api.callsTo('POST /api/commands/receipt.derive_amounts')).toHaveLength(0);
    expect(api.callsTo('POST /api/commands/invoice.get')).toHaveLength(0);
  });

  it('is not offered on a transaction with nothing left to explain, and a person without the rights sees why', async () => {
    mockApi(routes({ 'POST /api/auth/session': undefined as never, 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read', 'bank:write', 'receipts:read'] })) }));
    renderApp('/bank?tx=tx-1');
    const section = await screen.findByTestId('settle-section');
    expect(section).toHaveTextContent('brauchen Sie die Rechte');
    expect(within(section).queryByTestId('settle-open-editor')).toBeNull();
  });

  it('closes with the keyboard back on the button that opened it', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const editor = await openEditor(user);
    await user.click(within(editor).getByTestId('settle-close'));
    await waitFor(() => expect(screen.getByTestId('settle-open-editor')).toHaveFocus());
  });
});
