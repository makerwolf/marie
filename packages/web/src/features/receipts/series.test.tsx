import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayIso } from '../../i18n/format';
import { fail, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { bytesOfBase64, intervalKey } from './seriesModel';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const SERIES = {
  id: 's-1',
  name: 'Hosting',
  supplierName: 'Server GmbH',
  description: null,
  intervalMonths: 4,
  startDate: '2025-01-01',
  endDate: null,
  origin: 'import',
  kind: null,
  firstPeriod: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  receiptCount: 2,
  versionCount: 0,
  running: false,
};

const LINE = { position: 1, description: 'Büromiete', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000 };
const version = (id: string, validFrom: string, receiptCount: number, hasFile = false) => ({
  id,
  validFrom,
  supplierName: 'Hausverwaltung Berger',
  supplierVatId: null,
  currency: 'EUR',
  paymentHints: {},
  dueDays: 14,
  lines: [LINE],
  hasFile,
  file: hasFile ? { id: 'f-1', sha256: 'x', size: 3, mimeType: 'application/pdf', originalName: 'mietvertrag.pdf', source: 'upload', retainUntil: '2034-01-01', createdAt: '2026-11-01T10:00:00.000Z', } : null,
  createdAt: '2026-11-01T10:00:00.000Z',
  createdBy: { type: 'user', id: 'u-1' },
  receiptCount,
});

const MADE = {
  ...SERIES,
  id: 's-2',
  name: 'Büromiete',
  supplierName: 'Hausverwaltung Berger',
  origin: 'manual',
  kind: 'per_period',
  intervalMonths: 1,
  firstPeriod: '2026-10-01',
  startDate: '2026-10-01',
  receiptCount: 2,
  versionCount: 2,
  running: true,
  file: null,
  versions: [version('v-1', '2026-10-01', 2), version('v-2', '2027-01-01', 0)],
  periods: [
    { period: '2026-10-01', state: 'receipt', receipt: { id: 'r-10', status: 'booked' } },
    { period: '2026-11-01', state: 'receipt', receipt: { id: 'r-11', status: 'needs_review' } },
    { period: '2026-12-01', state: 'open' },
    { period: '2027-01-01', state: 'upcoming' },
  ],
  receipts: [
    { id: 'r-10', issueDate: '2026-10-01', grossTotal: 120_000, currency: 'EUR', status: 'booked', seriesPeriod: '2026-10-01' },
    { id: 'r-11', issueDate: '2026-11-01', grossTotal: 120_000, currency: 'EUR', status: 'needs_review', seriesPeriod: '2026-11-01' },
  ],
};

const IMPORTED = {
  ...SERIES,
  file: null,
  versions: [],
  periods: [],
  receipts: [
    { id: 'r-1', issueDate: '2026-01-01', grossTotal: 1000, currency: 'EUR', status: 'imported', seriesPeriod: null },
    { id: 'r-2', issueDate: '2026-05-01', grossTotal: 1200, currency: 'EUR', status: 'booked', seriesPeriod: null },
  ],
};

const READ_ONLY = sessionView({ scopes: ['ledger:read', 'receipts:read'] });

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
  id: 'r-5',
  origin: 'capture',
  kind: 'invoice',
  direction: 'expense',
  status: 'booked',
  supplierName: 'Hausverwaltung Berger',
  supplierVatId: 'ATU12345678',
  documentNumber: 'M-11',
  issueDate: '2026-11-01',
  serviceDateFrom: null,
  serviceDateTo: null,
  dueDate: '2026-11-15',
  currency: 'EUR',
  netTotal: 100_000,
  taxTotal: 20_000,
  grossTotal: 120_000,
  paymentHints: { iban: 'AT611904300234573201' },
  rejectedReason: null,
  reviewedAt: null,
  reviewedBy: null,
  createdAt: '2026-11-02T10:00:00Z',
  createdBy: { type: 'user', id: 'u-1' },
  journalEntryId: null,
  fx: null,
  files: [],
  entries: [],
  checks: [],
  series: null,
  lines: [{ description: 'Büromiete', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000, importedAsset: false, asset: null }],
  extraction: null,
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
};

