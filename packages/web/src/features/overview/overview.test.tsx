import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETUP_DISMISSED, fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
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
  knowledge: { country: 'AT', until: '2027-12-31', endingSoon: false },
  vat: {
    position: 23_000,
    periods: [
      period(3, { state: 'figures', payable: 18_000, overdue: true }),
      period(4, { state: 'prepared', payable: -5_000 }),
      period(5),
    ],
  },
  invoices: { openCount: 3, openAmount: 174_000, overdueCount: 2, overdueAmount: 150_000, otherCurrencies: 0 },
  todo: { receiptsToReview: 2, receiptsToBook: 0, bankOpen: 5, bankDrafted: 1, journalDrafts: 3, depreciationToPost: 0, yearToClose: null },
};

const routes = (overview: unknown = OVERVIEW, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/overview.get': () => ok(overview),
    ...overrides,
  });

describe('the overview', () => {
  it('warns before the rules of the country module end, with the date from the module', async () => {
    mockApi(routes({ ...OVERVIEW, knowledge: { country: 'AT', until: '2027-12-31', endingSoon: true } }));
    renderApp('/');
    expect(await screen.findByText('Die Steuerregeln für Österreich reichen bis 31. Dezember 2027. Bitte MARIE vor dem Jahreswechsel aktualisieren.')).toBeInTheDocument();
  });

  it('shows no such warning while the end is far', async () => {
    mockApi(routes());
    renderApp('/');
    await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    expect(screen.queryByText(/Steuerregeln für/)).not.toBeInTheDocument();
  });

  it('is the first page: four sections with figures, and the navigation points here', async () => {
    mockApi(routes());
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeInTheDocument();
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((heading) => heading.textContent);
    expect(headings).toEqual(['Heute offen', 'Geld rein, Geld raus', 'Was zu tun ist', 'Umsatzsteuer', 'Offene Rechnungen', 'Jahr bisher']);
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
    mockApi(routes({ ...OVERVIEW, invoices: null, todo: { receiptsToReview: null, receiptsToBook: null, bankOpen: null, bankDrafted: null, journalDrafts: 1, yearToClose: null } }));
    renderApp('/');
    await screen.findByRole('region', { name: 'Umsatzsteuer' });
    expect(screen.queryByRole('region', { name: 'Offene Rechnungen' })).not.toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Was auf Sie wartet' });
    // the header, the journal drafts and the approvals (zero)
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('link', { name: 'Buchungsentwürfe im Journal' })).toBeInTheDocument();
  });

  it('a read-only person does not ask for approvals', async () => {
    const api = mockApi(routes(OVERVIEW, { 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_reads' })) }));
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

  it('offers closing the previous year in the waiting list, with the year in the link (ADR-0051)', async () => {
    mockApi(routes({ ...OVERVIEW, todo: { ...OVERVIEW.todo, yearToClose: 2025 } }));
    renderApp('/');
    const link = await screen.findByRole('link', { name: 'Jahr 2025 abschließen' });
    expect(link).toHaveAttribute('href', '/year-end/close?year=2025');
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
    expect((await screen.findAllByRole('heading', { level: 2 })).map((heading) => heading.textContent)).toEqual(['Open today', 'Money in, money out', 'What to do', 'VAT', 'Open invoices', 'Year so far']);
    expect(screen.getByText('Owed to the tax office')).toBeInTheDocument();
    expect(screen.getByText(/Before the corrections of the tax return, without VAT/u)).toBeInTheDocument();
  });
});

describe('the set-up list', () => {
  const SETUP = (extra: Record<string, unknown> = {}, items: Record<string, unknown> = {}) => ({
    ...SETUP_DISMISSED,
    origin: 'sevdesk',
    listDismissed: false,
    items: { company: false, importCompleted: false, bankAccounts: 0, bankFetchKey: false, bankConnections: 0, mail: false, ...items },
    ...extra,
  });
  const withSetup = (setup: unknown, overrides: Record<string, Handler> = {}) => routes(OVERVIEW, { 'POST /api/commands/setup.get': () => ok(setup), ...overrides });

  it('stands above the other sections, with the state of each item in words and a link', async () => {
    mockApi(withSetup(SETUP()));
    renderApp('/');
    const list = await screen.findByTestId('setup-list');
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((heading) => heading.textContent);
    expect(headings[0]).toBe('Einrichtung');
    const item = (id: string) => within(screen.getByTestId(`setup-item-${id}`));
    expect(item('origin').getByText('Umzug von sevdesk')).toBeInTheDocument();
    expect(item('taxProfile').getByText('Erledigt')).toBeInTheDocument();
    expect(item('company').getByRole('link', { name: 'Firmendaten eintragen' })).toHaveAttribute('href', '/settings/company');
    expect(item('import').getByRole('link', { name: 'Import öffnen' })).toHaveAttribute('href', '/settings/import');
    expect(item('bankAccount').getByRole('link', { name: 'Bankkonto anlegen' })).toHaveAttribute('href', '/settings/bank-accounts');
    expect(within(list).getByText('Bankabruf (freiwillig)')).toBeInTheDocument();
    expect(item('bankFetch').getByRole('link', { name: 'Schlüssel hinterlegen' })).toHaveAttribute('href', '/settings/bank-fetch');
    expect(item('mail').getByRole('link', { name: 'E-Mail einrichten' })).toHaveAttribute('href', '/settings/mail');
  });

  it('sends the bank fetch with a key to the bank accounts, and says when a connection exists', async () => {
    mockApi(withSetup(SETUP({}, { bankFetchKey: true })));
    const view = renderApp('/');
    const item = within(await screen.findByTestId('setup-item-bankFetch'));
    expect(item.getByText('Schlüssel hinterlegt, noch keine Verbindung')).toBeInTheDocument();
    expect(item.getByRole('link', { name: 'Bank verbinden' })).toHaveAttribute('href', '/settings/bank-accounts');
    view.unmount();
    mockApi(withSetup(SETUP({}, { bankFetchKey: true, bankConnections: 1 })));
    renderApp('/');
    expect(within(await screen.findByTestId('setup-item-bankFetch')).getByText('Verbunden')).toBeInTheDocument();
  });

  it('leaves out an item the person may not see and the import when the move was not chosen', async () => {
    mockApi(withSetup(SETUP({ origin: 'new' }, { company: null, bankAccounts: 0, bankFetchKey: null, mail: null })));
    renderApp('/');
    await screen.findByTestId('setup-list');
    expect(screen.getByTestId('setup-item-bankAccount')).toBeInTheDocument();
    for (const id of ['company', 'import', 'bankFetch', 'mail']) expect(screen.queryByTestId(`setup-item-${id}`)).not.toBeInTheDocument();
  });

  it('names the missing backup key to the installation owner and leads to the page', async () => {
    const status = { isInstallationOwner: true, keySet: false, keySetAt: null, keyFingerprint: null, keyCount: 0, lastBackup: null };
    mockApi(withSetup(SETUP(), { 'GET /api/installation/backup': () => ok(status) }));
    renderApp('/');
    const item = within(await screen.findByTestId('setup-item-backupKey'));
    expect(item.getByText('Backup-Schlüssel')).toBeInTheDocument();
    expect(item.getByRole('link', { name: 'Backup-Schlüssel erstellen' })).toHaveAttribute('href', '/settings/backup');
  });

  it('shows the backup key as done once it exists', async () => {
    const status = { isInstallationOwner: true, keySet: true, keySetAt: '2026-12-05T08:00:00.000Z', keyFingerprint: 'ab12cd34', keyCount: 1, lastBackup: null };
    mockApi(withSetup(SETUP(), { 'GET /api/installation/backup': () => ok(status) }));
    renderApp('/');
    const item = await screen.findByTestId('setup-item-backupKey');
    expect(item).toHaveAttribute('data-done', 'true');
    expect(within(item).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows no backup item to anybody but the installation owner', async () => {
    const status = { isInstallationOwner: false, keySet: false, keySetAt: null, keyFingerprint: null, keyCount: 0, lastBackup: null };
    const api = mockApi(withSetup(SETUP(), { 'GET /api/installation/backup': () => ok(status) }));
    renderApp('/');
    await screen.findByTestId('setup-item-mail');
    await waitFor(() => expect(api.callsTo('GET /api/installation/backup').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('setup-item-backupKey')).not.toBeInTheDocument();
  });

  it('leads an unanswered question to /start while no tax profile exists', async () => {
    mockApi(withSetup(SETUP({ origin: null, taxProfile: false }), { 'POST /api/commands/tax_profile.list': () => ok({ periods: [] }) }));
    renderApp('/');
    // No profile and no answer: the shell sends the person to the question first; "later" keeps them here.
    expect(await screen.findByRole('heading', { level: 1, name: 'Woher kommen Ihre Daten?' })).toBeInTheDocument();
  });

  it('offers the two answers when a tax profile exists: the move starts the import, "new" only stores the answer', async () => {
    let origin: string | null = null;
    const api = mockApi(
      withSetup(null, {
        'POST /api/commands/setup.get': () => ok(SETUP({ origin })),
        'POST /api/commands/setup.set_origin': (call) => {
          origin = call.body.origin;
          return ok({ origin, listDismissed: false });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/');
    const item = within(await screen.findByTestId('setup-item-origin'));
    await user.click(item.getByRole('button', { name: 'Ich beginne neu' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/setup.set_origin')[0]?.body).toEqual({ origin: 'new' }));
    expect(await within(await screen.findByTestId('setup-item-origin')).findByText('Neu begonnen')).toBeInTheDocument();
  });

  it('starts the move: stores sevdesk and opens the import', async () => {
    let origin: string | null = null;
    const api = mockApi(
      withSetup(null, {
        'POST /api/commands/setup.get': () => ok(SETUP({ origin })),
        'POST /api/commands/setup.set_origin': (call) => {
          origin = call.body.origin;
          return ok({ origin, listDismissed: false });
        },
        'POST /api/commands/import_draft.get': () => fail(500, 'internal', 'not needed here'),
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/');
    await user.click(within(await screen.findByTestId('setup-item-origin')).getByRole('button', { name: 'Umzug von sevdesk starten' }));
    await waitFor(() => expect(history.location.pathname).toBe('/settings/import'));
    expect(api.callsTo('POST /api/commands/setup.set_origin')[0]?.body).toEqual({ origin: 'sevdesk' });
  });

  it('is hidden with "Ausblenden", and the settings page shows it again', async () => {
    let dismissed = false;
    const api = mockApi(
      withSetup(null, {
        'POST /api/commands/setup.get': () => ok(SETUP({ listDismissed: dismissed })),
        'POST /api/commands/setup.set_list_dismissed': (call) => {
          dismissed = call.body.dismissed;
          return ok({ origin: 'sevdesk', listDismissed: dismissed });
        },
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Ausblenden' }));
    await waitFor(() => expect(screen.queryByTestId('setup-list')).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/setup.set_list_dismissed')[0]?.body).toEqual({ dismissed: true });
    history.push('/settings');
    await user.click(await screen.findByRole('button', { name: 'Einrichtungsliste wieder anzeigen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/setup.set_list_dismissed')[1]?.body).toEqual({ dismissed: false }));
  });

  it('is not shown once dismissed or when everything shown is done', async () => {
    mockApi(withSetup(SETUP({ listDismissed: true })));
    const view = renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    expect(screen.queryByTestId('setup-list')).not.toBeInTheDocument();
    view.unmount();
    mockApi(withSetup(SETUP({ origin: 'new' }, { company: true, bankAccounts: 1, bankFetchKey: true, bankConnections: 1, mail: true })));
    renderApp('/');
    await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    expect(screen.queryByTestId('setup-list')).not.toBeInTheDocument();
  });

  it('has no "Ausblenden" for a person who may not write', async () => {
    mockApi(withSetup(SETUP({ origin: 'new' }), { 'GET /api/auth/session': () => ok(sessionView({ role: 'advisor_reads' })) }));
    renderApp('/');
    await screen.findByTestId('setup-list');
    expect(screen.queryByRole('button', { name: 'Ausblenden' })).not.toBeInTheDocument();
  });
});

describe('the line about what members did', () => {
  const member = (id: string, name: string, role: string, unseenCount: number, extra: Record<string, unknown> = {}) => ({
    id,
    userId: `u-${id}`,
    name,
    email: `${id}@example.test`,
    role,
    agentsAllowed: false,
    expiresAt: null,
    endedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActiveAt: null,
    unseenCount,
    unseenCapped: false,
    ...extra,
  });
  const withMembers = (members: unknown[], scopes = ['ledger:read', 'members:read']) =>
    routes(OVERVIEW, {
      'GET /api/auth/session': () => ok(sessionView({ scopes })),
      'POST /api/commands/member.list': () => ok({ members, invitations: [] }),
    });

  it('says it for the tax advisor and links to the list of that person', async () => {
    mockApi(withMembers([member('m-0', 'Owner', 'owner', 0), member('m-1', 'Berta', 'advisor_books', 3)]));
    renderApp('/');
    const hint = await screen.findByTestId('overview-member-activity');
    expect(within(hint).getByRole('link', { name: 'Ihre Steuerberatung hat seit Ihrem letzten Besuch 3 Dinge bearbeitet' })).toHaveAttribute('href', '/settings/members/m-1/activity');
  });

  it('names a plain member, and goes to Personen when several have news', async () => {
    mockApi(withMembers([member('m-2', 'Carl', 'member', 1)]));
    const first = renderApp('/');
    expect(await screen.findByRole('link', { name: 'Carl hat seit Ihrem letzten Besuch 1 Eintrag hinterlassen' })).toBeInTheDocument();
    first.unmount();
    mockApi(withMembers([member('m-2', 'Carl', 'member', 1), member('m-1', 'Berta', 'advisor_books', 3)]));
    renderApp('/');
    expect(await screen.findByRole('link', { name: 'Bei 2 Personen gibt es neue Einträge seit Ihrem letzten Besuch' })).toHaveAttribute('href', '/settings/members');
  });

  it('shows nothing when nothing is new, and asks nothing without the right to read members', async () => {
    const quiet = mockApi(withMembers([member('m-1', 'Berta', 'advisor_books', 0)]));
    const first = renderApp('/');
    await screen.findByText('Was zu tun ist');
    expect(screen.queryByTestId('overview-member-activity')).not.toBeInTheDocument();
    first.unmount();
    expect(quiet.callsTo('POST /api/commands/member.list')).toHaveLength(1);
    const api = mockApi(withMembers([member('m-1', 'Berta', 'advisor_books', 5)], ['ledger:read']));
    renderApp('/');
    await screen.findByText('Was zu tun ist');
    expect(screen.queryByTestId('overview-member-activity')).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/member.list')).toHaveLength(0);
  });
});

describe('the overview with monitors', () => {
  const MONITOR = {
    key: 'AT:small_business_turnover',
    labels: { 'de-AT': 'Kleinunternehmergrenze', en: 'Small-business limit' },
    state: 'near',
    amount: 4_600_000,
    limit: 5_500_000,
    distance: 900_000,
    currency: 'EUR',
    messageKey: 'AT:small_business.near',
    facts: [
      { key: 'previous_year_amount', value: 3_000_000 },
      { key: 'current_year_amount', value: 4_600_000 },
      { key: 'tolerance_limit', value: 6_050_000 },
    ],
    unknowns: ['other_activities_of_the_person'],
    consequence: null,
    sources: [],
  };

  it('shows "Grenzen im Blick" after the VAT section, and none without monitors', async () => {
    mockApi(routes({ ...OVERVIEW, monitors: [MONITOR] }));
    renderApp('/');
    await screen.findByTestId('overview-monitors');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['Heute offen', 'Geld rein, Geld raus', 'Was zu tun ist', 'Umsatzsteuer', 'Grenzen im Blick', 'Offene Rechnungen', 'Jahr bisher']);
  });

  it('shows no section when monitors is null or empty', async () => {
    mockApi(routes({ ...OVERVIEW, monitors: [] }));
    renderApp('/');
    await screen.findByRole('table', { name: 'Was auf Sie wartet' });
    expect(screen.queryByTestId('overview-monitors')).not.toBeInTheDocument();
  });
});
