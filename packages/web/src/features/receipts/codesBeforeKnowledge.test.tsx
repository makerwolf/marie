import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const CODES = [{ key: 'AT:vat.standard', direction: 'both', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2025-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }];
const KNOWN = { knownFrom: '2025-01-01', knownUntil: '2027-12-31' };
const DERIVED = { lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true };

const receipt = (issueDate: string, entries: unknown[] = [], journalEntryId: string | null = null) => ({
  id: 'r-1', origin: 'capture', kind: 'invoice', direction: 'expense', status: 'ready', supplierName: 'Alt GmbH', supplierVatId: null, documentNumber: 'A-1', issueDate,
  serviceDateFrom: null, serviceDateTo: null, dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, paymentHints: {}, rejectedReason: null,
  reviewedAt: null, reviewedBy: null, createdAt: '2026-12-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId, fx: null, files: [], entries, checks: [], extraction: null,
  lines: [{ position: 0, description: 'x', accountId: null, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }],
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
});

function setUp(detail: unknown, extra: Record<string, () => ReturnType<typeof ok>> = {}) {
  const listOn: string[] = [];
  const deriveOn: string[] = [];
  const booked: Array<Record<string, unknown>> = [];
  mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.get': () => ok(detail),
      'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
      'POST /api/commands/tax_code.list': (call) => {
        listOn.push(call.body.on);
        const known = call.body.on >= KNOWN.knownFrom && call.body.on <= KNOWN.knownUntil;
        return ok({ ...KNOWN, codes: known ? CODES : [] });
      },
      'POST /api/commands/receipt.derive_amounts': (call) => {
        deriveOn.push(call.body.on);
        return ok(DERIVED);
      },
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/receipt.book': (call) => {
        booked.push(call.body);
        return ok({ entry: { ...ENTRY, id: 'e-1', status: 'draft' }, warnings: [] });
      },
      ...extra,
    }),
  );
  return { listOn, deriveOn, booked };
}

describe('a receipt dated before what the country module knows', () => {
  it('shows the codes of the first known day, says why, and names the stored code', async () => {
    const seen = setUp(receipt('2024-02-01'));
    renderApp('/receipts/r-1');
    expect(await screen.findByTestId('tax-code-substitute')).toHaveTextContent('Das Belegdatum liegt vor dem 01.01.2025. MARIE kennt die Steuercodes erst ab dann und nimmt sie für den Zahltag.');
    expect(await screen.findByRole('option', { name: '20 % Normalsteuersatz' })).toBeInTheDocument();
    expect(screen.getByLabelText('Steuercode')).toHaveDisplayValue('20 % Normalsteuersatz');
    expect(seen.listOn).toContain('2025-01-01');
    await waitFor(() => expect(seen.deriveOn).toContain('2025-01-01'));
    expect(seen.deriveOn).not.toContain('2024-02-01');
  });

  it('takes the date of the booking draft, and calls it the provisional payment date', async () => {
    const seen = setUp(receipt('2024-02-01', [{ id: 'e-1', entryDate: '2025-01-29', status: 'draft', sequenceNo: null, reversesEntryId: null }], 'e-1'));
    renderApp('/receipts/r-1');
    expect(await screen.findByTestId('payment-date')).toHaveTextContent('Vorläufiges Zahlungsdatum: 29.01.2025');
    await waitFor(() => expect(seen.listOn).toContain('2025-01-29'));
    await waitFor(() => expect(seen.deriveOn).toContain('2025-01-29'));
  });

  it('calls the date of a posted booking the payment date, and shows none for a reversed one', async () => {
    setUp(receipt('2024-02-01', [{ id: 'e-1', entryDate: '2025-01-29', status: 'posted', sequenceNo: 3, reversesEntryId: null }], 'e-1'));
    const first = renderApp('/receipts/r-1');
    expect(await screen.findByTestId('payment-date')).toHaveTextContent(/^\s*·\s*Zahlungsdatum: 29\.01\.2025$/u);
    first.unmount();
    setUp(
      receipt('2024-02-01', [
        { id: 'e-1', entryDate: '2025-01-29', status: 'posted', sequenceNo: 3, reversesEntryId: null },
        { id: 'e-2', entryDate: '2025-01-30', status: 'posted', sequenceNo: 4, reversesEntryId: 'e-1' },
      ]),
    );
    renderApp('/receipts/r-1');
    await screen.findByDisplayValue('Alt GmbH');
    expect(screen.queryByTestId('payment-date')).toBeNull();
  });

  it('says that no codes are known for a date after the module\'s range', async () => {
    setUp(receipt('2028-03-01'));
    renderApp('/receipts/r-1');
    expect(await screen.findByTestId('tax-code-outside')).toHaveTextContent('Für den 01.03.2028 kennt MARIE keine Steuercodes.');
    expect(screen.queryByTestId('tax-code-substitute')).toBeNull();
  });

  it('books it by the payment date: no supply date asked or sent', async () => {
    const seen = setUp(receipt('2024-02-01'));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('book-rate-by-payment')).toHaveTextContent('Das Belegdatum liegt vor dem 01.01.2025.');
    expect(within(dialog).queryByLabelText(/Leistungsdatum|Lieferdatum/u)).toBeNull();
    const paid = within(dialog).getByLabelText(/Bezahlt am/u);
    await user.clear(paid);
    await user.type(paid, '29.01.2025');
    await user.click(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' }));
    await waitFor(() => expect(seen.booked).toHaveLength(1));
    expect(seen.booked[0]).toMatchObject({ id: 'r-1', paymentDate: '2025-01-29', rateByPaymentDate: true });
    expect(seen.booked[0]).not.toHaveProperty('supplyDate');
  });

  it('offers no booking for a payment day before what is known', async () => {
    const seen = setUp(receipt('2024-02-01'));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    const paid = await within(dialog).findByLabelText(/Bezahlt am/u);
    await user.clear(paid);
    await user.type(paid, '15.12.2024');
    expect(await within(dialog).findByTestId('book-payment-unknown')).toHaveTextContent('Für den 15.12.2024 kennt MARIE keine Steuercodes.');
    expect(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' })).toBeDisabled();
    expect(seen.booked).toHaveLength(0);
  });

  it('keeps the supply date for a receipt the module knows', async () => {
    const seen = setUp(receipt('2026-03-10'));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByTestId('book-rate-by-payment')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' }));
    await waitFor(() => expect(seen.booked).toHaveLength(1));
    expect(seen.booked[0]).toMatchObject({ supplyDate: '2026-03-10' });
    expect(seen.booked[0]).not.toHaveProperty('rateByPaymentDate');
  });
});