describe('the interval in words', () => {
  it('names the usual intervals and counts the others in months', () => {
    expect(intervalKey(1)).toBe('monthly');
    expect(intervalKey(3)).toBe('quarterly');
    expect(intervalKey(6)).toBe('half_yearly');
    expect(intervalKey(12)).toBe('yearly');
    expect(intervalKey(4)).toBe('every');
    expect(intervalKey(24)).toBe('every');
  });

  it('reads the bytes of a base64 text', () => {
    expect(Array.from(new Uint8Array(bytesOfBase64('AQID')))).toEqual([1, 2, 3]);
  });
});

describe('the series pages', () => {
  it('shows an imported series without template: its receipts newest first, and the call to make a template', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/receipt_series.get': () => ok(IMPORTED) }));
    renderApp('/receipts/series/s-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Hosting' })).toBeInTheDocument();
    expect(screen.getByTestId('series-interval')).toHaveTextContent('alle 4 Monate');
    expect(screen.getByTestId('series-end')).toHaveTextContent('läuft');
    expect(screen.getByTestId('series-state')).toHaveTextContent('ohne Vorlage');
    expect(screen.getByTestId('series-count')).toHaveTextContent('2 Belege');
    expect(screen.getByTestId('series-no-file')).toBeInTheDocument();
    const rows = within(screen.getByTestId('series-receipts')).getAllByTestId('series-receipt');
    expect(rows[0]).toHaveTextContent('Gebucht');
    expect(rows[1]).toHaveTextContent('Übernommen');
    expect(screen.getByRole('button', { name: 'Vorlage anlegen, damit MARIE die Belege weiter erzeugt' })).toBeInTheDocument();
    expect(screen.queryByTestId('series-periods')).not.toBeInTheDocument();
  });

  it('shows no write control to a person who may not change receipts', async () => {
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(READ_ONLY),
        'POST /api/commands/receipt_series.get': () => ok(MADE),
      }),
    );
    renderApp('/receipts/series/s-2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Büromiete' })).toBeInTheDocument();
    expect(screen.getByTestId('series-periods')).toBeInTheDocument();
    for (const name of [/Bearbeiten/u, /Serie beenden/u, /Neue Version ab/u, /Beleg jetzt anlegen/u, /entfernen/u]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('lists the periods newest first, makes the receipt of an open period by hand, and words the next one', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(MADE),
        'POST /api/commands/receipt_series.create_receipt': () => ok({ created: true, receipt: { ...RECEIPT, id: 'r-12', status: 'needs_review' } }),
      }),
    );
    renderApp('/receipts/series/s-2');
    const table = await screen.findByTestId('series-periods');
    const rows = within(table).getAllByTestId('series-period');
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual(['upcoming', 'open', 'receipt', 'receipt']);
    expect(rows[0]).toHaveTextContent('nächster Beleg am 01.01.2027');
    expect(rows[2]).toHaveTextContent('Zu prüfen');
    expect(within(rows[3] as HTMLElement).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', '/receipts/r-10');
    expect(within(rows[3] as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
    await user.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'Beleg jetzt anlegen für die Periode 01.12.2026' }));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.create_receipt')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.create_receipt')[0]?.body).toEqual({ seriesId: 's-2', period: '2026-12-01' });
  });

  it('shows a refusal of the server in words', async () => {
    const user = userEvent.setup();
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(MADE),
        'POST /api/commands/receipt_series.create_receipt': () => fail(422, 'domain_error', 'No template valid on 2026-12-01.', { code: 'no_template' }),
      }),
    );
    renderApp('/receipts/series/s-2');
    await user.click(await screen.findByRole('button', { name: /Beleg jetzt anlegen/u }));
    expect(await screen.findByText('Für diesen Tag gibt es keine Vorlage.')).toBeInTheDocument();
  });

  it('lists the versions, removes only an unused one after a question, and offers no removal for a used one', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(MADE),
        'POST /api/commands/receipt_series.remove_template_version': () => ok({ id: 's-2' }),
      }),
    );
    renderApp('/receipts/series/s-2');
    const versions = await screen.findAllByTestId('series-version');
    expect(versions[0]).toHaveTextContent('gültig ab 01.01.2027');
    expect(versions[0]).toHaveTextContent('1.200,00');
    expect(versions[1]).toHaveTextContent('gültig ab 01.10.2026');
    expect(within(versions[1] as HTMLElement).queryByTestId('version-remove')).not.toBeInTheDocument();
    await user.click(within(versions[0] as HTMLElement).getByRole('button', { name: 'Version ab 01.01.2027 entfernen' }));
    await user.click(await screen.findByTestId('version-remove-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.remove_template_version')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.remove_template_version')[0]?.body).toEqual({ seriesId: 's-2', versionId: 'v-2' });
  });

  it('ends the series only after the question, and the end is today', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(MADE),
        'POST /api/commands/receipt_series.update': () => ok({ ...MADE, endDate: todayIso() }),
      }),
    );
    renderApp('/receipts/series/s-2');
    await user.click(await screen.findByTestId('series-end-open'));
    expect(await screen.findByText(/Danach legt MARIE keine Belege mehr an/u)).toBeInTheDocument();
    expect(mock.callsTo('POST /api/commands/receipt_series.update')).toHaveLength(0);
    await user.click(screen.getByTestId('series-end-confirm'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.update')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.update')[0]?.body).toEqual({ id: 's-2', endDate: todayIso() });
  });

  it('changes name, description and end, and takes the end back when the field is emptied', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok({ ...MADE, endDate: '2027-06-30' }),
        'POST /api/commands/receipt_series.update': () => ok(MADE),
      }),
    );
    renderApp('/receipts/series/s-2');
    await user.click(await screen.findByTestId('series-edit-open'));
    const form = await screen.findByTestId('series-edit');
    await user.clear(within(form).getByLabelText('Name der Serie'));
    await user.type(within(form).getByLabelText('Name der Serie'), 'Büro');
    await user.clear(within(form).getByLabelText('Ende'));
    await user.click(within(form).getByTestId('series-edit-save'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.update')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.update')[0]?.body).toEqual({ id: 's-2', name: 'Büro', description: null, endDate: null });
  });

  it('opens the template form of a series without one, with the kind and the first period, and gives both with the template', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(IMPORTED),
        'POST /api/commands/receipt.get': () => ok({ ...RECEIPT, id: 'r-2' }),
        'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
        'POST /api/commands/receipt_series.update': () => ok(IMPORTED),
        'POST /api/commands/receipt_series.set_template': () => ok(IMPORTED),
      }),
    );
    renderApp('/receipts/series/s-1');
    await user.click(await screen.findByTestId('template-create'));
    const panel = await screen.findByTestId('template-panel');
    // Prefilled from the newest receipt; the kind is still to choose.
    await waitFor(() => expect(within(panel).getByLabelText('Lieferant')).toHaveValue('Hausverwaltung Berger'));
    await user.click(within(panel).getByTestId('template-save'));
    expect(await within(panel).findByText('Bitte wählen Sie, wie die Dokumente kommen.')).toBeInTheDocument();
    expect(mock.callsTo('POST /api/commands/receipt_series.update')).toHaveLength(0);
    await user.click(within(panel).getByTestId('kind-per_period'));
    await waitFor(() => expect(within(panel).getAllByTestId('total-gross')[0]).toHaveTextContent('1.200,00'));
    // the description of the line is a field of the template, and is sent as typed
    expect(within(panel).getByLabelText('Beschreibung (freiwillig)')).toHaveValue('Büromiete');
    await user.type(within(panel).getByLabelText('Beschreibung (freiwillig)'), ' Berger');
    await user.click(within(panel).getByTestId('template-save'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.set_template')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.update')[0]?.body).toMatchObject({ id: 's-1', kind: 'per_period', firstPeriod: '2027-03-01' });
    expect(mock.callsTo('POST /api/commands/receipt_series.set_template')[0]?.body).toMatchObject({
      seriesId: 's-1',
      validFrom: '2027-03-01',
      currency: 'EUR',
      lines: [{ description: 'Büromiete Berger', accountId: 'a-exp', taxCodeKey: 'AT:vat.standard', net: 100_000, tax: 20_000 }],
    });
  });

  it('warns before saving a new version of a document for all periods that changes the amount without a new document', async () => {
    const user = userEvent.setup();
    const standing = { ...MADE, kind: 'standing', versions: [version('v-1', '2026-10-01', 2, true)] };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () => ok(standing),
        'POST /api/commands/receipt.derive_amounts': () => ok({ ...DERIVED, lines: [{ ...DERIVED.lines[0], net: 110_000, tax: 22_000 }] }),
      }),
    );
    renderApp('/receipts/series/s-2');
    await user.click(await screen.findByTestId('version-new'));
    const panel = await screen.findByTestId('template-panel');
    expect(await within(panel).findByTestId('version-document-hint')).toHaveTextContent('Die Version wird trotzdem gespeichert');
    // The document of the version is read only after the person asks for it.
    expect(screen.getByTestId('standing-document')).toBeInTheDocument();
  });
});

