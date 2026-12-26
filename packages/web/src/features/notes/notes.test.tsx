import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, fail, listItem, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const WHEN = '2026-12-26T09:30:00.000Z';
const noted = (text: string | null, noteVersion: number) => ({ note: text === null ? null : { text, updatedAt: WHEN }, noteVersion });

/** A server of one record's note: `set_note` compares the version, `get` answers what is there. */
function noteStore(initial: string | null = null) {
  let state = noted(initial, initial === null ? 0 : 1);
  return {
    get: () => state,
    somebodyElse: (text: string | null) => {
      state = noted(text, state.noteVersion + 1);
    },
    set: ((call) => {
      if (call.body.expectedVersion !== state.noteVersion) return fail(422, 'domain_error', 'The note was changed meanwhile.', { code: 'note_changed' });
      state = noted(call.body.note, state.noteVersion + 1);
      return ok({ id: call.body.id, ...state });
    }) satisfies Handler,
  };
}

function entryPage(store: ReturnType<typeof noteStore>, extra: Record<string, Handler> = {}) {
  return mockApi(
    signedInRoutes({
      'POST /api/commands/journal.get': () => ok({ ...ENTRY, lines: [], ...store.get() }),
      'POST /api/commands/journal.set_note': store.set,
      'POST /api/commands/journal.documents': () => ok({ receipts: [], invoices: [], bankTransactions: [], archivedInvoices: [] }),
      ...extra,
    }),
  );
}

