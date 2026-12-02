import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const period = (month: number, extra: Record<string, unknown> = {}) => ({
  period: { kind: 'month', year: 2026, month },
  from: `2026-${String(month).padStart(2, '0')}-01`,
  to: `2026-${String(month).padStart(2, '0')}-28`,
  dueDate: `2026-${String(month + 2).padStart(2, '0')}-15`,
  state: 'empty',
  payable: null,
  overdue: false,
  ...extra,
});

const OVERVIEW = {
  on: '2026-05-20',
  year: 2026,
  currency: 'EUR',
  profit: { income: 125_000, expenses: 10_000, result: 115_000, from: '2026-01-01', to: '2026-05-20', plannedDepreciation: 0, resultAfterPlanned: 115_000 },
  vat: {
    position: 23_000,
    periods: [
      period(3, { state: 'figures', payable: 18_000, overdue: true }),
      period(4, { state: 'prepared', payable: -5_000 }),
      period(5),
    ],
  },
  invoices: { openCount: 3, openAmount: 174_000, overdueCount: 2, overdueAmount: 150_000, otherCurrencies: 0 },
  todo: { receiptsToReview: 2, receiptsToBook: 0, bankOpen: 5, bankDrafted: 1, journalDrafts: 3, depreciationToPost: 0 },
};

const routes = (overview: unknown = OVERVIEW, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/overview.get': () => ok(overview),
    ...overrides,
  });

