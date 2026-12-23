import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const DOCUMENTS = {
  entryId: 'e-1',
  settlement: true,
  invoices: [{ id: 'inv-1', number: 'RE-1', contactName: 'Anna Bauer', kind: 'payment', amount: 30_000 }],
  receipts: [{ id: 'r-1', documentNumber: 'ER-9', supplierName: 'Papier Müller', grossTotal: 1_200, direction: 'expense' }],
  bankTransactions: [{ id: 'bt-1', bankAccountId: 'ba-1', bankAccountName: 'Girokonto', bookingDate: '2026-05-20', amount: 28_800, currency: 'EUR', linkedAmount: 28_800, openAmount: 0, counterpartyName: 'Moser GmbH', counterpartyIban: null, remittance: 'RE-1 ER-9' }],
  bankAccounts: [{ id: 'ba-1', name: 'Girokonto', iban: null, amount: 28_800, linkedAmount: 28_800, lastBookingDate: '2026-05-31' }],
  movements: [{ accountId: 'a-exp', amount: 600 }],
};

const empty = { receipts: [], assets: [], payments: [], bankTransactions: [], depreciation: null };
function routes(documents: unknown = DOCUMENTS, extra: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/journal.documents': () => ok(documents),
    'POST /api/commands/vat_return.list': () => ok({ filings: [], nextAfterId: null }),
    'POST /api/commands/account.list': () => ok({ accounts: [{ id: 'a-exp', key: 'fees', name: 'Bankspesen', kind: 'expense', defaultTaxCode: null }] }),
    'POST /api/commands/journal.reverse_preview': () => ok({ entry: ENTRY, mirroredLines: ENTRY.lines.map((line) => ({ accountId: line.accountId, amount: -line.amount, currency: line.currency })), entryDate: ENTRY.entryDate, blockers: [], ownRoute: null, effects: { ...empty, receipts: [{ id: 'r-1', label: 'Papier Müller · ER-9' }], payments: [{ documentId: 'inv-1', documentNumber: 'RE-1', amount: 30_000, kind: 'payment', invoiceStatusAfter: 'issued' }], bankTransactions: DOCUMENTS.bankTransactions }, notes: [] }),
    ...extra,
  });
}

describe('the parts of a settlement', () => {
  it('the journal entry page lists every invoice, receipt, bank transaction and movement, linked', async () => {
    mockApi(routes());
    renderApp('/journal/e-1');
    const block = await screen.findByTestId('settlement-block');
    expect(within(block).getByRole('link', { name: 'Rechnung RE-1' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(within(block).getByRole('link', { name: 'Beleg ER-9' })).toHaveAttribute('href', '/receipts/r-1');
    // the bank side stands in the facts above, not a second time in the block
    expect(screen.getByRole('link', { name: /288,00/u })).toHaveAttribute('href', expect.stringContaining('tx=bt-1'));
    expect(within(block).queryByRole('link', { name: /288,00/u })).toBeNull();
    expect(screen.getByRole('link', { name: 'Girokonto' })).toHaveAttribute('href', '/bank?account=ba-1');
    expect(screen.getByTestId('payment-text')).toHaveTextContent('RE-1 ER-9');
    await waitFor(() => expect(within(block).getByTestId('settle-doc-movement')).toHaveTextContent('Bankspesen · Soll 6,00'));
  });

  it('shows nothing on an entry that is no settlement', async () => {
    mockApi(routes({ ...DOCUMENTS, settlement: false }));
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByTestId('settlement-block')).toBeNull();
  });

  it('the reversal dialog says that only the whole entry can be reversed, names the parts and the bank transaction', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Stornieren' }));
    const dialog = await screen.findByRole('dialog');
    const note = await within(dialog).findByTestId('reverse-settlement');
    expect(note).toHaveTextContent('nur ganz storniert werden, alle Teile gemeinsam');
    expect(note).toHaveTextContent('Rechnung RE-1, Beleg ER-9');
    expect(note).toHaveTextContent('Die Bankbewegung wird danach wieder offen.');
  });

  it('the reversal dialog of a plain entry has no such note', async () => {
    const user = userEvent.setup();
    mockApi(routes({ ...DOCUMENTS, settlement: false }));
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Stornieren' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByTestId('reverse-effects');
    expect(within(dialog).queryByTestId('reverse-settlement')).toBeNull();
  });
});

describe('the bank side on the journal entry page', () => {
  const bankless = { ...DOCUMENTS, settlement: false, bankTransactions: [], bankAccounts: [{ id: 'ba-1', name: 'Girokonto', iban: null, amount: -14_030, linkedAmount: 0, lastBookingDate: '2026-05-31' }] };
  const entry = (extra: Record<string, unknown>): Record<string, Handler> => ({ 'POST /api/commands/journal.get': () => ok({ ...ENTRY, ...extra }) });

  it('names what stays open of the movement, and calls an entry made from a movement "Kontobewegung"', async () => {
    const open = { ...DOCUMENTS, bankTransactions: [{ ...DOCUMENTS.bankTransactions[0], openAmount: 230 }] };
    mockApi(routes(open, entry({ sourceType: 'manual' })));
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('payment-rest')).toHaveTextContent(/2,30\s€ dieser Kontobewegung bleiben offen/u);
    expect(screen.getByText('Herkunft').nextElementSibling).toHaveTextContent('Kontobewegung');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that a booking on a bank account has no movement', async () => {
    mockApi(routes(bankless, entry({ sourceType: 'receipt' })));
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('payment-unlinked')).toHaveTextContent('mit keiner Kontobewegung verknüpft');
    expect(screen.getByRole('link', { name: 'Girokonto' })).toBeInTheDocument();
  });

  it('does not say so of an imported entry', async () => {
    mockApi(routes(bankless, entry({ sourceType: 'import' })));
    renderApp('/journal/e-1');
    expect(await screen.findByRole('link', { name: 'Girokonto' })).toBeInTheDocument();
    expect(screen.queryByTestId('payment-unlinked')).toBeNull();
  });
});