describe('the list of series', () => {
  it('says whether a series runs, has ended or has no template, and offers a new one', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.list': () =>
          ok({
            series: [
              { ...MADE, intervalMonths: 12 },
              { ...MADE, id: 's-3', name: 'Altes Abo', running: false, endDate: '2026-06-30' },
              SERIES,
            ],
            nextAfterId: null,
          }),
      }),
    );
    renderApp('/receipts/series');
    const rows = await screen.findAllByTestId('series-row');
    expect(rows[0]).toHaveTextContent('jährlich');
    expect(within(rows[0] as HTMLElement).getByTestId('series-row-state')).toHaveTextContent('läuft');
    expect(within(rows[1] as HTMLElement).getByTestId('series-row-state')).toHaveTextContent('beendet');
    expect(within(rows[2] as HTMLElement).getByTestId('series-row-state')).toHaveTextContent('ohne Vorlage');
    expect(screen.getByRole('link', { name: 'Neue Serie' })).toHaveAttribute('href', '/receipts/series/new');
  });

  it('is reachable and empty-stated without any series, and offers no new series to a reader', async () => {
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(READ_ONLY),
        'POST /api/commands/receipt_series.list': () => ok({ series: [], nextAfterId: null }),
      }),
    );
    renderApp('/receipts/series');
    expect(await screen.findByTestId('series-empty')).toHaveTextContent('Es gibt noch keine wiederkehrenden Belege');
    expect(screen.queryByRole('link', { name: 'Neue Serie' })).not.toBeInTheDocument();
  });
});