describe('the note beside a booking', () => {
  it('is added, changed and removed, and the keyboard follows', async () => {
    const user = userEvent.setup();
    const store = noteStore();
    const api = entryPage(store);
    renderApp('/journal/e-1');
    const add = await screen.findByRole('button', { name: 'Notiz hinzufügen' });
    expect(screen.queryByTestId('note-text')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Notiz ansehen' })).toBeNull();

    await user.click(add);
    const field = screen.getByRole('textbox', { name: 'Notiz' });
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(/Steht nie auf einem Dokument/);
    expect(screen.queryByRole('button', { name: 'Notiz entfernen' })).toBeNull();
    await user.type(field, 'Beim Steuerberater{Enter}nachfragen  ');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    const shown = await screen.findByTestId('note-text');
    expect(shown.textContent).toBe('Beim Steuerberater\nnachfragen');
    expect(screen.getByText(/Zuletzt geändert am 26\./)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/journal.set_note')[0]?.body).toEqual({ id: 'e-1', note: 'Beim Steuerberater\nnachfragen', expectedVersion: 0 });
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), ' bitte');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(screen.getByTestId('note-text')).toHaveTextContent('nachfragen bitte'));
    expect(api.callsTo('POST /api/commands/journal.set_note')[1]?.body).toMatchObject({ expectedVersion: 1 });

    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    await user.click(screen.getByRole('button', { name: 'Notiz entfernen' }));
    const again = await screen.findByRole('button', { name: 'Notiz hinzufügen' });
    expect(api.callsTo('POST /api/commands/journal.set_note')[2]?.body).toEqual({ id: 'e-1', note: null, expectedVersion: 2 });
    expect(again).toHaveFocus();
  });

  it('keeps the typed text when somebody else was faster, shows their note and replaces it on the next save', async () => {
    const user = userEvent.setup();
    const store = noteStore('alt');
    const api = entryPage(store);
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Ändern' }));
    const field = screen.getByRole('textbox', { name: 'Notiz' });
    await user.clear(field);
    await user.type(field, 'meins');
    store.somebodyElse('von jemand anderem');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    const newer = await screen.findByTestId('note-newer');
    expect(within(newer).getByText('von jemand anderem')).toBeInTheDocument();
    expect(screen.getByText('Die Notiz wurde inzwischen geändert.')).toBeInTheDocument();
    expect(field).toHaveValue('meins');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(screen.getByTestId('note-text')).toHaveTextContent('meins'));
    expect(api.callsTo('POST /api/commands/journal.set_note')[1]?.body).toMatchObject({ note: 'meins', expectedVersion: 2 });
  });

  it('leaves Escape and the text alone once something was typed, and closes on Escape before', async () => {
    const user = userEvent.setup();
    entryPage(noteStore('alt'));
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Ändern' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Notiz' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), ' neu');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('alt neu');
  });

  it('asks before unsaved text is left', async () => {
    const user = userEvent.setup();
    entryPage(noteStore());
    const view = renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'halb fertig');
    await user.click(screen.getByRole('link', { name: 'Zurück zum Journal' }));
    await user.click(await screen.findByRole('button', { name: 'Hierbleiben' }));
    expect(view.history.location.pathname).toBe('/journal/e-1');
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('halb fertig');
  });

  it('shows the text only without the right to write, and nothing when there is none', async () => {
    const scopes = ['ledger:read', 'receipts:read'];
    entryPage(noteStore('nur lesen'), { 'GET /api/auth/session': () => ok(sessionView({ scopes })) });
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('note-text')).toHaveTextContent('nur lesen');
    expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  });

  it('is absent for a reader of an entry without a note', async () => {
    entryPage(noteStore(), { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) });
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByTestId('record-note')).toBeNull();
  });

  it('shows the note of the receipt below, with the way to it', async () => {
    entryPage(noteStore(), {
      'POST /api/commands/journal.get': () => ok({ ...ENTRY, ...noted(null, 0) }),
      'POST /api/commands/receipt.get': () => ok({ id: 'r-1', supplierName: 'Hofer', files: [], ...noted('Garantie bis 2028', 1) }),
    });
    renderApp('/journal/e-1');
    const block = await screen.findByTestId('receipt-note');
    expect(within(block).getByRole('heading', { name: 'Notiz zum Beleg' })).toBeInTheDocument();
    expect(within(block).getByText('Garantie bis 2028')).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'Im Beleg ändern' })).toHaveAttribute('href', '/receipts/r-1');
  });

  it('has a sign beside the title only while there is a note, which leads to it', async () => {
    const user = userEvent.setup();
    entryPage(noteStore(), { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'ledger:write', 'receipts:read', 'inquiries:read'] })), 'POST /api/commands/inquiry.list': () => ok({ inquiries: [] }) });
    renderApp('/journal/e-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    expect(screen.queryByTestId('note-jump')).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'merken');
    await user.click(screen.getByTestId('note-save'));
    const sign = await screen.findByTestId('note-jump');
    expect(sign).toHaveAccessibleName('Notiz ansehen');
    expect(sign).toHaveAttribute('title', 'Notiz: merken');
    await user.click(sign);
    const heading = screen.getByRole('heading', { name: 'Notiz' });
    expect(heading).toHaveFocus();
    // The note stands right before the inquiries.
    expect(heading.compareDocumentPosition(screen.getByTestId('inquiry-panel')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    await user.click(screen.getByRole('button', { name: 'Notiz entfernen' }));
    await waitFor(() => expect(screen.queryByTestId('note-jump')).toBeNull());
  });

  it('leads to the note of the receipt where the booking has none of its own', async () => {
    const user = userEvent.setup();
    entryPage(noteStore(), {
      'POST /api/commands/journal.get': () => ok({ ...ENTRY, ...noted(null, 0) }),
      'POST /api/commands/receipt.get': () => ok({ id: 'r-1', supplierName: 'Hofer', files: [], ...noted('Garantie bis 2028', 1) }),
    });
    renderApp('/journal/e-1');
    await user.click(await screen.findByTestId('note-jump'));
    expect(screen.getByRole('heading', { name: 'Notiz zum Beleg' })).toHaveFocus();
  });

  it('keeps working when the receipt cannot be read', async () => {
    const api = entryPage(noteStore('eigene'), {
      'POST /api/commands/journal.get': () => ok({ ...ENTRY, ...noted('eigene', 1) }),
      'POST /api/commands/receipt.get': () => fail(500, 'internal_error', 'nope'),
    });
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('note-text')).toHaveTextContent('eigene');
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.get').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('receipt-note')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

const RECEIPT = {
  id: 'r-1', status: 'needs_review', origin: 'capture', kind: 'invoice', direction: 'expense', supplierName: 'Hofer', supplierVatId: null, documentNumber: '42', issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: null, dueDate: null,
  currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-03-15T08:00:00Z', createdBy: { type: 'user', id: 'u' }, journalEntryId: null, fx: null, series: null,
  lines: [], extraction: null, checks: [], warnings: [], duplicates: [], entries: [], extractionState: { providerOn: false, provider: null, model: null, setting: 'off', jobRunning: false },
  files: [{ id: 'f-1', originalName: 'rechnung.pdf', mimeType: 'application/pdf', size: 100, source: 'upload', receivedAt: '2026-03-15T08:00:00Z' }],
};

function receiptPage(store: ReturnType<typeof noteStore>, extra: Record<string, Handler> = {}) {
  return mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.get': () => ok({ ...RECEIPT, ...store.get() }),
      'POST /api/commands/receipt.set_note': store.set,
      'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
      'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: { net: 0, tax: 0, gross: 0 }, totals: { net: 0, tax: 0, gross: 0 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
      ...extra,
    }),
  );
}

