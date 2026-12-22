import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, listItem, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const row = (month: number, extra: Record<string, unknown> = {}) => ({
  period: { kind: 'month', year: 2026, month },
  from: `2026-${String(month).padStart(2, '0')}-01`,
  to: `2026-${String(month).padStart(2, '0')}-28`,
  state: 'empty', filing: null, differsFromActive: null, coveredByOther: false, hasFigures: false, errorCount: 0, warningCount: 0, payable: null, unavailable: null, dueDate: `2027-${String(month).padStart(2, '0')}-15`,
  ...extra,
});

const PERIODS = {
  year: 2026, kind: 'month', frequency: 'monthly',
  periods: [
    row(1, { state: 'unavailable', unavailable: { code: 'imported_year', message: 'Imported year: no filings are computed.' } }),
    row(2),
    row(3, { state: 'figures', hasFigures: true, payable: 14_490, warningCount: 1 }),
    row(4, { state: 'prepared', hasFigures: true, payable: 5000, differsFromActive: true, filing: { id: 'f-1', status: 'prepared', submittedOn: null, preparedAt: '2026-05-02T08:00:00Z' } }),
    row(5, { state: 'submitted', hasFigures: true, payable: -2000, filing: { id: 'f-2', status: 'submitted', submittedOn: '2026-06-12', preparedAt: '2026-06-10T08:00:00Z' } }),
    row(6, { state: 'correction', hasFigures: true, payable: 100, filing: { id: 'f-3', status: 'superseded', submittedOn: '2026-07-10', preparedAt: '2026-07-01T08:00:00Z' } }),
    row(7, { errorCount: 2, hasFigures: true, state: 'figures', coveredByOther: true }),
  ],
};

const CONTRIBUTION = { entryId: 'e-1', sequenceNo: 3, entryDate: '2026-07-03', entryDescription: 'Büromaterial', journalLineId: 'l-1', position: 1, accountId: 'a-exp', accountKey: 'at:ea.advertising', taxCode: 'AT:vat.standard', taxPointDate: '2026-07-03', side: 'input', amountType: 'tax', amount: 6000 };
const LINES = [
  { lineKey: '000', label: 'Gesamtbetrag der Lieferungen', labels: { 'de-AT': 'Gesamtbetrag der Lieferungen', en: 'Total of supplies' }, amount: 100_000, origin: 'ledger', contributions: [] },
  { lineKey: '060', label: 'Vorsteuer', labels: { 'de-AT': 'Vorsteuer', en: 'Input tax' }, amount: 6000, origin: 'ledger', contributions: [CONTRIBUTION] },
];
const SUMMARY = [
  { key: 'output_tax', label: 'USt', amount: 20_000, estimate: true },
  { key: 'input_tax', label: 'VSt', amount: 6000, estimate: true },
  { key: 'payable', label: 'Zahllast', amount: 14_000, estimate: true, noteKey: 'estimate_inferred', note: 'Computed by the module, not by the authority.' },
];
const COMPUTED = (extra: Record<string, unknown> = {}) => ({
  formKey: 'AT:U30', formVersion: '2026-07', period: { from: '2026-07-01', to: '2026-07-31' }, lines: LINES, summary: SUMMARY, problems: [], warnings: [],
  filing: { active: null, differsFromActive: null, differingKeys: [], overlapping: [] }, ...extra,
});
const FILING = (status: 'prepared' | 'submitted', extra: Record<string, unknown> = {}) => ({
  id: 'f-1', formKey: 'AT:U30', formVersion: '2026-07', period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' }, status, preparedAt: '2026-08-02T08:00:00Z', preparedBy: { type: 'user', id: 'u' },
  submittedOn: status === 'submitted' ? '2026-08-12' : null, markedSubmittedAt: null, markedSubmittedBy: null, submissionReference: null, supersededAt: null, discardedAt: null, correctsFilingId: null,
  origin: 'marie', note: null, withdrawnReason: null, ...extra,
});
/** A period the person filed in another system: submitted, without lines. */
const EXTERNAL = (extra: Record<string, unknown> = {}) => FILING('submitted', { id: 'f-x', origin: 'external', submissionReference: 'FO-OLD', note: 'sevdesk', ...extra });

function routes(overrides: Record<string, Handler> = {}, role: 'owner' | 'advisor_reads' = 'owner') {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ role, scopes: role === 'owner' ? ['ledger:read', 'ledger:write', 'filings:write', 'receipts:read', 'receipts:write'] : ['ledger:read'] })),
    'POST /api/commands/vat_return.periods': () => ok(PERIODS),
    'POST /api/commands/vat_return.compute': () => ok(COMPUTED()),
    'POST /api/commands/opening.overview': () => ok({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [] }),
    'POST /api/commands/vat_return.list': () => ok({ filings: [], nextAfterId: null }),
    ...overrides,
  });
}