describe('the new series', () => {
  it('refuses an empty form field by field, and asks nothing of the server', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.derive_amounts': () => ok({ ...DERIVED, lines: [{ ...DERIVED.lines[0], blank: true, complete: false, net: null, tax: null, gross: null }], totals: null, sums: null }),
      }),
    );
    renderApp('/receipts/series/new');
    await user.click(await screen.findByTestId('series-create'));
    expect(await screen.findByText('Bitte prüfen Sie die markierten Felder.')).toBeInTheDocument();
    expect(screen.getByText('Bitte wählen Sie, wie die Dokumente kommen.')).toBeInTheDocument();
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.').length).toBeGreaterThan(1);
    expect(mock.callsTo('POST /api/commands/receipt_series.create')).toHaveLength(0);
  });

  it('shows what a document for all periods must show, and asks for the document and the confirmation', async () => {
    const user = userEvent.setup();
    mockApi(signedInRoutes({ 'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED) }));
    renderApp('/receipts/series/new');
    expect(screen.queryByTestId('standing-document')).not.toBeInTheDocument();
    await user.click(await screen.findByTestId('kind-standing'));
    const block = await screen.findByTestId('standing-document');
    expect(within(block).getByText(/Es darf nicht selbst sagen, dass es keine Rechnung ist\. MARIE prüft das nicht\./u)).toBeInTheDocument();
    expect(within(block).getByTestId('standing-sources')).toHaveTextContent('Rz 1557');
    expect(within(block).getByTestId('standing-sources')).toHaveTextContent('Rz 1524a');
  });

  it('is made from a receipt: prefilled, first period one interval later, and sends the receipt along', async () => {
    const user = userEvent.setup();
    const mock = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok(RECEIPT),
        'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
        'POST /api/commands/receipt_series.create': () => ok({ ...MADE, id: 's-9' }),
        'POST /api/commands/receipt_series.get': () => ok(MADE),
      }),
    );
    renderApp('/receipts/series/new?fromReceipt=r-5');
    expect(await screen.findByTestId('series-from-receipt')).toHaveTextContent('Hausverwaltung Berger');
    expect(screen.getByLabelText('Lieferant')).toHaveValue('Hausverwaltung Berger');
    expect(screen.getByLabelText('Erste Periode')).toHaveValue('01.12.2026');
    expect(screen.getByLabelText('IBAN des Lieferanten')).toHaveValue('AT611904300234573201');
    // A longer interval moves the first period with it, until the person chose a date of their own.
    await user.selectOptions(screen.getByTestId('interval'), '3');
    expect(screen.getByLabelText('Erste Periode')).toHaveValue('01.02.2027');
    await user.click(screen.getByTestId('series-create'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt_series.create')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt_series.create')[0]?.body).toMatchObject({
      name: 'Hausverwaltung Berger',
      kind: 'per_period',
      intervalMonths: 3,
      firstPeriod: '2027-02-01',
      fromReceiptId: 'r-5',
      template: { supplierName: 'Hausverwaltung Berger', currency: 'EUR', dueDays: 14, paymentHints: { iban: 'AT611904300234573201' }, lines: [{ net: 100_000, tax: 20_000, accountId: 'a-exp' }] },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Büromiete' })).toBeInTheDocument();
  });

  it('does not make a second series from a receipt that belongs to one', async () => {
    mockApi(signedInRoutes({ 'POST /api/commands/receipt.get': () => ok({ ...RECEIPT, series: { id: 's-2', name: 'Büromiete' } }) }));
    renderApp('/receipts/series/new?fromReceipt=r-5');
    expect(await screen.findByText('Dieser Beleg gehört schon zur Serie Büromiete.')).toBeInTheDocument();
    expect(screen.queryByTestId('series-form')).not.toBeInTheDocument();
  });

  it('shows a reader no form', async () => {
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(READ_ONLY) }));
    renderApp('/receipts/series/new');
    expect(await screen.findByText(/aber keine Serien anlegen oder ändern/u)).toBeInTheDocument();
    expect(screen.queryByTestId('series-form')).not.toBeInTheDocument();
  });
});

describe('the receipt page', () => {
  const routes = (receipt: unknown, session = sessionView()) =>
    signedInRoutes({
      'GET /api/auth/session': () => ok(session),
      'POST /api/commands/receipt.get': () => ok(receipt),
      'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
      'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    });

  it('offers to make a receipt recurring, which opens the new series with the receipt', async () => {
    mockApi(routes(RECEIPT));
    renderApp('/receipts/r-5');
    const link = await screen.findByTestId('make-recurring');
    expect(link).toHaveTextContent('Als wiederkehrend anlegen');
    expect(link).toHaveAttribute('href', '/receipts/series/new?fromReceipt=r-5');
  });

  it('offers it for no receipt that belongs to a series, and not to a reader', async () => {
    mockApi(routes({ ...RECEIPT, series: { id: 's-2', name: 'Büromiete' } }));
    const first = renderApp('/receipts/r-5');
    await screen.findByTestId('receipt-series');
    expect(screen.queryByTestId('make-recurring')).not.toBeInTheDocument();
    first.unmount();
    mockApi(routes(RECEIPT, READ_ONLY));
    renderApp('/receipts/r-5');
    await screen.findByTestId('review-form');
    expect(screen.queryByTestId('make-recurring')).not.toBeInTheDocument();
  });
});
