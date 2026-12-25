import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

function receipt(id: string, issueDate: string, supplierName: string, currency = 'EUR') {
  return {
    id,
    origin: 'capture',
    kind: 'till_receipt',
    direction: 'expense',
    status: 'ready',
    supplierName,
    supplierVatId: null,
    documentNumber: `DOC-${id}`,
    issueDate,
    serviceDateFrom: issueDate,
    serviceDateTo: issueDate,
    dueDate: null,
    currency,
    netTotal: 100_00,
    taxTotal: 20_00,
    grossTotal: 120_00,
    paymentHints: { alreadyPaid: true },
    rejectedReason: null,
    reviewedAt: '2026-12-02T10:05:00Z',
    reviewedBy: 'u-1',
    createdAt: '2026-12-02T10:00:00Z',
    createdBy: { type: 'user', id: 'u-1' },
    journalEntryId: null,
    fx: currency === 'EUR' ? null : { rate: null, source: null },
    files: [],
    entries: [],
    checks: [],
    lines: [],
    extraction: null,
    extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
  };
}

describe('BookDialog across receipt changes', () => {
  it('resets payment date, supply date, account, and form state when switching to the next receipt', async () => {
    const r1 = receipt('r-1', '2026-04-01', 'Alpha GmbH');
    const r2 = receipt('r-2', '2026-05-15', 'Beta GmbH');
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': (call) => ok(call.body.id === 'r-2' ? r2 : r1),
        'POST /api/commands/receipt.list': () => ok({ receipts: [r1, r2] }),
        'POST /api/commands/receipt.derive_amounts': () =>
          ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      }),
    );

    const user = userEvent.setup();
    const { history } = renderApp('/receipts/r-1');

    await user.click(await screen.findByTestId('book'));
    const dialog1 = await screen.findByRole('dialog');
    const paidOn1 = within(dialog1).getByLabelText(/Bezahlt am/u);
    expect(paidOn1).toHaveValue('01.04.2026');
    await user.clear(paidOn1);
    await user.type(paidOn1, '09.04.2026');
    await user.click(within(dialog1).getByRole('radio', { name: /Privat/u }));
    expect(within(dialog1).getByRole('radio', { name: /Privat/u })).toBeChecked();

    await user.click(within(dialog1).getByRole('button', { name: 'Abbrechen' }));
    await user.click(screen.getByRole('button', { name: /Nächster Beleg/u }));
    await screen.findByDisplayValue('Beta GmbH');
    expect(history.location.pathname).toBe('/receipts/r-2');

    await user.click(await screen.findByTestId('book'));
    const dialog2 = await screen.findByRole('dialog');
    expect(within(dialog2).getByLabelText(/Bezahlt am/u)).toHaveValue('15.05.2026');
    expect(within(dialog2).getByRole('radio', { name: /Privat/u })).not.toBeChecked();
    expect(within(dialog2).getByRole('radio', { name: /Bank/u })).toBeChecked();
  });

  it('shows an error alert and lets the user retry when loading an existing draft fails', async () => {
    const withDraft = {
      ...receipt('r-draft', '2026-04-01', 'Draft GmbH'),
      journalEntryId: 'e-draft',
      entries: [{ id: 'e-draft', status: 'draft', entryDate: '2026-04-01', sequenceNo: null }],
    };
    let shouldFail = true;
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(withDraft),
        'POST /api/commands/receipt.list': () => ok({ receipts: [withDraft] }),
        'POST /api/commands/receipt.derive_amounts': () =>
          ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
        'POST /api/commands/journal.get': () =>
          shouldFail ? fail(500, 'internal_error', 'boom', { ref: 'ERR-42' }) : ok({ ...ENTRY, id: 'e-draft', status: 'draft' }),
      }),
    );

    const user = userEvent.setup();
    renderApp('/receipts/r-draft');

    await user.click(await screen.findByTestId('open-draft'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Entwurf konnte nicht geladen werden')).toBeInTheDocument();
    expect(within(dialog).getByText(/ERR-42/u)).toBeInTheDocument();

    shouldFail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Noch einmal versuchen' }));
    expect(await within(dialog).findByTestId('post-entry')).toBeInTheDocument();
  });
});

describe('BookDialog for an income receipt (ADR-0045)', () => {
  it('speaks of money received, not of paying', async () => {
    const income = { ...receipt('r-in', '2026-04-01', 'Plattform Ltd'), kind: 'self_billing', direction: 'income', paymentHints: {} };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(income),
        'POST /api/commands/receipt.list': () => ok({ receipts: [income] }),
        'POST /api/commands/receipt.derive_amounts': () =>
          ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts/r-in');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Einnahmebeleg buchen' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Erhalten am/u)).toBeInTheDocument();
    expect(within(dialog).getByText('Eingegangen auf')).toBeInTheDocument();
    expect(within(dialog).getByText('Auf dem Geschäftskonto eingegangen.')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Bezahlt/u)).not.toBeInTheDocument();
  });

  it('in a foreign currency: income wording, the rate of the day of receipt under cash-basis VAT, the amount credited', async () => {
    const income = { ...receipt('r-usd', '2026-04-01', 'Plattform Inc', 'USD'), kind: 'other', direction: 'income', paymentHints: {}, statedTaxBase: 1500, fx: null };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(income),
        'POST /api/commands/receipt.list': () => ok({ receipts: [income] }),
        'POST /api/commands/receipt.derive_amounts': () =>
          ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
        'POST /api/commands/fx_rate.find': () => ok({ rate: { currency: 'USD', date: '2026-04-01', source: 'ecb', rate: '1.25000000' } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts/r-usd');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/In EUR gutgeschriebener Betrag/u)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Bezahlter Betrag/u)).not.toBeInTheDocument();
    expect(await within(dialog).findByTestId('book-fx-rate-day')).toHaveTextContent('Tag des Zahlungseingangs');
    expect(within(dialog).queryByText('Als Ausgabe wird gebucht', { exact: false })).not.toBeInTheDocument();
  });
});