describe('the note on the review of a receipt', () => {
  it('saves with Ctrl+Enter without the keys reaching the page', async () => {
    const user = userEvent.setup();
    const api = receiptPage(noteStore());
    renderApp('/receipts/r-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'bar bezahlt');
    const reached = vi.fn();
    const listen = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && event.ctrlKey) reached();
    };
    document.addEventListener('keydown', listen);
    await user.keyboard('{Control>}{Enter}{/Control}');
    document.removeEventListener('keydown', listen);
    expect(await screen.findByTestId('note-text')).toHaveTextContent('bar bezahlt');
    expect(reached).not.toHaveBeenCalled();
    expect(api.callsTo('POST /api/commands/receipt.mark_ready')).toHaveLength(0);
    expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(0);
  });

  it('keeps what was typed into the form, and does not read the receipt again', async () => {
    const user = userEvent.setup();
    const api = receiptPage(noteStore());
    renderApp('/receipts/r-1');
    const supplier = await screen.findByRole('textbox', { name: /^Lieferant/ });
    await user.clear(supplier);
    await user.type(supplier, 'Neuer Name');
    const reads = api.callsTo('POST /api/commands/receipt.get').length;
    await user.click(screen.getByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'gemerkt');
    await user.click(screen.getByTestId('note-save'));
    expect(await screen.findByTestId('note-text')).toHaveTextContent('gemerkt');
    expect(screen.getByRole('textbox', { name: /^Lieferant/ })).toHaveValue('Neuer Name');
    expect(api.callsTo('POST /api/commands/receipt.get')).toHaveLength(reads);
  });

  it('asks once on leaving, and saves the note with "Speichern und gehen"', async () => {
    const user = userEvent.setup();
    const api = receiptPage(noteStore());
    const view = renderApp('/receipts/r-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'noch offen');
    await user.click(screen.getByRole('link', { name: /‹ Belege/ }));
    const dialog = await screen.findByRole('dialog');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Speichern und gehen' }));
    await waitFor(() => expect(view.history.location.pathname).toBe('/receipts'));
    expect(api.callsTo('POST /api/commands/receipt.set_note')[0]?.body).toMatchObject({ note: 'noch offen' });
  });
});

