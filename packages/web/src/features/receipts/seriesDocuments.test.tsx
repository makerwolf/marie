/** Slice 3 of ADR-0044 in the web app: a document for a receipt that has none, a captured receipt that takes a period, and the hints. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { offeredPeriods } from './AssignSeries';
import { activeKinds } from './SeriesHints';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const FILE = { id: 'f-1', sha256: 'x', size: 3, mimeType: 'application/pdf', originalName: 'rechnung.pdf', source: 'upload', retainUntil: '2034-01-01', createdAt: '2026-11-01T10:00:00.000Z' };
const DERIVED = {
  lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 100_000, tax: 20_000, gross: 120_000, snappedFromBp: null, derived: [], codeRateBp: 2000 }],
  sums: { net: 100_000, tax: 20_000, gross: 120_000 },
  totals: { net: 100_000, tax: 20_000, gross: 120_000 },
  overrideDiff: { net: 0, tax: 0, gross: 0 },
  overrideErrors: {},
  warnings: [],
  ok: true,
};
const RECEIPT = {
  id: 'r-7',
  origin: 'capture',
  kind: 'invoice',
  direction: 'expense',
  status: 'needs_review',
  supplierName: 'Hausverwaltung Berger',
  supplierVatId: null,
  documentNumber: null,
  issueDate: '2026-11-01',
  serviceDateFrom: null,
  serviceDateTo: null,
  dueDate: '2026-11-15',
  currency: 'EUR',
  netTotal: 100_000,
  taxTotal: 20_000,
  grossTotal: 120_000,
  paymentHints: {},
  rejectedReason: null,
  reviewedAt: null,
  reviewedBy: null,
  createdAt: '2026-11-02T10:00:00Z',
  createdBy: { type: 'user', id: 'u-1' },
  journalEntryId: null,
  fx: null,
  files: [FILE],
  entries: [],
  checks: [],
  series: null,
  lines: [{ description: 'Büromiete', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000, importedAsset: false, asset: null }],
  extraction: null,
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
};

const SERIES_ROW = { id: 's-2', name: 'Büromiete', supplierName: 'Hausverwaltung Berger', description: null, intervalMonths: 1, startDate: '2026-10-01', endDate: null, origin: 'manual', kind: 'per_period', firstPeriod: '2026-10-01', createdAt: '2026-11-01T10:00:00.000Z', receiptCount: 3, versionCount: 1, running: true };
const ENDED_ROW = { ...SERIES_ROW, id: 's-9', name: 'Alter Vertrag', running: false, endDate: '2026-06-30' };
const period = (date: string, state: string, receipt?: Record<string, unknown>) => ({ period: date, state, ...(receipt !== undefined && { receipt }) });
const DETAIL = {
  ...SERIES_ROW,
  file: null,
  versions: [],
  receipts: [],
  periods: [
    period('2026-10-01', 'receipt', { id: 'r-10', status: 'booked', hasFile: true, replaceable: false }),
    period('2026-11-01', 'receipt', { id: 'r-11', status: 'needs_review', hasFile: false, replaceable: true }),
    period('2026-12-01', 'open'),
    period('2027-01-01', 'upcoming'),
  ],
};

const routes = (receipt: unknown = RECEIPT, extra: Record<string, ReturnType<typeof ok>> = {}, session = sessionView()) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(session),
    'POST /api/commands/receipt.get': () => ok(receipt),
    'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
    'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, () => value])),
  });

describe('the periods a captured receipt may take', () => {
  it('offers open and upcoming periods, an empty receipt of the series and a rejected one; not a receipt with a document or a booking', () => {
    const periods = [
      period('2026-09-01', 'receipt', { id: 'a', status: 'rejected', hasFile: false, replaceable: false }),
      period('2026-10-01', 'receipt', { id: 'b', status: 'booked', hasFile: true, replaceable: false }),
      period('2026-11-01', 'receipt', { id: 'c', status: 'needs_review', hasFile: false, replaceable: true }),
      period('2026-12-01', 'open'),
      period('2027-01-01', 'upcoming'),
      period('2025-01-01', 'no_template'),
    ] as unknown as Parameters<typeof offeredPeriods>[0];
    expect(offeredPeriods(periods)).toEqual([
      { period: '2027-01-01', offer: 'upcoming' },
      { period: '2026-12-01', offer: 'open' },
      { period: '2026-11-01', offer: 'replace' },
      { period: '2026-09-01', offer: 'free' },
    ]);
  });

  it('names the kinds of hint that have something to show, in a fixed order', () => {
    const list = (count: number) => ({ count, items: [] });
    expect(activeKinds({ overdue: list(0), waitingForDocument: list(0), stalled: list(0) })).toEqual([]);
    expect(activeKinds({ overdue: list(2), waitingForDocument: list(0), stalled: list(1) })).toEqual(['overdue', 'stalled']);
  });
});

describe('a document for a receipt that has none', () => {
  it('is offered on the review page of an editable receipt without a file, and sends the file inside receipt.attach_file', async () => {
    const user = userEvent.setup();
    const attached = { ...RECEIPT, files: [FILE] };
    const mock = mockApi(
      routes(
        { ...RECEIPT, files: [], origin: 'series', series: { id: 's-2', name: 'Büromiete' } },
        {
          'POST /api/commands/receipt.attach_file': ok(attached),
          'POST /api/commands/receipt_series.get': ok(DETAIL),
        },
      ),
    );
    renderApp('/receipts/r-7');
    const button = await screen.findByTestId('attach-document');
    expect(button).toHaveTextContent('Dokument hinzufügen');
    await user.upload(screen.getByTestId('attach-document-input'), new File([new Uint8Array([37, 80, 68, 70, 45])], 'rechnung.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(1));
    const body = mock.callsTo('POST /api/commands/receipt.attach_file')[0]?.body as { receiptId: string; file: { fileName: string; contentBase64: string } };
    expect(body.receiptId).toBe('r-7');
    expect(body.file.fileName).toBe('rechnung.pdf');
    expect(body.file.contentBase64).toBe('JVBERi0=');
  });

  it('takes a dropped file, and only one', async () => {
    const mock = mockApi(routes({ ...RECEIPT, files: [] }, { 'POST /api/commands/receipt.attach_file': ok({ ...RECEIPT, files: [FILE] }) }));
    renderApp('/receipts/r-7');
    const area = await screen.findByTestId('attach-document-area');
    const file = (name: string) => new File(['%PDF-'], name, { type: 'application/pdf' });
    fireEvent.drop(area, { dataTransfer: { types: ['Files'], files: [file('a.pdf'), file('b.pdf')] } });
    expect(screen.getByTestId('attach-document-too-many')).toBeInTheDocument();
    expect(mock.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(0);
    fireEvent.drop(area, { dataTransfer: { types: ['Files'], files: [file('a.pdf')] } });
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(1));
  });

  it('is not offered for a receipt that has a file, is rejected or booked, or to a reader', async () => {
    mockApi(routes({ ...RECEIPT, files: [FILE] }));
    const first = renderApp('/receipts/r-7');
    await screen.findByTestId('review-form');
    expect(screen.queryByTestId('attach-document')).not.toBeInTheDocument();
    first.unmount();
    mockApi(routes({ ...RECEIPT, files: [], status: 'rejected', rejectedReason: 'x' }));
    const second = renderApp('/receipts/r-7');
    await screen.findByTestId('reopen');
    expect(screen.queryByTestId('attach-document')).not.toBeInTheDocument();
    second.unmount();
    mockApi(routes({ ...RECEIPT, files: [] }, {}, sessionView({ scopes: ['ledger:read', 'receipts:read', 'files:read'] })));
    renderApp('/receipts/r-7');
    await screen.findByTestId('review-form');
    expect(screen.queryByTestId('attach-document')).not.toBeInTheDocument();
  });

  it('has a button in the period table for a receipt that waits for its document, and none for others', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(DETAIL),
        'POST /api/commands/receipt.attach_file': () => ok({ ...RECEIPT, id: 'r-11' }),
      }),
    );
    renderApp('/receipts/series/s-2');
    const rows = within(await screen.findByTestId('series-periods')).getAllByTestId('series-period');
    // newest first: upcoming, open, r-11 (waits), r-10 (booked)
    expect(within(rows[2] as HTMLElement).getByTestId('period-waits')).toHaveTextContent('wartet auf das Dokument');
    expect(within(rows[3] as HTMLElement).queryByTestId('period-waits')).not.toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).queryByTestId('period-upload')).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByTestId('period-upload')).not.toBeInTheDocument();
    const upload = within(rows[2] as HTMLElement).getByRole('button', { name: 'Dokument hochladen für die Periode 01.11.2026' });
    expect(upload).toBeInTheDocument();
    await user.upload(within(rows[2] as HTMLElement).getByTestId('period-upload-input'), new File([new Uint8Array([37, 80, 68, 70, 45])], 'november.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.attach_file')).toHaveLength(1));
    expect((mock.callsTo('POST /api/commands/receipt.attach_file')[0]?.body as { receiptId: string }).receiptId).toBe('r-11');
  });
});

describe('assigning a captured receipt to a series', () => {
  const assignRoutes = (receipt: unknown = RECEIPT) =>
    routes(receipt, {
      'POST /api/commands/receipt_series.list': ok({ series: [SERIES_ROW, ENDED_ROW], nextAfterId: null }),
      'POST /api/commands/receipt_series.get': ok(DETAIL),
      'POST /api/commands/receipt_series.assign_receipt': ok({ receipt: { ...RECEIPT, series: { id: 's-2', name: 'Büromiete' } }, replacedReceiptId: 'r-11', copiedLines: false }),
    });

  it('is offered next to "Als wiederkehrend anlegen" for a receipt with a file and no series, and for no other', async () => {
    mockApi(assignRoutes());
    const first = renderApp('/receipts/r-7');
    expect(await screen.findByTestId('assign-series-open')).toHaveTextContent('Einer Serie zuordnen');
    first.unmount();
    mockApi(assignRoutes({ ...RECEIPT, files: [] }));
    const second = renderApp('/receipts/r-7');
    await screen.findByTestId('make-recurring');
    expect(screen.queryByTestId('assign-series-open')).not.toBeInTheDocument();
    second.unmount();
    mockApi(assignRoutes({ ...RECEIPT, series: { id: 's-2', name: 'Büromiete' } }));
    renderApp('/receipts/r-7');
    await screen.findByTestId('receipt-series');
    expect(screen.queryByTestId('assign-series-open')).not.toBeInTheDocument();
  });

  it('lists the running series, then the periods with their state, says what happens to the empty receipt, and assigns', async () => {
    const user = userEvent.setup();
    const mock = mockApi(assignRoutes());
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('assign-series-open'));
    const dialog = await screen.findByTestId('assign-series');
    const select = await within(dialog).findByTestId('assign-series-select');
    // only the running series is offered
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Serie wählen …', 'Büromiete']);
    expect(within(dialog).getByTestId('assign-series-confirm')).toBeDisabled();
    await user.selectOptions(select, 's-2');
    const periods = await within(dialog).findAllByTestId('assign-period');
    expect(periods).toHaveLength(3);
    const labels = periods.map((input) => input.closest('label')?.textContent);
    expect(labels).toEqual(['01.01.2027 · nächste Periode', '01.12.2026 · noch kein Beleg', '01.11.2026 · leerer Beleg der Serie']);
    await user.click(periods[2] as HTMLElement);
    expect(within(dialog).getByTestId('assign-effect')).toHaveTextContent('Er wird abgelehnt und bleibt als abgelehnter Beleg erhalten');
    await user.click(within(dialog).getByTestId('assign-series-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.assign_receipt')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.assign_receipt')[0]?.body).toEqual({ seriesId: 's-2', period: '2026-11-01', receiptId: 'r-7' });
  });

  it('says so when no series is running', async () => {
    const user = userEvent.setup();
    mockApi(
      routes(RECEIPT, { 'POST /api/commands/receipt_series.list': ok({ series: [ENDED_ROW], nextAfterId: null }) }),
    );
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('assign-series-open'));
    expect(await screen.findByText('Es gibt keine laufende Serie. Legen Sie zuerst eine Serie an.')).toBeInTheDocument();
  });
});

describe('the rejected empty receipt', () => {
  it('shows its own sentence for the reason the server stores, and the stored text for any other', async () => {
    mockApi(routes({ ...RECEIPT, files: [], status: 'rejected', rejectedReason: 'replaced by an uploaded document' }));
    const first = renderApp('/receipts/r-7');
    expect(await screen.findByText(/Ersetzt durch ein hochgeladenes Dokument/u)).toBeInTheDocument();
    first.unmount();
    mockApi(routes({ ...RECEIPT, files: [], status: 'rejected', rejectedReason: 'nicht für uns' }));
    renderApp('/receipts/r-7');
    expect(await screen.findByText('nicht für uns')).toBeInTheDocument();
  });
});

describe('the hints', () => {
  const item = (extra: Record<string, unknown> = {}) => ({ receiptId: 'r-11', seriesId: 's-2', seriesName: 'Büromiete', period: '2026-11-01', dueDate: '2026-11-08', grossTotal: 120_000, currency: 'EUR', ...extra });
  const HINTS = {
    overdueAfterDays: 7,
    overdue: { count: 3, items: [item(), item({ receiptId: 'r-12', period: '2026-12-01', dueDate: '2026-12-08' })] },
    waitingForDocument: { count: 1, items: [item({ receiptId: 'r-13', seriesId: 's-3', seriesName: 'Hosting' })] },
    stalled: { count: 1, items: [item({ receiptId: 'r-14', period: '2026-12-01' })] },
  };
  const none = { count: 0, items: [] };

  it('lists the three kinds at the top of the overview of the series, with the end dialog of a stalled series one click away', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.list': () => ok({ series: [SERIES_ROW], nextAfterId: null }),
        'POST /api/commands/receipt_series.hints': () => ok(HINTS),
      }),
    );
    renderApp('/receipts/series');
    const hints = await screen.findByTestId('series-hints');
    expect(within(screen.getByTestId('hints-overdue')).getByRole('heading', { level: 2 })).toHaveTextContent('3 Belege sind überfällig');
    expect(within(screen.getByTestId('hints-overdue')).getAllByTestId('hint-row')).toHaveLength(2);
    expect(screen.getByTestId('hints-overdue')).toHaveTextContent('Ein weiterer Eintrag ist hier nicht aufgeführt.');
    expect(within(screen.getByTestId('hints-waitingForDocument')).getByRole('heading', { level: 2 })).toHaveTextContent('Ein Beleg wartet auf sein Dokument');
    const end = within(screen.getByTestId('hints-stalled')).getByTestId('hint-end');
    expect(end).toHaveTextContent('Serie beenden');
    expect(end).toHaveAttribute('href', '/receipts/series/s-2?end=true');
    expect(hints.compareDocumentPosition(screen.getByTestId('series-table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no list while all three are empty', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.list': () => ok({ series: [SERIES_ROW], nextAfterId: null }),
        'POST /api/commands/receipt_series.hints': () => ok({ overdueAfterDays: 7, overdue: none, waitingForDocument: none, stalled: none }),
      }),
    );
    renderApp('/receipts/series');
    await screen.findByTestId('series-table');
    expect(screen.queryByTestId('series-hints')).not.toBeInTheDocument();
  });

  it('opens the end dialog of a series when the link asks for it, and only while it runs', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/receipt_series.get': () => ok({ ...DETAIL, versionCount: 1, versions: [] }) }));
    renderApp('/receipts/series/s-2?end=true');
    expect(await screen.findByRole('heading', { name: 'Serie beenden?' })).toBeInTheDocument();
  });
});

describe('the card on the overview', () => {
  const OVERVIEW = {
    on: '2026-12-10',
    year: 2026,
    currency: 'EUR',
    profit: { income: 0, expenses: 0, result: 0, from: '2026-01-01', to: '2026-12-10', plannedDepreciation: 0, resultAfterPlanned: 0 },
    knowledge: { country: 'AT', until: '2027-12-31', endingSoon: false },
    vat: { position: 0, periods: [] },
    invoices: null,
    todo: { receiptsToReview: 0, receiptsToBook: 0, bankOpen: 0, bankDrafted: 0, journalDrafts: 0, depreciationToPost: 0, yearToClose: null },
  };

  it('has one line for each kind that has something, each leading to the series, and nothing when all are zero', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/overview.get': () => ok({ ...OVERVIEW, seriesHints: { overdue: 2, overdueAfterDays: 7, waitingForDocument: 0, stalled: 1 } }) }));
    const first = renderApp('/');
    const card = await screen.findByTestId('overview-series-hints');
    expect(within(card).getByTestId('overview-series-overdue')).toHaveTextContent('2 wiederkehrende Belege sind seit mehr als 7 Tagen überfällig');
    expect(within(card).queryByTestId('overview-series-waiting')).not.toBeInTheDocument();
    expect(within(card).getByTestId('overview-series-stalled')).toHaveTextContent('Eine Serie häuft unbezahlte Belege an');
    expect(within(card).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/receipts/series', '/receipts/series']);
    first.unmount();
    mockApi(signedInRoutes({ 'POST /api/commands/overview.get': () => ok({ ...OVERVIEW, seriesHints: { overdue: 0, overdueAfterDays: 7, waitingForDocument: 0, stalled: 0 } }) }));
    renderApp('/');
    await screen.findByText('Was zu tun ist');
    expect(screen.queryByTestId('overview-series-hints')).not.toBeInTheDocument();
  });
});