describe('BookDialog for a receipt with a private share (ADR-0051)', () => {
  const base = receipt('r-share', '2026-04-01', 'A1 Telekom');
  const shared = { ...base, status: 'ready', lines: [{ position: 1, description: 'Telefon', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 2000, privateShareNote: 'geschätzt' }] };
  const derived = { lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 100_00, tax: 20_00, gross: 120_00, snappedFromBp: null, derived: [], codeRateBp: 2000 }], sums: { net: 100_00, tax: 20_00, gross: 120_00 }, totals: { net: 100_00, tax: 20_00, gross: 120_00 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true };
  const routes = (extra: Parameters<typeof signedInRoutes>[0] = {}) =>
    signedInRoutes({
      'POST /api/commands/receipt.get': () => ok(shared),
      'POST /api/commands/receipt.list': () => ok({ receipts: [shared] }),
      'POST /api/commands/receipt.derive_amounts': () => ok(derived),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      ...extra,
    });

  it('shows the private part as its own marked row and says what it means, before anything is posted', async () => {
    const entry = {
      ...ENTRY,
      id: 'e-draft',
      status: 'draft',
      lines: [
        { accountId: 'a-exp', amount: 80_00, currency: 'EUR', tax: { code: 'AT:vat.standard', rateBp: 2000, baseAmount: 80_00, amount: 16_00 }, receiptId: 'r-share' },
        { accountId: 'a-vat', amount: 16_00, currency: 'EUR' },
        { accountId: 'a-priv', amount: 24_00, currency: 'EUR', purpose: 'private_share', receiptId: 'r-share' },
        { accountId: 'a-bank', amount: -120_00, currency: 'EUR' },
      ],
    };
    mockApi(routes({ 'POST /api/commands/receipt.book': () => ok({ entry, warnings: [] }) }));
    const user = userEvent.setup();
    renderApp('/receipts/r-share');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' }));
    expect(await within(dialog).findByTestId('book-private-share')).toHaveTextContent(/Privatkonto/u);
    expect(within(dialog).getByText(/Davon privat: 24,00\s€/u)).toBeInTheDocument();
    expect(within(dialog).getAllByTestId('private-share-row')).toHaveLength(1);
    expect(within(dialog).getByTestId('private-share-row')).toHaveTextContent('Privatanteil');
  });

  it('shows the refusal of a tax code in words at the field of the line', async () => {
    mockApi(
      routes({
        'POST /api/commands/receipt.book': () => fail(409, 'domain_error', 'Line 1: a private share on tax code AT:vat.rc is not supported', { code: 'private_share_not_supported_for_tax_code' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts/r-share');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' }));
    expect(await within(dialog).findByText(/Mit diesem Steuercode ist kein Privatanteil möglich/u)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(await screen.findByTestId('private-share-refusal')).toHaveTextContent(/Mit diesem Steuercode ist kein Privatanteil möglich/u);
  });
});

describe('BookDialog: the real bank accounts and the movements that fit', () => {
  const BANK_SCOPES = [...sessionView().scopes, 'bank:read', 'bank:write'];
  const account = (id: string, name: string, iban: string | null, active = true) => ({ id, name, iban, currency: 'EUR', ledgerAccountId: `l-${id}`, startDate: '2026-01-01', seamDate: null, csvMapping: null, active, createdAt: '2026-01-02T08:00:00.000Z' });
  const movement = (id: string, extra: Record<string, unknown> = {}) => ({ id, bankAccountId: 'ba-2', bookingDate: '2026-05-12', amount: -120_00, openAmount: -120_00, currency: 'EUR', counterpartyName: 'Papier Müller GmbH', counterpartyIban: null, remittance: 'ER-1 Papier', ...extra });
  const answer = (extra: Record<string, unknown> = {}) => ({ suggestions: [], collective: [], accounts: [{ bankAccountId: 'ba-1', lastBookingDate: '2026-05-01' }, { bankAccountId: 'ba-2', lastBookingDate: '2026-05-20' }], cut: false, ...extra });
  const strongSuggestion = { transaction: movement('t-1'), step: 1, reasons: [{ code: 'number_in_remittance', number: 'ER-1' }, { code: 'amount_equal', amount: 120_00 }], strong: true };
  const booked = { transaction: {}, entry: { ...ENTRY, id: 'e-new', status: 'draft', sequenceNo: null }, warnings: [] };
  const invoice = { ...receipt('r-1', '2026-05-03', 'Papier Müller GmbH'), kind: 'invoice', paymentHints: {} };
  const linked = (extra: Record<string, unknown> = {}) => ({ id: 't-1', bankAccountId: 'ba-2', bankAccountName: 'PayPal', bookingDate: '2026-05-12', amount: -120_00, currency: 'EUR', linkedAmount: -120_00, openAmount: 0, counterpartyName: 'Papier Müller GmbH', counterpartyIban: null, remittance: 'ER-1 Papier', ...extra });
  const bankPart = (extra: Record<string, unknown> = {}) => ({ id: 'ba-2', name: 'PayPal', iban: null, amount: -120_00, linkedAmount: -120_00, lastBookingDate: '2026-05-20', ...extra });
  const documents = (extra: Record<string, unknown> = {}) => ({ entryId: 'e-new', settlement: false, invoices: [], archivedInvoices: [], receipts: [{ id: 'r-1', documentNumber: 'ER-1', supplierName: 'Papier Müller GmbH', grossTotal: 120_00, direction: 'expense' }], bankTransactions: [linked()], bankAccounts: [bankPart()], movements: [], ...extra });

  function routes(overrides: Record<string, Handler> = {}, scopes = BANK_SCOPES, doc: Record<string, unknown> = invoice): Record<string, Handler> {
    return signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes })),
      'POST /api/commands/receipt.get': () => ok(doc),
      'POST /api/commands/receipt.list': () => ok({ receipts: [doc] }),
      'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [account('ba-1', 'Girokonto', 'AT611904300234573201'), account('ba-2', 'PayPal', null), account('ba-3', 'Altes Konto', null, false)] }),
      'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer()),
      'POST /api/commands/journal.documents': () => ok(documents()),
      'POST /api/commands/account.list': () => ok({ accounts: [{ id: 'a-fees', key: 'AT:ea.bank_fees', templateKey: 'AT:ea.bank_fees', name: 'Bankspesen und Kontoführung', kind: 'expense', defaultTaxCode: null }] }),
      ...overrides,
    });
  }
  async function openDialog(path = '/receipts/r-1') {
    const user = userEvent.setup();
    renderApp(path);
    await screen.findByTestId('book');
    // The button moves into the card once the suggestions have arrived and name a payment: let them arrive first.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await user.click(await screen.findByTestId('book'));
    return { user, dialog: await screen.findByRole('dialog') };
  }

  it('preselects the very likely movement, names its reasons, and books on it with match', async () => {
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })), 'POST /api/commands/bank_transaction.match': () => ok(booked), 'POST /api/commands/journal.draft.discard': () => ok({}) }));
    const { user, dialog } = await openDialog();
    // The payment is clear: the draft is made by itself and the dialog stands at the preview, with the movement named.
    expect(await within(dialog).findByTestId('payment-movement')).toHaveTextContent('12.05.2026');
    const call = api.callsTo('POST /api/commands/bank_transaction.match')[0];
    expect(call?.body).toMatchObject({ id: 't-1', target: { receiptId: 'r-1' } });
    expect(api.callsTo('POST /api/commands/receipt.book')).toHaveLength(0);
    // "Zahlung ändern" discards that draft and goes back to the form, where the movement is the chosen option with its reasons.
    await user.click(within(dialog).getByTestId('change-payment'));
    const radio = await within(dialog).findByRole('radio', { name: /Passt sehr wahrscheinlich/u });
    expect(radio).toBeChecked();
    expect(api.callsTo('POST /api/commands/journal.draft.discard')[0]?.body).toMatchObject({ id: 'e-new' });
    expect(within(dialog).getByRole('group', { name: 'Passende Kontobewegungen' })).toContainElement(radio);
    expect(within(dialog).getByRole('group', { name: 'Ohne Kontobewegung' })).toBeInTheDocument();
    expect(within(radio.closest('label') as HTMLElement).getByText(/ER-1 Papier/u)).toBeInTheDocument();
    // the date is the movement's: no field, a fixed text
    expect(within(dialog).queryByLabelText(/Bezahlt am/u)).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('book-movement-date')).toHaveTextContent('12.05.2026');
    // it is not made a second time
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1);
  });

  it('discards the draft it made by itself when the dialog is closed, and keeps the draft of the person', async () => {
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })), 'POST /api/commands/bank_transaction.match': () => ok(booked), 'POST /api/commands/receipt.book': () => ok({ entry: booked.entry, warnings: [] }), 'POST /api/commands/journal.draft.discard': () => ok({}) }));
    const { user, dialog } = await openDialog();
    await within(dialog).findByTestId('entry-payment');
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.draft.discard')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/journal.draft.discard')[0]?.body).toMatchObject({ id: 'e-new' });
    // The person's own draft (made with "Entwurf erstellen und ansehen" after choosing the account) stays on "Später entscheiden".
    await new Promise((resolve) => setTimeout(resolve, 100));
    await user.click(await screen.findByTestId('book'));
    const again = await screen.findByRole('dialog');
    await within(again).findByTestId('entry-payment');
    await user.click(within(again).getByTestId('change-payment'));
    await user.click(await within(again).findByRole('radio', { name: /Girokonto/u }));
    await user.click(within(again).getByRole('button', { name: /Entwurf erstellen/u }));
    await within(again).findByTestId('post-entry');
    expect(within(again).queryByTestId('change-payment')).not.toBeInTheDocument();
    const before = api.callsTo('POST /api/commands/journal.draft.discard').length;
    await user.click(within(again).getByRole('button', { name: 'Später entscheiden' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/journal.draft.discard')).toHaveLength(before);
  });

  it('does not make a draft by itself when the person has a draft already, or the movement is not clear', async () => {
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [{ ...strongSuggestion, strong: false, step: 2, reasons: [{ code: 'amount_equal', amount: 120_00 }, { code: 'date_distance', days: 90 }] }] })), 'POST /api/commands/bank_transaction.match': () => ok(booked) }));
    const { dialog } = await openDialog();
    await within(dialog).findByRole('radio', { name: /Girokonto/u });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: /Entwurf erstellen/u })).toBeEnabled();
  });

  describe('the payment card above the action bar', () => {
    it('names the movement the rules choose beforehand, and "Andere Zahlung" opens the form without a draft', async () => {
      const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })), 'POST /api/commands/bank_transaction.match': () => ok(booked), 'POST /api/commands/receipt.book': () => ok({ entry: booked.entry, warnings: [] }) }));
      const user = userEvent.setup();
      renderApp('/receipts/r-1');
      await waitFor(() => expect(screen.getByTestId('payment-facts')).toHaveTextContent('12.05.2026 · 120,00 € · Papier Müller GmbH · PayPal'));
      expect(screen.getByTestId('payment-card')).toHaveAccessibleName('Zahlung');
      expect(screen.getByTestId('payment-reasons')).toHaveTextContent('Warum:');
      const card = screen.getByTestId('payment-card');
      expect(within(card).getByTestId('book')).toHaveTextContent(/^Buchen/u);
      expect(within(screen.getByRole('group', { name: 'Aktionen' })).queryByTestId('book')).toBeNull();
      // The card stands above the action bar, outside the form and outside the bar's group.
      expect(card.closest('form')).toBeNull();
      expect(card.nextElementSibling).toBe(screen.getByRole('group', { name: 'Aktionen' }));
      expect(screen.getAllByTestId('book')).toHaveLength(1);
      await user.click(screen.getByTestId('payment-other'));
      const dialog = await screen.findByRole('dialog');
      expect(await within(dialog).findByRole('button', { name: /Entwurf erstellen/u })).toBeEnabled();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(0);
      expect(api.callsTo('POST /api/commands/receipt.book')).toHaveLength(0);
    });

    it('shows no card when candidates exist but none is chosen, and puts "Buchen" in the action bar', async () => {
      const weak = { ...strongSuggestion, strong: false, step: 2, reasons: [{ code: 'amount_equal', amount: 120_00 }, { code: 'date_distance', days: 90 }] };
      mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [weak] })) }));
      renderApp('/receipts/r-1');
      const bar = await screen.findByRole('group', { name: 'Aktionen' });
      const book = await within(bar).findByTestId('book');
      expect(book).toHaveTextContent(/^Buchen\b(?! …)/u);
      expect(screen.queryByTestId('payment-card')).toBeNull();
      expect(screen.getAllByTestId('book')).toHaveLength(1);
    });

    it('opens the dialog at the preview from the button in the card when a movement is chosen beforehand', async () => {
      mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })), 'POST /api/commands/bank_transaction.match': () => ok(booked) }));
      const user = userEvent.setup();
      renderApp('/receipts/r-1');
      await waitFor(() => expect(screen.getByTestId('payment-facts')).toBeInTheDocument());
      await user.click(within(screen.getByTestId('payment-card')).getByTestId('book'));
      const dialog = await screen.findByRole('dialog');
      expect(await within(dialog).findByTestId('post-entry')).toBeInTheDocument();
    });

    it('shows no card when no movement was found', async () => {
      mockApi(routes());
      renderApp('/receipts/r-1');
      const bar = await screen.findByRole('group', { name: 'Aktionen' });
      await within(bar).findByTestId('book');
      expect(screen.queryByTestId('payment-card')).toBeNull();
    });

    it('shows no card while the form has unsaved input; the bar books', async () => {
      mockApi(routes());
      const user = userEvent.setup();
      renderApp('/receipts/r-1');
      const name = await screen.findByDisplayValue('Papier Müller GmbH');
      await user.type(name, 'x');
      expect(screen.queryByTestId('payment-card')).toBeNull();
      expect(within(screen.getByRole('group', { name: 'Aktionen' })).getByTestId('ready-and-book')).toBeEnabled();
    });
  });

  it('moves the keyboard to the movement that is chosen when the suggestions arrive, away from the option it stood on', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': async () => { await gate; return ok(answer({ suggestions: [strongSuggestion] })); } }));
    const { dialog } = await openDialog();
    expect(await within(dialog).findByTestId('book-payment-loading')).toBeInTheDocument();
    // Where the dialog puts the keyboard when it opens: the first option, which is not the chosen one.
    within(dialog).getByRole('radio', { name: /Andere Kontobewegung suchen/u }).focus();
    release();
    const radio = await within(dialog).findByRole('radio', { name: /Passt sehr wahrscheinlich/u });
    await waitFor(() => expect(radio).toHaveFocus());
    expect(radio).toBeChecked();
  });

  it('does not override a choice the person made when the suggestions arrive later', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': async () => { await gate; return ok(answer({ suggestions: [strongSuggestion] })); } }));
    const { user, dialog } = await openDialog();
    expect(await within(dialog).findByTestId('book-payment-loading')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Entwurf erstellen/u })).toBeDisabled();
    await user.click(await within(dialog).findByRole('radio', { name: /^Privat/u }));
    release();
    await within(dialog).findByRole('radio', { name: /Passt sehr wahrscheinlich/u });
    expect(within(dialog).getByRole('radio', { name: /^Privat/u })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Passt sehr wahrscheinlich/u })).not.toBeChecked();
  });

  it('lists the active bank accounts by name with the IBAN as a hint, and sends the id of the chosen one', async () => {
    const api = mockApi(routes({ 'POST /api/commands/receipt.book': () => ok({ entry: booked.entry, warnings: [] }) }));
    const { user, dialog } = await openDialog();
    const first = await within(dialog).findByRole('radio', { name: /Girokonto/u });
    expect(first).toBeChecked();
    expect(within(dialog).getByText('AT611904300234573201')).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: /Altes Konto/u })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: /^Bank/u })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /PayPal/u }));
    // movements up to 2026-05-20 are imported: the payment date (today) lies after them
    expect(within(dialog).getByTestId('book-account-hint')).toHaveTextContent('Für diesen Tag sind noch keine Kontobewegungen importiert');
    await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
    await within(dialog).findByTestId('post-entry');
    expect(api.callsTo('POST /api/commands/receipt.book')[0]?.body).toMatchObject({ id: 'r-1', paymentAccount: 'bank', bankAccountId: 'ba-2' });
  });

  it('says the account is imported through the payment day when no movement was chosen', async () => {
    const dated = { ...invoice, paymentHints: { alreadyPaid: true }, issueDate: '2026-05-03' };
    mockApi(routes({}, BANK_SCOPES, dated));
    const { user, dialog } = await openDialog();
    await user.click(await within(dialog).findByRole('radio', { name: /PayPal/u }));
    expect(within(dialog).getByTestId('book-account-hint')).toHaveTextContent('bis 20.05.2026 importiert');
  });

  it('says so when no open movement fits', async () => {
    mockApi(routes());
    const { dialog } = await openDialog();
    expect(await within(dialog).findByTestId('book-no-movement')).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Mit Kontobewegung' })).toBeInTheDocument();
  });

  it('checks one radio only when the search finds a suggested movement too, and Enter in the search sends nothing', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })),
        'POST /api/commands/bank_transaction.list': () => ok({ transactions: [movement('t-1')] }),
        'POST /api/commands/bank_transaction.match': () => ok(booked),
        'POST /api/commands/journal.draft.discard': () => ok({}),
      }),
    );
    const { dialog, user } = await openDialog();
    await user.click(await within(dialog).findByTestId('change-payment'));
    await user.click(await within(dialog).findByRole('radio', { name: /Andere Kontobewegung suchen/u }));
    const results = await within(dialog).findByTestId('book-search-results');
    await user.click(await within(results).findByRole('radio'));
    expect(within(results).getByRole('radio')).toBeChecked();
    expect(within(dialog).getAllByRole('radio', { checked: true })).toHaveLength(1);
    await user.type(within(dialog).getByRole('searchbox'), 'Papier{Enter}');
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1);
  });

  it('searches another movement and books on it', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.list': (call) => ok({ transactions: call.body.text === 'Müller' ? [movement('t-9', { counterpartyName: 'Müller Papier' }), movement('t-small', { openAmount: -50_00 })] : [], nextAfterId: null, accounts: [] }),
        'POST /api/commands/bank_transaction.match': () => ok(booked),
      }),
    );
    const { user, dialog } = await openDialog();
    await user.click(await within(dialog).findByRole('radio', { name: /Andere Kontobewegung suchen/u }));
    await user.type(within(dialog).getByLabelText(/Suche nach Name/u), 'Müller');
    const hit = await within(dialog).findByRole('radio', { name: /Müller Papier/u });
    // a movement with less open than the receipt is shown but cannot be chosen
    const small = await within(dialog).findByRole('radio', { name: /Offen sind nur/u });
    expect(small).toBeDisabled();
    await user.click(hit);
    expect(hit).toBeChecked();
    // the search stays open while one of its results is chosen
    expect(within(dialog).getByTestId('book-search')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
    await within(dialog).findByTestId('entry-payment');
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toMatchObject({ id: 't-9' });
    const search = api.callsTo('POST /api/commands/bank_transaction.list').at(-1)?.body;
    expect(search).toMatchObject({ state: 'open', direction: 'out', order: 'newest', limit: 20, text: 'Müller' });
  });

  it('falls back to the one generic bank without the right to read the bank', async () => {
    mockApi(routes({}, sessionView().scopes));
    const { dialog } = await openDialog();
    expect(within(dialog).getByRole('radio', { name: /^Bank/u })).toBeChecked();
    expect(within(dialog).queryByRole('group', { name: 'Passende Kontobewegungen' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: /Girokonto/u })).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Bezahlt am/u)).toBeInTheDocument();
  });

  it('works without movements when the query fails, with a quiet notice', async () => {
    mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => fail(500, 'internal_error', 'boom') }));
    const { dialog } = await openDialog();
    expect(await within(dialog).findByTestId('book-payment-failed')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Entwurf erstellen/u })).toBeEnabled();
  });

  it('settles a payment of several documents with the parts of the proposal', async () => {
    const group = { transaction: movement('t-g', { amount: -240_00, openAmount: -240_00 }), rule: 'numbers', sum: 240_00, ambiguous: false, strong: true, reasons: [{ code: 'number_in_remittance', number: 'ER-1' }], documents: [{ kind: 'receipt', id: 'r-1', number: 'ER-1', name: 'Papier Müller GmbH', openAmount: 120_00, date: '2026-05-03' }, { kind: 'receipt', id: 'r-2', number: 'ER-2', name: 'Papier Müller GmbH', openAmount: 120_00, date: '2026-05-04' }] };
    const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ collective: [group] })), 'POST /api/commands/bank_transaction.settle': () => ok(booked) }));
    const { user, dialog } = await openDialog();
    const radio = await within(dialog).findByRole('radio', { name: /Sammelzahlung/u });
    expect(radio).toBeChecked();
    expect(within(dialog).getByRole('list', { name: 'Dokumente der Sammelzahlung' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
    await within(dialog).findByTestId('entry-payment');
    expect(api.callsTo('POST /api/commands/bank_transaction.settle')[0]?.body).toEqual({ id: 't-g', parts: [{ receiptId: 'r-1' }, { receiptId: 'r-2' }] });
  });

  it('a foreign receipt booked on a movement asks for no paid amount and sends none', async () => {
    const usd = { ...receipt('r-usd', '2026-05-03', 'Software Inc', 'USD'), kind: 'invoice', paymentHints: {}, fx: null };
    const suggestion = { transaction: movement('t-usd', { amount: -92_00, openAmount: -92_00 }), step: 2, reasons: [{ code: 'number_in_remittance', number: 'ER-1' }], strong: false };
    const api = mockApi(
      routes(
        { 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [suggestion] })), 'POST /api/commands/fx_rate.find': () => ok({ rate: { currency: 'USD', date: '2026-05-03', source: 'ecb', rate: '1.10000000' } }), 'POST /api/commands/bank_transaction.match': () => ok(booked) },
        BANK_SCOPES,
        usd,
      ),
    );
    const { user, dialog } = await openDialog('/receipts/r-usd');
    expect(await within(dialog).findByLabelText(/Bezahlter Betrag/u)).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('radio', { name: /Papier Müller GmbH/u }));
    expect(within(dialog).queryByLabelText(/Bezahlter Betrag/u)).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('book-fx-from-movement')).toHaveTextContent('92,00');
    await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
    await within(dialog).findByTestId('entry-payment');
    const body = api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body;
    expect(body).toMatchObject({ id: 't-usd', target: { receiptId: 'r-usd' } });
    expect(JSON.stringify(body)).not.toContain('amount');
  });

  it('a movement whose text names the foreign amount is chosen beforehand and booked with the charges', async () => {
    const usd = { ...receipt('r-usd', '2026-02-20', 'Example Shop', 'USD'), kind: 'invoice', paymentHints: {}, fx: null, grossTotal: 50_00, netTotal: 50_00, taxTotal: 0 };
    const card = 'E-COMM 50,00 USD K1 20.02. 14:20 EXAMPLE SHOP SPESEN: 1,39 KURS: 1,25000';
    const reasons = [{ code: 'foreign_amount_in_remittance', amount: 50_00, currency: 'USD', rate: '1.25000', converted: 40_00 }, { code: 'date_in_remittance', date: '2026-02-20' }, { code: 'date_distance', days: 3 }];
    const suggestion = { transaction: movement('t-usd', { bookingDate: '2026-02-23', amount: -41_39, openAmount: -41_39, charges: 1_39, remittance: card }), step: 5, charges: 1_39, reasons, strong: true };
    const api = mockApi(
      routes(
        {
          'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [suggestion] })),
          'POST /api/commands/fx_rate.find': () => ok({ rate: { currency: 'USD', date: '2026-02-20', source: 'ecb', rate: '1.25000000' } }),
          'POST /api/commands/bank_transaction.match': () => ok(booked),
          'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [linked({ id: 't-usd', amount: -41_39, linkedAmount: -41_39, remittance: card })], bankAccounts: [bankPart({ amount: -41_39, linkedAmount: -41_39 })], movements: [{ accountId: 'a-fees', amount: 1_39 }] })),
        },
        BANK_SCOPES,
        usd,
      ),
    );
    const { dialog } = await openDialog('/receipts/r-usd');
    expect(await within(dialog).findByTestId('payment-document')).toHaveTextContent(/40,00\s€/u);
    expect(within(dialog).getByTestId('payment-part')).toHaveTextContent(/1,39\s€/u);
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toMatchObject({ id: 't-usd', target: { receiptId: 'r-usd', charges: { amount: 1_39 } } });
  });
  describe('charges of the bank, and what the preview says about the payment', () => {
    const doc = { ...invoice, grossTotal: 138_00, netTotal: 115_00, taxTotal: 23_00 };
    const abroad = movement('t-c', { amount: -140_30, openAmount: -140_30, charges: 2_30, remittance: 'E-COMM 138,00 SPESEN: 2,30' });
    const suggestion = { transaction: abroad, step: 1, charges: 2_30, strong: true, reasons: [{ code: 'number_in_remittance', number: 'ER-1' }, { code: 'amount_equal_with_charges', amount: 138_00, charges: 2_30, remaining: -140_30 }] };
    const withCharges = documents({
      settlement: true,
      bankTransactions: [linked({ id: 't-c', amount: -140_30, linkedAmount: -140_30, remittance: 'E-COMM 138,00 SPESEN: 2,30' })],
      bankAccounts: [bankPart({ amount: -140_30, linkedAmount: -140_30 })],
      movements: [{ accountId: 'a-fees', amount: 2_30 }],
    });
    const api = (extra: Record<string, Handler> = {}, scopes = BANK_SCOPES) =>
      mockApi(
        routes(
          {
            'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [suggestion] })),
            'POST /api/commands/bank_transaction.match': () => ok(booked),
            'POST /api/commands/journal.draft.discard': () => ok({}),
            'POST /api/commands/journal.documents': () => ok(withCharges),
            ...extra,
          },
          scopes,
          doc,
        ),
      );

    it('makes the draft with the charges, and the preview shows the split', async () => {
      const calls = api();
      const { dialog } = await openDialog();
      expect(await within(dialog).findByTestId('payment-document')).toHaveTextContent(/138,00\s€/u);
      expect(within(dialog).getByTestId('payment-part')).toHaveTextContent(/2,30\s€ · Bankspesen und Kontoführung/u);
      expect(within(dialog).getByText('Spesen')).toBeInTheDocument();
      expect(within(dialog).getByTestId('payment-text')).toHaveTextContent('SPESEN: 2,30');
      expect(within(dialog).queryByRole('alert')).toBeNull();
      expect(calls.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toMatchObject({ target: { receiptId: 'r-1', charges: { amount: 2_30 } } });
    });

    it('sends none when the checkbox is taken off', async () => {
      const calls = api();
      const { user, dialog } = await openDialog();
      await user.click(await within(dialog).findByTestId('change-payment'));
      const box = await within(dialog).findByRole('checkbox', { name: /Spesen der Bank mitbuchen: 2,30\s€/u });
      expect(box).toBeChecked();
      expect(within(dialog).queryByTestId('book-rest')).toBeNull();
      await user.click(box);
      expect(within(dialog).getByTestId('book-rest')).toHaveTextContent(/2,30\s€ offen/u);
      await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
      await within(dialog).findByTestId('post-entry');
      expect(calls.callsTo('POST /api/commands/bank_transaction.match')[1]?.body).not.toHaveProperty('target.charges');
    });

    it('offers and sends no charges without the right to write the books', async () => {
      const calls = api({}, BANK_SCOPES.filter((scope) => scope !== 'ledger:write'));
      const { user, dialog } = await openDialog();
      await user.click(await within(dialog).findByTestId('change-payment'));
      await within(dialog).findByRole('radio', { name: /Passt sehr wahrscheinlich/u });
      expect(within(dialog).queryByRole('checkbox', { name: /Spesen/u })).toBeNull();
      expect(calls.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).not.toHaveProperty('target.charges');
    });

    it('warns of a rest that stays open and does not call the payment clear', async () => {
      api({ 'POST /api/commands/journal.documents': () => ok(documents({ bankTransactions: [linked({ amount: -140_30, openAmount: -2_30 })] })) });
      const { dialog } = await openDialog();
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(/2,30\s€ dieser Kontobewegung bleiben offen/u);
      expect(dialog).not.toHaveTextContent('Die Zahlung ist eindeutig');
    });

    it('warns of a booking without a movement; the button discards the draft and opens the search', async () => {
      const bankless = documents({ bankTransactions: [], bankAccounts: [bankPart({ id: 'ba-1', name: 'Girokonto', linkedAmount: 0, lastBookingDate: '2026-05-20' })] });
      const calls = mockApi(
        routes({ 'POST /api/commands/receipt.book': () => ok({ entry: { ...booked.entry, entryDate: '2026-05-10' }, warnings: [] }), 'POST /api/commands/journal.draft.discard': () => ok({}), 'POST /api/commands/journal.documents': () => ok(bankless), 'POST /api/commands/bank_transaction.list': () => ok({ transactions: [], nextAfterId: null, accounts: [] }) }),
      );
      const { user, dialog } = await openDialog();
      await user.click(await within(dialog).findByRole('button', { name: /Entwurf erstellen/u }));
      const alert = await within(dialog).findByRole('alert');
      expect(alert).toHaveTextContent('Ohne Kontobewegung');
      expect(alert).toHaveTextContent('Diese Buchung liegt auf „Girokonto“ mit dem Datum 10.05.2026');
      expect(alert).toHaveTextContent('bis 20.05.2026 importiert. Steht die Zahlung schon auf dem Konto');
      await user.click(within(alert).getByRole('button', { name: 'Kontobewegung suchen' }));
      const field = await within(dialog).findByLabelText('Suche nach Name, Verwendungszweck, IBAN oder Betrag');
      await waitFor(() => expect(field).toHaveFocus());
      expect(within(dialog).getByRole('radio', { name: /Andere Kontobewegung suchen/u })).toBeChecked();
      expect(calls.callsTo('POST /api/commands/journal.draft.discard')[0]?.body).toMatchObject({ id: 'e-new' });
    });

    it('says when the movements may still be missing, as information', async () => {
      const bankless = documents({ bankTransactions: [], bankAccounts: [bankPart({ linkedAmount: 0, lastBookingDate: '2026-05-01' })] });
      mockApi(routes({ 'POST /api/commands/receipt.book': () => ok({ entry: { ...booked.entry, entryDate: '2026-05-10' }, warnings: [] }), 'POST /api/commands/journal.documents': () => ok(bankless) }));
      const { user, dialog } = await openDialog();
      await user.click(await within(dialog).findByRole('button', { name: /Entwurf erstellen/u }));
      expect(await within(dialog).findByTestId('payment-no-movement')).toHaveTextContent('erst bis 01.05.2026 importiert, die Zahlung kann also noch fehlen');
      expect(within(dialog).queryByRole('alert')).toBeNull();
    });
  });

  describe('the booking text', () => {
    const DEFAULT = 'Papier Müller GmbH DOC-r-1';

    it('is prefilled with supplier and number, labelled and described, and not sent while it is the default or blank', async () => {
      const api = mockApi(routes({ 'POST /api/commands/receipt.book': () => ok({ entry: booked.entry, warnings: [] }) }));
      const { user, dialog } = await openDialog();
      const field = await within(dialog).findByLabelText('Buchungstext (freiwillig)');
      expect(field).toHaveValue(DEFAULT);
      expect(field).toHaveAttribute('maxlength', '500');
      expect(field).toHaveAccessibleDescription(/Ist das Feld leer, gilt der vorgegebene Text/u);
      await user.clear(field);
      await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
      await within(dialog).findByTestId('post-entry');
      expect(api.callsTo('POST /api/commands/receipt.book')[0]?.body).not.toHaveProperty('description');
    });

    it('is sent trimmed with receipt.book once it was changed, and survives "discard the draft, back to the form"', async () => {
      const api = mockApi(routes({ 'POST /api/commands/receipt.book': () => ok({ entry: booked.entry, warnings: [] }), 'POST /api/commands/journal.draft.discard': () => ok({}) }));
      const { user, dialog } = await openDialog();
      const field = await within(dialog).findByLabelText('Buchungstext (freiwillig)');
      await user.clear(field);
      await user.type(field, '  Büropapier März ');
      await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
      await within(dialog).findByTestId('post-entry');
      expect(api.callsTo('POST /api/commands/receipt.book')[0]?.body).toMatchObject({ id: 'r-1', description: 'Büropapier März' });
      await user.click(within(dialog).getByRole('button', { name: /Entwurf verwerfen/u }));
      expect(await within(dialog).findByLabelText('Buchungstext (freiwillig)')).toHaveValue('  Büropapier März ');
    });

    it('goes to a single movement through bank_transaction.match', async () => {
      const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ suggestions: [strongSuggestion] })), 'POST /api/commands/bank_transaction.match': () => ok(booked), 'POST /api/commands/journal.draft.discard': () => ok({}) }));
      const { user, dialog } = await openDialog();
      // the draft is made by itself; "Zahlung ändern" gives the form back, where the text can be typed
      await user.click(await within(dialog).findByTestId('change-payment'));
      await within(dialog).findByRole('radio', { name: /Passt sehr wahrscheinlich/u });
      await user.type(within(dialog).getByLabelText('Buchungstext (freiwillig)'), ' neu');
      await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
      await within(dialog).findByTestId('entry-payment');
      expect(api.callsTo('POST /api/commands/bank_transaction.match')[1]?.body).toMatchObject({ id: 't-1', target: { receiptId: 'r-1', description: `${DEFAULT} neu` } });
    });

    it('is not offered for a payment of several documents, which says where its text comes from', async () => {
      const group = { transaction: movement('t-g', { amount: -240_00, openAmount: -240_00 }), rule: 'numbers', sum: 240_00, ambiguous: false, strong: true, reasons: [{ code: 'number_in_remittance', number: 'ER-1' }], documents: [{ kind: 'receipt', id: 'r-1', number: 'ER-1', name: 'Papier Müller GmbH', openAmount: 120_00, date: '2026-05-03' }, { kind: 'receipt', id: 'r-2', number: 'ER-2', name: 'Papier Müller GmbH', openAmount: 120_00, date: '2026-05-04' }] };
      const api = mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok(answer({ collective: [group] })), 'POST /api/commands/bank_transaction.settle': () => ok(booked) }));
      const { user, dialog } = await openDialog();
      await within(dialog).findByRole('radio', { name: /Sammelzahlung/u });
      expect(within(dialog).queryByLabelText('Buchungstext (freiwillig)')).not.toBeInTheDocument();
      expect(within(dialog).getByTestId('book-text-collective')).toHaveTextContent('von der Kontobewegung');
      await user.click(within(dialog).getByRole('button', { name: /Entwurf erstellen/u }));
      await within(dialog).findByTestId('entry-payment');
      expect(JSON.stringify(api.callsTo('POST /api/commands/bank_transaction.settle')[0]?.body)).not.toContain('description');
    });
  });
});

