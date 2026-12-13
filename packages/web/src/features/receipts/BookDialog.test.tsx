import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, fail, mockApi, ok, signedInRoutes } from '../../test/mockApi';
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
