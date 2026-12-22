/** The payment difference of a receipt: kept apart from the lines of the document, entered on the review page, taken over from a movement. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from '../../i18n/translator';
import { ACCOUNTS, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { reasonText } from '../bank/Matching';
import { checksByField, formFromReceipt, toDeriveInput, toUpdateInput, type Derived } from './reviewForm';
import type { ReceiptDetail } from './receiptModel';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.clear();
});

const FEES = { ...ACCOUNTS[0], id: 'a-fees', key: 'at:ea.bank_fees', name: 'Spesen des Geldverkehrs', defaultTaxCode: 'AT:vat.input.none' };
const CODE = { direction: 'input', inputDeductible: true, validFrom: '2026-01-01', validUntil: null };
const CODES = [
  { ...CODE, key: 'AT:vat.standard', category: 'taxable', rateBp: 2000, labels: { 'de-AT': '20 %' } },
  { ...CODE, key: 'AT:vat.input.none', category: 'exempt', rateBp: 0, labels: { 'de-AT': 'Ohne Vorsteuer' } },
  { ...CODE, key: 'AT:vat.rc', category: 'reverse_charge', rateBp: 2000, labels: { 'de-AT': 'Reverse Charge' } },
];

const line = (extra: Record<string, unknown> = {}) => ({ position: 1, description: 'Papier', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null, paymentDifference: false, ...extra });
const DIFFERENCE = line({ position: 2, description: 'Zahlungsdifferenz', accountId: 'a-fees', taxCodeKey: 'AT:vat.input.none', net: 2, tax: 0, paymentDifference: true });

function receipt(overrides: Record<string, unknown> = {}): ReceiptDetail {
  return {
    id: 'r-1', origin: 'capture', kind: 'invoice', direction: 'expense', status: 'ready', supplierName: 'Papier Müller GmbH', supplierVatId: null, documentNumber: 'ER-1',
    issueDate: '2026-05-03', serviceDateFrom: null, serviceDateTo: null, dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, paidTotal: 120_00,
    paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-12-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null,
    files: [], entries: [], checks: [], lines: [line()], extraction: null, extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided', jobRunning: false },
    ...overrides,
  } as unknown as ReceiptDetail;
}

const format = { amount: (minor: number) => (minor / 100).toFixed(2).replace('.', ','), percentBp: (bp: number) => String(bp / 100) };
const RESULT = { blank: false, complete: true, errors: {}, rateBp: 2000, net: 100_00, tax: 20_00, gross: 120_00, snappedFromBp: null, derived: [], codeRateBp: 2000 };
const DERIVED = { lines: [RESULT], sums: { net: 100_00, tax: 20_00, gross: 120_00 }, totals: { net: 100_00, tax: 20_00, gross: 120_00 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true } as unknown as Derived;
const options = { currency: 'EUR', accountName: () => undefined };

describe('the difference line in the review form', () => {
  const stored = receipt({ paidTotal: 120_02, lines: [line(), DIFFERENCE] });

  it('is kept apart from the lines of the document and left out of the calculation', () => {
    const form = formFromReceipt(stored, format);
    expect(form.lines).toHaveLength(1);
    expect(form.override.open).toBe(false);
    expect(form.difference).toEqual({ paid: '120,02', accountId: 'a-fees', taxCodeKey: 'AT:vat.input.none', description: 'Zahlungsdifferenz' });
    expect(toDeriveInput(form, '2026-05-03').lines).toHaveLength(1);
  });

  it('is saved as it was, with the document totals without it', () => {
    const built = toUpdateInput('r-1', formFromReceipt(stored, format), DERIVED, options);
    if ('problems' in built) throw new Error(JSON.stringify(built.problems));
    expect(built.input).toMatchObject({ netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00 });
    expect(built.input.lines?.[1]).toMatchObject({ net: 2, tax: 0, accountId: 'a-fees', taxCodeKey: 'AT:vat.input.none', paymentDifference: true });
    expect(built.input.lines).toHaveLength(2);
  });

  it('is left out when the amount paid equals the document, and refused without an amount', () => {
    const form = formFromReceipt(stored, format);
    const equal = toUpdateInput('r-1', { ...form, difference: { ...form.difference!, paid: '120,00' } }, DERIVED, options);
    expect('input' in equal && equal.input.lines).toHaveLength(1);
    expect(toUpdateInput('r-1', { ...form, difference: { ...form.difference!, paid: '' } }, DERIVED, options)).toEqual({ problems: { difference: 'payDiff.error.required' } });
  });

  it('keeps the checks of the other lines at their lines when the difference is stored first', () => {
    const fields = checksByField([{ code: 'line_missing_account', severity: 'error', message: '', line: 1 }, { code: 'line_zero_net', severity: 'error', message: '', line: 2 }], 1);
    expect(Object.keys(fields)).toEqual(['difference', 'line.0.amount']);
  });

  it('words the reason of a nearly equal amount in both directions', () => {
    const i18n = createTranslator('de-AT');
    expect(reasonText(i18n, { code: 'amount_near', open: 120_00, remaining: 120_02, difference: 2 }, 'EUR')).toMatch(/0,02\s€ mehr abgebucht/u);
    expect(reasonText(i18n, { code: 'amount_near', open: 120_00, remaining: 119_98, difference: -2 }, 'EUR')).toMatch(/0,02\s€ weniger abgebucht/u);
  });
});

const movement = (openAmount: number) => ({ id: 't-1', bankAccountId: 'ba-1', bookingDate: '2026-05-05', amount: -openAmount, openAmount: -openAmount, currency: 'EUR', counterpartyName: 'Papier Müller GmbH', counterpartyIban: null, remittance: 'Papier' });
const near = { transaction: movement(120_02), step: 6, strong: false, reasons: [{ code: 'amount_near', open: 120_00, remaining: 120_02, difference: 2 }] };

function routes(doc: ReceiptDetail, suggestions: unknown[] = [], extra: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: [...sessionView().scopes, 'bank:read', 'bank:write'] })),
    'POST /api/commands/receipt.get': () => ok(doc),
    'POST /api/commands/receipt.list': () => ok({ receipts: [doc] }),
    'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
    'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    'POST /api/commands/account.list': () => ok({ accounts: [...ACCOUNTS, FEES] }),
    'POST /api/commands/tax_code.list': () => ok({ codes: CODES }),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [{ id: 'ba-1', name: 'Girokonto', iban: null, currency: 'EUR', ledgerAccountId: 'l-1', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' }] }),
    'POST /api/commands/bank_transaction.suggest_for_receipt': () => ok({ suggestions, collective: [], accounts: [], cut: false }),
    ...extra,
  });
}

const block = () => within(screen.getByTestId('payment-difference'));

describe('the block "Zahlung weicht vom Beleg ab"', () => {
  it('takes the paid amount, says the effect, preselects a code without tax and saves the line', async () => {
    globalThis.localStorage.setItem('marie.paymentDifference.category.org-1', 'a-fees');
    const api = mockApi(routes(receipt(), [], { 'POST /api/commands/receipt.update': () => ok(receipt({ status: 'needs_review', paidTotal: 120_02, lines: [line(), DIFFERENCE] })) }));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('payment-difference-open'));
    await user.type(block().getByLabelText('Tatsächlich bezahlt'), '120,02');
    expect(block().getByTestId('difference-effect')).toHaveTextContent(/0,02\s€ mehr als der Beleg ausweist/u);
    await waitFor(() => expect(block().getByLabelText('Kategorie der Differenz')).toHaveValue('Spesen des Geldverkehrs'));
    // one code carries no tax: no select
    expect(block().queryByLabelText('Steuercode')).toBeNull();
    expect(screen.getByTestId('paid-total')).toHaveTextContent(/Bezahlt: 120,02\s€/u);
    await user.click(screen.getByTestId('save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    const body = api.callsTo('POST /api/commands/receipt.update')[0]?.body;
    expect(body.grossTotal).toBe(120_00);
    expect(body.lines[1]).toMatchObject({ net: 2, tax: 0, accountId: 'a-fees', taxCodeKey: 'AT:vat.input.none', paymentDifference: true, description: 'Zahlungsdifferenz' });
  });

  it('says when the amounts are equal, warns about large and negative differences, and can be removed', async () => {
    mockApi(routes(receipt()));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('payment-difference-open'));
    const paid = block().getByLabelText('Tatsächlich bezahlt');
    await user.type(paid, '120,00');
    await waitFor(() => expect(block().getByTestId('difference-effect')).toHaveTextContent('keine Differenz'));
    await user.clear(paid);
    await user.type(paid, '150,00');
    expect(block().getByTestId('difference-large')).toBeInTheDocument();
    await user.clear(paid);
    await user.type(paid, '119,00');
    expect(block().getByTestId('difference-negative')).toBeInTheDocument();
    await user.click(block().getByTestId('payment-difference-remove'));
    expect(screen.queryByTestId('payment-difference')).toBeNull();
  });

  it('is one line of text on a booked receipt', async () => {
    mockApi(routes(receipt({ status: 'booked', paidTotal: 120_02, lines: [line(), DIFFERENCE] })));
    renderApp('/receipts/r-1');
    await waitFor(() => expect(screen.getByTestId('payment-difference')).toHaveTextContent(/0,02\s€ mehr als der Beleg ausweist \(Kategorie Spesen des Geldverkehrs\)/u));
    expect(screen.queryByLabelText('Tatsächlich bezahlt')).toBeNull();
  });

  it('opens from ?paid= and takes the parameter out of the address', async () => {
    mockApi(routes(receipt()));
    const { history } = renderApp('/receipts/r-1?paid=12002');
    await waitFor(() => expect(screen.getByLabelText('Tatsächlich bezahlt')).toHaveValue('120,02'));
    await waitFor(() => expect(history.location.search).toBe(''));
  });

  it('ignores ?paid= where no difference is allowed', async () => {
    mockApi(routes(receipt({ kind: 'credit_note' })));
    const { history } = renderApp('/receipts/r-1?paid=12002');
    await waitFor(() => expect(history.location.search).toBe(''));
    expect(screen.queryByTestId('payment-difference')).toBeNull();
    expect(screen.queryByTestId('payment-difference-open')).toBeNull();
  });

  it('shows a movement a few cents off in the payment card, chooses nothing, and takes the difference over', async () => {
    const api = mockApi(routes(receipt(), [near]));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    const card = await screen.findByTestId('payment-card');
    expect(card).toHaveTextContent(/0,02\s€ mehr abgebucht/u);
    expect(within(card).queryByTestId('book')).toBeNull();
    // "Buchen" stays in the bar and opens the form of the dialog: no draft is made and the movement is not chosen
    await user.click(within(screen.getByRole('group', { name: 'Aktionen' })).getByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    const radio = await within(dialog).findByRole('radio', { name: /Papier Müller/u });
    expect(radio.closest('label')).toHaveTextContent(/0,02\s€ mehr abgebucht/u);
    expect(radio).not.toBeChecked();
    await user.click(radio);
    expect(within(dialog).getByTestId('book-rest')).toHaveTextContent(/bleiben 0,02\s€ offen/u);
    expect(within(dialog).getAllByTestId('book-take-difference')).toHaveLength(1);
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(0);
    await user.click(within(dialog).getByTestId('book-take-difference'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('Tatsächlich bezahlt')).toHaveValue('120,02'));
    await waitFor(() => expect(screen.getByLabelText('Tatsächlich bezahlt')).toHaveFocus());
  });

  it('takes the difference over from the card itself', async () => {
    mockApi(routes(receipt(), [near]));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('payment-difference-take'));
    expect(screen.getByLabelText('Tatsächlich bezahlt')).toHaveValue('120,02');
    expect(screen.queryByTestId('payment-card')).toBeNull();
  });
});