const OVERVIEW = (carryOverDate: string | null, vatPeriods: unknown[]) => ({ carryOverDate, currency: 'EUR', cash: null, bankAccounts: [], vatPeriods });
const OLD = (month: number, openingAmount: number | null, filed = true) => ({
  period: { kind: 'month', from: `2025-${String(month).padStart(2, '0')}-01`, to: `2025-${String(month).padStart(2, '0')}-28` },
  openingAmount, entryId: openingAmount === null || openingAmount === 0 ? null : `e-${month}`, filedElsewhere: filed ? { filingId: `f-${month}`, note: null } : null,
});

describe('VAT overview: carry-over hint', () => {
  it('names a filed-elsewhere period before the carry-over date that has no amount, and links to the screen', async () => {
    mockApi(routes({ 'POST /api/commands/opening.overview': () => ok(OVERVIEW('2026-01-01', [OLD(11, null), OLD(12, 5000)])) }));
    renderApp('/vat?year=2026');
    const hint = await screen.findByTestId('vat-carry-over-hint');
    expect(hint).toHaveTextContent(/November 2025/u);
    expect(hint).not.toHaveTextContent(/Dezember 2025/u);
    expect(within(hint).getByRole('link')).toHaveAttribute('href', '/settings/opening-balances');
  });

  it('is gone when the only filed-elsewhere period was stated as nothing open (0)', async () => {
    mockApi(routes({ 'POST /api/commands/opening.overview': () => ok(OVERVIEW('2026-01-01', [OLD(12, 0)])) }));
    renderApp('/vat?year=2026');
    await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('vat-carry-over-hint')).not.toBeInTheDocument();
  });

  it('gives the number when many periods are missing', async () => {
    mockApi(routes({ 'POST /api/commands/opening.overview': () => ok(OVERVIEW('2026-01-01', [OLD(8, null), OLD(9, null), OLD(10, null), OLD(11, null)])) }));
    renderApp('/vat?year=2026');
    expect(await screen.findByTestId('vat-carry-over-hint')).toHaveTextContent(/4 Zeiträume/u);
  });

  it('shows nothing when every such period has its amount', async () => {
    mockApi(routes({ 'POST /api/commands/opening.overview': () => ok(OVERVIEW('2026-01-01', [OLD(11, 1000), OLD(12, -300), OLD(10, null, false)])) }));
    renderApp('/vat?year=2026');
    await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('vat-carry-over-hint')).not.toBeInTheDocument();
  });

  it('shows nothing without a carry-over date', async () => {
    mockApi(routes({ 'POST /api/commands/opening.overview': () => ok(OVERVIEW(null, [OLD(11, null)])) }));
    renderApp('/vat?year=2026');
    await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('vat-carry-over-hint')).not.toBeInTheDocument();
  });
});

