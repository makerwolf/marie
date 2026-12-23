import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { ACCOUNTS, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import type { ReceiptDetail } from './receiptModel';
import { ReviewFields } from './ReviewFields';

afterEach(() => vi.unstubAllGlobals());

const FUEL = '00000000-0000-7000-8000-0000000000a1';
const OFFICE = '00000000-0000-7000-8000-0000000000a2';
const account = (id: string, key: string, name: string, extra: Record<string, unknown> = {}) => ({ ...ACCOUNTS[0], id, key, name, defaultTaxCode: null, defaultPrivateShareBp: null, defaultPrivateShareNote: null, ...extra });
const CHART = [account(FUEL, 'at:ea.fuel', 'Treibstoff', { defaultPrivateShareBp: 2000, defaultPrivateShareNote: 'geschätzt' }), account(OFFICE, 'at:ea.office', 'Büromaterial')];

function receipt(overrides: Record<string, unknown> = {}): ReceiptDetail {
  return {
    id: 'r-1',
    status: 'needs_review',
    origin: 'capture',
    kind: 'invoice',
    direction: 'expense',
    supplierName: 'Tankstelle Muster GmbH',
    supplierVatId: null,
    documentNumber: 'RE-1',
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
    series: null,
    files: [],
    lines: [{ position: 1, description: 'Diesel', accountId: null, taxCodeKey: null, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }],
    entries: [],
    extraction: null,
    checks: [],
    extractionState: { providerOn: false, provider: null, model: null, setting: 'off' as const, jobRunning: false },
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
const PROPOSAL = { source: 'history', supplierReceipts: 3, mixed: false, lines: [{ position: 1, accountId: FUEL, taxCodeKey: 'AT:vat.standard' }] };

function show(detail: ReceiptDetail, proposals: unknown = PROPOSAL, options: { locked?: boolean; onDirtyChange?: (dirty: boolean) => void } = {}) {
  const api = mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/account.list': () => ok({ accounts: CHART }),
      'POST /api/commands/receipt.line_proposals': () => ok(proposals),
      'POST /api/commands/receipt.update': (call) => ok({ ...detail, lines: call.body.lines }),
    }),
  );
  const client: QueryClient = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  renderIn(<ReviewFields receipt={detail} locked={options.locked ?? false} onDirtyChange={options.onDirtyChange ?? (() => undefined)} onApi={() => undefined} onBook={() => undefined} />, { client, router: true });
  return api;
}

const MARK = 'Wie bei früheren Belegen dieses Lieferanten';