describe('fewer clicks: "Buchen" marks ready and opens the booking, "Buchen und weiter" posts and goes on', () => {
  const noAssets = { status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } };
  const derived = { lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true };

  it('the primary button saves nothing it need not, marks the receipt ready and opens the dialog', async () => {
    const review = { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), status: 'needs_review' };
    const ready = { ...review, status: 'ready' };
    let current = review;
    const api = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(current),
        'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/receipt.mark_ready': () => {
          current = ready;
          return ok(ready);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    // "Als bereit markieren" stays, but is not the primary button
    expect((await screen.findByTestId('mark-ready')).className).not.toContain('btn-primary');
    await user.click(await screen.findByTestId('ready-and-book'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /buchen/iu })).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/receipt.mark_ready')).toHaveLength(1);
  });

  it('does not open the dialog when the rule of ADR-0020 booked the receipt by itself', async () => {
    const review = { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), status: 'needs_review' };
    const booked = { ...review, status: 'booked', autoBooked: { booked: [{ transactionId: 't-1', entryId: 'e-1' }], refused: 0 } };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(review),
        'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/receipt.mark_ready': () => ok(booked),
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: { id: 't-1', bookingDate: '2026-04-01', bankAccountId: 'ba-1' } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('ready-and-book'));
    expect(await screen.findByTestId('auto-booked-notice')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('"Buchen und weiter" posts and goes to the next receipt, which says what was booked; "Nur buchen" stays on the done step', async () => {
    const r1 = { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), journalEntryId: 'e-draft', entries: [{ id: 'e-draft', status: 'draft', entryDate: '2026-04-01', sequenceNo: null }] };
    const r2 = { ...receipt('r-2', '2026-05-15', 'Beta GmbH'), status: 'needs_review' };
    const posted = { ...ENTRY, id: 'e-draft', status: 'posted', sequenceNo: 77 };
    const api = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': (call) => ok(call.body.id === 'r-2' ? r2 : r1),
        'POST /api/commands/receipt.list': () => ok({ receipts: [r1, r2] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/journal.get': () => ok({ ...ENTRY, id: 'e-draft', status: 'draft' }),
        'POST /api/commands/journal.post': () => ok(posted),
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/receipts/r-1');
    expect(await screen.findByRole('link', { name: '‹ Belege' })).toHaveAttribute('href', expect.stringContaining('status=drafted'));
    await user.click(await screen.findByTestId('open-draft'));
    const dialog = await screen.findByRole('dialog');
    const primary = await within(dialog).findByTestId('post-entry');
    expect(primary).toHaveTextContent('Buchen und weiter');
    expect(within(dialog).getByTestId('post-only')).toHaveTextContent('Nur buchen');
    await user.click(primary);
    await waitFor(() => expect(history.location.pathname).toBe('/receipts/r-2'));
    expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1);
    expect(await screen.findByTestId('just-booked')).toHaveTextContent('Der vorige Beleg (Alpha GmbH) wurde gebucht, Buchung Nr. 77.');
    expect(screen.getByTestId('just-booked-link')).toBeInTheDocument();
  });

  it('the note stays on the page it was left for, and "Nächster Beleg" moves on instead of back to the oldest', async () => {
    const r1 = { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), journalEntryId: 'e-draft', entries: [{ id: 'e-draft', status: 'draft', entryDate: '2026-04-01', sequenceNo: null }] };
    const r2 = { ...receipt('r-2', '2026-05-15', 'Beta GmbH'), status: 'needs_review' };
    const r3 = { ...receipt('r-3', '2026-06-15', 'Gamma GmbH'), status: 'needs_review' };
    const posted = { ...ENTRY, id: 'e-draft', status: 'posted', sequenceNo: 77 };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': (call) => ok(call.body.id === 'r-2' ? r2 : call.body.id === 'r-3' ? r3 : r1),
        'POST /api/commands/receipt.list': (call) => ok({ receipts: call.body.status === 'needs_review' ? [r1, r2, r3] : [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/journal.get': () => ok({ ...ENTRY, id: 'e-draft', status: 'draft' }),
        'POST /api/commands/journal.post': () => ok(posted),
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('open-draft'));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByTestId('post-entry'));
    await waitFor(() => expect(history.location.pathname).toBe('/receipts/r-2'));
    expect(await screen.findByTestId('just-booked')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const next = await screen.findByTestId('next');
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);
    await waitFor(() => expect(history.location.pathname).toBe('/receipts/r-3'));
    expect(await screen.findByText('Gamma GmbH', { exact: false })).toBeInTheDocument();
    expect(screen.queryByTestId('just-booked')).not.toBeInTheDocument();
  });

  it('"Nur buchen" posts and shows the done step', async () => {
    const r1 = { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), journalEntryId: 'e-draft', entries: [{ id: 'e-draft', status: 'draft', entryDate: '2026-04-01', sequenceNo: null }] };
    const r2 = { ...receipt('r-2', '2026-05-15', 'Beta GmbH'), status: 'needs_review' };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': (call) => ok(call.body.id === 'r-2' ? r2 : r1),
        'POST /api/commands/receipt.list': () => ok({ receipts: [r1, r2] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/journal.get': () => ok({ ...ENTRY, id: 'e-draft', status: 'draft' }),
        'POST /api/commands/journal.post': () => ok({ ...ENTRY, id: 'e-draft', status: 'posted', sequenceNo: 78 }),
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('open-draft'));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByTestId('post-only'));
    expect(await within(dialog).findByTestId('next-receipt')).toBeInTheDocument();
    expect(history.location.pathname).toBe('/receipts/r-1');
  });

  it.each([
    ['only receipts that are ready wait: the next of them', 'post-entry', ['r-1', 'r-2'], '/receipts/r-2'],
    ['"Nur buchen", then "Nächster Beleg": the next one that is ready', 'post-only', ['r-1', 'r-2'], '/receipts/r-2'],
    ['nothing waits: the done step leads to the list', 'post-entry', ['r-1'], '/receipts'],
  ])('booking a receipt that is ready, %s', async (_, button, ids, target) => {
    const all = [
      { ...receipt('r-1', '2026-04-01', 'Alpha GmbH'), journalEntryId: 'e-draft', entries: [{ id: 'e-draft', status: 'draft', entryDate: '2026-04-01', sequenceNo: null }] },
      receipt('r-2', '2026-05-15', 'Beta GmbH'),
    ].filter((entry) => ids.includes(entry.id));
    let posted = false;
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': (call) => ok(all.find((entry) => entry.id === call.body.id)),
        // The booked receipt leaves the list of those that are ready.
        'POST /api/commands/receipt.list': (call) => ok({ receipts: call.body.status === 'ready' ? all.filter((entry) => !(posted && entry.id === 'r-1')) : [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok(derived),
        'POST /api/commands/asset.classes': () => noAssets,
        'POST /api/commands/journal.get': () => ok({ ...ENTRY, id: 'e-draft', status: 'draft' }),
        'POST /api/commands/journal.post': () => {
          posted = true;
          return ok({ ...ENTRY, id: 'e-draft', status: 'posted', sequenceNo: 79 });
        },
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/receipts/r-1');
    if (ids.length > 1) await screen.findByTestId('next');
    await user.click(await screen.findByTestId('open-draft'));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByTestId(button));
    if (button === 'post-only') await user.click(await within(dialog).findByTestId('next-receipt'));
    if (ids.length === 1) await user.click(await within(dialog).findByTestId('to-receipts'));
    await waitFor(() => expect(history.location.pathname).toBe(target));
  });
});
