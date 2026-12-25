import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const TEXT = 'Kontoführung Quartal 4\nSPESEN LAUT AUSHANG';
const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'invoices:read', 'bank:read', 'files:read', 'agents:read'];

/** A booking of a receipt, paid from the bank. */
const DRAFT = { ...ENTRY, id: 'e-9', status: 'draft', sequenceNo: null, postedAt: null, sourceType: 'manual', description: 'Ordner' };
/** Bank fees: an expense against the bank, no document. */
const FEES = { ...DRAFT, lines: [{ accountId: 'a-exp', amount: 870, currency: 'EUR' }, { accountId: 'a-bank', amount: -870, currency: 'EUR' }] };

const movement = (extra: Record<string, unknown> = {}) => ({
  id: 'tx-1', bankAccountId: 'ba-1', bankAccountName: 'Geschäftskonto', bookingDate: '2026-03-16', amount: -12_000, currency: 'EUR', linkedAmount: -12_000, openAmount: 0,
  counterpartyName: 'Büroladen Muster', counterpartyIban: 'AT483200000012345864', remittance: TEXT, ...extra,
});
const RECEIPT_REF = { id: 'r-1', documentNumber: 'ER-88', supplierName: 'Büroladen Muster', grossTotal: 12_000, direction: 'expense' };
const documents = (extra: Record<string, unknown> = {}) => ({
  entryId: 'e-9', settlement: false, invoices: [], archivedInvoices: [], receipts: [RECEIPT_REF], bankTransactions: [movement()],
  bankAccounts: [{ id: 'ba-1', name: 'Geschäftskonto', iban: null, amount: -12_000, linkedAmount: -12_000, lastBookingDate: '2026-03-20' }], movements: [], ...extra,
});
const receipt = (extra: Record<string, unknown> = {}) => ({
  id: 'r-1', direction: 'expense', supplierName: 'Büroladen Muster', documentNumber: 'ER-88', issueDate: '2026-03-14', serviceDateFrom: null, serviceDateTo: null, dueDate: null, currency: 'EUR',
  netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, paidTotal: 12_000,
  lines: [{ position: 1, description: 'Ordner und Papier', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2000, privateShareBp: 0 }],
  files: [{ id: 'f-1', mimeType: 'application/xml', originalName: 'beleg.xml', role: 'page', pageFrom: null, pageTo: null }],
  ...extra,
});

function routes(entry: unknown, overrides: Record<string, Handler> = {}, decided = false) {
  const action = {
    id: 'p-1', command: 'journal.post', input: { id: 'e-9' }, preview: { wouldPost: entry }, channel: 'mcp', requestedAt: '2026-03-17T08:00:00.000Z', requestedBy: { type: 'agent', id: 'agent-1', grantId: null },
    ...(decided ? { status: 'approved', decidedAt: '2026-03-17T09:00:00.000Z', decidedByUserId: 'u-1' } : { status: 'pending', decidedAt: null, decidedByUserId: null }),
  };
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'GET /api/pending-actions': () => ok({ pendingActions: [action], nextBefore: null }),
    'POST /api/commands/agent.list_grants': () => ok({ grants: [] }),
    'POST /api/commands/journal.documents': () => ok(documents()),
    'POST /api/commands/receipt.get': () => ok(receipt()),
    'GET /api/files/f-1': () => ok({}),
    ...overrides,
  });
}

const basis = async (): Promise<HTMLElement> => screen.findByTestId('entry-basis');
const fileCalls = (api: ReturnType<typeof mockApi>) => api.calls.filter((call) => call.path.startsWith('/api/files/'));