describe('the overview', () => {
  it('is the first page: four sections with figures, and the navigation points here', async () => {
    mockApi(routes());
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeInTheDocument();
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((heading) => heading.textContent);
    expect(headings).toEqual(['Was zu tun ist', 'Umsatzsteuer', 'Offene Rechnungen', 'Jahr bisher']);
    expect(within(screen.getByRole('navigation', { name: 'Hauptnavigation' })).getByRole('link', { name: 'Übersicht' })).toHaveAttribute('aria-current', 'page');
  });

  it('stays on / (no redirect to the journal), and g u and the palette lead here', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const { history } = renderApp('/journal');
    await screen.findByRole('heading', { level: 1, name: 'Journal' });
    await user.keyboard('gu');
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeInTheDocument();
    expect(history.location.pathname).toBe('/');
    await user.keyboard('gj');
    await screen.findByRole('heading', { level: 1, name: 'Journal' });
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox', { name: 'Suchen oder Befehl eingeben' }), 'übersicht');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeInTheDocument();
    expect(history.location.pathname).toBe('/');
  });

  it('lists what waits, each count a link to its list; zero counts stay quiet; approvals come from their own endpoint', async () => {
    mockApi(
      routes(OVERVIEW, {
        'GET /api/pending-actions': () => ok({ pendingActions: [{ id: 'p-1', command: 'journal.post', input: {}, preview: null, status: 'pending', requestedAt: '2026-05-20T08:00:00Z', decidedAt: null, decidedByUserId: null, channel: 'mcp', requestedBy: { type: 'agent', id: 'a', grantId: 'g' } }], nextBefore: null }),
      }),
    );
    renderApp('/');
    const table = await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    const rowOf = (name: string) => within(table).getByRole('row', { name: new RegExp(name, 'u') });
    expect(within(rowOf('Belege zu prüfen')).getByRole('link', { name: 'Belege zu prüfen' })).toHaveAttribute('href', '/receipts');
    expect(rowOf('Belege zu prüfen')).toHaveTextContent('2');
    expect(within(rowOf('Belege zu buchen')).getByRole('link', { name: 'Belege zu buchen' })).toHaveAttribute('href', '/receipts?status=ready');
    expect(within(rowOf('Belege zu buchen')).getByText('0')).toHaveClass('muted');
    expect(within(rowOf('Offene Banktransaktionen')).getByRole('link')).toHaveAttribute('href', '/bank');
    expect(within(rowOf('Banktransaktionen mit Buchungsentwurf')).getByRole('link')).toHaveAttribute('href', '/bank?state=drafted');
    expect(within(rowOf('Buchungsentwürfe im Journal')).getByRole('link')).toHaveAttribute('href', '/journal?status=draft');
    expect(await screen.findByRole('link', { name: 'Freigaben, die auf Sie warten' })).toHaveAttribute('href', '/approvals');
    expect(rowOf('Freigaben, die auf Sie warten')).toHaveTextContent('1');
  });

  it('says "Nichts offen." when every count is zero', async () => {
    mockApi(routes({ ...OVERVIEW, todo: { receiptsToReview: 0, receiptsToBook: 0, bankOpen: 0, bankDrafted: 0, journalDrafts: 0 } }));
    renderApp('/');
    expect(await screen.findByText('Nichts offen.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Was auf Sie wartet' })).not.toBeInTheDocument();
  });

  it('shows the position at the tax office, the periods with due date, estimate and state, and marks the overdue one', async () => {
    mockApi(routes());
    renderApp('/');
    const section = within(await screen.findByRole('region', { name: 'Umsatzsteuer' }));
    expect(section.getByText('Dem Finanzamt geschuldet')).toBeInTheDocument();
    expect(section.getByText(/230,00\s€/u)).toBeInTheDocument();
    const rows = within(section.getByRole('table', { name: 'Meldezeiträume, die noch nicht eingereicht sind' })).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Zeitraum März 2026 öffnen' })).toHaveAttribute('href', '/vat/month/2026/3');
    expect(rows[0]).toHaveTextContent('15.05.2026');
    expect(within(rows[0] as HTMLElement).getByText('überfällig')).toBeInTheDocument();
    expect(rows[0]).toHaveTextContent('Zahlen vorhanden');
    expect(rows[0]).toHaveTextContent(/180,00\s€/u);
    expect(rows[1]).toHaveTextContent('Vorbereitet');
    expect(rows[1]).toHaveTextContent(/Guthaben 50,00\s€/u);
    expect(within(rows[1] as HTMLElement).queryByText('überfällig')).not.toBeInTheDocument();
    expect(section.getByRole('link', { name: 'Umsatzsteuer öffnen' })).toHaveAttribute('href', '/vat');
  });

  it('a credit at the tax office is named as such; no period is an ordinary sentence', async () => {
    mockApi(routes({ ...OVERVIEW, vat: { position: -4_000, periods: [] } }));
    renderApp('/');
    const section = within(await screen.findByRole('region', { name: 'Umsatzsteuer' }));
    expect(section.getByText('Guthaben beim Finanzamt')).toBeInTheDocument();
    expect(section.getByText(/40,00\s€/u)).toBeInTheDocument();
    expect(section.getByText('Keine offenen Meldezeiträume.')).toBeInTheDocument();
  });

  it('shows open and overdue invoices with the fitting tab, and the year with its hint', async () => {
    mockApi(routes({ ...OVERVIEW, invoices: { ...OVERVIEW.invoices, otherCurrencies: 2 } }));
    renderApp('/');
    const invoices = within(await screen.findByRole('region', { name: 'Offene Rechnungen' }));
    const table = within(invoices.getByRole('table', { name: 'Ausgestellte Rechnungen, die noch nicht bezahlt sind' }));
    expect(table.getByRole('link', { name: 'Offene Rechnungen' })).toHaveAttribute('href', '/invoices');
    expect(table.getByRole('link', { name: 'Überfällige Rechnungen' })).toHaveAttribute('href', '/invoices?tab=overdue');
    expect(table.getByRole('row', { name: /Überfällige Rechnungen/u })).toHaveTextContent(/2\s*1\.500,00\s€/u);
    expect(table.getByRole('row', { name: /Offene Rechnungen/u })).toHaveTextContent(/3\s*1\.740,00\s€/u);
    expect(invoices.getByText('2 offene Rechnungen in anderen Währungen sind hier nicht enthalten.')).toBeInTheDocument();

    const year = within(screen.getByRole('region', { name: 'Jahr bisher' }));
    expect(year.getByText('Vom 01.01.2026 bis 20.05.2026')).toBeInTheDocument();
    expect(year.getByRole('row', { name: /Einnahmen/u })).toHaveTextContent(/1\.250,00\s€/u);
    expect(year.getByRole('row', { name: /Ausgaben/u })).toHaveTextContent(/100,00\s€/u);
    expect(year.getByRole('row', { name: /Ergebnis/u })).toHaveTextContent(/1\.150,00\s€/u);
    expect(year.getByText(/Vor den Korrekturen der Steuererklärung, ohne Umsatzsteuer/u)).toBeInTheDocument();
  });

  it('leaves out the sections and counts the caller has no scope for', async () => {
    mockApi(routes({ ...OVERVIEW, invoices: null, todo: { receiptsToReview: null, receiptsToBook: null, bankOpen: null, bankDrafted: null, journalDrafts: 1 } }));
    renderApp('/');
    await screen.findByRole('region', { name: 'Umsatzsteuer' });
    expect(screen.queryByRole('region', { name: 'Offene Rechnungen' })).not.toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Was auf Sie wartet' });
    // the header, the journal drafts and the approvals (zero)
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('link', { name: 'Buchungsentwürfe im Journal' })).toBeInTheDocument();
  });

  it('a read-only person does not ask for approvals', async () => {
    const api = mockApi(routes(OVERVIEW, { 'GET /api/auth/session': () => ok(sessionView({ role: 'accountant_readonly' })) }));
    renderApp('/');
    await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    expect(api.callsTo('GET /api/pending-actions')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Freigaben, die auf Sie warten' })).not.toBeInTheDocument();
  });

  it('shows the planned depreciation and the result after it, with a hint, and a waiting item that leads to the register of the year', async () => {
    mockApi(routes({ ...OVERVIEW, profit: { ...OVERVIEW.profit, plannedDepreciation: 60_000, resultAfterPlanned: 55_000 }, todo: { ...OVERVIEW.todo, depreciationToPost: 2 } }));
    renderApp('/');
    const planned = await screen.findByTestId('overview-planned-depreciation');
    expect(planned).toHaveTextContent('Geplante AfA (noch nicht gebucht)');
    expect(planned).toHaveTextContent(/600,00\s€/u);
    expect(screen.getByTestId('overview-result-after-planned')).toHaveTextContent(/Ergebnis nach geplanter AfA.*550,00\s€/u);
    expect(screen.getByText(/steckt noch nicht in den Ausgaben/u)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'AfA 2026 buchen' });
    expect(link).toHaveAttribute('href', '/assets?year=2026');
    expect(link.closest('tr')).toHaveTextContent('2');
  });

  it('shows no line for planned depreciation and no waiting item when there is none', async () => {
    mockApi(routes());
    renderApp('/');
    await screen.findByRole('heading', { level: 2, name: 'Jahr bisher' });
    expect(screen.queryByTestId('overview-planned-depreciation')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /AfA .* buchen/u })).not.toBeInTheDocument();
  });

  it('shows a loading state, then the error of a failing request', async () => {
    mockApi(routes(OVERVIEW, { 'POST /api/commands/overview.get': () => fail(500, 'internal_error', 'Something broke.') }));
    renderApp('/');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Umsatzsteuer' })).not.toBeInTheDocument();
  });

  it('speaks English when asked to', async () => {
    mockApi(routes());
    renderApp('/', { locale: 'en' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    expect((await screen.findAllByRole('heading', { level: 2 })).map((heading) => heading.textContent)).toEqual(['What to do', 'VAT', 'Open invoices', 'Year so far']);
    expect(screen.getByText('Owed to the tax office')).toBeInTheDocument();
    expect(screen.getByText(/Before the corrections of the tax return, without VAT/u)).toBeInTheDocument();
  });
});