describe('VAT overview', () => {
  it('lists the periods of the year with their state, notes and estimates; unavailable periods give the reason, not an error', async () => {
    mockApi(routes());
    renderApp('/vat?year=2026');
    const table = await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(7);
    expect(within(rows[0] as HTMLElement).getByText('Nicht verfügbar')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/Importiertes Jahr/u)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).queryByRole('link')).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Nichts gebucht')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('Zahlen vorhanden')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText(/144,90\s€/u)).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('1 Hinweis')).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).getByText('Vorbereitet')).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).getByText('Zahlen weichen ab')).toBeInTheDocument();
    expect(within(rows[4] as HTMLElement).getByText('Eingereicht')).toBeInTheDocument();
    expect(within(rows[4] as HTMLElement).getByText(/am 12\.06\.2026/u)).toBeInTheDocument();
    expect(within(rows[4] as HTMLElement).getByText(/Guthaben 20,00\s€/u)).toBeInTheDocument();
    expect(within(rows[5] as HTMLElement).getByText('Korrektur begonnen')).toBeInTheDocument();
    expect(within(rows[6] as HTMLElement).getByText('2 Fehler')).toBeInTheDocument();
    expect(within(rows[6] as HTMLElement).getByText(/gesperrt/u)).toBeInTheDocument();
    // The "Hinweise" cell is a plain table cell in every row: a flex or grid cell loses its row divider. The stacking happens in a box inside it.
    for (const row of rows) {
      const cell = within(row as HTMLElement).getByTestId('notes-cell');
      expect(cell.tagName).toBe('TD');
      expect(cell.className).toBe('');
      expect(cell.firstElementChild?.tagName).toBe('DIV');
      expect(Array.from((row as HTMLElement).children).map((child) => child.tagName)).toEqual(['TH', 'TD', 'TD', 'TD', 'TD']);
    }
  });

  it('shows the due date, and flags a period past it that is not submitted as overdue', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.periods': () =>
          ok({
            ...PERIODS,
            periods: [
              row(1, { state: 'figures', hasFigures: true, dueDate: '2020-03-16' }),
              row(2, { state: 'submitted', hasFigures: true, dueDate: '2020-04-15', filing: { id: 'f-9', status: 'submitted', submittedOn: '2020-04-01', preparedAt: '2020-04-01T08:00:00Z' } }),
              row(3, { state: 'figures', hasFigures: true, dueDate: '2099-05-15' }),
              row(4, { dueDate: null }),
            ],
          }),
      }),
    );
    renderApp('/vat?year=2026');
    const table = await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getByText(/fällig am 16\.03\.2020/u)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('überfällig')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByText('überfällig')).not.toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText(/fällig am 15\.05\.2099/u)).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).queryByText('überfällig')).not.toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).queryByText(/fällig/u)).not.toBeInTheDocument();
  });

  it('shows a period filed in another system as that, with its date and no amount, never a zero', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.periods': () =>
          ok({
            ...PERIODS,
            periods: [row(2, { state: 'external', filing: { id: 'f-x', status: 'submitted', origin: 'external', submittedOn: '2026-03-12', preparedAt: '2026-04-01T08:00:00Z' } }), row(3, { state: 'figures', hasFigures: true, payable: 0 })],
          }),
      }),
    );
    renderApp('/vat?year=2026');
    const table = await screen.findByRole('table', { name: 'Meldezeiträume des Jahres' });
    const rows = within(table).getAllByRole('row').slice(1);
    const external = within(rows[0] as HTMLElement);
    expect(external.getByText('In anderem System eingereicht')).toBeInTheDocument();
    expect(external.getByText(/am 12\.03\.2026/u)).toBeInTheDocument();
    expect(external.getByText('Betrag unbekannt')).toBeInTheDocument();
    expect(external.queryByText(/0,00/u)).not.toBeInTheDocument();
    expect(external.queryByText('überfällig')).not.toBeInTheDocument();
    expect(external.getByRole('link', { name: /öffnen/u })).toBeInTheDocument();
  });

  it('names months in the language, and a period opens the period page', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const { history } = renderApp('/vat?year=2026', { locale: 'en' });
    expect(await screen.findByRole('link', { name: 'Open March 2026' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Open March 2026' }));
    await waitFor(() => expect(history.location.pathname).toBe('/vat/month/2026/3'));
  });

  it('asks for the year and the kind of periods; the server decides what the periods are', async () => {
    const api = mockApi(routes());
    const user = userEvent.setup();
    renderApp('/vat?year=2026');
    await screen.findByRole('table');
    await user.click(screen.getByRole('radio', { name: 'Quartale' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.periods').some((call) => call.body.kind === 'quarter')).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Vorjahr' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.periods').some((call) => call.body.year === 2025)).toBe(true));
  });
});

describe('VAT period', () => {
  it('shows the lines in the language: the form\'s own German wording, or the module\'s English one marked as unofficial; the estimate note comes by key', async () => {
    mockApi(routes());
    const german = renderApp('/vat/month/2026/7');
    const germanLines = await screen.findByTestId('vat-lines');
    expect(within(germanLines).getByText('Vorsteuer')).toBeInTheDocument();
    expect(screen.queryByTestId('unofficial-wording')).not.toBeInTheDocument();
    expect(await screen.findByText(/Die Behörde berechnet diesen Betrag selbst/u)).toBeInTheDocument();
    expect(screen.queryByText('Computed by the module, not by the authority.')).not.toBeInTheDocument();
    german.unmount();

    renderApp('/vat/month/2026/7', { locale: 'en' });
    const englishLines = await screen.findByTestId('vat-lines');
    expect(within(englishLines).getByText('Input tax')).toBeInTheDocument();
    expect(within(englishLines).getByText('Total of supplies')).toBeInTheDocument();
    expect(screen.getByTestId('unofficial-wording')).toHaveTextContent('unofficial translation');
    expect(screen.getByText(/The authority computes this amount itself/u)).toBeInTheDocument();
  });

  it('shows the lines, drills down from a figure to its booking, marks the estimate, and shows nothing as an action to a read-only role', async () => {
    mockApi(routes({}, 'advisor_reads'));
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    const lines = await screen.findByTestId('vat-lines');
    expect(within(lines).getByText('Vorsteuer')).toBeInTheDocument();
    // A line without bookings has nothing to open; one with bookings opens its list.
    expect(within(lines).getAllByRole('button')).toHaveLength(1);
    await user.click(within(lines).getByRole('button', { name: '1 Buchung ansehen' }));
    const drill = within(await screen.findByRole('region', { name: 'Buchungen hinter Kz 060' }));
    expect(drill.getByRole('link', { name: 'Buchung 3' })).toHaveAttribute('href', '/journal/e-1');
    expect(drill.getByText('Werbung und Marketing')).toBeInTheDocument();
    expect(drill.getByText('Vorsteuer · Steuer')).toBeInTheDocument();
    expect(drill.getByText(/60,00\s€/u)).toBeInTheDocument();
    // The estimate is marked and carries the server's note.
    const estimate = screen.getByTestId('vat-estimate');
    expect(within(estimate).getByText('Schätzung')).toBeInTheDocument();
    expect(within(estimate).getByText(/Die Behörde berechnet diesen Betrag selbst/u)).toBeInTheDocument();
    expect(within(estimate).getByText('Voraussichtliche Zahllast')).toBeInTheDocument();
    // No write scope: no action buttons.
    expect(screen.getByText(/nicht vorbereiten, exportieren oder einreichen/u)).toBeInTheDocument();
    expect(screen.queryByTestId('prepare')).not.toBeInTheDocument();
    expect(screen.queryByTestId('export')).not.toBeInTheDocument();
  });

  it('problems come with what to do, warnings do not block, and preparing waits for the errors to be fixed', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.compute': () =>
          ok(COMPUTED({ problems: [{ source: 'ledger', severity: 'error', rule: 'unknown_tax_code', message: 'Tax code X is unknown.', lineKeys: [], entryId: 'e-1' }, { source: 'form', severity: 'warning', rule: 'estimate_unavailable', message: 'No estimate.', lineKeys: [] }], warnings: [{ code: 'period_kind_differs_from_profile', message: 'Quarterly.' }] })),
      }),
    );
    renderApp('/vat/month/2026/7');
    const errors = await screen.findByTestId('vat-errors');
    expect(errors).toHaveTextContent('Ein Steuercode ist dem Länder-Modul unbekannt.');
    expect(errors).toHaveTextContent('Was zu tun ist');
    expect(within(errors).getByRole('link', { name: 'Buchung ansehen' })).toHaveAttribute('href', '/journal/e-1');
    expect(screen.getByTestId('vat-warnings')).toHaveTextContent('Für diese Meldung gibt es keine Schätzung der Zahllast.');
    expect(screen.getByTestId('prepare')).toBeDisabled();
    expect(screen.getByText('Vorbereiten ist erst möglich, wenn die Fehler behoben sind.')).toBeInTheDocument();
  });

  it('prepare stores the state and the screen shows it', async () => {
    let prepared = false;
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: prepared ? [{ ...FILING('prepared') }] : [], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...FILING('prepared'), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
        'POST /api/commands/vat_return.prepare': () => {
          prepared = true;
          return ok(FILING('prepared'));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('prepare'));
    expect(await screen.findByText('Vorbereitet: Der Stand ist festgehalten.')).toBeInTheDocument();
    expect(await screen.findByText('Der Stand der Vorbereitung vom 02.08.2026.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/vat_return.prepare')[0]?.body).toEqual({ period: { kind: 'month', year: 2026, month: 7 } });
    expect(await screen.findByTestId('submit')).toBeEnabled();
  });

  describe('extra parameter of the form (number of the exemption provision for line 020)', () => {
    const DECLARATION = (needed: boolean) => ({
      key: 'exemptSection',
      labels: { 'de-AT': 'Ziffer des § 6 Abs. 1 UStG', en: 'Number of the provision in § 6 (1) UStG' },
      hints: { 'de-AT': 'Die U 30 verlangt zur Zeile 020 die Ziffer der Befreiung, zum Beispiel 16 für die Vermietung von Geschäftsräumen.', en: 'For line 020 the U 30 asks for the number of the exemption, for example 16 for the letting of business premises.' },
      neededWhenLine: '020',
      needed,
    });
    const MISSING = { source: 'form', severity: 'error', rule: 'KZ020 nur zusammen mit VST', message: 'Für die Geltendmachung ... ist die entsprechende Ziffer des § 6 Abs. 1 anzugeben.', lineKeys: ['020', 'VST'] };
    /** Computes with the problem until a value arrives, as the server does. */
    const compute = (input: { parameters?: Record<string, string> }) => {
      const given = input.parameters?.['exemptSection'];
      return ok(COMPUTED({ parameterDeclarations: [DECLARATION(true)], parameters: given === undefined ? {} : { exemptSection: given }, problems: given === undefined ? [MISSING] : [] }));
    };

    it('shows the field with the hint next to a sentence about the problem, and the figures are computed again with the number; prepare and export send it', async () => {
      const api = mockApi(
        routes({
          'POST /api/commands/vat_return.compute': (call) => compute(call.body as { parameters?: Record<string, string> }),
          'POST /api/commands/vat_return.prepare': () => ok(FILING('prepared')),
          'POST /api/commands/vat_return.export': () => ok({ fileName: 'U30.xml', mediaType: 'application/xml', content: '<x/>' }),
        }),
      );
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
      const user = userEvent.setup();
      renderApp('/vat/month/2026/7');
      const errors = await screen.findByTestId('vat-errors');
      expect(errors).toHaveTextContent('Zur Zeile 020 verlangt die U 30 die Ziffer des § 6 Abs. 1 UStG');
      const field = await screen.findByRole('textbox', { name: 'Ziffer des § 6 Abs. 1 UStG' });
      expect(screen.getByTestId('vat-parameters')).toHaveTextContent('Die U 30 verlangt zur Zeile 020 die Ziffer der Befreiung, zum Beispiel 16 für die Vermietung von Geschäftsräumen.');
      expect(screen.getByTestId('prepare')).toBeDisabled();
      await user.type(field, '16');
      await user.click(screen.getByTestId('apply-exemptSection'));
      await waitFor(() => expect(screen.queryByTestId('vat-errors')).not.toBeInTheDocument());
      expect(api.callsTo('POST /api/commands/vat_return.compute').at(-1)?.body).toEqual({ period: { kind: 'month', year: 2026, month: 7 }, parameters: { exemptSection: '16' } });
      await waitFor(() => expect(screen.getByTestId('prepare')).toBeEnabled());
      await user.click(screen.getByTestId('export'));
      await user.type(await screen.findByLabelText('Steuernummer'), '123456789');
      await user.click(screen.getByRole('button', { name: 'Datei herunterladen' }));
      await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.export')).toHaveLength(1));
      expect(api.callsTo('POST /api/commands/vat_return.export')[0]?.body).toEqual({ period: { kind: 'month', year: 2026, month: 7 }, parameters: { exemptSection: '16' }, taxNumber: '123456789' });
      await user.click(screen.getByRole('button', { name: 'Schließen' }));
      await user.click(screen.getByTestId('prepare'));
      await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.prepare')).toHaveLength(1));
      expect(api.callsTo('POST /api/commands/vat_return.prepare')[0]?.body).toEqual({ period: { kind: 'month', year: 2026, month: 7 }, parameters: { exemptSection: '16' } });
    });

    it('prefills the number of the newest stored return that has one, and says so', async () => {
      const api = mockApi(
        routes({
          'POST /api/commands/vat_return.compute': (call) => compute(call.body as { parameters?: Record<string, string> }),
          'POST /api/commands/vat_return.list': (call) =>
            (call.body as { limit?: number }).limit === 200
              ? ok({ filings: [FILING('submitted', { id: 'f-old', parameters: { exemptSection: '9' } }), FILING('submitted', { id: 'f-new', parameters: { exemptSection: '16' } })], nextAfterId: null })
              : ok({ filings: [], nextAfterId: null }),
        }),
      );
      renderApp('/vat/month/2026/7');
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Ziffer des § 6 Abs. 1 UStG' })).toHaveValue('16'));
      expect(screen.getByTestId('vat-parameters')).toHaveTextContent('Vorgeschlagen nach Ihrer letzten gespeicherten Meldung');
      await waitFor(() => expect(screen.queryByTestId('vat-errors')).not.toBeInTheDocument());
      expect(api.callsTo('POST /api/commands/vat_return.compute').at(-1)?.body).toMatchObject({ parameters: { exemptSection: '16' } });
    });

    it('shows no field when the figures do not need the parameter, and says the same in English', async () => {
      mockApi(routes({ 'POST /api/commands/vat_return.compute': () => ok(COMPUTED({ parameterDeclarations: [DECLARATION(false)], parameters: {} })) }));
      renderApp('/vat/month/2026/7');
      await screen.findByTestId('vat-lines');
      expect(screen.queryByTestId('vat-parameters')).not.toBeInTheDocument();
    });

    it('English wording', async () => {
      mockApi(routes({ 'POST /api/commands/vat_return.compute': (call) => compute(call.body as { parameters?: Record<string, string> }) }));
      renderApp('/vat/month/2026/7', { locale: 'en' });
      expect(await screen.findByRole('textbox', { name: 'Number of the provision in § 6 (1) UStG' })).toBeInTheDocument();
      expect(screen.getByTestId('vat-errors')).toHaveTextContent('For line 020 the U 30 asks for the number of the provision');
    });
  });

  it('says that the form was not published yet and the lines of the earlier version were carried over', async () => {
    mockApi(routes({ 'POST /api/commands/vat_return.compute': () => ok(COMPUTED({ formVersion: '2027', formStatus: 'assumed', assumedFrom: '2026' })) }));
    renderApp('/vat/month/2026/7');
    expect(await screen.findByText('Das Formular 2027 ist noch nicht veröffentlicht. Die Kennzahlen von 2026 wurden übernommen.')).toBeInTheDocument();
  });

  it('shows no such note for a published form', async () => {
    mockApi(routes());
    renderApp('/vat/month/2026/7');
    await screen.findByRole('heading', { name: 'Zahlen' });
    expect(screen.queryByText(/noch nicht veröffentlicht/)).not.toBeInTheDocument();
  });

  it('a prepared state that differs from the books shows both, line by line, and cannot be marked as submitted', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.compute': () => ok(COMPUTED({ lines: [LINES[0], { ...LINES[1], amount: 9000 }], filing: { active: FILING('prepared'), differsFromActive: true, differingKeys: ['060', 'summary:payable'], overlapping: [] } })),
        'POST /api/commands/vat_return.list': () => ok({ filings: [FILING('prepared')], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...FILING('prepared'), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
      }),
    );
    renderApp('/vat/month/2026/7');
    const compare = within(await screen.findByTestId('vat-compare'));
    expect(compare.getByText('Seit der Vorbereitung hat sich etwas geändert')).toBeInTheDocument();
    const rows = compare.getAllByRole('row');
    expect(within(rows[1] as HTMLElement).getByText(/60,00\s€/u)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText(/90,00\s€/u)).toBeInTheDocument();
    expect(screen.getByTestId('submit')).toBeDisabled();
    expect(screen.getByTestId('prepare')).toHaveTextContent('Neu vorbereiten');
  });

  it('export asks for the tax number, validates its format, downloads the content and does not keep the number', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: [FILING('submitted')], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...FILING('submitted'), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
        'POST /api/commands/vat_return.export': () => ok({ fileName: 'U30_2026-07.xml', mediaType: 'application/xml', content: '<U30/>' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('export'));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Steuernummer'), '12345');
    await user.click(dialog.getByRole('button', { name: 'Datei herunterladen' }));
    expect(await dialog.findByText('Bitte geben Sie genau neun Ziffern ein.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/vat_return.export')).toHaveLength(0);
    await user.clear(dialog.getByLabelText('Steuernummer'));
    await user.type(dialog.getByLabelText('Steuernummer'), '12-345/6789');
    await user.click(dialog.getByRole('button', { name: 'Datei herunterladen' }));
    expect(await dialog.findByText('Die Datei U30_2026-07.xml wurde heruntergeladen.')).toBeInTheDocument();
    // From the stored figures of the filing, with separators removed; the number is gone from the form afterwards.
    expect(api.callsTo('POST /api/commands/vat_return.export')[0]?.body).toEqual({ filingId: 'f-1', taxNumber: '123456789' });
    expect(await (create.mock.calls[0]?.[0] as Blob).text()).toBe('<U30/>');
    expect(dialog.getByLabelText('Steuernummer')).toHaveValue('');
    expect(localStorage.length + sessionStorage.length).toBe(0);
    click.mockRestore();
  });

  it('a refused export is explained in plain words', async () => {
    mockApi(routes({ 'POST /api/commands/vat_return.export': () => fail(422, 'domain_error', 'No file format before 07/2026.', { code: 'period_not_supported' }) }));
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('export'));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Steuernummer'), '123456789');
    await user.click(dialog.getByRole('button', { name: 'Datei herunterladen' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('kennt MARIE noch kein Dateiformat');
  });

  it('marking as submitted says what it locks, takes a date and a reference, and the state changes', async () => {
    let submitted = false;
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: [submitted ? FILING('submitted') : FILING('prepared')], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...(submitted ? FILING('submitted') : FILING('prepared')), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
        'POST /api/commands/vat_return.mark_submitted': () => {
          submitted = true;
          return ok(FILING('submitted'));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('submit'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/sperrt den Zeitraum/u)).toHaveTextContent('vom 01.07.2026 bis 31.07.2026');
    const date = dialog.getByLabelText('Eingereicht am');
    await user.clear(date);
    await user.type(date, '12.8.2026');
    await user.type(dialog.getByLabelText('Referenz (optional)'), 'FO-4711');
    await user.click(dialog.getByTestId('confirm-submit'));
    expect(await screen.findByText(/Als eingereicht markiert/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/vat_return.mark_submitted')[0]?.body).toEqual({ filingId: 'f-1', submittedOn: '2026-08-12', reference: 'FO-4711' });
    expect(await screen.findByTestId('correct')).toBeInTheDocument();
  });

  it('a refusal of marking is explained (the figures changed since the preparation)', async () => {
    mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: [FILING('prepared')], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...FILING('prepared'), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
        'POST /api/commands/vat_return.mark_submitted': () => fail(422, 'domain_error', 'Changed.', { code: 'changed_since_prepared' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('submit'));
    await user.click(within(await screen.findByRole('dialog')).getByTestId('confirm-submit'));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Seit der Vorbereitung haben sich die Zahlen geändert');
  });

  it('starting a correction says what it unlocks', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: [FILING('submitted')], nextAfterId: null }),
        'POST /api/commands/vat_return.get': () => ok({ ...FILING('submitted'), lines: LINES, summary: SUMMARY, problems: [], warnings: [] }),
        'POST /api/commands/vat_return.start_correction': () => ok(FILING('submitted', { status: 'superseded' })),
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    expect(await screen.findByText('Die Zahlen so, wie sie eingereicht wurden (Vorbereitung vom 02.08.2026).')).toBeInTheDocument();
    await user.click(await screen.findByTestId('correct'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Der Zeitraum wird wieder frei/u)).toBeInTheDocument();
    await user.click(dialog.getByTestId('confirm-correct'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.start_correction')).toHaveLength(1));
    expect(await screen.findByText('Korrektur begonnen. Der Zeitraum ist wieder frei.')).toBeInTheDocument();
  });

  it('a period the figures cannot be computed for is a sentence, not a crash', async () => {
    mockApi(routes({ 'POST /api/commands/vat_return.compute': () => fail(422, 'domain_error', 'Imported year.', { code: 'imported_year' }) }));
    renderApp('/vat/month/2026/1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Importiertes Jahr');
  });

  it('a period filed in another system shows when and what was written, offers only to withdraw the record, and computes nothing', async () => {
    let withdrawn = false;
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: withdrawn ? [EXTERNAL({ status: 'discarded', withdrawnReason: 'Wrong month' })] : [EXTERNAL()], nextAfterId: null }),
        'POST /api/commands/vat_return.withdraw_external': () => {
          withdrawn = true;
          return ok(EXTERNAL({ status: 'discarded', withdrawnReason: 'Wrong month' }));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    const card = within(await screen.findByTestId('vat-external'));
    expect(card.getByText(/am 12\.08\.2026 in einem anderen System eingereicht/u)).toBeInTheDocument();
    expect(card.getByText(/kennt den eingereichten Betrag nicht/u)).toBeInTheDocument();
    expect(card.getByText(/Buchungen und Stornos mit Umsatzsteuer vom 01\.07\.2026 bis 31\.07\.2026/u)).toBeInTheDocument();
    expect(card.getByText('FO-OLD')).toBeInTheDocument();
    expect(card.getByText('sevdesk')).toBeInTheDocument();
    // Nothing the figures would offer: no prepare, no export, no correction, no figures table, no estimate.
    for (const testId of ['prepare', 'export', 'submit', 'correct', 'record-external']) expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
    expect(screen.queryByTestId('vat-lines')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vat-estimate')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/vat_return.compute')).toHaveLength(0);

    // Withdrawing needs a reason, says it unlocks, and the period is ordinary afterwards.
    await user.click(screen.getByTestId('withdraw-external'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Der Zeitraum wird wieder frei/u)).toBeInTheDocument();
    await user.click(dialog.getByTestId('confirm-withdraw-external'));
    expect(await dialog.findByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/vat_return.withdraw_external')).toHaveLength(0);
    await user.type(dialog.getByLabelText('Begründung'), 'Wrong month');
    await user.click(dialog.getByTestId('confirm-withdraw-external'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.withdraw_external')[0]?.body).toEqual({ filingId: 'f-x', reason: 'Wrong month' }));
    expect(await screen.findByText('Die Erfassung ist zurückgenommen. Der Zeitraum ist wieder frei.')).toBeInTheDocument();
    expect(await screen.findByTestId('vat-lines')).toBeInTheDocument();
    expect(screen.getByTestId('record-external')).toBeInTheDocument();
  });

  it('offers to record a period as filed in another system, says what it locks, checks the date, and sends date, reference and note', async () => {
    let recorded = false;
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.list': () => ok({ filings: recorded ? [EXTERNAL()] : [], nextAfterId: null }),
        'POST /api/commands/vat_return.record_external': () => {
          recorded = true;
          return ok(EXTERNAL());
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    await user.click(await screen.findByTestId('record-external'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/sperrt dann den Zeitraum 01\.07\.2026 bis 31\.07\.2026 und berechnet dafür nichts/u)).toBeInTheDocument();
    // No date yet: refused in the form, nothing is sent. A date inside the period is refused as well.
    await user.click(dialog.getByTestId('confirm-record-external'));
    expect(await dialog.findByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    await user.type(dialog.getByLabelText('Eingereicht am'), '15.7.2026');
    await user.click(dialog.getByTestId('confirm-record-external'));
    expect(api.callsTo('POST /api/commands/vat_return.record_external')).toHaveLength(0);
    await user.clear(dialog.getByLabelText('Eingereicht am'));
    await user.type(dialog.getByLabelText('Eingereicht am'), '12.8.2026');
    await user.type(dialog.getByLabelText('Referenz (optional)'), 'FO-OLD');
    await user.type(dialog.getByLabelText('Notiz (optional)'), 'sevdesk');
    await user.click(dialog.getByTestId('confirm-record-external'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vat_return.record_external')[0]?.body).toEqual({ period: { kind: 'month', year: 2026, month: 7 }, submittedOn: '2026-08-12', reference: 'FO-OLD', note: 'sevdesk' }));
    expect(await screen.findByTestId('vat-external')).toBeInTheDocument();
  });

  it('says the same in English, and a refused correction is explained', async () => {
    mockApi(routes({ 'POST /api/commands/vat_return.list': () => ok({ filings: [EXTERNAL()], nextAfterId: null }) }));
    renderApp('/vat/month/2026/7', { locale: 'en' });
    const card = within(await screen.findByTestId('vat-external'));
    expect(card.getByText(/You filed this period in another system on/u)).toBeInTheDocument();
    expect(card.getByText(/does not support a correction of a period filed in another system yet/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Withdraw the record …' })).toBeInTheDocument();
  });

  it('resolves invoice links for an expanded VAT line in a single journal.list call instead of one journal.get per row', async () => {
    const contributions = [
      { ...CONTRIBUTION, entryId: 'e-inv-1', sequenceNo: 10, entryDate: '2026-07-03', journalLineId: 'l-10' },
      { ...CONTRIBUTION, entryId: 'e-rec-2', sequenceNo: 11, entryDate: '2026-07-08', journalLineId: 'l-11' },
      { ...CONTRIBUTION, entryId: 'e-inv-3', sequenceNo: 12, entryDate: '2026-07-15', journalLineId: 'l-12' },
    ];
    const api = mockApi(
      routes({
        'POST /api/commands/vat_return.compute': () =>
          ok(COMPUTED({ lines: [LINES[0], { ...LINES[1], lineKey: '022', contributions }] })),
        'POST /api/commands/journal.list': () =>
          ok({
            entries: [
              listItem({ id: 'e-inv-1', sourceType: 'document', sourceId: 'inv-1' }),
              listItem({ id: 'e-rec-2', sourceType: 'receipt', sourceId: 'r-2' }),
              listItem({ id: 'e-inv-3', sourceType: 'document', sourceId: 'inv-3' }),
            ],
            nextAfterId: null,
          }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/vat/month/2026/7');
    const lines = await screen.findByTestId('vat-lines');
    expect(api.callsTo('POST /api/commands/journal.list')).toHaveLength(0);
    await user.click(within(lines).getByRole('button', { name: '3 Buchungen ansehen' }));
    const drill = within(await screen.findByRole('region', { name: 'Buchungen hinter Kz 022' }));
    const invoiceLinks = await drill.findAllByTestId('drill-invoice-link');
    expect(invoiceLinks).toHaveLength(2);
    expect(invoiceLinks[0]).toHaveAttribute('href', '/invoices/inv-1');
    expect(invoiceLinks[1]).toHaveAttribute('href', '/invoices/inv-3');
    expect(api.callsTo('POST /api/commands/journal.list')).toHaveLength(1);
    expect(api.callsTo('POST /api/commands/journal.list')[0]?.body).toEqual({
      status: 'posted',
      from: '2026-07-03',
      to: '2026-07-15',
      limit: 200,
    });
    expect(api.callsTo('POST /api/commands/journal.get')).toHaveLength(0);
  });

  it('a period that does not exist is not found', async () => {
    mockApi(routes());
    renderApp('/vat/month/2026/13');
    expect(await screen.findByRole('heading', { name: 'Seite nicht gefunden' })).toBeInTheDocument();
  });
});

describe('VAT period: unpaid purchases whose tax is due (ADR-0070)', () => {
  const item = (receiptId: string, status: 'ready' | 'needs_review', extra: Record<string, unknown> = {}) => ({
    receiptId, supplierName: `Lieferant ${receiptId}`, documentNumber: 'R-1', status, taxPointDate: '2026-07-10', assumed: false, base: 898, tax: 180, ...extra,
  });
  const WARNING = { code: 'owed_tax_not_booked', message: '2 unpaid purchase(s) owe tax.' };

  it('lists them once, books the ready ones one after the other and shows a failure per receipt', async () => {
    const booked: string[] = [];
    mockApi(routes({
      'GET /api/auth/session': () => ok(sessionView({ role: 'owner', scopes: ['ledger:read', 'ledger:post', 'filings:write', 'receipts:read'] })),
      'POST /api/commands/vat_return.compute': () => ok(COMPUTED({ warnings: [WARNING] })),
      'POST /api/commands/receipt.owed_tax_open': () => ok({ receipts: [item('a', 'ready'), item('b', 'ready', { assumed: true }), item('c', 'needs_review', { base: null, tax: null })], cut: false }),
      'POST /api/commands/receipt.book_owed_tax': ({ body }) => {
        const { id, description } = body as { id: string; description: string };
        expect(description).toBe(`Umsatzsteuer vor der Zahlung: Lieferant ${id} · R-1`);
        booked.push(id);
        return id === 'b' ? fail(409, 'period_filed', 'filed') : ok({});
      },
    }));
    renderApp('/vat/month/2026/7');
    const box = await screen.findByTestId('vat-owed-tax');
    expect(within(box).getByRole('link', { name: 'Lieferant a · R-1' })).toHaveAttribute('href', '/receipts/a');
    expect(box).toHaveTextContent(/Beleg noch zu prüfen/u);
    expect(screen.queryByTestId('vat-warnings')).not.toBeInTheDocument();
    await userEvent.click(within(box).getByTestId('vat-owed-book'));
    await waitFor(() => expect(booked).toEqual(['a', 'b']));
    expect(await within(box).findByRole('alert')).toBeInTheDocument();
  });

  it('has no button for a submitted period', async () => {
    mockApi(routes({
      'GET /api/auth/session': () => ok(sessionView({ role: 'owner', scopes: ['ledger:read', 'ledger:post', 'filings:write', 'receipts:read'] })),
      'POST /api/commands/vat_return.list': () => ok({ filings: [FILING('submitted')], nextAfterId: null }),
      'POST /api/commands/vat_return.get': () => ok({ ...FILING('submitted'), lines: LINES, summary: SUMMARY, parameters: {} }),
      'POST /api/commands/receipt.owed_tax_open': () => ok({ receipts: [item('a', 'ready')], cut: false }),
    }));
    renderApp('/vat/month/2026/7');
    const box = await screen.findByTestId('vat-owed-tax');
    expect(within(box).getByTestId('vat-owed-submitted')).toBeInTheDocument();
    expect(within(box).queryByTestId('vat-owed-book')).not.toBeInTheDocument();
  });
});