const TX = {
  id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'matched', matchedAmount: -1500, openAmount: 0, links: [], bookingDate: '2026-04-09', valueDate: '2026-04-09', amount: -1500, currency: 'EUR', counterpartyName: 'Kiosk Beispiel',
  counterpartyIban: null, remittance: 'Kartenzahlung', endToEndId: null, bankReference: null, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-04-10T08:00:00.000Z', automatic: false,
};
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function bankPage(store: ReturnType<typeof noteStore>, extra: Record<string, Handler> = {}) {
  const scopes = ['ledger:read', 'bank:read', 'bank:write'];
  const tx = (id: string) => ({ ...TX, id, ...(id === 'tx-1' ? store.get() : noted(null, 0)) });
  return mockApi(
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes })),
      'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
      'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
      'POST /api/commands/bank_transaction.list': () => ok({ transactions: [tx('tx-1'), tx('tx-2')], nextAfterId: null, accounts: [] }),
      'POST /api/commands/bank_transaction.get': (call) => ok({ transaction: tx(call.body.id) }),
      'POST /api/commands/bank_transaction.set_note': store.set,
      ...extra,
    }),
  );
}

describe('the note beside a bank movement', () => {
  it('is saved in the panel and marked in the list', async () => {
    const user = userEvent.setup();
    const api = bankPage(noteStore(), {
      'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'bank:read', 'bank:write', 'inquiries:read'] })),
      'POST /api/commands/inquiry.list': () => ok({ inquiries: [] }),
    });
    renderApp('/bank?tx=tx-1&state=all');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'Trinkgeld');
    await user.click(screen.getByTestId('note-save'));
    expect(await screen.findByTestId('note-text')).toHaveTextContent('Trinkgeld');
    // The sign beside the title and the mark of the row.
    await waitFor(() => expect(screen.getAllByTitle('Notiz: Trinkgeld')).toHaveLength(2));
    const sign = screen.getByRole('button', { name: 'Notiz ansehen' });
    await user.click(sign);
    expect(screen.getByRole('heading', { name: 'Notiz' })).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Notiz' }).compareDocumentPosition(screen.getByTestId('inquiry-panel')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.callsTo('POST /api/commands/bank_transaction.set_note')[0]?.body).toEqual({ id: 'tx-1', note: 'Trinkgeld', expectedVersion: 0 });
  });

  it('asks before another movement is opened with unsaved text, not for a filter of the text search', async () => {
    const user = userEvent.setup();
    bankPage(noteStore());
    const view = renderApp('/bank?tx=tx-1&state=all');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'offen');
    await user.type(screen.getByRole('searchbox'), 'Kiosk');
    await waitFor(() => expect(view.history.location.search).toContain('q=Kiosk'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const rows = await screen.findAllByRole('link', { name: /Kiosk Beispiel/ });
    await user.click(rows[1] as HTMLElement);
    await user.click(await screen.findByRole('button', { name: 'Änderungen verwerfen' }));
    await waitFor(() => expect(view.history.location.search).toContain('tx=tx-2'));
    expect(screen.queryByRole('textbox', { name: 'Notiz' })).toBeNull();
  });
});

describe('the marks of a list', () => {
  const row = (id: string, extra: Record<string, unknown>) => ({ ...listItem({ id }), description: id, ...noted(null, 0), hasReceiptNote: false, ...extra });

  it('shows the own note of a booking, that of its receipt, and a long one cut', async () => {
    const long = 'a'.repeat(250);
    mockApi(
      signedInRoutes({
        'POST /api/commands/journal.list': () => ok({ entries: [row('eigene', noted('Kurz', 1)), row('beleg', { hasReceiptNote: true }), row('lang', noted(long, 1)), row('ohne', {})], nextAfterId: null }),
      }),
    );
    renderApp('/journal');
    await screen.findByText('eigene');
    expect(screen.getByTitle('Notiz: Kurz')).toBeInTheDocument();
    expect(screen.getByTitle('Notiz am Beleg')).toBeInTheDocument();
    expect(screen.getByTitle(`Notiz: ${'a'.repeat(200)}…`)).toBeInTheDocument();
    expect(screen.getAllByTestId('note-mark')).toHaveLength(3);
  });

  it('marks a receipt with a note', async () => {
    const item = { id: 'r-1', status: 'needs_review', direction: 'expense', kind: 'invoice', supplierName: 'Hofer', documentNumber: '1', issueDate: '2026-03-15', serviceDateTo: null, grossTotal: 100, currency: 'EUR', fileName: 'a.pdf', fileMimeType: 'application/pdf', journalEntryId: null, ...noted('Beim Kunden', 1) };
    mockApi(signedInRoutes({ 'POST /api/commands/receipt.list': () => ok({ receipts: [item], nextAfterId: null }) }));
    renderApp('/receipts?status=needs_review');
    expect(await screen.findByTitle('Notiz: Beim Kunden')).toBeInTheDocument();
  });
});