describe('a bank link with several documents', () => {
  const link = (documents: unknown[], extra: Record<string, unknown> = {}) => ({ entryId: 'e-1', entryStatus: 'posted', amount: 28_800, invoice: { id: 'inv-1', number: 'RE-1' }, receiptId: null, documents, createdAt: '2026-05-21T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' }, ...extra });
  const transaction = (links: unknown[]) => ({
    id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'matched', matchedAmount: 28_800, openAmount: 0, links, bookingDate: '2026-05-20', valueDate: '2026-05-20', amount: 28_800, currency: 'EUR',
    counterpartyName: 'Moser GmbH', counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-05-21T08:00:00.000Z',
  });
  const bank = (tx: unknown) =>
    routes(DOCUMENTS, {
      'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [{ id: 'ba-1', name: 'Girokonto', iban: null, currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' }] }),
      'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
      'POST /api/commands/bank_transaction.list': () => ok({ transactions: [tx], nextAfterId: null, accounts: [] }),
      'POST /api/commands/bank_transaction.get': () => ok({ transaction: tx }),
    });

  it('lists every document with a link to its page and says "Verrechnung"', async () => {
    mockApi(
      bank(transaction([link([{ kind: 'invoice', id: 'inv-1', number: 'RE-1' }, { kind: 'invoice', id: 'inv-2', number: 'RE-2' }, { kind: 'receipt', id: 'r-1', documentNumber: 'ER-9', supplierName: 'Papier Müller' }])])),
    );
    renderApp('/bank?tx=tx-1');
    const documents = await screen.findByTestId('tx-link-documents');
    expect(documents).toHaveTextContent('Verrechnung.');
    const items = within(documents).getAllByTestId('tx-link-document');
    expect(items).toHaveLength(3);
    expect(within(items[0]!).getByRole('link', { name: 'Rechnung RE-1' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(within(items[1]!).getByRole('link', { name: 'Rechnung RE-2' })).toHaveAttribute('href', '/invoices/inv-2');
    expect(within(items[2]!).getByRole('link', { name: /Beleg ER-9/u })).toHaveAttribute('href', '/receipts/r-1');
  });

  it('a link with one document and no fee shows it as before, without "Verrechnung"', async () => {
    mockApi(
      routes({ ...DOCUMENTS, settlement: false }, {
        ...bank(transaction([link([{ kind: 'invoice', id: 'inv-1', number: 'RE-1' }])])),
        'POST /api/commands/journal.documents': () => ok({ ...DOCUMENTS, settlement: false }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    const list = await screen.findByTestId('tx-links');
    expect(within(list).getByRole('link', { name: 'Rechnung RE-1' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(within(list).queryByTestId('tx-link-documents')).toBeNull();
    expect(within(list).queryByTestId('tx-link-settlement')).toBeNull();
  });

  it('a link with one document and a fee is a settlement too (the entry says so)', async () => {
    mockApi(bank(transaction([link([{ kind: 'invoice', id: 'inv-1', number: 'RE-1' }])])));
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByTestId('tx-link-settlement')).toHaveTextContent('Verrechnung.');
  });
});

describe('the page of an invoice and of a receipt in a settlement', () => {
  const DOC = {
    id: 'inv-1', type: 'invoice', status: 'paid', origin: 'import', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, reopened: false, overdue: false, expired: false, number: 'RE-1', revision: 1, contactId: 'c-1', contactName: 'Anna Bauer',
    buyerAddress: 'Anna Bauer', issueDate: '2026-05-02', serviceFrom: '2026-05-01', serviceTo: '2026-05-01', dueDate: '2026-05-16', validUntil: null, currency: 'EUR', language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null,
    totals: { discountNet: 0, net: 25_000, tax: 5_000, gross: 30_000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 25_000, tax: 5_000 }] }, paidAmount: 30_000, openAmount: 0,
    lines: [{ position: 1, name: 'Fotoshooting', description: null, quantity: '1', quantityMilli: 1000, unit: 'piece', unitPrice: 25_000, discountBp: null, discountAmount: null, accountId: 'a-1', taxCodeKey: 'AT:vat.standard', rateBp: 2000, unitPriceNet: 25_000, discountNet: 0, net: 25_000, tax: 5_000, gross: 30_000 }],
    organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: '2026-05-02T10:00:00.000Z',
    payments: [{ id: 'p-1', journalEntryId: 'e-1', paymentDate: '2026-05-20', amount: 30_000, role: 'bank', bankAccountId: 'ba-1', state: 'posted', allocation: [] }], links: [], createdAt: '',
  };

  it('the payments of an invoice say that the payment belongs to a settlement and link the other documents', async () => {
    mockApi(
      routes(DOCUMENTS, {
        'POST /api/commands/invoice.get': () => ok({ document: DOC, issues: [], numberToBe: null, policy: 'until_released', revisions: [], reopen: { allowed: false, reasonCode: 'imported', requiresReason: false, warning: null }, reopenEpisode: null, deliveries: [] }),
        'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
        'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Anna Bauer' }, inUse: true }),
      }),
    );
    renderApp('/invoices/inv-1');
    const note = await screen.findByTestId('settlement-note');
    expect(note).toHaveTextContent('Diese Zahlung gehört zu einer Verrechnung');
    // the invoice of the page is not listed as "another part"
    expect(within(note).queryByRole('link', { name: 'Rechnung RE-1' })).toBeNull();
    expect(within(note).getByRole('link', { name: 'Beleg ER-9' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(note).getByRole('link', { name: 'Alle Teile ansehen' })).toHaveAttribute('href', '/journal/e-1');
  });

  it('the receipt page of a booked receipt says so and links the invoices of the settlement', async () => {
    const receipt = {
      id: 'r-1', origin: 'capture', kind: 'invoice', direction: 'expense', status: 'booked', supplierName: 'Papier Müller', supplierVatId: null, documentNumber: 'ER-9', issueDate: '2026-05-03', serviceDateFrom: null, serviceDateTo: null,
      dueDate: null, currency: 'EUR', netTotal: 1_000, taxTotal: 200, grossTotal: 1_200, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-05-04T10:00:00Z',
      createdBy: { type: 'user', id: 'u-1' }, journalEntryId: 'e-1', fx: null, files: [], entries: [{ id: 'e-1', entryDate: '2026-05-20', status: 'posted', sequenceNo: 4, reversesEntryId: null }], checks: [], lines: [], extraction: null,
      extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
    };
    mockApi(
      routes(DOCUMENTS, {
        'POST /api/commands/receipt.get': () => ok(receipt),
        'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      }),
    );
    renderApp('/receipts/r-1');
    const note = await screen.findByTestId('settlement-note');
    expect(within(note).getByRole('link', { name: 'Rechnung RE-1' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(within(note).queryByRole('link', { name: 'Beleg ER-9' })).toBeNull();
  });
});