describe('proposals from the supplier history on the review fields (ADR-0057 sections 4 to 6)', () => {
  it('fills the empty category and tax code of a line and marks both, in words', async () => {
    show(receipt());
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(2));
    expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Treibstoff');
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.standard');
    for (const mark of screen.getAllByTestId('history-mark')) expect(mark).toHaveTextContent('Wie bisher');
    // described by the field, so a screen reader hears it with the field
    const category = screen.getByLabelText('Kategorie', { exact: true });
    expect(category).toHaveAccessibleDescription(expect.stringContaining(MARK));
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument(); // not one of the extraction levels
  });

  it('a proposed category brings its default private share like a chosen one', async () => {
    show(receipt());
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(2));
    expect(screen.getByLabelText('Privatanteil in Prozent')).toHaveValue('20');
  });

  it('never fills a field that holds a value, and puts a code only with the category it was proposed for', async () => {
    show(receipt({ lines: [{ position: 1, description: 'Papier', accountId: OFFICE, taxCodeKey: null, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }] }));
    await waitFor(() => expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Büromaterial'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('');
  });

  it('fills the code only when the category is the proposed one already', async () => {
    show(receipt({ lines: [{ position: 1, description: 'Diesel', accountId: FUEL, taxCodeKey: null, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }] }));
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(1));
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.standard');
    const category = screen.getByLabelText('Kategorie', { exact: true });
    expect(category.getAttribute('aria-describedby') ?? '').not.toMatch(/mark/u);
  });

  it('takes the mark away when the person changes the field', async () => {
    show(receipt());
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(2));
    await userEvent.selectOptions(screen.getByLabelText('Steuercode', { exact: true }), '');
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(1));
    await userEvent.click(screen.getByLabelText('Kategorie', { exact: true }));
    await userEvent.keyboard('Büro');
    await userEvent.click(await screen.findByRole('option', { name: /Büromaterial/u }));
    await waitFor(() => expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Büromaterial');
  });

  it('says in one sentence that earlier receipts disagreed, when nothing could be proposed', async () => {
    show(receipt(), { source: 'history', supplierReceipts: 2, mixed: true, lines: [{ position: 1, accountId: null, taxCodeKey: null }] });
    expect(await screen.findByTestId('history-mixed')).toHaveTextContent('Frühere Belege von Tankstelle Muster GmbH hatten verschiedene Kategorien.');
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
  });

  it('says nothing without a proposal', async () => {
    const api = show(receipt(), { source: null, supplierReceipts: 0, mixed: false, lines: [] });
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.line_proposals')).toHaveLength(1));
    expect(screen.queryByTestId('history-mixed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
  });

  it('asks nothing on leaving for a form that holds proposals only, but does for a change, and saves the proposals with the person\'s save', async () => {
    const dirty = vi.fn();
    const api = show(receipt(), PROPOSAL, { onDirtyChange: dirty });
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(2));
    expect(dirty).toHaveBeenLastCalledWith(false);
    // the form still differs from the stored receipt: saving is possible and stores the proposals
    expect(screen.getByTestId('save')).toBeEnabled();
    await userEvent.type(screen.getByLabelText('Lieferant', { exact: true }), 'X');
    expect(dirty).toHaveBeenLastCalledWith(true);
    await userEvent.type(screen.getByLabelText('Lieferant', { exact: true }), '{Backspace}');
    expect(dirty).toHaveBeenLastCalledWith(false);
    await userEvent.click(screen.getByTestId('save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.update')[0]?.body.lines[0]).toMatchObject({ accountId: FUEL, taxCodeKey: 'AT:vat.standard', privateShareBp: 2000 });
  });

  it('fills the code an e-invoice gives, without any history and without a category, and marks it as one to check', async () => {
    const stored = receipt({
      taxTotal: 0,
      grossTotal: 10_000,
      lines: [{ position: 1, description: 'Service', accountId: null, taxCodeKey: null, net: 10_000, tax: 0, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }],
    });
    show(stored, { source: null, supplierReceipts: 0, mixed: false, lines: [{ position: 1, accountId: null, taxCodeKey: 'AT:vat.standard', taxCodeSource: 'document' }] });
    await waitFor(() => expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.standard'));
    expect(screen.getByTestId('field-mark')).toHaveTextContent('Bitte prüfen');
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveAccessibleDescription(expect.stringContaining('die die E-Rechnung für diese Zeile nennt'));
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
    // what the file states stays when the person chooses the category
    await userEvent.click(screen.getByRole('combobox', { name: 'Kategorie' }));
    await userEvent.keyboard('Büro');
    await userEvent.click(await screen.findByRole('option', { name: /Büromaterial/u }));
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.standard');
  });

  it('does not ask for proposals on a receipt that cannot be changed', async () => {
    const api = show(receipt({ status: 'booked' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.callsTo('POST /api/commands/receipt.line_proposals')).toHaveLength(0);
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
  });
});

describe('the description of a line on the review fields', () => {
  const DESCRIPTION = 'Beschreibung (freiwillig)';

  it('shows what was read, keeps it when a category is proposed, and counts an edit as unsaved input without taking the marks away', async () => {
    const dirty = vi.fn();
    const api = show(receipt(), PROPOSAL, { onDirtyChange: dirty });
    await waitFor(() => expect(screen.getAllByTestId('history-mark')).toHaveLength(2));
    const field = screen.getByLabelText(DESCRIPTION);
    expect(field).toHaveValue('Diesel');
    expect(dirty).toHaveBeenLastCalledWith(false);
    await userEvent.type(field, ' Super');
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(screen.getAllByTestId('history-mark')).toHaveLength(2);
    await userEvent.click(screen.getByTestId('save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.update')[0]?.body.lines[0]).toMatchObject({ description: 'Diesel Super', accountId: FUEL });
  });

  it('follows the category while it is its name, and is saved as the name of the new category when blank', async () => {
    const stored = receipt({ lines: [{ position: 1, description: 'Treibstoff', accountId: FUEL, taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null }] });
    const api = show(stored, { source: null, supplierReceipts: 0, mixed: false, lines: [] });
    expect(await screen.findByLabelText(DESCRIPTION)).toHaveValue('Treibstoff');
    await userEvent.click(screen.getByRole('combobox', { name: 'Kategorie' }));
    await userEvent.clear(screen.getByRole('combobox', { name: 'Kategorie' }));
    await userEvent.keyboard('Büro');
    await userEvent.click(await screen.findByRole('option', { name: /Büromaterial/u }));
    expect(screen.getByLabelText(DESCRIPTION)).toHaveValue('');
    expect(screen.getByLabelText(DESCRIPTION)).toHaveAttribute('placeholder', 'Büromaterial');
    await userEvent.click(screen.getByTestId('save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/receipt.update')[0]?.body.lines[0]).toMatchObject({ description: 'Büromaterial', accountId: OFFICE });
  });

  it('is read-only on a receipt that cannot be changed', async () => {
    show(receipt({ status: 'booked' }));
    expect(await screen.findByLabelText(DESCRIPTION)).toBeDisabled();
  });
});
