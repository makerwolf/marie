import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const READ = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'filings:write', 'inquiries:read', 'inquiries:write'];

const receipt = (id: string, supplierName: string) => ({
  id,
  origin: 'capture',
  kind: 'invoice',
  direction: 'expense',
  status: 'inbox',
  supplierName,
  supplierVatId: null,
  documentNumber: `DOC-${id}`,
  issueDate: '2026-04-01',
  serviceDateFrom: '2026-04-01',
  serviceDateTo: '2026-04-01',
  dueDate: null,
  currency: 'EUR',
  netTotal: 100_00,
  taxTotal: 20_00,
  grossTotal: 120_00,
  paymentHints: { alreadyPaid: true },
  rejectedReason: null,
  reviewedAt: null,
  reviewedBy: null,
  createdAt: '2026-12-02T10:00:00Z',
  createdBy: { type: 'user', id: 'u-1' },
  journalEntryId: null,
  fx: null,
  series: null,
  fileMimeType: 'application/pdf',
  fileName: `${id}.pdf`,
  files: [],
  entries: [],
  checks: [],
  lines: [],
  extraction: null,
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
});

const inquiry = (overrides: Record<string, unknown> = {}) => ({
  id: 'q-1',
  state: 'open',
  subject: { kind: 'receipt', id: 'r-1', label: 'Alpha DOC-r-1' },
  askedBy: { id: 'u-1', name: 'Maria Muster' },
  askingSide: 'organization',
  createdAt: '2026-12-01T09:00:00.000Z',
  doneAt: null,
  firstLines: 'Warum 10 %?',
  postCount: 1,
  lastPostAt: '2026-12-01T09:00:00.000Z',
  lastPostSide: 'organization',
  unread: 0,
  hasDraft: false,
  activityAt: '2026-12-01T09:00:00.000Z',
  ...overrides,
});

function routes(overrides: Record<string, Handler> = {}, scopes: string[] = READ) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/inquiry.counts': () => ok({ unreadInquiries: 0, waiting: 0 }),
    'POST /api/commands/inquiry.list': () => ok({ inquiries: [], nextBefore: null, nextBeforeId: null }),
    'POST /api/commands/inquiry.for_subjects': () => ok({ subjects: [] }),
    'POST /api/commands/inquiry.open_subjects': () => ok({ ids: [], capped: false }),
    'POST /api/commands/inquiry.open_in_period': () => ok({ count: 0, inquiries: [] }),
    ...overrides,
  });
}

describe('marks and the filter "Mit offener Rückfrage" in the receipt list', () => {
  const alpha = receipt('r-1', 'Alpha GmbH');
  const beta = receipt('r-2', 'Beta GmbH');

  it('marks a row with an open inquiry by an icon with its name, asking for the ids it shows', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/receipt.list': () => ok({ receipts: [alpha, beta], nextAfterId: null }),
        'POST /api/commands/inquiry.for_subjects': () => ok({ subjects: [{ id: 'r-1', open: 2 }] }),
      }),
    );
    renderApp('/receipts');
    const mark = await screen.findByTestId('inquiry-mark');
    expect(within(mark).getByText('2 offene Rückfragen')).toBeInTheDocument();
    expect(screen.getAllByTestId('inquiry-mark')).toHaveLength(1);
    expect(mark.closest('a')).toHaveTextContent('Alpha GmbH');
    expect(api.callsTo('POST /api/commands/inquiry.for_subjects')[0]?.body).toEqual({ kind: 'receipt', ids: ['r-1', 'r-2'] });
  });

  it('loads the things with an open inquiry by id when the filter is chosen, and the whole list again when it is cleared', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/receipt.list': (call) => ok({ receipts: call.body.ids === undefined ? [alpha, beta] : [beta], nextAfterId: null }),
        'POST /api/commands/inquiry.open_subjects': () => ok({ ids: ['r-2'], capped: true }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/receipts');
    await screen.findByText('Alpha GmbH');
    await user.click(screen.getByRole('button', { name: /^Filter/u }));
    await user.click(screen.getByRole('checkbox', { name: 'Mit offener Rückfrage' }));
    await waitFor(() => expect(screen.queryByText('Alpha GmbH')).not.toBeInTheDocument());
    expect(screen.getByText('Beta GmbH')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.open_subjects')[0]?.body).toEqual({ kind: 'receipt' });
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ ids: ['r-2'], status: 'inbox' });
    expect(screen.getByTestId('open-inquiry-capped')).toHaveTextContent('500');
    await user.click(screen.getByRole('checkbox', { name: 'Mit offener Rückfrage' }));
    expect(await screen.findByText('Alpha GmbH')).toBeInTheDocument();
  });

  it('shows no mark, no filter and asks nothing without the scope inquiries:read', async () => {
    const api = mockApi(routes({ 'POST /api/commands/receipt.list': () => ok({ receipts: [alpha], nextAfterId: null }) }, ['ledger:read', 'receipts:read', 'receipts:write']));
    renderApp('/receipts');
    await screen.findByText('Alpha GmbH');
    expect(screen.queryByRole('checkbox', { name: 'Mit offener Rückfrage' })).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/inquiry.for_subjects')).toHaveLength(0);
  });
});