describe('the search of the journal', () => {
  const calls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/journal.list').map((call) => call.body as Record<string, unknown>);

  it('sends the text, keeps it in the address with the status, and can be cleared from the empty list', async () => {
    const user = userEvent.setup();
    const api = mockApi(signedInRoutes({ 'POST /api/commands/journal.list': (call) => ok({ entries: call.body.text === undefined ? [{ ...listItem(), ...noted(null, 0), hasReceiptNote: false }] : [], nextAfterId: null }) }));
    const view = renderApp('/journal');
    await screen.findByText('Büromaterial März');
    await user.selectOptions(screen.getByLabelText('Anzeigen'), 'posted');
    await user.type(screen.getByRole('searchbox', { name: 'Buchungen suchen' }), 'Garantie');
    await waitFor(() => expect(view.history.location.search).toContain('q=Garantie'));
    expect(view.history.location.search).toContain('status=posted');
    await waitFor(() => expect(calls(api).at(-1)).toMatchObject({ text: 'Garantie', status: 'posted' }));
    await user.click(within(await screen.findByTestId('filtered-empty')).getByRole('button', { name: 'Alle Filter entfernen' }));
    await waitFor(() => expect(view.history.location.search).not.toContain('q='));
    expect(screen.getByRole('searchbox', { name: 'Buchungen suchen' })).toHaveValue('');
    expect(await screen.findByText('Büromaterial März')).toBeInTheDocument();
  });

  it('clears the search and the filters together', async () => {
    const user = userEvent.setup();
    const api = mockApi(signedInRoutes({ 'POST /api/commands/journal.list': (call) => ok({ entries: call.body.text === undefined ? [{ ...listItem(), ...noted(null, 0), hasReceiptNote: false }] : [], nextAfterId: null }) }));
    const view = renderApp('/journal?status=posted&period=last-year&min=100&q=Garantie');
    await user.click(within(await screen.findByTestId('filtered-empty')).getByRole('button', { name: 'Alle Filter entfernen' }));
    await screen.findByText('Büromaterial März');
    expect(view.history.location.search).toBe('?status=posted');
    expect(calls(api).at(-1)).not.toHaveProperty('text');
    expect(calls(api).at(-1)).not.toHaveProperty('amountFrom');
  });

  it('takes the text from the address', async () => {
    const api = mockApi(signedInRoutes());
    renderApp('/journal?q=49%2C90');
    expect(await screen.findByRole('searchbox', { name: 'Buchungen suchen' })).toHaveValue('49,90');
    await waitFor(() => expect(calls(api)[0]).toMatchObject({ text: '49,90' }));
  });
});

const INVOICE = {
  id: 'inv-1', type: 'invoice', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, status: 'draft', overdue: false, number: null, contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: '2026-12-26', currency: 'EUR',
  language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0, organizationSnapshot: null, contactSnapshot: null,
  taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null, payments: [], links: [], createdAt: '', reopened: false, revision: 0,
  lines: [{ position: 0, name: 'Beratung', description: null, quantity: '1', unit: 'hour', unitPrice: 10_000, discountPercent: null, discountAmount: null, taxCodeKey: 'AT:vat.standard', rateBp: 2000, accountId: 'acc-1', net: 10_000, tax: 2000, gross: 12_000 }],
};

