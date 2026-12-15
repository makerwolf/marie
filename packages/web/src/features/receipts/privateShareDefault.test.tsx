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

const line = (overrides: Record<string, unknown> = {}) => ({ position: 0, description: 'Mobilfunk', accountId: null, taxCodeKey: 'AT:vat.standard', net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null, ...overrides });

function receipt(lines = [line()]): ReceiptDetail {
  return {
    id: 'r-1',
    status: 'needs_review',
    origin: 'capture',
    kind: 'invoice',
    direction: 'expense',
    supplierName: 'A1',
    supplierVatId: null,
    documentNumber: 'T-1',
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
    lines,
    entries: [],
    extraction: null,
    checks: [],
    extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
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
const CODES = [{ key: 'AT:vat.standard', direction: 'both', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }];
const TELECOM = { ...ACCOUNTS[0], id: 'a-tel', key: 'at:ea.telecom', name: 'Telefon und Internet', defaultPrivateShareBp: 2000, defaultPrivateShareNote: 'geschätzt' };
const PLAIN = { ...ACCOUNTS[0], id: 'a-plain', key: 'at:ea.advertising', name: 'Werbung und Marketing', defaultPrivateShareBp: null, defaultPrivateShareNote: null };

function show(detail: ReceiptDetail, handlers: Record<string, () => unknown> = {}, accounts: unknown[] = [TELECOM, PLAIN]) {
  const api = mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/account.list': () => ok({ accounts }),
      'POST /api/commands/tax_code.list': () => ok({ codes: CODES }),
      ...handlers,
    }),
  );
  const client: QueryClient = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  renderIn(<ReviewFields receipt={detail} onDirtyChange={() => undefined} onApi={() => undefined} onBook={() => undefined} />, { client, router: true });
  return api;
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('combobox', { name: /Kategorie/u }));
  await user.click(await screen.findByRole('option', { name }));
}
const lineBox = () => within(screen.getAllByTestId('amount-line')[0] as HTMLElement);

describe('the default private share of a category in the review (ADR-0051 slice 3)', () => {
  it('switches the share on with the percentage and the note of the category and says where it comes from', async () => {
    const user = userEvent.setup();
    show(receipt());
    await choose(user, 'Telefon und Internet');
    expect(lineBox().getByRole('checkbox', { name: 'Privatanteil' })).toBeChecked();
    expect(lineBox().getByLabelText('Privatanteil in Prozent')).toHaveValue('20');
    expect(lineBox().getByLabelText('Wie ermittelt?')).toHaveValue('geschätzt');
    expect(lineBox().getByTestId('private-share-from-default')).toHaveTextContent('Vorgabe der Kategorie „Telefon und Internet“');
  });

  it('keeps a share the person typed when another category with a default is chosen, and takes a filled default back for a category without one', async () => {
    const user = userEvent.setup();
    show(receipt());
    await screen.findAllByTestId('amount-line');
    await user.click(lineBox().getByRole('checkbox', { name: 'Privatanteil' }));
    await user.type(lineBox().getByLabelText('Privatanteil in Prozent'), '50');
    await choose(user, 'Telefon und Internet');
    expect(lineBox().getByLabelText('Privatanteil in Prozent')).toHaveValue('50');
    expect(lineBox().queryByTestId('private-share-from-default')).not.toBeInTheDocument();
    expect(lineBox().getByTestId('private-share-default-hint')).toHaveTextContent('hat 20 % als Vorgabe');
  });

  it('removes a share that only the default filled when the category changes to one without a default', async () => {
    const user = userEvent.setup();
    show(receipt());
    await choose(user, 'Telefon und Internet');
    expect(lineBox().getByRole('checkbox', { name: 'Privatanteil' })).toBeChecked();
    await choose(user, 'Werbung und Marketing');
    expect(lineBox().getByRole('checkbox', { name: 'Privatanteil' })).not.toBeChecked();
  });

  it('shows a quiet hint, no block, when the category has a default and the line has no share', async () => {
    show(receipt([line({ accountId: 'a-tel' })]));
    const hint = await screen.findByTestId('private-share-default-hint');
    expect(hint).toHaveTextContent('Die Kategorie „Telefon und Internet“ hat 20 % als Vorgabe für den Privatanteil. Diese Zeile hat keinen.');
    expect(lineBox().getByRole('checkbox', { name: 'Privatanteil' })).not.toBeChecked();
  });

  it('saves the share of the line as the default of its category, by keyboard too', async () => {
    const user = userEvent.setup();
    const api = show(receipt([line({ accountId: 'a-plain', privateShareBp: 3000, privateShareNote: 'laut Nachweis' })]), {
      'POST /api/commands/account.set_private_share_default': () => ok({ accountId: 'a-plain', defaultPrivateShareBp: 3000, defaultPrivateShareNote: 'laut Nachweis' }),
    });
    const save = await screen.findByRole('button', { name: 'Als Vorgabe für diese Kategorie speichern' });
    save.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.callsTo('POST /api/commands/account.set_private_share_default')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/account.set_private_share_default')[0]?.body).toEqual({ accountId: 'a-plain', shareBp: 3000, note: 'laut Nachweis' });
    expect(await screen.findByText('Vorgabe für „Werbung und Marketing“ gespeichert.')).toBeInTheDocument();
  });

  it('removes the default of the category', async () => {
    const user = userEvent.setup();
    const api = show(receipt([line({ accountId: 'a-tel', privateShareBp: 2000, privateShareNote: 'geschätzt' })]), {
      'POST /api/commands/account.set_private_share_default': () => ok({ accountId: 'a-tel', defaultPrivateShareBp: null, defaultPrivateShareNote: null }),
    });
    expect(screen.queryByTestId('private-share-default-hint')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Vorgabe entfernen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/account.set_private_share_default')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/account.set_private_share_default')[0]?.body).toEqual({ accountId: 'a-tel', shareBp: null });
  });

  it('offers no save while the line already carries the default of its category', async () => {
    show(receipt([line({ accountId: 'a-tel', privateShareBp: 2000, privateShareNote: 'geschätzt' })]));
    expect(await screen.findByRole('button', { name: 'Als Vorgabe für diese Kategorie speichern' })).toBeDisabled();
  });
});