describe('the hint when booking a receipt', () => {
  const alpha = receipt('r-1', 'Alpha GmbH');
  const booking = (list: unknown[]) =>
    routes({
      'POST /api/commands/receipt.get': () => ok({ ...alpha, status: 'ready' }),
      'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
      'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/inquiry.list': () => ok({ inquiries: list, nextBefore: null, nextBeforeId: null }),
    });

  it('says an inquiry is open, links to it and leaves booking possible', async () => {
    mockApi(booking([inquiry(), inquiry({ id: 'q-9', state: 'done', doneAt: '2026-12-02T09:00:00.000Z' })]));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    const hint = await within(dialog).findByTestId('open-inquiry-hint');
    expect(hint).toHaveTextContent('Zu diesem Beleg ist eine Rückfrage offen.');
    expect(within(hint).getByRole('link', { name: 'Rückfrage ansehen' })).toHaveAttribute('href', '/inquiries/q-1');
    expect(within(dialog).getByRole('button', { name: 'Entwurf erstellen und ansehen' })).toBeEnabled();
  });

  it('says nothing when every inquiry about the receipt is done', async () => {
    mockApi(booking([inquiry({ state: 'done', doneAt: '2026-12-02T09:00:00.000Z' })]));
    const user = userEvent.setup();
    renderApp('/receipts/r-1');
    await user.click(await screen.findByTestId('book'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText(/Bezahlt am/u);
    expect(within(dialog).queryByTestId('open-inquiry-hint')).not.toBeInTheDocument();
  });
});

describe('the hint before preparing a VAT return', () => {
  const LINES = [
    {
      lineKey: '060',
      label: 'Vorsteuer',
      labels: { 'de-AT': 'Vorsteuer', en: 'Input tax' },
      amount: 6000,
      origin: 'ledger',
      contributions: [{ entryId: 'e-1', sequenceNo: 3, entryDate: '2026-07-03', entryDescription: 'Büromaterial', journalLineId: 'l-1', position: 1, accountId: 'a-exp', accountKey: 'at:ea.advertising', taxCode: 'AT:vat.standard', taxPointDate: '2026-07-03', side: 'input', amountType: 'tax', amount: 6000 }],
    },
  ];
  const computed = {
    formKey: 'AT:U30',
    formVersion: '2026-07',
    period: { from: '2026-07-01', to: '2026-07-31' },
    lines: LINES,
    summary: [],
    problems: [],
    warnings: [],
    filing: { active: null, differsFromActive: null, differingKeys: [], overlapping: [] },
  };

  it('gives the count of the period with a link to the page "Rückfragen" and blocks nothing', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.compute': () => ok(computed),
        'POST /api/commands/opening.overview': () => ok({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [] }),
        'POST /api/commands/inquiry.open_in_period': () => ok({ count: 3, inquiries: [inquiry()] }),
      }),
    );
    renderApp('/vat/month/2026/7');
    const hint = await screen.findByTestId('open-in-period-hint');
    expect(hint).toHaveTextContent('In diesem Zeitraum sind 3 Rückfragen');
    expect(within(hint).getByRole('link', { name: 'Zu den Rückfragen' })).toHaveAttribute('href', '/inquiries?filter=open');
    expect(screen.getByTestId('prepare')).toBeEnabled();
    expect(api.callsTo('POST /api/commands/inquiry.open_in_period')[0]?.body).toEqual({ from: '2026-07-01', to: '2026-07-31' });
  });

  it('shows nothing when no inquiry of the period is open', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.compute': () => ok(computed),
        'POST /api/commands/opening.overview': () => ok({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [] }),
      }),
    );
    renderApp('/vat/month/2026/7');
    await screen.findByTestId('prepare');
    expect(screen.queryByTestId('open-in-period-hint')).not.toBeInTheDocument();
  });
});
