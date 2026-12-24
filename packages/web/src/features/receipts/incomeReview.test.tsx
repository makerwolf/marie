import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { ACCOUNTS, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import type { ReceiptDetail } from './receiptModel';
import { ReviewFields } from './ReviewFields';

afterEach(() => vi.unstubAllGlobals());

function receipt(overrides: Record<string, unknown> = {}): ReceiptDetail {
  return {
    id: 'r-in',
    status: 'needs_review',
    origin: 'capture',
    kind: 'self_billing',
    direction: 'income',
    supplierName: 'Plattform Ltd',
    supplierVatId: null,
    documentNumber: 'GS-1',
    issueDate: '2026-03-15',
    serviceDateFrom: null,
    serviceDateTo: null,
    dueDate: null,
    currency: 'EUR',
    netTotal: 10_000,
    taxTotal: 2000,
    grossTotal: 12_000,
    paymentHints: {},
    rejectedReason: null,
    reviewedAt: null,
    reviewedBy: null,
    createdAt: '2026-12-02T10:00:00Z',
    createdBy: { type: 'user', id: 'u-1' },
    journalEntryId: null,
    fx: null,
    files: [],
    lines: [{ position: 0, description: 'Auszahlung', accountId: null, taxCodeKey: null, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false }],
    entries: [],
    extraction: null,
    checks: [],
    extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
    ...overrides,
  } as unknown as ReceiptDetail;
}

const DERIVED = {
  lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000, snappedFromBp: null, derived: [], codeRateBp: null }],
  sums: { net: 10_000, tax: 2000, gross: 12_000 },
  totals: { net: 10_000, tax: 2000, gross: 12_000 },
  overrideDiff: { net: 0, tax: 0, gross: 0 },
  overrideErrors: {},
  warnings: [],
  ok: true,
};

const INCOME_ACCOUNT = { ...ACCOUNTS[0], id: 'a-inc', key: 'at:ea.revenue_services', name: 'Erlöse aus Dienstleistungen', kind: 'income' };
const CODES = [
  { key: 'AT:vat.standard', direction: 'both', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
  { key: 'AT:vat.input.non_deductible', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: false, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Nicht abzugsfähig', en: 'Not deductible' } },
  { key: 'AT:vat.out_of_scope.no_supply', direction: 'output', category: 'outside_scope', rateBp: 0, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Nicht steuerbar – kein Leistungsaustausch', en: 'Outside the scope – no supply' } },
];

function show(detail: ReceiptDetail, handlers: Record<string, () => unknown> = {}, onDirtyChange: (dirty: boolean) => void = () => undefined) {
  const api = mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/account.list': () => ok({ accounts: [...ACCOUNTS, INCOME_ACCOUNT] }),
      'POST /api/commands/tax_code.list': () => ok({ codes: CODES }),
      ...handlers,
    }),
  );
  const client: QueryClient = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  renderIn(<ReviewFields receipt={detail} onDirtyChange={onDirtyChange} onApi={() => undefined} onBook={() => undefined} />, { client });
  return api;
}

describe('the review of an income receipt (ADR-0045)', () => {
  it('offers the kinds of income, names the issuer, and notes what MARIE does not check for a credit note in place of an invoice', async () => {
    show(receipt());
    const kind = await screen.findByLabelText('Art des Belegs');
    expect(within(kind).getAllByRole('option').map((option) => option.textContent)).toEqual(['Gutschrift statt Rechnung', 'Sonstiges Einnahmedokument']);
    expect(screen.getByLabelText('Aussteller')).toHaveValue('Plattform Ltd');
    expect(screen.getByLabelText('UID-Nummer des Ausstellers')).toBeInTheDocument();
    expect(screen.queryByLabelText('Lieferant')).not.toBeInTheDocument();
    // the note stands behind the "i" of the field, and goes with the kind
    expect(kind).toHaveAccessibleDescription(/§ 11 Abs 7 und 8 UStG/u);
    const info = screen.getByRole('button', { name: 'Erklärung zu: Art des Belegs' });
    expect(info).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(info);
    expect(document.querySelector('.info-tip-bubble')).toHaveTextContent('MARIE prüft nicht');
    await userEvent.selectOptions(kind, 'other');
    expect(screen.queryByRole('button', { name: 'Erklärung zu: Art des Belegs' })).not.toBeInTheDocument();
    expect(kind).not.toHaveAccessibleDescription();
    expect(screen.getByTestId('direction-value')).toHaveTextContent('Einnahme');
  });

  it('keeps the kinds, the label and no note for an expense; offers the choice of the other direction', async () => {
    show(receipt({ direction: 'expense', kind: 'invoice' }));
    const kind = await screen.findByLabelText('Art des Belegs');
    expect(within(kind).getAllByRole('option').map((option) => option.textContent)).toEqual(['Rechnung', 'Kassabon', 'Gutschrift', 'Sonstiger Beleg']);
    expect(screen.getByLabelText('Lieferant')).toBeInTheDocument();
    expect(screen.queryByText(/§ 11 Abs 7 und 8 UStG/u)).not.toBeInTheDocument();
    expect(screen.getByTestId('direction-change')).toHaveTextContent('Als Einnahme behandeln');
  });

  it('offers income categories and output tax codes only, and no asset choice', async () => {
    const user = userEvent.setup();
    show(receipt());
    const category = await screen.findByRole('combobox', { name: /Kategorie/u });
    await user.click(category);
    expect(await screen.findByRole('option', { name: 'Erlöse aus Dienstleistungen' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Werbung und Marketing' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    const code = screen.getByRole('combobox', { name: /Steuercode/u });
    await user.click(code);
    expect(await screen.findByRole('option', { name: /Normalsteuersatz/u })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /kein Leistungsaustausch/u })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Nicht abzugsfähig/u })).not.toBeInTheDocument();
    expect(screen.queryByText(/Anlage/u)).not.toBeInTheDocument();
  });

  it('says in one sentence that categories and tax codes are cleared, then changes only the direction', async () => {
    const user = userEvent.setup();
    const api = show(receipt(), { 'POST /api/commands/receipt.update': () => ok(receipt({ direction: 'expense', kind: 'invoice' })) });
    await user.click(await screen.findByTestId('direction-change'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Kategorie und Steuercode aller Zeilen gelöscht/u)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('direction-confirm'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.update')[0]?.body).toEqual({ id: 'r-in', direction: 'expense' });
  });

  it('refuses to change the direction while there is unsaved input', async () => {
    const user = userEvent.setup();
    show(receipt());
    await user.type(await screen.findByLabelText('Aussteller'), ' X');
    expect(screen.queryByTestId('direction-change')).not.toBeInTheDocument();
    expect(screen.getByText(/Speichern Sie zuerst Ihre Änderungen/u)).toBeInTheDocument();
  });

  it('shows the sentences of the checks of an income receipt', async () => {
    show(
      receipt({
        checks: [
          { code: 'line_account_not_income', severity: 'error', message: 'x', line: 1 },
          { code: 'line_tax_code_not_output', severity: 'error', message: 'x', line: 1 },
        ],
      }),
    );
    expect(await screen.findByText('Zeile 1: Bei einer Einnahme muss die Kategorie eine Einnahmenkategorie sein.')).toBeInTheDocument();
    expect(screen.getByText('Zeile 1: Dieser Steuercode gilt nur für Ausgaben. Wählen Sie einen Steuercode für Einnahmen.')).toBeInTheDocument();
  });
});