describe('what a posting that waits for approval rests on', () => {
  it('folds out the movement with the whole bank text, shows the receipt with its lines, above the entry, and no notice', async () => {
    const full = { ...movement(), valueDate: '2026-03-17', endToEndId: 'E2E-77', bankReference: 'BR-99', details: [] };
    const api = mockApi(routes(DRAFT, { 'POST /api/commands/bank_transaction.get': () => ok({ transaction: full }) }));
    const user = userEvent.setup();
    renderApp('/approvals');
    const block = await basis();
    const bankPart = await within(block).findByTestId('basis-movement');
    // closed: the button and one line that says which movement it is
    const toggle = within(bankPart).getByRole('button', { name: 'Kontobewegung' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAccessibleDescription(/16\.03\.2026 · -120,00\s€ · Büroladen Muster/);
    expect(within(bankPart).queryByRole('link')).not.toBeInTheDocument();
    expect(within(bankPart).getByText(/SPESEN LAUT AUSHANG/)).not.toBeVisible();
    expect(api.calls.filter((call) => call.path.endsWith('/bank_transaction.get'))).toHaveLength(0);
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(bankPart).getByText(/SPESEN LAUT AUSHANG/)).toBeVisible();
    expect(await within(bankPart).findByText('E2E-77')).toBeVisible();
    for (const text of ['Buchungstext der Bank', 'Geschäftskonto', '16.03.2026', '17.03.2026', 'Büroladen Muster', 'AT483200000012345864', 'BR-99']) expect(bankPart).toHaveTextContent(text);
    const link = within(bankPart).getByRole('link', { name: 'In der Bankliste öffnen (neuer Tab)' });
    expect(link).toHaveAttribute('href', '/bank?account=ba-1&tx=tx-1');
    expect(link).toHaveAttribute('target', '_blank');
    const document = within(block).getByTestId('basis-document');
    expect(await within(document).findByText('Ordner und Papier')).toBeInTheDocument();
    expect(document).toHaveTextContent('ER-88');
    expect(document).not.toHaveTextContent('Offen');
    expect(within(document).getByRole('link', { name: 'Beleg in neuem Tab öffnen' })).toHaveAttribute('target', '_blank');
    expect(within(block).queryAllByRole('note')).toHaveLength(0);
    expect(block.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says that no text of the bank is stored, and keeps what is known when the rest cannot be read', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [movement({ remittance: null })] })), 'POST /api/commands/bank_transaction.get': () => fail(500, 'internal', 'Boom.') }));
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: 'Kontobewegung' }));
    const bankPart = screen.getByTestId('basis-movement');
    expect(within(bankPart).getByText('Zu dieser Bewegung ist kein Text der Bank gespeichert.')).toBeVisible();
    expect(await within(bankPart).findByRole('alert')).toBeInTheDocument();
    expect(within(bankPart).getByRole('link')).toBeVisible();
  });

  it('asks for the file only after the click, and a letter typed in the opened file decides nothing', async () => {
    const api = mockApi(routes(DRAFT));
    const user = userEvent.setup();
    renderApp('/approvals');
    const show = await screen.findByRole('button', { name: 'Beleg hier anzeigen' });
    expect(fileCalls(api)).toHaveLength(0);
    await user.click(show);
    await waitFor(() => expect(fileCalls(api).map((call) => call.path)).toEqual(['/api/files/f-1']));
    (await within(screen.getByTestId('bank-strong-preview')).findByRole('button', { name: /herunterladen/i })).focus();
    await user.keyboard('ad');
    expect(api.calls.filter((call) => call.path.startsWith('/api/pending-actions/p-1/'))).toHaveLength(0);
  });

  it('says that bank fees rest on the movement only', async () => {
    mockApi(routes(FEES, { 'POST /api/commands/journal.documents': () => ok(documents({ receipts: [], bankTransactions: [movement({ amount: -870, linkedAmount: -870 })] })) }));
    renderApp('/approvals');
    expect(await screen.findByText('Kein Beleg. Die Buchung stützt sich nur auf die Kontobewegung.')).toBeInTheDocument();
  });

  it('says that neither exists, and that the bank account has no movement linked', async () => {
    mockApi(routes(FEES, { 'POST /api/commands/journal.documents': () => ok(documents({ receipts: [], bankTransactions: [], bankAccounts: [{ id: 'ba-1', name: 'Geschäftskonto', iban: null, amount: -870, linkedAmount: 0, lastBookingDate: '2026-03-20' }] })) }));
    renderApp('/approvals');
    expect(await screen.findByText('Weder ein Beleg noch eine Kontobewegung ist mit dieser Buchung verknüpft.')).toBeInTheDocument();
    expect(screen.getByText('Ohne Kontobewegung')).toBeInTheDocument();
  });

  it('asks no receipt of a private withdrawal, and says nothing about a part the person may not read', async () => {
    mockApi(routes(FEES, { 'POST /api/commands/journal.documents': () => ok(documents({ receipts: null, invoices: null, bankTransactions: null, bankAccounts: null })) }));
    renderApp('/approvals');
    const block = await basis();
    await waitFor(() => expect(within(block).queryByRole('status')).not.toBeInTheDocument());
    expect(block).toBeEmptyDOMElement();
  });

  it('says that a receipt has no file', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/receipt.get': () => ok(receipt({ files: [] })) }));
    renderApp('/approvals');
    expect(await screen.findAllByText('Zu diesem Beleg gibt es keine Datei.')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Beleg hier anzeigen' })).not.toBeInTheDocument();
  });

  it('names what stays open of the movement', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [movement({ amount: -12_500, openAmount: -500 })] })) }));
    renderApp('/approvals');
    expect(await screen.findByText(/5,00\s€ dieser Kontobewegung bleiben offen/)).toBeInTheDocument();
    expect(screen.queryByText('Die Beträge passen nicht zusammen')).not.toBeInTheDocument();
  });

  it('names both amounts when the movement and the receipt differ, the charges apart', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [movement({ amount: -12_300, linkedAmount: -12_300 })], movements: [{ accountId: 'a-fee', amount: 100 }] })) }));
    renderApp('/approvals');
    expect(await screen.findByText(/entfallen 122,00\s€ auf den Beleg.*120,00\s€ zu zahlen/)).toBeInTheDocument();
  });

  it('says that a receipt named by the lines does not belong to the booking', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/journal.documents': () => ok(documents({ receipts: [] })) }));
    renderApp('/approvals');
    expect(await screen.findByText('Die Buchung nennt in ihren Zeilen einen Beleg, der nicht zu dieser Buchung gehört.')).toBeInTheDocument();
    expect(screen.queryByText(/^Kein Beleg/)).not.toBeInTheDocument();
  });

  it('shows an error, never "no receipt", when the question fails, and says when the draft is gone', async () => {
    mockApi(routes(FEES, { 'POST /api/commands/journal.documents': () => fail(500, 'internal', 'Boom.') }));
    const first = renderApp('/approvals');
    expect(await within(await basis()).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/Kein Beleg|Weder ein Beleg/)).not.toBeInTheDocument();
    first.unmount();
    mockApi(routes(FEES, { 'POST /api/commands/journal.documents': () => fail(404, 'not_found', 'No journal entry e-9.') }));
    renderApp('/approvals');
    expect(await screen.findByText('Diesen Entwurf gibt es nicht mehr. Sie können die Anfrage ablehnen.')).toBeInTheDocument();
  });

  it('shows the blocks but no notices in the history', async () => {
    mockApi(routes(DRAFT, { 'POST /api/commands/receipt.get': () => ok(receipt({ files: [] })), 'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [movement({ openAmount: -500 })] })) }, true));
    const user = userEvent.setup();
    renderApp('/approvals?tab=history');
    await user.click(await screen.findByText('Buchung festschreiben'));
    const block = await basis();
    expect(await within(block).findByText('Ordner und Papier')).toBeInTheDocument();
    expect(within(block).getByTestId('basis-movement')).toBeInTheDocument();
    expect(within(block).queryByText(/bleiben offen/)).not.toBeInTheDocument();
    expect(within(block).queryByRole('note')).not.toBeInTheDocument();
  });
});