/** A draft invoice whose `get` answers the note of the store; the answers of a save and of issuing carry no note, as on the server. */
function invoicePage(store: ReturnType<typeof noteStore>, extra: Record<string, Handler> = {}) {
  let header: string | null = null;
  return mockApi(
    signedInRoutes({
      'POST /api/commands/invoice.get': () => ok({ document: { ...INVOICE, headerText: header, ...store.get() }, issues: [], numberToBe: '2026-0001', deliveries: [] }),
      'POST /api/commands/invoice.set_note': store.set,
      'POST /api/commands/invoice.draft.update': (call) => {
        header = call.body.headerText;
        return ok({ ...INVOICE, headerText: header });
      },
      'POST /api/commands/invoice.tax_suggestion': () => ok({ suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inland.', en: 'Domestic.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }], noSuggestionReason: null, allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 %', en: '20%' } }] }),
      'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: true, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
      'POST /api/commands/invoice.issue': () => ok({ ...INVOICE, status: 'issued', number: '2026-0001' }),
      'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
      'GET /api/invoices/inv-1/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      ...extra,
    }),
  );
}

describe('the note beside an invoice', () => {
  it('is no part of the draft: a save of the draft keeps it on the page, and the sign leads to it', async () => {
    const user = userEvent.setup();
    const api = invoicePage(noteStore());
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'Rabatt besprochen');
    await user.click(screen.getByTestId('note-save'));
    expect(await screen.findByTestId('note-text')).toHaveTextContent('Rabatt besprochen');
    expect(api.callsTo('POST /api/commands/invoice.set_note')[0]?.body).toEqual({ id: 'inv-1', note: 'Rabatt besprochen', expectedVersion: 0 });

    await user.type(screen.getByRole('textbox', { name: /Einleitungstext/ }), 'Guten Tag');
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveAttribute('data-state', 'saved'), { timeout: 3000 });
    expect(api.callsTo('POST /api/commands/invoice.draft.update')[0]?.body).not.toHaveProperty('note');
    expect(screen.getByTestId('note-text')).toHaveTextContent('Rabatt besprochen');
    await user.click(screen.getByTestId('note-jump'));
    expect(screen.getByRole('heading', { name: 'Notiz' })).toHaveFocus();
  });

  it('saves a note that is still open before the issue dialog opens', async () => {
    const user = userEvent.setup();
    const api = invoicePage(noteStore());
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'vor dem Ausstellen');
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('2026-0001');
    expect(api.callsTo('POST /api/commands/invoice.set_note')[0]?.body).toMatchObject({ note: 'vor dem Ausstellen' });
  });

  it('stays at the note where saving it fails, and does not offer to issue', async () => {
    const user = userEvent.setup();
    invoicePage(noteStore(), { 'POST /api/commands/invoice.set_note': () => fail(500, 'internal_error', 'nope') });
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'geht nicht');
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('geht nicht');
  });

  it('shows on the booking of a payment, below the own note, with the way to the invoice', async () => {
    entryPage(noteStore(), {
      'POST /api/commands/journal.get': () => ok({ ...ENTRY, lines: [{ ...ENTRY.lines[0], documentId: 'inv-1' }], ...noted(null, 0) }),
      'POST /api/commands/invoice.get': () => ok({ document: { ...INVOICE, number: '2026-0001', ...noted('Skonto vereinbart', 1) } }),
    });
    renderApp('/journal/e-1');
    const block = await screen.findByTestId('invoice-note');
    expect(within(block).getByRole('heading', { name: 'Notiz zur Rechnung' })).toBeInTheDocument();
    expect(within(block).getByText('Skonto vereinbart')).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'In der Rechnung ändern' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(screen.getByTestId('note-jump')).toHaveAttribute('title', 'Notiz: Skonto vereinbart');
  });
});

const ESTIMATE = {
  ...INVOICE, id: 'est-1', type: 'estimate', validUntil: '2026-12-26', dueDate: null, expired: false,
  totals: { discountNet: 0, net: 10_000, tax: 2000, gross: 12_000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10_000, tax: 2000 }] },
  lines: [{ ...INVOICE.lines[0], position: 1, quantityMilli: 1000, discountBp: null, unitPriceNet: 10_000, discountNet: 0 }],
};

/** An estimate whose `get` answers the note of the store; the list row carries it too. */
function estimatePage(store: ReturnType<typeof noteStore>, extra: Record<string, Handler> = {}, document: Record<string, unknown> = {}) {
  const scopes = ['contacts:read', 'estimates:read', 'estimates:write', 'estimates:issue', 'invoices:write', 'invoices:read', 'ledger:read'];
  return mockApi(
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes })),
      'POST /api/commands/estimate.get': () => ok({ document: { ...ESTIMATE, ...document, ...store.get() }, issues: [], numberToBe: 'AN-2026-0001', deliveries: [] }),
      'POST /api/commands/estimate.set_note': store.set,
      'POST /api/commands/estimate.list': () => ok({ documents: [{ ...ESTIMATE, status: 'issued', number: 'AN-2026-0001', ...store.get() }], nextAfterId: null }),
      'POST /api/commands/invoice.tax_suggestion': () => ok({ suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inland.', en: 'Domestic.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }], noSuggestionReason: null, allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 %', en: '20%' } }] }),
      'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
      'GET /api/estimates/est-1/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      ...extra,
    }),
  );
}

describe('the note beside an estimate', () => {
  const write = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.click(await screen.findByRole('button', { name: 'Notiz hinzufügen' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), text);
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
  };

  it('saves a note that is still open before the issue dialog opens', async () => {
    const user = userEvent.setup();
    const api = estimatePage(noteStore());
    renderApp('/estimates/est-1');
    await write(user, 'Lieferzeit klären');
    expect(await screen.findByRole('dialog')).toHaveTextContent('AN-2026-0001');
    expect(api.callsTo('POST /api/commands/estimate.set_note')[0]?.body).toEqual({ id: 'est-1', note: 'Lieferzeit klären', expectedVersion: 0 });
    expect(screen.getByTestId('note-text')).toHaveTextContent('Lieferzeit klären');
  });

  it('stays at the note where saving it fails, and does not offer to issue', async () => {
    const user = userEvent.setup();
    estimatePage(noteStore(), { 'POST /api/commands/estimate.set_note': () => fail(500, 'internal_error', 'nope') });
    renderApp('/estimates/est-1');
    await write(user, 'geht nicht');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('geht nicht');
  });

  it('is on the issued page, where the sign beside the title leads to it, and can be changed', async () => {
    const user = userEvent.setup();
    const api = estimatePage(noteStore('alt'), {}, { status: 'issued', number: 'AN-2026-0001' });
    renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('note-jump'));
    expect(screen.getByRole('heading', { name: 'Notiz' })).toHaveFocus();
    await user.click(screen.getByTestId('note-change'));
    await user.clear(screen.getByRole('textbox', { name: 'Notiz' }));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'neu');
    await user.click(screen.getByTestId('note-save'));
    await waitFor(() => expect(screen.getByTestId('note-text')).toHaveTextContent('neu'));
    expect(api.callsTo('POST /api/commands/estimate.set_note')[0]?.body).toEqual({ id: 'est-1', note: 'neu', expectedVersion: 1 });
  });

  it('marks its row in the list', async () => {
    estimatePage(noteStore('beim Kunden nachfragen'));
    renderApp('/estimates');
    const mark = await screen.findByTestId('note-mark');
    expect(mark).toHaveAttribute('title', 'Notiz: beim Kunden nachfragen');
  });
});
